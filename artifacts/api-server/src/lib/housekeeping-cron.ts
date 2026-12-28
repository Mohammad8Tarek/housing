import cron from "node-cron";
import { logger } from "./logger.js";
import { db, propertiesTable, roomsTable, withTenant } from "@workspace/db";
import { and, eq, gt, inArray, or } from "drizzle-orm";
import { cairoToday } from "../validation/field-rules.js";
import { closeCleanedTasks } from "./cleaning-plan.js";
import { broadcastToProperty } from "./websocket.js";
import { runExclusive } from "./cron-lock.js";
import { REPORT_TIME_ZONE } from "./maintenance-daily-report.js";

export function initHousekeepingCron() {
  logger.info(
    "Initializing daily housekeeping cron job (runs at 00:00 Cairo time)",
  );

  // Midnight in Cairo, whatever time zone the server runs in (it used to be
  // the server's midnight, i.e. 02:00 / 03:00 in Cairo on a UTC host). Only
  // one instance runs it when several are up.
  cron.schedule(
    "0 0 * * *",
    () => runExclusive("housekeeping-daily-reset", resetRoomsForHousekeeping),
    { timezone: REPORT_TIME_ZONE },
  );
}

/**
 * The nightly rule for one property: a room somebody lives in needs cleaning
 * every day. A vacant room that is clean stays clean until it is used, so the
 * work done on it is not lost overnight and it stays ready to house someone.
 */
export async function markRoomsForCleaning(tenantDb: typeof db): Promise<void> {
  await tenantDb
    .update(roomsTable)
    .set({ status: "dirty" })
    .where(
      or(
        eq(roomsTable.status, "vacant_dirty"),
        // Recorded as vacant although it has a resident.
        and(
          inArray(roomsTable.status, ["available", "clean"]),
          gt(roomsTable.currentOccupancy, 0),
        ),
      ),
    );

  await tenantDb
    .update(roomsTable)
    .set({ status: "occupied_dirty" })
    .where(
      inArray(roomsTable.status, [
        "occupied",
        "occupied_clean",
        "occupied_dirty",
      ]),
    );
}

async function resetRoomsForHousekeeping(): Promise<void> {
  logger.info("Starting daily housekeeping room status reset...");
  try {
    const allProperties = await db
      .select({ id: propertiesTable.id })
      .from(propertiesTable);

    // The day that just ended (the job starts at midnight).
    const endedDay = cairoToday(new Date(Date.now() - 60 * 60_000));

    for (const prop of allProperties) {
      try {
        // Last chance to see which planned rooms were cleaned.
        await withTenant(prop.id, (tenantDb) =>
          closeCleanedTasks(tenantDb, endedDay),
        ).catch((err) =>
          logger.warn({ err, propertyId: prop.id }, "Cleaning plan not closed"),
        );
        await withTenant(prop.id, async (tenantDb) => {
          await markRoomsForCleaning(tenantDb);

          logger.info(
            { propertyId: prop.id },
            "Reset rooms to dirty for housekeeping",
          );
          broadcastToProperty(prop.id, { module: "rooms", action: "sync" });
          broadcastToProperty(prop.id, {
            module: "housekeeping",
            action: "sync",
          });
          broadcastToProperty(prop.id, {
            module: "dashboard",
            action: "sync",
          });
        });
      } catch (err) {
        logger.error(
          { err, propertyId: prop.id },
          "Failed to run housekeeping cron for property",
        );
      }
    }
    logger.info("Daily housekeeping room status reset complete.");
  } catch (err) {
    logger.error({ err }, "Global failure in daily housekeeping cron");
  }
}
