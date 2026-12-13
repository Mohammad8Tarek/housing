// Chip above the In-House table: residents who still hold a bed but have not
// passed the gate for the property's set number of days (Settings > Policies
// > Rules). Picking it lists them, longest silent first, so check-out or
// vacation is one click away. Hidden when the property turned the check off.
import { DoorOpen, X } from "lucide-react";

export type GateAbsence = { days: number; count: number };

export function NoGateActivityFilter({
  ar,
  absence,
  active,
  onChange,
}: {
  ar: boolean;
  absence?: GateAbsence | null;
  active: boolean;
  onChange: (active: boolean) => void;
}) {
  if (!absence || absence.days <= 0) return null;
  const n = absence.count;
  const label = ar
    ? `لم يمروا على البوابة منذ ${absence.days} يوم`
    : `No gate scan for ${absence.days}+ days`;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
          <DoorOpen className="w-4 h-4" />
          {ar ? "حركة البوابة:" : "Gate activity:"}
        </span>
        <button
          type="button"
          onClick={() => onChange(!active)}
          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-all ${
            active
              ? "border-orange-500/40 text-orange-700 dark:text-orange-400 bg-orange-500/5 ring-2 ring-offset-1 ring-current"
              : n
                ? "border-orange-500/40 text-orange-700 dark:text-orange-400 bg-orange-500/5 hover:shadow-sm"
                : "border-border text-muted-foreground bg-transparent opacity-60 hover:opacity-100"
          }`}
          aria-pressed={active}
        >
          {label}
          <span className="rounded-full bg-background/80 px-1.5 text-[11px] tabular-nums">
            {n}
          </span>
        </button>
        {active && (
          <button
            type="button"
            onClick={() => onChange(false)}
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            <X className="w-3.5 h-3.5" />
            {ar ? "إلغاء الفلتر" : "Clear"}
          </button>
        )}
      </div>
      {active && (
        <p className="text-xs text-muted-foreground">
          {ar
            ? "مقيمون مسكّنون ليس لهم أي مرور على البوابة خلال هذه المدة، وقد تكون أسرّتهم شاغرة فعلياً. لا تظهر الإجازات ولا من سُكّن حديثاً. يمكنك تسجيل الخروج أو الإجازة من الجدول."
            : "Checked-in residents with no gate scan in this period, so their bed is probably empty. Residents on vacation or checked in recently are left out. Check out or mark a vacation from the table."}
        </p>
      )}
    </div>
  );
}
