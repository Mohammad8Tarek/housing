import { Router } from "express";
import {
  withTenant,
  profilesTable,
  profileDocumentsTable,
} from "@workspace/db";
import { eq, or, SQL } from "drizzle-orm";
import { CreateProfileBody, GetProfileResponse } from "@workspace/api-zod";
import { logActivity } from "../../lib/activity-logger.js";
import { requirePermission } from "../../middlewares/permissions.js";
import { sanitizeProfileDocuments } from "../../lib/upload-validation.js";
import { ensureProfilePortalAccount } from "../../lib/portal-accounts.js";
import { getTenantId, su } from "../../lib/request-utils.js";
import { normalizeProfileDigits, profileFieldIssue } from "./shared.js";
import { sendFieldIssue } from "../../validation/field-rules.js";
import { broadcastToProperty } from "../../lib/websocket.js";
import {
  enrichProfileBilingual,
  transliterateName,
} from "../../lib/bilingual-translator.js";
import { todayISO } from "@workspace/dates";

const router: Router = Router();

router.post(
  "/profiles",
  requirePermission("profiles", "create"),
  async (req, res): Promise<void> => {
    const propertyId = getTenantId(req);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }

    if (req.body) {
      if (
        typeof req.body.propertyId === "string" &&
        !isNaN(Number(req.body.propertyId))
      ) {
        req.body.propertyId = Number(req.body.propertyId);
      } else if (!req.body.propertyId && propertyId) {
        req.body.propertyId = propertyId;
      }
      if (req.body.address === undefined || req.body.address === null)
        req.body.address = "";
      if (req.body.nationality === undefined || req.body.nationality === null)
        req.body.nationality = "";
      if (req.body.phone === undefined || req.body.phone === null)
        req.body.phone = "";
      if (typeof req.body.phone === "string")
        req.body.phone = req.body.phone.trim();
      if (req.body.level === undefined || req.body.level === null) {
        req.body.level =
          req.body.employmentType === "THIRD_PARTY" ? "طرف ثالث" : "";
      }
      if (req.body.department === undefined || req.body.department === null) {
        req.body.department =
          req.body.employmentType === "THIRD_PARTY" ? "Third Party" : "";
      }
      if (!req.body.gender) req.body.gender = "M";
      if (!req.body.hireDate) req.body.hireDate = todayISO();
      if (req.body.contractEndDate === "") req.body.contractEndDate = null;
      // ID card / passport expiry: an empty field means "not recorded".
      for (const k of [
        "idExpiryDate",
        "passportExpiryDate",
        "contractStartDate",
      ]) {
        if (req.body[k] === "") req.body[k] = null;
      }
      // Open-ended contract (عقد مفتوح): normalize the flag and, when set,
      // clear any end date so the two can never disagree.
      req.body.openContract =
        req.body.openContract === true ||
        req.body.openContract === "true" ||
        req.body.openContract === 1 ||
        req.body.openContract === "1";
      if (req.body.openContract) req.body.contractEndDate = null;
      if (req.body.dateOfBirth === "") delete req.body.dateOfBirth;
      // Arabic-primary input: fill any missing English name part by
      // transliterating the Arabic (never copy raw Arabic into the English
      // field — that leaves English unreadable and breaks later enrichment).
      if (!req.body.firstName && req.body.firstNameAr)
        req.body.firstName = transliterateName(req.body.firstNameAr, "en");
      if (!req.body.lastName && req.body.lastNameAr)
        req.body.lastName = transliterateName(req.body.lastNameAr, "en");
      if (!req.body.thirdName && req.body.thirdNameAr)
        req.body.thirdName = transliterateName(req.body.thirdNameAr, "en");
      if (!req.body.fourthName && req.body.fourthNameAr)
        req.body.fourthName = transliterateName(req.body.fourthNameAr, "en");
      if (req.body.employmentType === "THIRD_PARTY") {
        if (!req.body.department) req.body.department = "Third Party";
        if (!req.body.level) req.body.level = "طرف ثالث";
      }
    }

    // CreateProfileBody has no Arabic/bilingual fields and is not
    // passthrough, so safeParse strips them. Preserve the user-entered
    // Arabic (and bilingual lookup) values so they are not silently lost
    // and re-derived from the English by enrichProfileBilingual.
    const preservedBilingual: Record<string, unknown> = {};
    for (const key of [
      "firstNameAr",
      "lastNameAr",
      "thirdNameAr",
      "fourthNameAr",
      "departmentAr",
      "jobTitleAr",
    ] as const) {
      const val = (req.body as Record<string, unknown>)?.[key];
      if (typeof val === "string" && val.trim()) preservedBilingual[key] = val;
    }
    // openContract is a boolean and also absent from CreateProfileBody, so it
    // is stripped by safeParse too — carry it through explicitly.
    preservedBilingual.openContract = req.body?.openContract === true;

    if (req.body && typeof req.body === "object")
      normalizeProfileDigits(req.body);
    const parsed = CreateProfileBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const fieldIssue = profileFieldIssue({
      ...(parsed.data as Record<string, unknown>),
      ...preservedBilingual,
    });
    if (fieldIssue) {
      sendFieldIssue(res, fieldIssue);
      return;
    }

    // ── Prevent duplicate profile ID, national ID, or phone ─────────────
    const existingEmp = await withTenant(propertyId, async (tenantDb) => {
      const conditions: SQL[] = [];
      if (parsed.data.profileId)
        conditions.push(eq(profilesTable.profileId, parsed.data.profileId));
      if (parsed.data.nationalId)
        conditions.push(eq(profilesTable.nationalId, parsed.data.nationalId));
      if (parsed.data.phone && parsed.data.phone.trim())
        conditions.push(eq(profilesTable.phone, parsed.data.phone.trim()));
      if (conditions.length === 0) return [];
      return await tenantDb
        .select({
          id: profilesTable.id,
          profileId: profilesTable.profileId,
          nationalId: profilesTable.nationalId,
          phone: profilesTable.phone,
        })
        .from(profilesTable)
        .where(or(...conditions));
    });
    if (existingEmp.length > 0) {
      const existing = existingEmp[0];
      let reason = "Profile already exists";
      if (existing.profileId === parsed.data.profileId)
        reason = `كود الملف ${parsed.data.profileId} مسجل مسبقاً (Profile ID already exists)`;
      else if (existing.nationalId === parsed.data.nationalId)
        reason = `رقم الهوية ${parsed.data.nationalId} مسجل مسبقاً (National ID already exists)`;
      else if (
        parsed.data.phone &&
        parsed.data.phone.trim() &&
        existing.phone === parsed.data.phone.trim()
      )
        reason = `رقم الهاتف ${parsed.data.phone} مسجل مسبقاً (Phone number already exists)`;
      res.status(409).json({ error: reason, code: "PROFILE_DUPLICATE" });
      return;
    }

    // ✅ الإضافة في الـ Schema الصحيح (الحالة تبدأ بـ UNASSIGNED وتتحدد بناءً على عمليات التسكين)
    const {
      idDocuments: rawDocuments,
      status,
      ...profileData
    } = parsed.data as any;
    // Only allowed document types (PDF/PNG/JPEG/WEBP) within the size limit.
    const checkedDocs = sanitizeProfileDocuments(rawDocuments);
    if (!checkedDocs.ok) {
      res
        .status(400)
        .json({ error: checkedDocs.error, code: "INVALID_DOCUMENT" });
      return;
    }
    const idDocuments = checkedDocs.docs;
    // Re-attach the bilingual fields stripped by CreateProfileBody so the
    // user's Arabic is persisted; enrichProfileBilingual only fills gaps.
    Object.assign(profileData, preservedBilingual);
    const enrichedData = enrichProfileBilingual(profileData);
    const [profile] = await withTenant(propertyId, async (tenantDb) => {
      return await tenantDb
        .insert(profilesTable)
        .values({
          ...enrichedData,
          status: "UNASSIGNED",
        } as any)
        .returning();
    });

    if (idDocuments && idDocuments.length > 0) {
      await withTenant(propertyId, async (tenantDb) => {
        await tenantDb
          .insert(profileDocumentsTable)
          .values(
            idDocuments.map((doc) => ({ profileId: profile.id, ...doc })),
          );
      });
    }
    await ensureProfilePortalAccount(propertyId, profile.profileId);

    const s = su(req);
    await logActivity({
      req,
      propertyId,
      username: s.username,
      userId: s.userId,
      userRole: s.userRole,
      action: `إضافة موظف جديد: ${profile.firstName} ${profile.lastName}`,
      actionType: "CREATE",
      module: "profiles",
      entityType: "profile",
      entityId: profile.id,
      details: `ID: ${profile.profileId}, Dept: ${profile.department}`,
    });

    broadcastToProperty(propertyId, {
      module: "profiles",
      action: "created",
      entityId: profile.id,
    });
    const safeCreated = {
      ...profile,
      propertyId,
      profileId: profile.profileId ?? "",
      firstName: profile.firstName ?? "",
      lastName: profile.lastName ?? "",
      nationalId: profile.nationalId ?? "",
      nationality: profile.nationality ?? "",
      address: profile.address ?? "",
      jobTitle: profile.jobTitle ?? "",
      level: profile.level ?? "",
      phone: profile.phone ?? "",
      department: profile.department ?? "",
      status: profile.status ?? "UNASSIGNED",
      hireDate: profile.hireDate ?? "",
      gender: profile.gender ?? "M",
    };
    const createdParse = GetProfileResponse.safeParse(safeCreated);
    // GetProfileResponse has no openContract field, so re-attach it after parse.
    res.status(201).json(
      createdParse.success
        ? {
            ...createdParse.data,
            openContract: profile.openContract ?? false,
          }
        : safeCreated,
    );
  },
);

export default router;
