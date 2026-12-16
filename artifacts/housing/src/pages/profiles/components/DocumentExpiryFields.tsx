// Expiry dates for the resident's ID card and passport, shown in the add and
// edit profile dialogs. The system warns before they run out (see the bell,
// the nightly report and Reports → Expiring Documents).
import { CalendarClock } from "lucide-react";
import { Label } from "@/components/ui/label";
import { DateInput } from "@/components/ui/date-input";

export function DocumentExpiryFields({
  ar,
  idExpiryDate,
  passportExpiryDate,
  onChange,
}: {
  ar: boolean;
  idExpiryDate?: string | null;
  passportExpiryDate?: string | null;
  onChange: (key: "idExpiryDate" | "passportExpiryDate", iso: string) => void;
}) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div className="space-y-1.5">
        <Label className="text-xs font-semibold flex items-center gap-1.5">
          <CalendarClock className="w-3.5 h-3.5 text-muted-foreground" />
          {ar ? "تاريخ انتهاء البطاقة / الهوية" : "ID Card Expiry Date"}
        </Label>
        <DateInput
          value={idExpiryDate || ""}
          onChange={(iso) => onChange("idExpiryDate", iso)}
          className="bg-background h-9"
        />
      </div>
      <div className="space-y-1.5">
        <Label className="text-xs font-semibold flex items-center gap-1.5">
          <CalendarClock className="w-3.5 h-3.5 text-muted-foreground" />
          {ar ? "تاريخ انتهاء جواز السفر" : "Passport Expiry Date"}
        </Label>
        <DateInput
          value={passportExpiryDate || ""}
          onChange={(iso) => onChange("passportExpiryDate", iso)}
          className="bg-background h-9"
        />
      </div>
    </div>
  );
}
