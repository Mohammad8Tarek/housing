// Builds a server-paged report's rows exactly as the Reports page does
// (@workspace/report-rows), from the lists the caller may read. Used by
// GET /reports/rows/:report and by scheduled report emails.
import type { Request } from "express";
import {
  buildReportMaps,
  buildReportRows,
  sortReportRows,
  type ReportFilters,
} from "@workspace/report-rows";
import { SERVER_REPORTS } from "../validation/schemas.js";
import {
  loadReportDatasets,
  type ReportDatasetKey,
} from "./report-datasets.js";
import { reportPropertyList } from "./report-property-list.js";

export type ServerReport = (typeof SERVER_REPORTS)[number];

// Lists each server-paged report is built from (buildings/floors/rooms are
// small and feed the building/floor/room lookups every report uses).
const BASE = ["buildings", "floors", "rooms"] as const;
export const REPORT_SOURCES: Record<
  (typeof SERVER_REPORTS)[number],
  readonly ReportDatasetKey[]
> = {
  manager_flash: [...BASE, "maintenance"],
  occupancy_forecast: [...BASE, "assignments", "reservations"],
  housing_map: [...BASE, "assignments", "profiles"],
  arrivals_manifest: [...BASE, "reservations"],
  departures_manifest: [...BASE, "assignments", "profiles", "reservations"],
  housekeeping_sheet: [...BASE, "assignments", "maintenance", "profiles"],
  room_discrepancy: [
    ...BASE,
    "assignments",
    "maintenance",
    "profiles",
    "reservations",
  ],
  daily_movement: [...BASE, "assignments", "reservations", "profiles"],
  assignments: [...BASE, "assignments", "profiles"],
  vacant_rooms: [...BASE, "assignments", "maintenance", "profiles"],
  housing: [...BASE, "assignments", "maintenance", "profiles"],
  department_occupancy: [...BASE, "assignments", "profiles"],
  profiles: [...BASE, "profiles", "assignments"],
  expiring_contracts: [...BASE, "profiles", "assignments"],
  expiring_documents: [...BASE, "profiles", "assignments", "settings"],
  hostings: [...BASE, "hostings", "profiles"],
  vacations: [...BASE, "vacations", "profiles"],
  birthdays: [...BASE, "profiles", "assignments"],
  maintenance: [...BASE, "maintenance"],
  maintenance_sla: [...BASE, "maintenance"],
  equipment_inventory: [...BASE, "equipmentInventory"],
  water_distribution: [...BASE, "assignments", "profiles"],
  gate_logs: [...BASE, "gateLogs"],
  police_report: [...BASE, "assignments", "profiles"],
  policy_exceptions: [
    ...BASE,
    "assignments",
    "hostings",
    "profiles",
    "settings",
  ],
  company_roster: [...BASE, "assignments", "profiles"],
  nationalities_roster: [...BASE, "assignments", "profiles"],
  overstay: [...BASE, "assignments", "profiles", "reservations"],
  checkout_log: [...BASE, "assignments", "profiles"],
  out_of_service: [...BASE],
  problem_rooms: [...BASE, "maintenance"],
  awaiting_housing: [...BASE, "assignments", "profiles"],
  available_beds: [...BASE, "assignments", "profiles"],
  monthly_movement: [...BASE, "assignments"],
  stay_duration: [...BASE, "assignments", "profiles"],
};

export function validTimeZone(tz: string | undefined): string | undefined {
  if (!tz) return undefined;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    return undefined;
  }
}

/**
 * Report rows for `report`, filtered and sorted like the Reports page.
 * `"all"` builds the report for every hotel the user may see (only their own
 * hotel for a user scoped to one), each hotel from its own lists, and tags
 * every row with its hotel.
 */
export async function buildServerReportRows(
  req: Request,
  propertyId: number | "all",
  report: ServerReport,
  q: Record<string, string | undefined>,
): Promise<any[]> {
  if (propertyId === "all") {
    const props = await reportPropertyList(req);
    // Building and floor ids are per hotel: their filters can't span hotels.
    const perHotel = { ...q, filterBuilding: "all", filterFloor: "all" };
    const rows: any[] = [];
    for (const p of props) {
      const hotelRows = await buildOneHotelRows(req, p.id, report, perHotel);
      hotelRows.forEach((r, i) =>
        rows.push({
          ...r,
          propertyId: p.id,
          propertyName: p.name,
          _rowKey: `${p.id}-${r?.id ?? i}`,
        }),
      );
    }
    return sortReportRows(rows, rowSort(q));
  }
  return buildOneHotelRows(req, propertyId, report, q);
}

function rowSort(q: Record<string, string | undefined>) {
  return q.sortKey
    ? {
        key: q.sortKey,
        dir: q.sortDir === "desc" ? ("desc" as const) : ("asc" as const),
      }
    : null;
}

async function buildOneHotelRows(
  req: Request,
  propertyId: number,
  report: ServerReport,
  q: Record<string, string | undefined>,
): Promise<any[]> {
  const datasets = await loadReportDatasets(
    req,
    propertyId,
    REPORT_SOURCES[report],
  );
  const maps = buildReportMaps(datasets, q.lang !== "en");
  const filters: ReportFilters = {
    ar: q.lang !== "en",
    activeTab: report,
    filterBuilding: q.filterBuilding || "all",
    filterFloor: q.filterFloor || "all",
    filterStatus: q.filterStatus || "all",
    filterCategory: q.filterCategory || "all",
    inventoryViewMode: q.inventoryViewMode || "summary",
    filterDepartment: q.filterDepartment || "all",
    filterGender: q.filterGender || "all",
    filterNationality: q.filterNationality || "all",
    filterRoomType: q.filterRoomType || "all",
    filterEmploymentType: q.filterEmploymentType || "all",
    waterSortMode: q.waterSortMode || "room",
    search: q.search || "",
    dateFrom: q.dateFrom || "",
    dateTo: q.dateTo || "",
    timeZone: validTimeZone(q.tz),
  };
  return sortReportRows(buildReportRows(filters, datasets, maps), rowSort(q));
}
