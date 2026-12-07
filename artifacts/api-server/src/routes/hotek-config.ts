import { Router } from "express";
import { z } from "zod/v4";
import { pool } from "@workspace/db";
import { logActivity } from "../lib/activity-logger.js";
import { getTenantId, su } from "../lib/request-utils.js";
import { requireAnyPermission } from "../middlewares/permissions.js";
import { getLockStatus, clearLockProviderCache } from "../lib/lock-provider.js";
import { validate } from "../middlewares/validate.js";
import {
  IdParams,
  CommonListQuery,
  PropertyScopedBody,
} from "../validation/schemas.js";
import { logger } from "../lib/logger.js";

const router: Router = Router();

// Per-vendor connection settings. Kept permissive (passthrough) so the Onity
// transport can evolve without a schema change; no secrets live here (an Onity
// API key is referenced by env-var name via apiKeyEnv, never by value).
const LockConfig = z
  .object({
    mode: z.enum(["fias-connect", "http"]).optional(),
    encoder: z.string().trim().optional(),
    timeoutMs: z.coerce.number().int().positive().max(120000).optional(),
    keyTypeNew: z.string().trim().optional(),
    keyTypeDuplicate: z.string().trim().optional(),
    keyTypeDelete: z.string().trim().optional(),
    issueUrl: z.string().trim().url().optional(),
    checkoutUrl: z.string().trim().url().optional(),
    statusUrl: z.string().trim().url().optional(),
    apiKeyHeader: z.string().trim().optional(),
    apiKeyPrefix: z.string().trim().optional(),
    apiKeyEnv: z.string().trim().optional(),
    mobileKeyEnabled: z.boolean().optional(),
    mobileKeyUrl: z.string().trim().url().optional(),
    onlineUnlockEnabled: z.boolean().optional(),
    unlockUrl: z.string().trim().url().optional(),
  })
  .passthrough();

const HotekServerBody = z.object({
  propertyId: z.coerce.number().int().positive(),
  name: z.string().trim().min(1).default("Hotek Smart Server"),
  host: z.string().trim().min(1).default("127.0.0.1"),
  port: z.coerce.number().int().min(1).max(65535).default(10003),
  // "fidelio" = Hotek (default, unchanged), "onity" = Onity.
  protocol: z.enum(["fidelio", "onity"]).default("fidelio"),
  workstation: z.string().trim().min(1).default("WS1"),
  serverCode: z.string().trim().optional().nullable(),
  config: LockConfig.default({}),
  isActive: z.boolean().default(true),
  isDefault: z.boolean().default(false),
});

const HotekServerPatchBody = HotekServerBody.partial().extend({
  propertyId: z.coerce.number().int().positive(),
});

