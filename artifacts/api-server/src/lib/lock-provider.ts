// ─── Multi-vendor door-lock provider abstraction ───────────────────────────
//
// The system was originally wired directly to Hotek (Fidelio FIAS over a TCP
// bridge on port 10006). This module puts a thin, vendor-agnostic layer in
// front of that so each property can pick its own lock vendor (stored as the
// `protocol` of its active default row in public.property_hotek_servers):
//
//   protocol = "fidelio" → Hotek (unchanged — delegates to pms-server.ts)
//   protocol = "onity"   → Onity (this file's Onity driver)
//
// Onity is built to "be ready" before the hardware arrives: the exact
// transport is chosen per-property from the server row's `config` JSONB, so
// bringing a real encoder online is a configuration change, not a code change.
// Two Onity transports are implemented, both driven entirely by config:
//
//   mode = "fias-connect" (default) — we dial the Onity PMS/encoder host:port
//          and speak Fidelio FIAS (the same KR / KO / KA dialect Onity's
//          OPERA PMS interface uses), one short-lived connection per operation.
//   mode = "http" — we POST to an Onity REST endpoint (OnPortal / DirectKey
//          style). URLs and the auth header name live in config; the API key
//          itself is read from an environment variable named by config
//          (`apiKeyEnv`) so no secret is ever stored in the database.
//
// Nothing here changes the Hotek path: "fidelio" dispatches straight to the
// existing pms-server functions.
import * as net from "net";
import { pool } from "@workspace/db";
import { logger } from "./logger.js";
import { readLockApiKey } from "./lock-api-key-env.js";
import {
  issueCardViaHotek,
  checkoutViaHotek,
  getHotekStatus,
} from "./pms-server.js";
import { resolveCardDeparture } from "./lock-card-expiry.js";
import { fiasField } from "./fias-field.js";

export type LockProtocol = "fidelio" | "onity";

export interface LockCardData {
  roomNumber: string;
  guestName?: string | null;
  isDuplicate?: boolean;
  /** ISO date string; omitted/past → bounded default (lock-card-expiry.ts). */
  checkOut?: string | null;
  workstationId?: string;
  /** Appended to the printed guest name (employee/job number) where supported. */
  jobNumber?: string | null;
}

export interface LockResult {
  success: boolean;
  cardNumber?: string;
  error?: string;
  errorCode?: string;
}

export interface LockStatus {
  connected: boolean;
  remoteAddress?: string;
}

export interface OnityConfig {
  /** Transport. Default "fias-connect". */
  mode?: "fias-connect" | "http";
  // ── FIAS-connect options ──
  /** Encoder / key-cutter code (FIAS "KC…"). Defaults from workstation. */
  encoder?: string;
  /** Milliseconds to wait for the KA acknowledgement. Default 30000. */
  timeoutMs?: number;
  /** FIAS key types; sensible OPERA defaults are used when omitted. */
  keyTypeNew?: string; // KTN
  keyTypeDuplicate?: string; // KTD
  keyTypeDelete?: string; // KTS
  // ── HTTP options ──
  issueUrl?: string;
  checkoutUrl?: string;
  statusUrl?: string;
  /** Header the API key is sent in (default "Authorization"). */
  apiKeyHeader?: string;
  /** Prefix before the key value, e.g. "Bearer" (default none). */
  apiKeyPrefix?: string;
  /**
   * Name of the environment variable holding the API key. The key value is
   * never stored in the database — only this variable name is.
   */
  apiKeyEnv?: string;
  // ── Mobile key / online unlock (HTTP) ──
  /** Enable issuing a mobile (digital) key to a resident's phone. */
  mobileKeyEnabled?: boolean;
  /** Endpoint that issues a mobile key and returns a credential / pass. */
  mobileKeyUrl?: string;
  /** Enable the resident "open door now" online unlock. */
  onlineUnlockEnabled?: boolean;
  /** Endpoint that remotely unlocks an online lock. */
  unlockUrl?: string;
}

