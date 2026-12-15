import { Label } from "@/components/ui/label";

const MAX_PROFILE_IMPORT_FILE_SIZE = 1024 * 1024;
const PROFILE_IMPORT_EXTENSIONS = [".xlsx", ".xls"];

/* ── Profile Photo Avatar ──────────────────────────────────────────────── */
export function FormRow({
  label,
  children,
  invalid,
}: {
  label: string;
  children: React.ReactNode;
  /** Marks the row so a failed save can scroll to it. */
  invalid?: boolean;
}) {
  return (
    <div className="space-y-1.5" data-invalid={invalid ? "true" : undefined}>
      <Label className="text-sm font-medium">{label}</Label>
      {children}
    </div>
  );
}
