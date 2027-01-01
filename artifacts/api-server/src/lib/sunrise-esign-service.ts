import { pool, withTenant, profilesTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { logger } from "./logger.js";
import {
  enrichProfileBilingual,
  splitCompoundName,
} from "./bilingual-translator.js";
import { todayISO } from "@workspace/dates";

export interface SunriseEsignConfig {
  id?: string;
  label?: string;
  baseUrl?: string;
  username?: string;
  password?: string;
  hotelCode?: string;
  hotelId?: number | null;
  isActive?: boolean;
}

export interface NormalizedEsignEmployee {
  profileId: string;
  firstName: string;
  lastName: string;
  thirdName: string;
  fourthName: string;
  firstNameAr: string;
  lastNameAr: string;
  thirdNameAr: string;
  fourthNameAr: string;
  nationalId: string;
  nationality: string;
  address: string;
  jobTitle: string;
  jobTitleAr: string;
  level: string;
  phone: string;
  department: string;
  departmentAr: string;
  hireDate: string;
  dateOfBirth: string;
  gender: "M" | "F";
  contractEndDate: string | null;
  email: string;
  emergencyContact: string;
  photoUrl: string;
  companyName?: string;
  hotelName?: string;
  hotelCode?: string;
  raw: any;
}

// In-memory token cache to prevent repeated login overhead
interface CachedAuth {
  token: string;
  cachedAt: number;
}
const tokenCache = new Map<string, CachedAuth>();
const hotelIdCache = new Map<string, number>();

const DEFAULT_BASE_URL = "https://signature-backend.sunrise-resorts.com/api";

/** Thrown when the property has no usable Sunrise e-Signature source. */
export class EsignNotConfiguredError extends Error {
  constructor() {
    super(
      "الربط مع Sunrise e-Signature غير مهيأ لهذا الفندق / Sunrise e-Signature is not configured for this property",
    );
    this.name = "EsignNotConfiguredError";
  }
}

export const ESIGN_FETCH_TIMEOUT_MS = 20_000;

/** Normalised base URL used for cache keys and saved-config comparisons. */
export function normalizeEsignBaseUrl(baseUrl?: string | null): string {
  return (String(baseUrl || "").trim() || DEFAULT_BASE_URL)
    .replace(/\/+$/, "")
    .toLowerCase();
}

interface EsignFetchOptions {
  /** Refuse redirects (used when testing a caller-supplied server). */
  noRedirect?: boolean;
}

function esignFetch(
  url: string,
  init: RequestInit,
  opts: EsignFetchOptions = {},
): Promise<Response> {
  return fetch(url, {
    ...init,
    redirect: opts.noRedirect ? "error" : "follow",
    signal: AbortSignal.timeout(ESIGN_FETCH_TIMEOUT_MS),
  });
}

/**
 * Load ALL Sunrise e-Signature configs for a property (multi-source support).
 * Backward-compatible: converts old single-object format to array automatically.
 */
export async function getEsignConfigs(
  propertyId?: number | null,
): Promise<SunriseEsignConfig[]> {
  try {
    if (!propertyId) return [];
    const client = await pool.connect();
    try {
      // Strictly property-scoped: a property without its own e-sign config
      // gets none (never another property's credentials).
      const res = await client.query(
        "SELECT esign_config FROM public.hr_sync_config WHERE property_id = $1 LIMIT 1",
        [propertyId],
      );
      if (res.rows.length > 0 && res.rows[0]?.esign_config) {
        const raw = res.rows[0].esign_config;
        // Backward compat: old format was single object, new format is array
        if (Array.isArray(raw)) {
          return raw as SunriseEsignConfig[];
        }
        // Old single-object format → wrap in array
        if (raw && typeof raw === "object" && (raw.username || raw.hotelCode)) {
          return [
            { id: "default", label: "Default", ...raw },
          ] as SunriseEsignConfig[];
        }
      }
    } finally {
      client.release();
    }
  } catch (err) {
    logger.warn(
      { err },
      "[SunriseEsignService] Failed to load esign configs from DB",
    );
  }
  return [];
}

/**
 * Load a single Sunrise e-Signature config for a property (first active source).
 * Backward-compatible wrapper around getEsignConfigs.
 */
export async function getEsignConfig(
  propertyId?: number | null,
): Promise<SunriseEsignConfig | null> {
  const configs = await getEsignConfigs(propertyId);
  return configs.find((c) => c.isActive !== false) || configs[0] || null;
}

/**
 * Load a specific source by its ID from a property's esign configs.
 */
export async function getEsignConfigById(
  propertyId: number,
  sourceId: string,
): Promise<SunriseEsignConfig | null> {
  const configs = await getEsignConfigs(propertyId);
  return configs.find((c) => c.id === sourceId) || null;
}

/**
 * Try to fetch a single employee from ALL active e-Signature sources.
 * Returns the first match found, or null if none found.
 */
export async function fetchEmployeeFromAllSources(
  propertyId: number,
  clockNo: string | number,
): Promise<{
  employee: NormalizedEsignEmployee | null;
  sourceId: string | null;
}> {
  const configs = await getEsignConfigs(propertyId);
  const active = configs.filter(
    (c) => c.isActive !== false && c.username && c.password,
  );
  if (active.length === 0) throw new EsignNotConfiguredError();
  for (const cfg of active) {
    try {
      const emp = await fetchEmployeeByCode(
        cfg,
        clockNo,
        undefined,
        propertyId,
      );
      if (emp) {
        return { employee: emp, sourceId: cfg.id || "default" };
      }
    } catch (err: any) {
      logger.warn(
        { err: err?.message, sourceId: cfg.id },
        "[EsignMultiLookup] Source failed, trying next...",
      );
    }
  }
  return { employee: null, sourceId: null };
}

/**
 * Authenticate with Sunrise e-Signature backend and return Bearer token
 */
export async function authenticateEsign(
  config: SunriseEsignConfig,
  forceRefresh = false,
  fetchOpts: EsignFetchOptions = {},
): Promise<string> {
  const baseUrl = (config.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const username = (config.username || "").trim();
  const password = (config.password || "").trim();

  if (!username || !password) {
    throw new Error(
      "بيانات الدخول (اسم المستخدم وكلمة المرور) لسيرفر Sunrise e-Signature غير مكتملة",
    );
  }

  const cacheKey = `${baseUrl}:${username}`;
  const now = Date.now();

  if (!forceRefresh) {
    const cached = tokenCache.get(cacheKey);
    // Reuse token for 12 hours
    if (cached && now - cached.cachedAt < 12 * 60 * 60 * 1000) {
      return cached.token;
    }
  }

  const loginUrl = `${baseUrl}/login`;
  const res = await esignFetch(
    loginUrl,
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email: username, password }),
    },
    fetchOpts,
  );

  const body = (await res.json().catch(() => ({}))) as any;

  if (!res.ok) {
    const msg =
      body?.message ||
      res.statusText ||
      "فشل تسجيل الدخول في سيرفر Sunrise e-Signature";
    throw new Error(`[Sunrise e-Signature Login 401] ${msg}`);
  }

  const token = body?.access_token;
  if (!token) {
    throw new Error(
      body?.message ||
        "لم يقم سيرفر Sunrise e-Signature بإرجاع رمز الدخول access_token",
    );
  }

  tokenCache.set(cacheKey, { token, cachedAt: now });
  return token;
}

