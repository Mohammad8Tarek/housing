import type { CSSProperties } from "react";
import { floorLevel, type MapRoomState } from "./model";

type StateStyle = {
  labelAr: string;
  labelEn: string;
  /** Room tile: background, border and text colour. */
  tile: string;
  /** Solid swatch used by the legend, bars and badges. */
  swatch: string;
  /** Soft badge for the room panel. */
  badge: string;
  pattern?: CSSProperties;
};

const STRIPES: CSSProperties = {
  backgroundImage:
    "repeating-linear-gradient(135deg, rgba(100,116,139,0.22) 0 6px, transparent 6px 12px)",
};

export const STATE_STYLE: Record<MapRoomState, StateStyle> = {
  vacant: {
    labelAr: "شاغرة",
    labelEn: "Vacant",
    tile: "bg-emerald-100 border-emerald-500 text-emerald-900 dark:bg-emerald-500/20 dark:border-emerald-400 dark:text-emerald-50",
    swatch: "bg-emerald-500",
    badge:
      "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200",
  },
  partial: {
    labelAr: "بها سرير شاغر",
    labelEn: "Bed available",
    tile: "bg-sky-200 border-sky-500 text-sky-950 dark:bg-sky-500/30 dark:border-sky-400 dark:text-sky-50",
    swatch: "bg-sky-500",
    badge: "bg-sky-100 text-sky-800 dark:bg-sky-500/20 dark:text-sky-200",
  },
  full: {
    labelAr: "مشغولة بالكامل",
    labelEn: "Full",
    tile: "bg-blue-700 border-blue-800 text-white dark:bg-blue-600 dark:border-blue-400",
    swatch: "bg-blue-700",
    badge: "bg-blue-100 text-blue-800 dark:bg-blue-500/20 dark:text-blue-200",
  },
  checkout_soon: {
    labelAr: "مغادرة خلال 7 أيام",
    labelEn: "Check-out within 7 days",
    tile: "bg-amber-300 border-amber-600 text-amber-950 dark:bg-amber-500/40 dark:border-amber-400 dark:text-amber-50",
    swatch: "bg-amber-400",
    badge:
      "bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200",
  },
  maintenance: {
    labelAr: "صيانة / خارج الخدمة",
    labelEn: "Maintenance",
    tile: "bg-slate-200 border-slate-500 text-slate-800 dark:bg-slate-500/30 dark:border-slate-400 dark:text-slate-100",
    swatch: "bg-slate-500",
    badge:
      "bg-slate-200 text-slate-800 dark:bg-slate-500/25 dark:text-slate-200",
    pattern: STRIPES,
  },
};

export const stateLabel = (s: MapRoomState, ar: boolean) =>
  ar ? STATE_STYLE[s].labelAr : STATE_STYLE[s].labelEn;

/** "Floor 3" / "الدور 3", with names for ground, basement and roof. */
export function floorDisplay(label: string, derived: boolean, ar: boolean) {
  const level = floorLevel(label);
  if (derived && level == null) return ar ? "بدون دور" : "No floor";
  if (level === 0) return ar ? "الأرضي" : "Ground";
  if (level === 1000) return ar ? "السطح" : "Roof";
  if (level != null && level < 0)
    return ar
      ? `بدروم${level < -1 ? ` ${-level}` : ""}`
      : `Basement${level < -1 ? ` ${-level}` : ""}`;
  if (level != null && /^\s*[\d٠-٩]+\s*$/.test(label))
    return ar ? `الدور ${label.trim()}` : `Floor ${label.trim()}`;
  return label;
}

/** "3 days left" / "overdue by 2 days" / "leaves today". */
export function daysLeftText(days: number | null, ar: boolean): string {
  if (days == null) return ar ? "بدون تاريخ خروج" : "No end date";
  if (days < 0) {
    const n = -days;
    if (ar)
      return n === 1
        ? "متأخر يوم"
        : n === 2
          ? "متأخر يومين"
          : `متأخر ${n} ${n <= 10 ? "أيام" : "يوم"}`;
    return `Overdue by ${n} day${n === 1 ? "" : "s"}`;
  }
  if (days === 0) return ar ? "يغادر اليوم" : "Leaves today";
  if (days === 1) return ar ? "يغادر غداً" : "Leaves tomorrow";
  if (days === 2) return ar ? "باقي يومين" : "2 days left";
  return ar
    ? `باقي ${days} ${days <= 10 ? "أيام" : "يوم"}`
    : `${days} days left`;
}
