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
    tile: "bg-emerald-50 border-emerald-300 text-emerald-900 dark:bg-emerald-500/15 dark:border-emerald-500/50 dark:text-emerald-100",
    swatch: "bg-emerald-500",
    badge:
      "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200",
  },
  partial: {
    labelAr: "بها سرير شاغر",
    labelEn: "Bed available",
    tile: "bg-sky-50 border-sky-300 text-sky-900 dark:bg-sky-500/15 dark:border-sky-500/50 dark:text-sky-100",
    swatch: "bg-sky-500",
    badge: "bg-sky-100 text-sky-800 dark:bg-sky-500/20 dark:text-sky-200",
  },
  full: {
    labelAr: "مشغولة بالكامل",
    labelEn: "Full",
    tile: "bg-indigo-100 border-indigo-400 text-indigo-950 dark:bg-indigo-500/25 dark:border-indigo-400/60 dark:text-indigo-50",
    swatch: "bg-indigo-600",
    badge:
      "bg-indigo-100 text-indigo-800 dark:bg-indigo-500/20 dark:text-indigo-200",
  },
  checkout_soon: {
    labelAr: "مغادرة خلال 7 أيام",
    labelEn: "Check-out within 7 days",
    tile: "bg-amber-50 border-amber-400 text-amber-950 dark:bg-amber-500/15 dark:border-amber-400/60 dark:text-amber-50",
    swatch: "bg-amber-500",
    badge:
      "bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200",
  },
  dirty: {
    labelAr: "تحتاج تنظيف",
    labelEn: "Needs cleaning",
    tile: "bg-violet-50 border-violet-300 text-violet-900 dark:bg-violet-500/15 dark:border-violet-500/50 dark:text-violet-100",
    swatch: "bg-violet-500",
    badge:
      "bg-violet-100 text-violet-800 dark:bg-violet-500/20 dark:text-violet-200",
  },
  maintenance: {
    labelAr: "صيانة / خارج الخدمة",
    labelEn: "Maintenance",
    tile: "bg-slate-100 border-slate-400 text-slate-700 dark:bg-slate-500/20 dark:border-slate-400/60 dark:text-slate-200",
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