/**
 * Resolve hotel ID from hotel code
 */
export async function resolveHotelId(
  config: SunriseEsignConfig,
  token: string,
  hotelCodeOverride?: string,
  fetchOpts: EsignFetchOptions = {},
): Promise<{ id: number; name: string; code: string }> {
  const baseUrl = (config.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const hotelCode = (hotelCodeOverride || config.hotelCode || "")
    .trim()
    .toUpperCase();

  if (!hotelCode) {
    throw new Error("كود الفندق (Hotel Code) غير محدد في إعدادات الربط");
  }

  const cacheKey = `${baseUrl}:${hotelCode}`;
  if (hotelIdCache.has(cacheKey) && !hotelCodeOverride) {
    return {
      id: hotelIdCache.get(cacheKey)!,
      name: hotelCode,
      code: hotelCode,
    };
  }

  const url = `${baseUrl}/hotels/getbycode/${encodeURIComponent(hotelCode)}`;
  const res = await esignFetch(
    url,
    {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
      },
    },
    fetchOpts,
  );

  const body = (await res.json().catch(() => ({}))) as any;

  if (!res.ok || !body?.data?.id) {
    throw new Error(
      body?.message ||
        `لم يتم العثور على الفندق ذو الكود "${hotelCode}" في نظام الموارد البشرية`,
    );
  }

  const hotelId = Number(body.data.id);
  const hotelName = body.data.name || hotelCode;
  hotelIdCache.set(cacheKey, hotelId);

  return { id: hotelId, name: hotelName, code: hotelCode };
}

