// The daily cleaning plan: which housekeeping worker cleans which room today,
// and what is done.
//
// The room's own status stays the only record of whether it is clean. A worker
// finishing a room from the portal marks the room clean; a room marked clean by
// any other screen closes its task (closeCleanedTasks), so the plan and the
// housekeeping screen cannot disagree.
//
// The plan is for one day (Cairo). The nightly reset (housekeeping-cron.ts)
// marks the lived-in rooms dirty again (a clean vacant room stays clean), and
// the next day starts with nobody assigned.
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import {
  buildingsTable,
  cleaningTasksTable,
  floorsTable,
  profilePortalAccountsTable,
  profilesTable,
  roomsTable,
  workersTable,
} from "@workspace/db";
import {
  isMaintenanceRoomStatus,
  roomNeedsCleaning,
} from "@workspace/report-rows";
import { isProfileActiveForPortal } from "../routes/portal-auth/shared.js";
import {
  roomStatusAfterCleaning,
  roomStatusAfterDeparture,
} from "./room-status.js";
import type { TenantDb } from "./stay-checkout.js";

/** Where a room stands in today's plan. */
export type PlanState =
  /** Needs cleaning and nobody has it. */
  | "UNASSIGNED"
  | "ASSIGNED"
  /** Assigned, but closed or not to be cleaned now (maintenance, vacation). */
  | "BLOCKED"
  | "DONE";

export function planState(
  roomStatus: string | null | undefined,
  taskStatus: string | null | undefined,
): PlanState | null {
  const open = taskStatus === "PENDING";
  if (roomNeedsCleaning(roomStatus)) return open ? "ASSIGNED" : "UNASSIGNED";
  if (open) return "BLOCKED";
  return taskStatus === "DONE" ? "DONE" : null;
}

/** Clean, not only "no longer waiting" (closed, or everyone on vacation). */
function isCleaned(status: string | null | undefined): boolean {
  return (
    !roomNeedsCleaning(status) &&
    !isMaintenanceRoomStatus(status) &&
    String(status ?? "").toLowerCase() !== "occupied_vacation"
  );
}

export interface RoomPlace {
  buildingName: string | null;
  floorNumber: string | null;
  roomNumber: string;
}

/** Walking order: building, floor, room, with 9 before 10. */
export function byPlace(a: RoomPlace, b: RoomPlace): number {
  const cmp = (x: string | null, y: string | null) =>
    String(x ?? "").localeCompare(String(y ?? ""), "en", { numeric: true });
  return (
    cmp(a.buildingName, b.buildingName) ||
    cmp(a.floorNumber, b.floorNumber) ||
    cmp(a.roomNumber, b.roomNumber)
  );
}

/**
 * Shares `rooms` out so that everyone ends the day with as near the same
 * number as possible, counting what they already have (`load`). Each worker
 * gets a run of neighbouring rooms: pass the rooms in walking order.
 */
export function distributeRooms<R>(
  rooms: readonly R[],
  workers: readonly { id: number; load: number }[],
): Map<number, R[]> {
  const counts = workers.map(() => 0);
  if (workers.length > 0) {
    for (let n = 0; n < rooms.length; n++) {
      let least = 0;
      for (let i = 1; i < workers.length; i++) {
        if (workers[i].load + counts[i] < workers[least].load + counts[least])
          least = i;
      }
      counts[least]++;
    }
  }
  const out = new Map<number, R[]>();
  let from = 0;
  workers.forEach((w, i) => {
    out.set(w.id, rooms.slice(from, from + counts[i]));
    from += counts[i];
  });
  return out;
}

/** Whether rooms may be given to this worker. */
export function canClean(w: { specialty: string; status: string }): boolean {
  return (
    w.specialty === "housekeeping" &&
    w.status !== "inactive" &&
    w.status !== "on_leave"
  );
}

