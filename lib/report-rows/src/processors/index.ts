// Tab → row builder registry for the Reports page.
import type { ReportProcessorContext } from "./context";
import {
  processManagerFlash,
  processArrivalsManifest,
  processDeparturesManifest,
  processHousekeepingSheet,
  processRoomDiscrepancy,
  processDailyMovement,
} from "./operations";
import {
  processOccupancyForecast,
  processAssignments,
  processVacantRooms,
  processDepartmentOccupancy,
} from "./occupancy";
import { processHousing, processHousingMap } from "./rooms";
import {
  processProfiles,
  processExpiringContracts,
  processReservations,
  processHostings,
  processVacations,
  processBirthdays,
} from "./residents";
import {
  processMaintenance,
  processMaintenanceSla,
  processHousekeeping,
  processEquipmentInventory,
  processWaterDistribution,
} from "./services";
import { processGateLogs, processPoliceReport } from "./security";
import { processExpiringDocuments } from "./documents";
import { processPolicyExceptions } from "./policy-exceptions";
import {
  processCompanyRoster,
  processNationalitiesRoster,
  processOverstay,
  processCheckoutLog,
} from "./rosters";
import {
  processOutOfServiceRooms,
  processProblemRooms,
  processAwaitingHousing,
} from "./operational";
import {
  processAvailableBeds,
  processMonthlyMovement,
  processStayDuration,
} from "./planning";

export type { ReportProcessorContext } from "./context";
export { matchesRoomType, matchesGender } from "./context";

export const REPORT_PROCESSORS: Partial<
  Record<string, (ctx: ReportProcessorContext) => any[]>
> = {
  manager_flash: processManagerFlash,
  arrivals_manifest: processArrivalsManifest,
  departures_manifest: processDeparturesManifest,
  housekeeping_sheet: processHousekeepingSheet,
  room_discrepancy: processRoomDiscrepancy,
  daily_movement: processDailyMovement,
  occupancy_forecast: processOccupancyForecast,
  assignments: processAssignments,
  vacant_rooms: processVacantRooms,
  housing: processHousing,
  department_occupancy: processDepartmentOccupancy,
  housing_map: processHousingMap,
  profiles: processProfiles,
  expiring_contracts: processExpiringContracts,
  expiring_documents: processExpiringDocuments,
  reservations: processReservations,
  hostings: processHostings,
  vacations: processVacations,
  birthdays: processBirthdays,
  maintenance: processMaintenance,
  maintenance_sla: processMaintenanceSla,
  housekeeping: processHousekeeping,
  equipment_inventory: processEquipmentInventory,
  water_distribution: processWaterDistribution,
  gate_logs: processGateLogs,
  police_report: processPoliceReport,
  policy_exceptions: processPolicyExceptions,
  company_roster: processCompanyRoster,
  nationalities_roster: processNationalitiesRoster,
  overstay: processOverstay,
  checkout_log: processCheckoutLog,
  out_of_service: processOutOfServiceRooms,
  problem_rooms: processProblemRooms,
  awaiting_housing: processAwaitingHousing,
  available_beds: processAvailableBeds,
  monthly_movement: processMonthlyMovement,
  stay_duration: processStayDuration,
};