/**
 * Normalize raw employee record from Sunrise e-Signature into standard profile format
 */
export function normalizeEsignRecord(
  raw: any,
  hotel?: { id?: number; name?: string; code?: string },
  config?: SunriseEsignConfig,
): NormalizedEsignEmployee {
  const employeeCode =
    raw.EmployeeCode ?? raw.clock_no ?? raw.clockNumber ?? "";
  const profileId = String(employeeCode).trim();

  // Decompose compound names (Abd El Atay, Abu Bakr, Salah Eldin, etc.)
  const enSplit = splitCompoundName(raw.Name || "", false);
  const arSplit = splitCompoundName(raw.Arabic_Name || "", true);

  // Gender normalization: 1 = Male (M), 2 = Female (F)
  const rawSex = raw.Sex ?? raw.gender ?? 1;
  const gender: "M" | "F" =
    rawSex === 2 ||
    rawSex === "2" ||
    String(rawSex).toUpperCase().startsWith("F") ||
    String(rawSex).includes("أنثى")
      ? "F"
      : "M";

  // Level code (check all possible HR aliases)
  const rawLevel =
    raw.LevelCode ??
    raw.level_code ??
    raw.Level ??
    raw.level ??
    raw.job_level ??
    raw.JobLevel ??
    raw.grade ??
    raw.Grade ??
    raw.level_name ??
    raw.LevelName ??
    "";
  const level =
    rawLevel !== undefined && rawLevel !== null ? String(rawLevel).trim() : "";

  // Dates
  const cleanIsoDate = (val: any): string => {
    if (!val) return "";
    const s = String(val).trim();
    return s.split(/[T ]/)[0] || "";
  };
  const hireDate = raw.HiringDate ? cleanIsoDate(raw.HiringDate) : todayISO();
  const dateOfBirth = raw.BirthDate ? cleanIsoDate(raw.BirthDate) : "";
  const contractEndDate = raw.ContractExpireDate
    ? cleanIsoDate(raw.ContractExpireDate)
    : null;

  // Phone / Mobile
  const phone = String(
    raw.Mobile || raw.phone || raw.mobile || raw.telephone || "",
  ).trim();

  // Titles & Departments (Check all possible HR API field keys)
  const jobTitle = String(
    raw.position_name ||
      raw.PositionName ||
      raw.job_title ||
      raw.JobTitle ||
      raw.position ||
      raw.Position ||
      raw.PositionCode ||
      raw.position_code ||
      "",
  )
    .trim()
    .replace(/\s+/g, " ");

  let jobTitleAr = String(
    raw.ar_position_name ||
      raw.ArabicPositionName ||
      raw.position_ar ||
      raw.PositionAr ||
      raw.job_title_ar ||
      raw.JobTitleAr ||
      raw.position_name_ar ||
      raw.ar_position ||
      "",
  )
    .trim()
    .replace(/\s+/g, " ");

  const department = String(
    raw.department_name ||
      raw.DepartmentName ||
      raw.department ||
      raw.Department ||
      raw.section_name ||
      raw.SectionName ||
      raw.section ||
      raw.Section ||
      raw.DepartmentCode ||
      raw.department_code ||
      "",
  )
    .trim()
    .replace(/\s+/g, " ");

  let departmentAr = String(
    raw.ar_department_name ||
      raw.ArabicDepartmentName ||
      raw.department_ar ||
      raw.DepartmentAr ||
      raw.ar_section_name ||
      raw.section_ar ||
      raw.section_name_ar ||
      "",
  )
    .trim()
    .replace(/\s+/g, " ");

  // Address & Nationality
  const address = String(raw.ArabicFullAddress || raw.address || "").trim();
  const nationality = String(
    raw.nationality_name ||
      raw.ar_nationality_name ||
      raw.CountryName ||
      "Egyptian",
  ).trim();
  const rawNid =
    raw.NationalId ||
    raw.national_id ||
    raw.NationalID ||
    raw.nationalId ||
    raw.nid ||
    raw.ssn ||
    raw.iqama ||
    raw.identity_number ||
    raw.id_number ||
    "";
  const nationalId = String(rawNid).trim();

  // Hotel origin name (worksAt / companyName)
  const hotelOriginName =
    hotel?.name ||
    config?.label ||
    raw.hotel_name ||
    raw.hotelName ||
    raw.company_name ||
    raw.companyName ||
    hotel?.code ||
    config?.hotelCode ||
    "";

  // Note on name mapping:
  // In the DB & UI: firstName = 1st, lastName = 2nd (Father), thirdName = 3rd (Grandfather), fourthName = 4th (Family)
  const normalized: NormalizedEsignEmployee = {
    profileId,
    firstName: enSplit.first || arSplit.first,
    lastName: enSplit.second || arSplit.second,
    thirdName: enSplit.third || arSplit.third,
    fourthName: enSplit.fourth || arSplit.fourth,
    firstNameAr: arSplit.first,
    lastNameAr: arSplit.second,
    thirdNameAr: arSplit.third,
    fourthNameAr: arSplit.fourth,
    nationalId,
    nationality,
    address,
    jobTitle,
    jobTitleAr,
    level,
    phone,
    department,
    departmentAr,
    hireDate,
    dateOfBirth,
    gender,
    contractEndDate,
    email: raw.email || "",
    emergencyContact: raw.emergency_contact || "",
    photoUrl: String(
      raw.photo ||
        raw.photoUrl ||
        raw.photo_url ||
        raw.avatar ||
        raw.image ||
        raw.ProfileImage ||
        raw.profile_image ||
        "",
    ).trim(),
    companyName: hotelOriginName,
    hotelName: hotel?.name || config?.label || "",
    hotelCode: hotel?.code || config?.hotelCode || "",
    raw,
  };

  return enrichProfileBilingual(normalized as any) as any;
}