/** Closes the day's open tasks whose room has been cleaned meanwhile. */
export async function closeCleanedTasks(
  tenantDb: TenantDb,
  planDate: string,
  by: string | null = null,
): Promise<void> {
  const open = await tenantDb
    .select({ id: cleaningTasksTable.id, roomStatus: roomsTable.status })
    .from(cleaningTasksTable)
    .innerJoin(roomsTable, eq(roomsTable.id, cleaningTasksTable.roomId))
    .where(
      and(
        eq(cleaningTasksTable.planDate, planDate),
        eq(cleaningTasksTable.status, "PENDING"),
      ),
    );
  const cleaned = open.filter((t) => isCleaned(t.roomStatus)).map((t) => t.id);
  if (cleaned.length === 0) return;
  await tenantDb
    .update(cleaningTasksTable)
    .set({ status: "DONE", doneAt: new Date(), doneBy: by })
    .where(
      and(
        inArray(cleaningTasksTable.id, cleaned),
        eq(cleaningTasksTable.status, "PENDING"),
      ),
    );
}

export interface PlanRow extends RoomPlace {
  roomId: number;
  occupied: boolean;
  roomStatus: string;
  state: PlanState;
  taskId: number | null;
  workerId: number | null;
  workerName: string | null;
  notes: string;
  doneAt: Date | null;
  doneBy: string | null;
}

const STATE_ORDER: PlanState[] = ["UNASSIGNED", "ASSIGNED", "BLOCKED", "DONE"];

/**
 * Every room that needs cleaning or had a task that day: what is left first,
 * empty rooms before lived-in ones (they can house someone once clean).
 */
export async function loadPlanRows(
  tenantDb: TenantDb,
  planDate: string,
): Promise<PlanRow[]> {
  await closeCleanedTasks(tenantDb, planDate);
  const tasks = await tenantDb
    .select()
    .from(cleaningTasksTable)
    .where(eq(cleaningTasksTable.planDate, planDate))
    .orderBy(asc(cleaningTasksTable.id));
  // The open task of a room, or else the last one done.
  const taskOf = new Map<number, (typeof tasks)[number]>();
  for (const t of tasks) {
    if (taskOf.get(t.roomId)?.status !== "PENDING") taskOf.set(t.roomId, t);
  }

  const rooms = await tenantDb
    .select({
      roomId: roomsTable.id,
      roomNumber: roomsTable.roomNumber,
      status: roomsTable.status,
      currentOccupancy: roomsTable.currentOccupancy,
      buildingName: buildingsTable.name,
      floorNumber: floorsTable.floorNumber,
    })
    .from(roomsTable)
    .leftJoin(buildingsTable, eq(buildingsTable.id, roomsTable.buildingId))
    .leftJoin(floorsTable, eq(floorsTable.id, roomsTable.floorId))
    .where(sql`${roomsTable.isActive} IS NOT FALSE`);

  const rows: PlanRow[] = [];
  for (const r of rooms) {
    const last = taskOf.get(r.roomId);
    const state = planState(r.status, last?.status);
    if (!state) continue;
    // A room that got dirty again after it was done is nobody's.
    const task = state === "UNASSIGNED" ? undefined : last;
    rows.push({
      roomId: r.roomId,
      roomNumber: r.roomNumber,
      buildingName: r.buildingName,
      floorNumber: r.floorNumber == null ? null : String(r.floorNumber),
      occupied:
        roomStatusAfterCleaning(r.status, r.currentOccupancy) === "occupied",
      roomStatus: r.status,
      state,
      taskId: task?.id ?? null,
      workerId: task?.workerId ?? null,
      workerName: task?.workerName ?? null,
      notes: task?.notes ?? "",
      doneAt: task?.doneAt ?? null,
      doneBy: task?.doneBy ?? null,
    });
  }
  return rows.sort(
    (a, b) =>
      STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state) ||
      Number(a.occupied) - Number(b.occupied) ||
      byPlace(a, b),
  );
}

/** Whether the worker can open their list on their phone. */
export type PhoneList = "READY" | "NO_PROFILE" | "NO_ACCOUNT";

export interface PlanWorker {
  id: number;
  name: string;
  /** Can be given rooms (not on leave). */
  available: boolean;
  phoneList: PhoneList;
  open: number;
  done: number;
}