export interface MobileKeyResult {
  success: boolean;
  /** Vendor key/credential identifier (safe to store — not a secret). */
  credentialRef?: string;
  /** Deep link / wallet-pass URL the phone opens to install the key. */
  passUrl?: string;
  /** Short-lived activation token the device redeems with the vendor SDK. */
  token?: string;
  /** ISO expiry for the issued key. */
  validTo?: string | null;
  error?: string;
  errorCode?: string;
}

export interface LockCapabilities {
  protocol: LockProtocol;
  /** The server can remotely open the lock (online unlock). */
  onlineUnlock: boolean;
  /** A mobile (digital) key can be issued to the resident's phone. */
  mobileKey: boolean;
}

export interface ResolvedLock {
  protocol: LockProtocol;
  propertyId: number;
  host: string;
  port: number;
  workstation: string;
  config: OnityConfig;
}

// ─── Resolver (which vendor does this property use) ─────────────────────────
// Reads the property's active default lock server row and caches it briefly so
// each card operation does not re-hit the DB. Cleared on config writes.
const TTL_MS = 10_000;
const cache = new Map<number, { at: number; resolved: ResolvedLock | null }>();

export function clearLockProviderCache(propertyId?: number): void {
  if (propertyId == null) cache.clear();
  else cache.delete(propertyId);
}

function normalizeProtocol(raw: unknown): LockProtocol {
  return String(raw || "").toLowerCase() === "onity" ? "onity" : "fidelio";
}

async function resolveLock(propertyId: number): Promise<ResolvedLock | null> {
  const now = Date.now();
  const hit = cache.get(propertyId);
  if (hit && now - hit.at < TTL_MS) return hit.resolved;

  let resolved: ResolvedLock | null = null;
  try {
    const r = await pool.query(
      `SELECT host, port, protocol, workstation, config
         FROM public.property_hotek_servers
        WHERE property_id = $1 AND is_active = true
        ORDER BY is_default DESC, id ASC
        LIMIT 1`,
      [propertyId],
    );
    const row = r.rows[0];
    if (row) {
      let config: OnityConfig = {};
      if (row.config && typeof row.config === "object") config = row.config;
      else if (typeof row.config === "string") {
        try {
          config = JSON.parse(row.config);
        } catch {
          config = {};
        }
      }
      resolved = {
        protocol: normalizeProtocol(row.protocol),
        propertyId,
        host: row.host || "127.0.0.1",
        port: Number(row.port) || 0,
        workstation: row.workstation || "WS1",
        config,
      };
    }
  } catch (err) {
    logger.error({ err, propertyId }, "[lock-provider] resolve failed");
  }
  cache.set(propertyId, { at: now, resolved });
  return resolved;
}

// ─── FIAS framing (standalone copy for the Onity connect-out transport) ─────
// pms-server.ts keeps its own copy for the Hotek listen path; this one is used
// only when WE dial an Onity endpoint, so the working Hotek code is untouched.
const STX = 0x02;
const ETX = 0x03;

function fiasFrame(payload: string): Buffer {
  return Buffer.from([STX, ...Buffer.from(payload, "ascii"), ETX]);
}

