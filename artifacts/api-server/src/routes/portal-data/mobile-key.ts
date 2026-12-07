// Resident mobile key: request a digital key for your own room and, where the
// lock is online, open the door from the phone. Both paths are vendor-agnostic
// and gated by per-property lock config (see lib/lock-provider.ts); they stay
// dark until an Onity (or other) HTTP endpoint is wired, so this is "ready"
// ahead of the hardware. The actual BLE "tap to open" happens on the device
// with the vendor SDK using the credential/token issued here.
import { Router } from "express";
import { withTenant } from "@workspace/db";
import {
  assignmentsTable,
  roomsTable,
  roomKeysTable,
  keyAuditLogTable,
} from "@workspace/db";
import { eq, and, desc } from "drizzle-orm";
import { portalSession } from "../portal-auth/shared.js";
import {
  getLockCapabilities,
  issueMobileKeyForProperty,
  remoteUnlockForProperty,
} from "../../lib/lock-provider.js";
import { broadcastToProperty } from "../../lib/websocket.js";
import { logActivity } from "../../lib/activity-logger.js";

const router: Router = Router();

interface MobileKeyNote {
  channel?: "online" | "ble";
  passUrl?: string;
  token?: string;
}

function parseNote(notes: string | null | undefined): MobileKeyNote {
  if (!notes) return {};
  try {
    const v = JSON.parse(notes);
    return v && typeof v === "object" ? (v as MobileKeyNote) : {};
  } catch {
    return {};
  }
}

const iso = (v: Date | string | null | undefined) =>
  v instanceof Date ? v.toISOString() : (v ?? null);

// Resolve the caller's active assignment + room number (their own stay only).
async function resolveMyRoom(sess: {
  propertyId: number;
  profileDbId: number;
}): Promise<{
  assignmentId: number;
  roomId: number;
  roomNumber: string;
} | null> {
  return withTenant(sess.propertyId, async (db) => {
    const [a] = await db
      .select()
      .from(assignmentsTable)
      .where(
        and(
          eq(assignmentsTable.profileId, sess.profileDbId),
          eq(assignmentsTable.status, "ACTIVE"),
        ),
      )
      .limit(1);
    if (!a?.roomId) return null;
    const [room] = await db
      .select({ id: roomsTable.id, roomNumber: roomsTable.roomNumber })
      .from(roomsTable)
      .where(eq(roomsTable.id, a.roomId))
      .limit(1);
    if (!room) return null;
    return {
      assignmentId: a.id,
      roomId: room.id,
      roomNumber: String(room.roomNumber),
    };
  });
}

function keyCard(row: any) {
  const note = parseNote(row?.notes);
  return {
    id: row.id,
    roomId: row.roomId,
    cardNumber: row.cardNumber ?? null,
    channel: note.channel ?? "ble",
    passUrl: note.passUrl ?? null,
    status: row.status,
    issuedAt: iso(row.issuedAt),
    expiresAt: iso(row.expiresAt),
  };
}

// Current capability + the resident's latest mobile key (if any).
router.get("/my-mobile-key", async (req, res): Promise<void> => {
  const sess = portalSession(req)!;
  const capabilities = await getLockCapabilities(sess.propertyId);
  const room = await resolveMyRoom(sess);

  const latest = room
    ? await withTenant(sess.propertyId, async (db) => {
        const rows = await db
          .select()
          .from(roomKeysTable)
          .where(
            and(
              eq(roomKeysTable.propertyId, sess.propertyId),
              eq(roomKeysTable.profileId, sess.profileDbId),
              eq(roomKeysTable.roomId, room.roomId),
              eq(roomKeysTable.cardType, "mobile"),
            ),
          )
          .orderBy(desc(roomKeysTable.issuedAt))
          .limit(1);
        return rows[0] ?? null;
      })
    : null;

  res.json({
    success: true,
    capabilities,
    room: room ? { roomId: room.roomId, roomNumber: room.roomNumber } : null,
    key: latest && latest.status === "active" ? keyCard(latest) : null,
  });
});

