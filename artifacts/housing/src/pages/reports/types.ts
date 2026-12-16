import { ReactNode } from "react";

export type Tab =
  | "manager_flash"
  | "arrivals_manifest"
  | "departures_manifest"
  | "housekeeping_sheet"
  | "room_discrepancy"
  | "occupancy_forecast"
  | "analytics"
  | "assignments"
  | "vacant_rooms"
  | "housing"
  | "profiles"
  | "expiring_contracts"
  | "expiring_documents"
  | "reservations"
  | "hostings"
  | "maintenance"
  | "maintenance_sla"
  | "birthdays"
  | "housekeeping"
  | "equipment_inventory"
  | "daily_movement"
  | "department_occupancy"
  | "gate_logs"
  | "service_ratings"
  | "housing_map"
  | "room_roster"
  | "company_roster"
  | "nationalities_roster"
  | "overstay"
  | "checkout_log"
  | "out_of_service"
  | "problem_rooms"
  | "awaiting_housing"
  | "available_beds"
  | "monthly_movement"
  | "stay_duration"
  | "water_distribution"
  | "police_report"
  | "vacations"
  | "policy_exceptions"
  | "housing_ratings"
  | "room_moves"
  | "room_history"
  | "configuration";

export interface TabConfig {
  id: Tab;
  label: string;
  labelAr: string;
  icon: ReactNode;
}
