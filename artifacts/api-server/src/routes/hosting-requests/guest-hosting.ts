// Puts an approved hosting request on the visit hotel's Guest Hosting list.
// Runs after the last signature, and again from the button on the request page
// when the first try could not finish.
import { pool } from "@workspace/db";
import { logger } from "../../lib/logger.js";
import { safeSchemaName } from "../../lib/pg-ident.js";
import { broadcastToProperty } from "../../lib/websocket.js";
import { pickLinkedRequest } from "../../lib/hosting-host-fallback.js";

export type GuestHostingResult =
  | { status: "created"; hostingId: number; propertyId: number }
  | { status: "exists" }
  | { status: "not_found" }
  | { status: "not_approved" }
  | { status: "host_missing"; messageAr: string; messageEn: string }
  | { status: "failed"; messageAr: string; messageEn: string };

interface Hotel {
  id: number;
  schema: string;
  name: string;
}

async function loadHotels(client: any, ids: number[]): Promise<Hotel[]> {
  const res = await client.query(
    `SELECT id, schema_name, COALESCE(NULLIF(display_name, ''), name) AS name
       FROM public.properties WHERE id = ANY($1::int[])`,
    [ids],
  );
  return res.rows.map((p: any) => ({
    id: Number(p.id),
    schema: safeSchemaName(p.schema_name || `prop_${p.id}`),
    name: String(p.name ?? `#${p.id}`),
  }));
}

/**
 * The host's profile id in the visit hotel, copying the profile there from the
 * host's home hotel when needed. Null when no hotel of the request has it.
 */
async function hostProfileId(
  client: any,
  clockNumber: string,
  target: Hotel,
  sources: Hotel[],
): Promise<number | null> {
  const found = await client.query(
    `SELECT id FROM "${target.schema}".profiles WHERE profile_id = $1 LIMIT 1`,
    [clockNumber],
  );
  if (found.rows.length > 0) return found.rows[0].id;

  for (const source of sources) {
    if (source.id === target.id) continue;
    const copied = await client.query(
      `INSERT INTO "${target.schema}".profiles
         (profile_id, first_name, last_name, national_id, nationality, address,
          job_title, level, phone, department, status, hire_date, gender,
          id_image, photo_url, email)
       SELECT profile_id, first_name, last_name, national_id, nationality,
              address, job_title, level, phone, department, status, hire_date,
              gender, id_image, photo_url, email
         FROM "${source.schema}".profiles WHERE profile_id = $1 LIMIT 1
       RETURNING id`,
      [clockNumber],
    );
    if (copied.rows.length > 0) return copied.rows[0].id;
  }
  return null;
}

export async function createGuestHosting(
  requestId: number,
  createdBy: string,
): Promise<GuestHostingResult> {
  const client = await pool.connect();
  let done: { hostingId: number; target: number; owner: number };
  try {
    await client.query("BEGIN");
    const lock = await client.query(
      `SELECT status, guest_hosting_id, property_id, hotel_id, visit_hotel_id,
              clock_number, family_members_count, from_date, to_date, remarks,
              assigned_room_id
         FROM public.hosting_requests WHERE id = $1 FOR UPDATE`,
      [requestId],
    );
    const visit = lock.rows[0];
    const stop = async (result: GuestHostingResult) => {
      await client.query("ROLLBACK");
      return result;
    };
    if (!visit) return await stop({ status: "not_found" });
    if (visit.status !== "approved")
      return await stop({ status: "not_approved" });
    if (visit.guest_hosting_id) return await stop({ status: "exists" });

    const owner = Number(visit.property_id);
    const home = Number(visit.hotel_id) || owner;
    const targetId = Number(visit.visit_hotel_id) || owner;
    const hotels = await loadHotels(client, [targetId, home, owner]);
    const byId = (id: number) => hotels.find((h) => h.id === id);
    const target = byId(targetId);
    if (!target) throw new Error(`Hotel ${targetId} not found`);

    const clock = String(visit.clock_number ?? "").trim();
    const profileId = clock
      ? await hostProfileId(
          client,
          clock,
          target,
          [byId(home), byId(owner)].filter((h): h is Hotel => !!h),
        )
      : null;
    if (!profileId) {
      const hotelName = byId(home)?.name ?? target.name;
      return await stop({
        status: "host_missing",
        messageAr: `الطلب معتمد لكن لم يصل لصفحة تسكين الاستضافات: الموظف رقم ${clock || "—"} غير موجود في الملفات الشخصية لفندق ${hotelName}. أضِفه ثم اضغط «إرسال للتسكين» في صفحة الطلب`,
        messageEn: `The request is approved but is not on the Guest Hosting page: employee ${clock || "—"} is not in the profiles of ${hotelName}. Add them, then press "Send to Guest Hosting" on the request page`,
      });
    }

    const hosting = await client.query(
      `INSERT INTO "${target.schema}".hostings
         (profile_id, hosting_type, guests_count, expected_from, expected_to,
          notes, created_by, status, room_id)
       VALUES ($1, 'SEPARATE_ROOM', $2, $3, $4, $5, $6, 'APPROVED', $7)
       RETURNING id`,
      [
        profileId,
        visit.family_members_count,
        visit.from_date,
        visit.to_date,
        visit.remarks || "",
        createdBy,
        visit.assigned_room_id || null,
      ],
    );
    const hostingId = Number(hosting.rows[0].id);
    await client.query(
      `UPDATE public.hosting_requests
          SET guest_hosting_id = $1, guest_hosting_status = 'APPROVED',
              updated_at = NOW()
        WHERE id = $2`,
      [hostingId, requestId],
    );
    await client.query("COMMIT");
    done = { hostingId, target: targetId, owner };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    logger.error({ err, requestId }, "[hosting-requests] hosting not created");
    return {
      status: "failed",
      messageAr:
        "الطلب معتمد لكن حدث خطأ أثناء إرساله لصفحة تسكين الاستضافات. اضغط «إرسال للتسكين» في صفحة الطلب للمحاولة مرة أخرى",
      messageEn:
        'The request is approved, but sending it to the Guest Hosting page failed. Press "Send to Guest Hosting" on the request page to try again',
    };
  } finally {
    client.release();
  }

  for (const id of new Set([done.target, done.owner])) {
    broadcastToProperty(id, { module: "accommodation", action: "updated" });
    broadcastToProperty(id, { module: "notifications", action: "updated" });
  }
  return {
    status: "created",
    hostingId: done.hostingId,
    propertyId: done.target,
  };
}

/**
 * The hotel whose Guest Hosting list holds a request's hosting: the visit
 * hotel, except for old hostings that were written in the requesting hotel.
 */
export async function guestHostingPropertyId(request: {
  id: number;
  property_id: number;
  visit_hotel_id: number | null;
  guest_hosting_id: number | null;
  from_date: string | Date | null;
}): Promise<number | null> {
  if (!request.guest_hosting_id) return null;
  const owner = Number(request.property_id);
  const visit = Number(request.visit_hotel_id) || owner;
  if (visit === owner) return owner;
  try {
    const [hotel] = await loadHotels(pool, [visit]);
    const res = await pool.query(
      `SELECT expected_from FROM "${hotel.schema}".hostings WHERE id = $1`,
      [request.guest_hosting_id],
    );
    if (res.rows.length === 0) return owner;
    const linked = pickLinkedRequest(
      {
        id: Number(request.guest_hosting_id),
        expectedFrom: res.rows[0].expected_from,
      },
      [request as any],
      visit,
    );
    return linked ? visit : owner;
  } catch (err) {
    logger.warn({ err }, "[hosting-requests] hosting hotel lookup failed");
    return visit;
  }
}