function fiasDate(d: Date): string {
  const yy = String(d.getFullYear()).slice(-2);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yy}${mm}${dd}`;
}

function parseFiasKa(payload: string): LockResult {
  const parts = payload.split("|");
  let success = false;
  let cardUid = "";
  let statusMsg = "Unknown error";
  for (const p of parts) {
    if (p.startsWith("AS")) {
      const status = p.substring(2);
      success = status === "OK";
      if (!success) statusMsg = status;
    }
    if (p.startsWith("CT")) statusMsg = p.substring(2);
    if (p.startsWith("$")) cardUid = p;
  }
  return success
    ? { success: true, cardNumber: cardUid }
    : {
        success: false,
        error:
          statusMsg === "OF"
            ? "Onity encoder is OFFLINE. Check the encoder connection."
            : statusMsg,
        errorCode: "ONITY_FIAS_ERROR",
      };
}

/**
 * One short-lived FIAS exchange: connect, send one command frame, wait for the
 * first KA acknowledgement, then close. Used for both issue (KR) and checkout
 * (KO) in Onity fias-connect mode.
 */
function onityFiasExchange(
  host: string,
  port: number,
  frame: Buffer,
  timeoutMs: number,
): Promise<LockResult> {
  return new Promise((resolve) => {
    let settled = false;
    let buffer = Buffer.alloc(0);
    const socket = net.createConnection({ host, port });

    const done = (result: LockResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };

    const timer = setTimeout(
      () =>
        done({
          success: false,
          error: `Timeout (${timeoutMs}ms): no response from Onity at ${host}:${port}.`,
          errorCode: "ONITY_TIMEOUT",
        }),
      timeoutMs,
    );

    socket.on("connect", () => socket.write(frame));
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      let start = buffer.indexOf(STX);
      let end = buffer.indexOf(ETX, start + 1);
      while (start !== -1 && end !== -1) {
        const payload = buffer.subarray(start + 1, end).toString("ascii");
        if (payload.startsWith("KA")) {
          done(parseFiasKa(payload));
          return;
        }
        buffer = buffer.subarray(end + 1);
        start = buffer.indexOf(STX);
        end = buffer.indexOf(ETX, start + 1);
      }
    });
    socket.on("error", (err) =>
      done({
        success: false,
        error: `Onity connection error: ${err.message}`,
        errorCode: "ONITY_CONN_ERROR",
      }),
    );
    socket.on("close", () =>
      done({
        success: false,
        error: "Onity connection closed before acknowledgement.",
        errorCode: "ONITY_CLOSED",
      }),
    );
  });
}

// ─── Onity HTTP transport ───────────────────────────────────────────────────
function onityHttpHeaders(cfg: OnityConfig): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json",
  };
  // Only lock-vendor env vars (HOTEK_/LOCK_/ONITY_*) may be read here.
  const key = readLockApiKey(cfg.apiKeyEnv);
  if (key) {
    const header = cfg.apiKeyHeader || "Authorization";
    headers[header] = cfg.apiKeyPrefix ? `${cfg.apiKeyPrefix} ${key}` : key;
  }
  return headers;
}

async function onityHttp(
  url: string | undefined,
  body: Record<string, unknown>,
  cfg: OnityConfig,
): Promise<LockResult> {
  if (!url)
    return {
      success: false,
      error: "Onity HTTP endpoint is not configured.",
      errorCode: "ONITY_NO_URL",
    };
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: onityHttpHeaders(cfg),
      body: JSON.stringify(body),
    });
    const text = await r.text();
    let json: any = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text };
    }
    if (!r.ok)
      return {
        success: false,
        error: json?.error || json?.message || `Onity API HTTP ${r.status}`,
        errorCode: `ONITY_HTTP_${r.status}`,
      };
    return {
      success: json?.success !== false,
      cardNumber: json?.cardNumber || json?.cardUid || json?.card || undefined,
      error: json?.success === false ? json?.error || json?.message : undefined,
    };
  } catch (err: any) {
    return {
      success: false,
      error: `Onity API request failed: ${err?.message || String(err)}`,
      errorCode: "ONITY_HTTP_FAILED",
    };
  }
}

// ─── Onity driver ───────────────────────────────────────────────────────────
function onityIssue(
  lock: ResolvedLock,
  data: LockCardData,
): Promise<LockResult> {
  const cfg = lock.config;
  if ((cfg.mode || "fias-connect") === "http") {
    return onityHttp(
      cfg.issueUrl,
      {
        action: "issue",
        roomNumber: data.roomNumber,
        guestName: data.guestName || "GUEST",
        checkOut: resolveCardDeparture(data.checkOut).toISOString(),
        duplicate: Boolean(data.isDuplicate),
        jobNumber: data.jobNumber || null,
        workstation: data.workstationId || lock.workstation,
      },
      cfg,
    );
  }
  // fias-connect
  const ws = data.workstationId || lock.workstation || "WS1";
  const kc = cfg.encoder || ws.replace("WS", "KC");
  const arrival = fiasDate(new Date());
  // The stay's checkout date, else a bounded default — never open-ended.
  const departure = fiasDate(resolveCardDeparture(data.checkOut));
  const kt = data.isDuplicate
    ? cfg.keyTypeDuplicate || "KTD"
    : cfg.keyTypeNew || "KTN";
  const fullName = data.jobNumber
    ? `${data.guestName || "GUEST"} - ${data.jobNumber}`
    : data.guestName || "GUEST";
  const f = fiasField;
  const payload = `KR|${f(ws)}|${f(kc)}|RN${f(data.roomNumber)}|${f(kt)}|G#1|GA${arrival}|GD${departure}|DT120000|GN${f(fullName)}|`;
  return onityFiasExchange(
    lock.host,
    lock.port,
    fiasFrame(payload),
    cfg.timeoutMs || 30000,
  );
}

