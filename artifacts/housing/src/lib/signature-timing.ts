// Time limits on hosting signatures: shown in Settings > Policies, on the
// request page and on its print. The server applies them
// (api-server lib/hosting-signature-bypass.ts).

/** Same bounds as the server: 5 minutes to 60 days. */
export const MIN_STEP_MINUTES = 5;
export const MAX_STEP_MINUTES = 60 * 24 * 60;

export interface StepTiming {
  timeLimitMinutes?: number | null;
  autoBypass?: boolean;
}

export type TimeUnit = "minutes" | "hours" | "days";
export const UNIT_MINUTES: Record<TimeUnit, number> = {
  minutes: 1,
  hours: 60,
  days: 24 * 60,
};

/** 2880 -> 2 days, 90 -> 90 minutes: the largest unit that fits exactly. */
export function splitLimit(minutes: number): { value: number; unit: TimeUnit } {
  const unit = (["days", "hours"] as const).find(
    (u) => minutes % UNIT_MINUTES[u] === 0,
  );
  return unit
    ? { value: minutes / UNIT_MINUTES[unit], unit }
    : { value: minutes, unit: "minutes" };
}

const AR_UNITS: Record<TimeUnit, [string, string, string, string]> = {
  // one, two, 3 to 10, 11 and more
  minutes: ["دقيقة", "دقيقتين", "دقائق", "دقيقة"],
  hours: ["ساعة", "ساعتين", "ساعات", "ساعة"],
  days: ["يوم", "يومين", "أيام", "يوم"],
};

export function limitLabel(minutes: number, ar: boolean): string {
  const { value, unit } = splitLimit(minutes);
  if (!ar) return `${value} ${value === 1 ? unit.slice(0, -1) : unit}`;
  const [one, two, few, many] = AR_UNITS[unit];
  if (value === 1) return one;
  if (value === 2) return two;
  return `${value} ${value <= 10 ? few : many}`;
}

/** What is wrong with a limit, or null. No limit is fine. */
export function limitError(
  minutes: number | null | undefined,
  ar: boolean,
): string | null {
  if (minutes == null) return null;
  if (
    Number.isInteger(minutes) &&
    minutes >= MIN_STEP_MINUTES &&
    minutes <= MAX_STEP_MINUTES
  )
    return null;
  return ar
    ? "مدة التوقيع لازم تكون رقم صحيح من 5 دقائق لـ 60 يوم"
    : "The time to sign must be a whole number, from 5 minutes to 60 days";
}

/** When the time of the step a request waits on runs out; null = no limit. */
export function stepDueAt(
  step: StepTiming & { waitingSince?: string | null },
): Date | null {
  if (!step.timeLimitMinutes || !step.waitingSince) return null;
  const since = new Date(step.waitingSince).getTime();
  return Number.isFinite(since)
    ? new Date(since + step.timeLimitMinutes * 60_000)
    : null;
}