// Request (issue) a mobile key for the caller's own room.
router.post("/my-mobile-key/request", async (req, res): Promise<void> => {
  const sess = portalSession(req)!;
  const room = await resolveMyRoom(sess);
  if (!room) {
    res.status(400).json({
      success: false,
      message: "You must be assigned to a room to request a mobile key.",
    });
    return;
  }

  const result = await issueMobileKeyForProperty(sess.propertyId, {
    roomNumber: room.roomNumber,
    guestName: sess.fullName,
    jobNumber: sess.profileId ?? null,
  });

  if (!result.success) {
    res.status(result.errorCode === "MOBILE_KEY_UNSUPPORTED" ? 409 : 502).json({
      success: false,
      message: result.error || "Mobile key issuance failed.",
      code: result.errorCode,
    });
    return;
  }

  const note: MobileKeyNote = {
    channel: "ble",
    passUrl: result.passUrl,
    token: result.token,
  };

  const saved = await withTenant(sess.propertyId, async (db) => {
    // Supersede any earlier active mobile key for this resident+room.
    await db
      .update(roomKeysTable)
      .set({ status: "revoked", revokedAt: new Date() })
      .where(
        and(
          eq(roomKeysTable.propertyId, sess.propertyId),
          eq(roomKeysTable.profileId, sess.profileDbId),
          eq(roomKeysTable.roomId, room.roomId),
          eq(roomKeysTable.cardType, "mobile"),
          eq(roomKeysTable.status, "active"),
        ),
      );

    const [key] = await db
      .insert(roomKeysTable)
      .values({
        propertyId: sess.propertyId,
        assignmentId: room.assignmentId,
        roomId: room.roomId,
        profileId: sess.profileDbId,
        cardNumber: result.credentialRef ?? null,
        cardType: "mobile",
        notes: JSON.stringify(note),
        expiresAt: result.validTo ? new Date(result.validTo) : null,
        status: "active",
      } as any)
      .returning();

    await db.insert(keyAuditLogTable).values({
      propertyId: sess.propertyId,
      keyId: key.id,
      action: "mobile_issue",
      cardNumber: result.credentialRef ?? null,
      roomNumber: room.roomNumber,
      details: { method: "portal", channel: "ble" },
    } as any);

    return key;
  });

  // Nudge admin dashboards to refresh (there is no resident-facing ws module
  // for locks; the resident's own client invalidates after the mutation).
  broadcastToProperty(sess.propertyId, { module: "dashboard", action: "sync" });

  await logActivity({
    req,
    propertyId: sess.propertyId,
    username: sess.fullName,
    userRole: "profile",
    action: `طلب مفتاح موبايل للغرفة ${room.roomNumber}`,
    actionType: "CREATE",
    module: "profile_portal",
    entityType: "smart_locks",
    entityId: saved.id,
    details: `إصدار مفتاح رقمي عبر البوابة`,
  });

  res.status(201).json({ success: true, key: keyCard(saved) });
});

// Online "open door now" for the caller's own room (where the lock is online).
router.post("/my-mobile-key/unlock", async (req, res): Promise<void> => {
  const sess = portalSession(req)!;
  const caps = await getLockCapabilities(sess.propertyId);
  if (!caps.onlineUnlock) {
    res.status(409).json({
      success: false,
      message: "Online unlock is not available for this property.",
      code: "ONLINE_UNLOCK_UNSUPPORTED",
    });
    return;
  }

  const room = await resolveMyRoom(sess);
  if (!room) {
    res.status(400).json({
      success: false,
      message: "You must be assigned to a room to open the door.",
    });
    return;
  }

  const result = await remoteUnlockForProperty(
    sess.propertyId,
    room.roomNumber,
  );
  if (!result.success) {
    res.status(502).json({
      success: false,
      message: result.error || "Unlock failed.",
      code: result.errorCode,
    });
    return;
  }

  await withTenant(sess.propertyId, async (db) => {
    await db.insert(keyAuditLogTable).values({
      propertyId: sess.propertyId,
      action: "mobile_unlock",
      roomNumber: room.roomNumber,
      details: { method: "portal", profileId: sess.profileDbId },
    } as any);
  });

  await logActivity({
    req,
    propertyId: sess.propertyId,
    username: sess.fullName,
    userRole: "profile",
    action: `فتح باب الغرفة ${room.roomNumber} من الموبايل`,
    actionType: "UPDATE",
    module: "profile_portal",
    entityType: "smart_locks",
    details: `فتح أونلاين عبر البوابة`,
  });

  res.json({ success: true, message: "Door unlocked." });
});

export default router;