/**
 * Fetch a single employee by Employee Code / Clock Number
 */
export async function fetchEmployeeByCode(
  config: SunriseEsignConfig,
  clockNo: string | number,
  hotelCodeOverride?: string,
  propertyId?: number | null,
): Promise<NormalizedEsignEmployee | null> {
  const cleanCode = String(clockNo).trim();
  if (!cleanCode) return null;

  let token = await authenticateEsign(config);
  const baseUrl = (config.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");

  let hotel = await resolveHotelId(config, token, hotelCodeOverride);
  const url = `${baseUrl}/hotels/getEmploye/${hotel.id}/${encodeURIComponent(cleanCode)}`;

  let res = await esignFetch(url, {
    method: "GET",
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
    },
  });

  // If 401 unauthenticated, refresh token once and retry
  if (res.status === 401) {
    token = await authenticateEsign(config, true);
    hotel = await resolveHotelId(config, token, hotelCodeOverride);
    res = await esignFetch(
      `${baseUrl}/hotels/getEmploye/${hotel.id}/${encodeURIComponent(cleanCode)}`,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
        },
      },
    );
  }

  if (res.status === 500) {
    const errBody = (await res.json().catch(() => ({}))) as any;
    throw new Error(errBody?.message || "خطأ في سيرفر الـ HR الفندقي");
  }

  const body = (await res.json().catch(() => ({}))) as any;

  // 200 OK with data: null means employee code not found at this hotel
  if (!body?.data || typeof body.data !== "object") {
    return null;
  }

  const normalized = normalizeEsignRecord(body.data, hotel, config);

  // If National ID is not provided by e-Sign API, reuse the one already saved
  // on this property's profile with the same clock number. Only the calling
  // property is searched: other properties' records are not read here.
  if (!normalized.nationalId && propertyId) {
    try {
      const found = await withTenant(propertyId, async (tenantDb) => {
        return await tenantDb
          .select({ nationalId: profilesTable.nationalId })
          .from(profilesTable)
          .where(eq(profilesTable.profileId, cleanCode))
          .limit(1);
      });
      if (found?.[0]?.nationalId && found[0].nationalId !== cleanCode) {
        normalized.nationalId = found[0].nationalId;
      }
    } catch (err) {
      logger.warn(
        { err },
        "[SunriseEsignService] National ID lookup on this property failed",
      );
    }
  }

  return normalized;
}

/**
 * Test credentials and hotel code connection
 */
export async function testEsignConnection(config: SunriseEsignConfig): Promise<{
  success: boolean;
  message: string;
  hotelId?: number;
  hotelName?: string;
  hotelCode?: string;
  user?: any;
}> {
  // Testing may target a caller-supplied server: no redirects, bounded time.
  const token = await authenticateEsign(config, true, { noRedirect: true });
  const hotel = await resolveHotelId(config, token, undefined, {
    noRedirect: true,
  });

  return {
    success: true,
    message: `تم الاتصال بنجاح مع سيرفر Sunrise e-Signature بالفندق "${hotel.name}" (كود: ${hotel.code}، معرف: ${hotel.id})`,
    hotelId: hotel.id,
    hotelName: hotel.name,
    hotelCode: hotel.code,
  };
}