/** The housekeeping workers with their count for the day. */
export async function loadPlanWorkers(
  tenantDb: TenantDb,
  planDate: string,
): Promise<PlanWorker[]> {
  const workers = await tenantDb
    .select({
      id: workersTable.id,
      name: workersTable.name,
      specialty: workersTable.specialty,
      status: workersTable.status,
      profileId: profilesTable.id,
      profileStatus: profilesTable.status,
      accountActive: profilePortalAccountsTable.isActive,
    })
    .from(workersTable)
    .leftJoin(profilesTable, eq(profilesTable.id, workersTable.profileId))
    .leftJoin(
      profilePortalAccountsTable,
      eq(profilePortalAccountsTable.profileId, profilesTable.profileId),
    )
    .where(
      and(
        eq(workersTable.specialty, "housekeeping"),
        ne(workersTable.status, "inactive"),
      ),
    )
    .orderBy(asc(workersTable.name), asc(workersTable.id));
  const tasks = await tenantDb
    .select({
      workerId: cleaningTasksTable.workerId,
      status: cleaningTasksTable.status,
    })
    .from(cleaningTasksTable)
    .where(eq(cleaningTasksTable.planDate, planDate));

  const out = new Map<number, PlanWorker>();
  for (const w of workers) {
    if (out.has(w.id)) continue;
    const signsInHere =
      isProfileActiveForPortal(w.profileStatus) &&
      String(w.profileStatus ?? "").toUpperCase() !== "TRANSFERRED";
    out.set(w.id, {
      id: w.id,
      name: w.name,
      available: canClean(w),
      phoneList: !w.profileId
        ? "NO_PROFILE"
        : w.accountActive && signsInHere
          ? "READY"
          : "NO_ACCOUNT",
      open: 0,
      done: 0,
    });
  }
  for (const t of tasks) {
    const w = out.get(t.workerId);
    if (!w) continue;
    if (t.status === "DONE") w.done++;
    else w.open++;
  }
  return [...out.values()];
}

/** The worker records of a resident-portal user who does housekeeping. */
export async function cleanerWorkerIds(
  tenantDb: TenantDb,
  profileDbId: number,
): Promise<number[]> {
  const rows = await tenantDb
    .select({ id: workersTable.id })
    .from(workersTable)
    .where(
      and(
        eq(workersTable.profileId, profileDbId),
        eq(workersTable.specialty, "housekeeping"),
        ne(workersTable.status, "inactive"),
      ),
    );
  return rows.map((r) => r.id);
}

type TaskAndRoom = {
  task: typeof cleaningTasksTable.$inferSelect;
  room: {
    id: number;
    roomNumber: string;
    status: string;
    currentOccupancy: number;
  };
};

/** A task of the day with its room, both locked until the change is saved. */
async function lockTask(
  tenantDb: TenantDb,
  taskId: number,
  planDate: string,
): Promise<TaskAndRoom | undefined> {
  const [row] = await tenantDb
    .select({
      task: cleaningTasksTable,
      room: {
        id: roomsTable.id,
        roomNumber: roomsTable.roomNumber,
        status: roomsTable.status,
        currentOccupancy: roomsTable.currentOccupancy,
      },
    })
    .from(cleaningTasksTable)
    .innerJoin(roomsTable, eq(roomsTable.id, cleaningTasksTable.roomId))
    .where(
      and(
        eq(cleaningTasksTable.id, taskId),
        eq(cleaningTasksTable.planDate, planDate),
      ),
    )
    .limit(1)
    .for("update");
  return row;
}

export type TaskChange =
  | { ok: true; roomNumber: string; roomId: number; changed: boolean }
  | { ok: false; status: 404 | 409; code: string; ar: string; en: string };

const NOT_IN_PLAN: TaskChange = {
  ok: false,
  status: 404,
  code: "NOT_IN_PLAN",
  ar: "الغرفة دي مش في خطة النهاردة.",
  en: "This room is not in today's plan.",
};

