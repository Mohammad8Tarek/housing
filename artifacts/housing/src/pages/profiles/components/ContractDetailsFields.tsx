// Section, contract type and start, and marital status, shown in the add and
// edit profile dialogs. HR Employees (Settings) can fill them from HR.
import { Label } from "@/components/ui/label";
import { DateInput } from "@/components/ui/date-input";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { MARITAL_STATUS } from "../marital-status";

export interface ContractDetails {
  section?: string;
  contractType?: string;
  contractStartDate?: string;
  maritalStatus?: string;
}

export function ContractDetailsFields({
  ar,
  value,
  onChange,
}: {
  ar: boolean;
  value: ContractDetails;
  onChange: (key: keyof ContractDetails, value: string) => void;
}) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div className="space-y-1.5">
        <Label className="text-xs font-semibold">
          {ar ? "القسم الفرعي" : "Section"}
        </Label>
        <Input
          value={value.section ?? ""}
          onChange={(e) => onChange("section", e.target.value)}
          maxLength={300}
          aria-label={ar ? "القسم الفرعي" : "Section"}
          className="bg-background h-9"
        />
      </div>
      <div className="space-y-1.5">
        <Label className="text-xs font-semibold">
          {ar ? "نوع العقد" : "Contract Type"}
        </Label>
        <Input
          value={value.contractType ?? ""}
          onChange={(e) => onChange("contractType", e.target.value)}
          maxLength={300}
          aria-label={ar ? "نوع العقد" : "Contract Type"}
          className="bg-background h-9"
        />
      </div>
      <div className="space-y-1.5">
        <Label className="text-xs font-semibold">
          {ar ? "تاريخ بداية العقد" : "Contract Start Date"}
        </Label>
        <DateInput
          value={value.contractStartDate ?? ""}
          onChange={(iso) => onChange("contractStartDate", iso)}
          className="bg-background h-9"
        />
      </div>
      <div className="space-y-1.5">
        <Label className="text-xs font-semibold">
          {ar ? "الحالة الاجتماعية" : "Marital Status"}
        </Label>
        <Select
          value={value.maritalStatus || "NONE"}
          onValueChange={(v) =>
            onChange("maritalStatus", v === "NONE" ? "" : v)
          }
        >
          <SelectTrigger
            className="bg-background h-9"
            aria-label={ar ? "الحالة الاجتماعية" : "Marital Status"}
          >
            <SelectValue placeholder="***" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="NONE">
              {ar ? "غير مسجلة" : "Not recorded"}
            </SelectItem>
            {Object.entries(MARITAL_STATUS).map(([key, text]) => (
              <SelectItem key={key} value={key}>
                {ar ? text.ar : text.en}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}