function onityCheckout(
  lock: ResolvedLock,
  roomNumber: string,
  guestId: string,
): Promise<LockResult> {
  const cfg = lock.config;
  if ((cfg.mode || "fias-connect") === "http") {
    return onityHttp(
      cfg.checkoutUrl,
      { action: "checkout", roomNumber, guestId },
      cfg,
    );
  }
  const ws = lock.workstation || "WS1";
  const kc = cfg.encoder || ws.replace("WS", "KC");
  const kts = cfg.keyTypeDelete || "KTS";
  const f = fiasField;
  const payload = `KO|${f(ws)}|${f(kc)}|RN${f(roomNumber)}|${f(kts)}|G#${f(guestId)}|`;
  return onityFiasExchange(
    lock.host,
    lock.port,
    fiasFrame(payload),
    cfg.timeoutMs || 15000,
  );
}

async function onityStatus(lock: ResolvedLock): Promise<LockStatus> {
  const cfg = lock.config;
  if ((cfg.mode || "fias-connect") === "http") {
    if (!cfg.statusUrl) return { connected: false };
    try {
      const r = await fetch(cfg.statusUrl, { headers: onityHttpHeaders(cfg) });
      return { connected: r.ok, remoteAddress: `${cfg.statusUrl} (Onity API)` };
    } catch {
      return { connected: false };
    }
  }
  // fias-connect: a successful TCP connect means the endpoint is reachable.
  return new Promise((resolve) => {
    if (!lock.port) {
      resolve({ connected: false });
      return;
    }
    const socket = net.createConnection({ host: lock.host, port: lock.port });
    const done = (connected: boolean) => {
      socket.destroy();
      resolve(
        connected
          ? {
              connected: true,
              remoteAddress: `${lock.host}:${lock.port} (Onity FIAS)`,
            }
          : { connected: false },
      );
    };
    socket.setTimeout(4000);
    socket.on("connect", () => done(true));
    socket.on("timeout", () => done(false));
    socket.on("error", () => done(false));
  });
}

// ─── Public dispatch API (used by routes) ───────────────────────────────────
export async function issueCardForProperty(
  propertyId: number,
  data: LockCardData,
): Promise<LockResult> {
  const lock = await resolveLock(propertyId);
  if (lock?.protocol === "onity") return onityIssue(lock, data);
  // fidelio (Hotek) — unchanged behaviour
  return issueCardViaHotek(
    propertyId,
    data.roomNumber,
    data.guestName || "GUEST",
    Boolean(data.isDuplicate),
    data.workstationId || lock?.workstation || "WS1",
    60000,
    data.checkOut ?? null,
    data.jobNumber ?? null,
  );
}

export async function checkoutForProperty(
  propertyId: number,
  roomNumber: string,
  guestId: string = "1",
): Promise<LockResult> {
  const lock = await resolveLock(propertyId);
  if (lock?.protocol === "onity")
    return onityCheckout(lock, roomNumber, guestId);
  return checkoutViaHotek(propertyId, roomNumber, guestId);
}

export async function getLockStatus(propertyId: number): Promise<LockStatus> {
  const lock = await resolveLock(propertyId);
  if (lock?.protocol === "onity") return onityStatus(lock);
  return getHotekStatus(propertyId);
}