function safeParseConfig(raw: string): Record<string, unknown> {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

function toIso(value: unknown): string | null {
  return value instanceof Date
    ? value.toISOString()
    : value
      ? String(value)
      : null;
}

function toServer(row: Record<string, any>) {
  return {
    id: Number(row.id),
    propertyId: Number(row.property_id),
    name: row.name,
    host: row.host,
    port: Number(row.port),
    protocol: row.protocol,
    workstation: row.workstation,
    serverCode: row.server_code,
    config:
      row.config && typeof row.config === "object"
        ? row.config
        : typeof row.config === "string"
          ? safeParseConfig(row.config)
          : {},
    isActive: Boolean(row.is_active),
    isDefault: Boolean(row.is_default),
    lastSeenAt: toIso(row.last_seen_at),
    lastSuccessAt: toIso(row.last_success_at),
    lastError: row.last_error,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

async function loadServers(propertyId: number) {
  const serversRes = await pool.query(
    `SELECT * FROM public.property_hotek_servers WHERE property_id = $1 ORDER BY is_default DESC, id ASC`,
    [propertyId],
  );
  return serversRes.rows.map((row) => toServer(row));
}

router.get(
  "/config",
  requireAnyPermission(["smart_locks", "view"], ["settings", "view"]),
  async (req, res): Promise<void> => {
    try {
      const propertyId = getTenantId(req);
      if (!propertyId) {
        res.status(400).json({ error: "propertyId required" });
        return;
      }

      const servers = await loadServers(propertyId);
      res.json({ success: true, propertyId, servers });
    } catch (err: any) {
      logger.error({ err }, "[hotek/config] Error");
      res.status(500).json({ error: "Failed to load Hotek configuration" });
    }
  },
);

router.post(
  "/servers",
  requireAnyPermission(
    ["smart_locks", "create"],
    ["smart_locks", "edit"],
    ["settings", "edit"],
  ),
  async (req, res): Promise<void> => {
    const parsed = HotekServerBody.safeParse(req.body);
    if (!parsed.success) {
      res
        .status(400)
        .json({ error: "Invalid body", details: parsed.error.issues });
      return;
    }

    const data = parsed.data;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      if (data.isDefault) {
        await client.query(
          `UPDATE public.property_hotek_servers SET is_default = false, updated_at = NOW() WHERE property_id = $1`,
          [data.propertyId],
        );
      }

      const result = await client.query(
        `INSERT INTO public.property_hotek_servers
        (property_id, name, host, port, protocol, workstation, server_code, config, is_active, is_default, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
       RETURNING *`,
        [
          data.propertyId,
          data.name,
          data.host,
          data.port,
          data.protocol,
          data.workstation,
          data.serverCode || null,
          JSON.stringify(data.config ?? {}),
          data.isActive,
          data.isDefault,
        ],
      );
      await client.query("COMMIT");
      clearLockProviderCache(data.propertyId);

      const s = su(req);
      await logActivity({
        req,
        propertyId: data.propertyId,
        username: s.username,
        userId: s.userId,
        userRole: s.userRole,
        action: "Create Hotek Smart Server",
        actionType: "CREATE",
        module: "hotek",
        entityType: "property_hotek_server",
        entityId: result.rows[0].id,
      });

      res.status(201).json({ success: true, server: toServer(result.rows[0]) });
    } catch (err: any) {
      await client.query("ROLLBACK");
      logger.error({ err }, "[hotek/servers/post] Error");
      res.status(500).json({ error: "Failed to create Hotek server" });
    } finally {
      client.release();
    }
  },
);

router.patch(
  "/servers/:id",
  requireAnyPermission(["smart_locks", "edit"], ["settings", "edit"]),
  validate({ params: IdParams }),
  async (req, res): Promise<void> => {
    const parsed = HotekServerPatchBody.safeParse(req.body);
    if (!parsed.success) {
      res
        .status(400)
        .json({ error: "Invalid body", details: parsed.error.issues });
      return;
    }

    const id = Number(req.params.id);
    const data = parsed.data;
    const fields: Record<string, unknown> = {};
    if (data.name !== undefined) fields.name = data.name;
    if (data.host !== undefined) fields.host = data.host;
    if (data.port !== undefined) fields.port = data.port;
    if (data.protocol !== undefined) fields.protocol = data.protocol;
    if (data.workstation !== undefined) fields.workstation = data.workstation;
    if (data.serverCode !== undefined)
      fields.server_code = data.serverCode || null;
    if (data.config !== undefined)
      fields.config = JSON.stringify(data.config ?? {});
    if (data.isActive !== undefined) fields.is_active = data.isActive;
    if (data.isDefault !== undefined) fields.is_default = data.isDefault;

    if (Object.keys(fields).length === 0) {
      res.status(400).json({ error: "No valid fields to update" });
      return;
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      if (data.isDefault) {
        await client.query(
          `UPDATE public.property_hotek_servers SET is_default = false, updated_at = NOW() WHERE property_id = $1`,
          [data.propertyId],
        );
      }

      const values = Object.values(fields);
      const setSql = Object.keys(fields)
        .map((key, idx) => `${key} = $${idx + 3}`)
        .join(", ");
      const result = await client.query(
        `UPDATE public.property_hotek_servers
       SET ${setSql}, updated_at = NOW()
       WHERE id = $1 AND property_id = $2
       RETURNING *`,
        [id, data.propertyId, ...values],
      );
      await client.query("COMMIT");

      if (!result.rows[0]) {
        res.status(404).json({ error: "Hotek server not found" });
        return;
      }
      clearLockProviderCache(data.propertyId);

      // Restart the FIAS listen bridge if port/active/protocol changed. The
      // bridge is only for Hotek (Fidelio) — Onity dials out or uses HTTP, so
      // no listener is started for it (and any prior one is stopped).
      if (
        data.port !== undefined ||
        data.isActive !== undefined ||
        data.protocol !== undefined
      ) {
        const { stopPmsServerForProperty, startPmsServerForProperty } =
          await import("../lib/pms-server.js");
        stopPmsServerForProperty(data.propertyId);
        const serverRow = result.rows[0];
        if (serverRow.is_active && serverRow.protocol === "fidelio") {
          startPmsServerForProperty(data.propertyId, serverRow.port);
        }
      }

      res.json({ success: true, server: toServer(result.rows[0]) });
    } catch (err: any) {
      await client.query("ROLLBACK");
      logger.error({ err }, "[hotek/servers/patch] Error");
      res.status(500).json({ error: "Failed to update Hotek server" });
    } finally {
      client.release();
    }
  },
);

router.post(
  "/servers/:id/test",
  requireAnyPermission(["smart_locks", "view"], ["settings", "view"]),
  validate({ params: IdParams }),
  async (req, res): Promise<void> => {
    try {
      const propertyId = getTenantId(req);
      const id = Number(req.params.id);
      if (!propertyId) {
        res.status(400).json({ error: "propertyId required" });
        return;
      }

      const result = await pool.query(
        `SELECT * FROM public.property_hotek_servers WHERE id = $1 AND property_id = $2`,
        [id, propertyId],
      );
      const row = result.rows[0];
      if (!row) {
        res.status(404).json({ error: "Hotek server not found" });
        return;
      }

      const status = await getLockStatus(propertyId);
      const vendor = row.protocol === "onity" ? "Onity" : "Hotek";
      const test = {
        ok: status.connected,
        message: status.connected
          ? `${vendor} connected (${status.remoteAddress ?? "remote endpoint"})`
          : row.protocol === "onity"
            ? "Onity endpoint not reachable — check host/port or API settings"
            : "PMS Bridge is online and waiting for Hotek PMSServer",
      };
      await pool.query(
        `UPDATE public.property_hotek_servers
       SET last_seen_at = NOW(),
           last_success_at = CASE WHEN $3 THEN NOW() ELSE last_success_at END,
           last_error = CASE WHEN $3 THEN NULL ELSE $4 END,
           updated_at = NOW()
       WHERE id = $1 AND property_id = $2`,
        [id, propertyId, test.ok, test.ok ? null : test.message],
      );

      res.json({
        success: test.ok,
        connected: status.connected,
        remoteAddress: status.remoteAddress ?? null,
        message: test.message,
      });
    } catch (err: any) {
      logger.error({ err }, "[hotek/servers/test] Error");
      res.status(500).json({ error: "Failed to test Hotek server" });
    }
  },
);

router.delete(
  "/servers/:id",
  requireAnyPermission(
    ["smart_locks", "delete"],
    ["smart_locks", "edit"],
    ["settings", "edit"],
  ),
  validate({ params: IdParams, query: CommonListQuery }),
  validate({ body: PropertyScopedBody }),
  async (req, res): Promise<void> => {
    const id = Number(req.params.id);
    const propertyId = Number(req.body?.propertyId ?? req.query.propertyId);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId required" });
      return;
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `DELETE FROM public.property_hotek_encoders WHERE server_id = $1 AND property_id = $2`,
        [id, propertyId],
      );
      const result = await client.query(
        `DELETE FROM public.property_hotek_servers WHERE id = $1 AND property_id = $2 RETURNING id`,
        [id, propertyId],
      );
      await client.query("COMMIT");
      if (!result.rows[0]) {
        res.status(404).json({ error: "Server not found" });
        return;
      }
      res.json({ success: true, deleted: id });
    } catch (err: any) {
      await client.query("ROLLBACK");
      logger.error({ err }, "[hotek/servers/delete] Error");
      res.status(500).json({ error: "Failed to delete server" });
    } finally {
      client.release();
    }
  },
);

export default router;