/** The worker finished a room: the room becomes clean and the task closes. */
export async function finishTask(
  tenantDb: TenantDb,
  input: {
    taskId: number;
    planDate: string;
    /** Whose tasks may be finished. */
    workerIds: number[];
    by: string;
  },
): Promise<TaskChange> {
  const found = await lockTask(tenantDb, input.taskId, input.planDate);
  if (!found || !input.workerIds.includes(found.task.workerId))
    return NOT_IN_PLAN;
  const { task, room } = found;
  const done = {
    ok: true,
    roomNumber: room.roomNumber,
    roomId: room.id,
  } as const;
  // A second tap, or a retry on a weak connection.
  if (task.status === "DONE") return { ...done, changed: false };
  if (roomNeedsCleaning(room.status)) {
    await tenantDb
      .update(roomsTable)
      .set({
        status: roomStatusAfterCleaning(room.status, room.currentOccupancy),
      })
      .where(eq(roomsTable.id, room.id));
  } else if (!isCleaned(room.status)) {
    return {
      ok: false,
      status: 409,
      code: "ROOM_CLOSED",
      ar: `غرفة ${room.roomNumber} مقفولة دلوقتي، كلم المشرف.`,
      en: `Room ${room.roomNumber} is closed now. Ask your supervisor.`,
    };
  }
  await tenantDb
    .update(cleaningTasksTable)
    .set({ status: "DONE", doneAt: new Date(), doneBy: input.by })
    .where(eq(cleaningTasksTable.id, task.id));
  return { ...done, changed: true };
}

/** The supervisor sends a finished room back: dirty again, same worker. */
export async function returnTask(
  tenantDb: TenantDb,
  input: { taskId: number; planDate: string; notes: string },
): Promise<TaskChange> {
  await closeCleanedTasks(tenantDb, input.planDate);
  const found = await lockTask(tenantDb, input.taskId, input.planDate);
  if (!found) return NOT_IN_PLAN;
  const { task, room } = found;
  if (task.status !== "DONE" || !isCleaned(room.status)) {
    return {
      ok: false,
      status: 409,
      code: "NOT_DONE",
      ar: "الغرفة حالتها اتغيرت، حدّث الصفحة.",
      en: "This room has changed. Refresh the page.",
    };
  }
  const livedIn =
    roomStatusAfterCleaning(room.status, room.currentOccupancy) === "occupied";
  await tenantDb
    .update(roomsTable)
    .set({ status: roomStatusAfterDeparture(livedIn ? 1 : 0) })
    .where(eq(roomsTable.id, room.id));
  await tenantDb
    .update(cleaningTasksTable)
    .set({ status: "PENDING", doneAt: null, doneBy: null, notes: input.notes })
    .where(eq(cleaningTasksTable.id, task.id));
  return {
    ok: true,
    roomNumber: room.roomNumber,
    roomId: room.id,
    changed: true,
  };
}

/**
 * Gives rooms to a worker for the day, taking them from whoever had them.
 * Only for rooms that need cleaning.
 */
export async function assignRooms(
  tenantDb: TenantDb,
  input: {
    planDate: string;
    roomIds: number[];
    worker: { id: number; name: string };
    by: string;
  },
): Promise<void> {
  if (input.roomIds.length === 0) return;
  const { worker } = input;
  const moved = await tenantDb
    .update(cleaningTasksTable)
    .set({ workerId: worker.id, workerName: worker.name })
    .where(
      and(
        eq(cleaningTasksTable.planDate, input.planDate),
        eq(cleaningTasksTable.status, "PENDING"),
        inArray(cleaningTasksTable.roomId, input.roomIds),
      ),
    )
    .returning({ roomId: cleaningTasksTable.roomId });
  const had = new Set(moved.map((m) => m.roomId));
  const fresh = input.roomIds.filter((id) => !had.has(id));
  if (fresh.length === 0) return;
  await tenantDb
    .insert(cleaningTasksTable)
    .values(
      fresh.map((roomId) => ({
        planDate: input.planDate,
        roomId,
        workerId: worker.id,
        workerName: worker.name,
        createdBy: input.by,
      })),
    )
    // Someone else assigned it in the same moment.
    .onConflictDoNothing();
}