/** Vendor currently selected for a property (defaults to fidelio/Hotek). */
export async function getLockProtocol(
  propertyId: number,
): Promise<LockProtocol> {
  const lock = await resolveLock(propertyId);
  return lock?.protocol ?? "fidelio";
}

// ─── Mobile key + online unlock (config-driven, vendor-agnostic) ─────────────
// These power the resident portal: a resident can request a mobile key for
// their own room and, where the lock is online, open the door from the phone.
// Both are gated behind per-property config so they stay dark until a vendor
// endpoint is wired — the actual BLE "tap to open" step is performed on the
// device by the vendor SDK using the credential/token issued here.

/** What the resident portal may offer for a property's current lock vendor. */
export async function getLockCapabilities(
  propertyId: number,
): Promise<LockCapabilities> {
  const lock = await resolveLock(propertyId);
  const protocol = lock?.protocol ?? "fidelio";
  const cfg = lock?.config ?? {};
  // Online/remote paths exist only for the HTTP transport today; a config flag
  // plus a configured URL must both be present. Hotek (fidelio) and the Onity
  // FIAS-connect transport have no resident-facing remote path yet.
  const http = protocol === "onity" && (cfg.mode || "fias-connect") === "http";
  return {
    protocol,
    onlineUnlock: Boolean(http && cfg.onlineUnlockEnabled && cfg.unlockUrl),
    mobileKey: Boolean(http && cfg.mobileKeyEnabled && cfg.mobileKeyUrl),
  };
}

export async function issueMobileKeyForProperty(
  propertyId: number,
  data: LockCardData,
): Promise<MobileKeyResult> {
  const lock = await resolveLock(propertyId);
  const cfg = lock?.config ?? {};
  const http =
    lock?.protocol === "onity" && (cfg.mode || "fias-connect") === "http";
  if (!http || !cfg.mobileKeyEnabled || !cfg.mobileKeyUrl) {
    return {
      success: false,
      error: "Mobile key issuance is not configured for this property.",
      errorCode: "MOBILE_KEY_UNSUPPORTED",
    };
  }
  try {
    const r = await fetch(cfg.mobileKeyUrl, {
      method: "POST",
      headers: onityHttpHeaders(cfg),
      body: JSON.stringify({
        action: "mobile-key",
        roomNumber: data.roomNumber,
        guestName: data.guestName || "GUEST",
        checkOut: data.checkOut || null,
        jobNumber: data.jobNumber || null,
        workstation: data.workstationId || lock?.workstation,
      }),
    });
    const text = await r.text();
    let json: any = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text };
    }
    if (!r.ok) {
      return {
        success: false,
        error: json?.error || json?.message || `Onity API HTTP ${r.status}`,
        errorCode: `ONITY_HTTP_${r.status}`,
      };
    }
    return {
      success: json?.success !== false,
      credentialRef:
        json?.credentialRef || json?.keyId || json?.cardNumber || undefined,
      passUrl: json?.passUrl || json?.installUrl || json?.deepLink || undefined,
      token: json?.token || json?.activationToken || undefined,
      validTo: json?.validTo || json?.expiresAt || data.checkOut || null,
      error: json?.success === false ? json?.error || json?.message : undefined,
    };
  } catch (err: any) {
    return {
      success: false,
      error: `Onity mobile-key request failed: ${err?.message || String(err)}`,
      errorCode: "ONITY_HTTP_FAILED",
    };
  }
}

export async function remoteUnlockForProperty(
  propertyId: number,
  roomNumber: string,
  guestId: string = "1",
): Promise<LockResult> {
  const lock = await resolveLock(propertyId);
  const cfg = lock?.config ?? {};
  const http =
    lock?.protocol === "onity" && (cfg.mode || "fias-connect") === "http";
  if (!http || !cfg.onlineUnlockEnabled || !cfg.unlockUrl) {
    return {
      success: false,
      error: "Online unlock is not configured for this property.",
      errorCode: "ONLINE_UNLOCK_UNSUPPORTED",
    };
  }
  return onityHttp(
    cfg.unlockUrl,
    { action: "unlock", roomNumber, guestId },
    cfg,
  );
}
