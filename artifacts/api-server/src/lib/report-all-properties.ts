// All Properties mode for reports: every hotel the user may see, counted
// together. Ids are numbered per hotel, so rows from two hotels can share an
// id. Before counting them together, every id and the ids that point at it
// get the hotel's number in front (hotel 3, room 12 -> 3_000_000_012).
import type { Request } from "express";
import {
  loadReportDatasets,
  type ReportDatasetKey,
} from "./report-datasets.js";
import { reportPropertyList } from "./report-property-list.js";

const HOTEL_ID_STEP = 1_000_000_000;

export const hotelId = (pid: number, id: unknown) =>
  id == null || id === "" ? id : pid * HOTEL_ID_STEP + Number(id);

// Id fields of each list that must be kept apart per hotel.
const ID_FIELDS: Record<string, string[]> = {
  buildings: ["id"],
  floors: ["id", "buildingId"],
  rooms: ["id", "buildingId", "floorId"],
  profiles: ["id"],
  assignments: ["id", "roomId", "profileId", "bedId"],
  maintenance: ["id", "roomId"],
  reservations: ["id", "roomId", "profileId"],
  hostings: ["id", "roomId", "profileId"],
};

/** One hotel's lists with hotel-numbered ids and hotel-prefixed building names. */
export function namespaceDatasets(d: any, pid: number, hotelName: string) {
  const prefix = hotelName ? `${hotelName} - ` : "";
  const out: Record<string, any[]> = {};
  for (const [key, fields] of Object.entries(ID_FIELDS)) {
    const rows: any[] = Array.isArray(d?.[key]) ? d[key] : [];
    out[key] = rows.map((r) => {
      const row = { ...r };
      for (const f of fields) if (f in row) row[f] = hotelId(pid, row[f]);
      if (key === "buildings") row.name = `${prefix}${r.name ?? ""}`;
      return row;
    });
  }
  return out as {
    buildings: any[];
    floors: any[];
    rooms: any[];
    profiles: any[];
    assignments: any[];
    maintenance: any[];
    reservations: any[];
    hostings: any[];
  };
}

export function mergeDatasets(parts: ReturnType<typeof namespaceDatasets>[]) {
  const out = namespaceDatasets({}, 0, "");
  for (const p of parts)
    for (const k of Object.keys(out) as (keyof typeof out)[])
      out[k] = out[k].concat(p[k]);
  return out;
}

/**
 * Every hotel the user may see (one hotel for a user scoped to one), loaded
 * one at a time through the same access checks as a single hotel, then merged.
 */
export async function loadAllPropertiesDatasets(
  req: Request,
  keys: readonly ReportDatasetKey[],
) {
  const props = await reportPropertyList(req);
  const parts: ReturnType<typeof namespaceDatasets>[] = [];
  for (const p of props) {
    parts.push(
      namespaceDatasets(
        await loadReportDatasets(req, p.id, keys),
        p.id,
        props.length > 1 ? p.name : "",
      ),
    );
  }
  return mergeDatasets(parts);
}
