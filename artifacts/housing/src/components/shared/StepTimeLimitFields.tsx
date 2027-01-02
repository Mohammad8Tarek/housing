import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  limitError,
  splitLimit,
  UNIT_MINUTES,
  type StepTiming,
  type TimeUnit,
} from "@/lib/signature-timing";

/** How long a signature may wait, and whether it passes by itself after that. */
export function StepTimeLimitFields({
  value,
  onChange,
  ar,
}: {
  value: StepTiming;
  onChange: (timing: {
    timeLimitMinutes: number | null;
    autoBypass: boolean;
  }) => void;
  ar: boolean;
}) {
  const initial = value.timeLimitMinutes
    ? splitLimit(value.timeLimitMinutes)
    : null;
  const [amount, setAmount] = useState(initial ? String(initial.value) : "");
  const [unit, setUnit] = useState<TimeUnit>(initial?.unit ?? "hours");

  const update = (nextAmount: string, nextUnit: TimeUnit) => {
    setAmount(nextAmount);
    setUnit(nextUnit);
    const timeLimitMinutes = nextAmount.trim()
      ? Number(nextAmount) * UNIT_MINUTES[nextUnit]
      : null;
    onChange({
      timeLimitMinutes,
      autoBypass: timeLimitMinutes !== null && !!value.autoBypass,
    });
  };
  const error = limitError(value.timeLimitMinutes, ar);

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <label className="flex items-center gap-2 text-xs font-semibold">
          <span className="shrink-0">
            {ar ? "مدة التوقيع" : "Time to sign"}
          </span>
          <Input
            type="number"
            min={1}
            inputMode="numeric"
            className="h-8 w-24 text-xs"
            placeholder={ar ? "بدون" : "None"}
            value={amount}
            onChange={(e) => update(e.target.value, unit)}
          />
        </label>
        <select
          aria-label={ar ? "وحدة المدة" : "Time unit"}
          className="h-8 px-2 rounded-md border text-xs bg-background focus:outline-none focus:ring-1 focus:ring-primary"
          value={unit}
          onChange={(e) => update(amount, e.target.value as TimeUnit)}
        >
          <option value="minutes">{ar ? "دقيقة" : "Minutes"}</option>
          <option value="hours">{ar ? "ساعة" : "Hours"}</option>
          <option value="days">{ar ? "يوم" : "Days"}</option>
        </select>
      </div>
      {error && <p className="text-[11px] text-red-600">{error}</p>}
      <label className="flex items-center gap-2 text-xs">
        <Switch
          dir="ltr"
          checked={!!value.autoBypass}
          disabled={value.timeLimitMinutes == null}
          onCheckedChange={(autoBypass) =>
            onChange({
              timeLimitMinutes: value.timeLimitMinutes ?? null,
              autoBypass,
            })
          }
        />
        <span>
          {ar
            ? "لو المدة خلصت من غير أكشن، الخطوة تعدّي لوحدها (باي باس)"
            : "If the time runs out with no action, pass the step automatically (bypass)"}
        </span>
      </label>
    </div>
  );
}
