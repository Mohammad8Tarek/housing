import type { Property } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  ArrowRightLeft,
  UserCircle,
  Loader2,
} from "lucide-react";
import type { ProfileResult } from "../../shared/profile-search";

/** ── نافذة تأكيد وسؤال نقل الموظف عبر الفنادق (Cross-Property Transfer Modal) ── */
export function CrossPropertyConfirmDialog({
  ar,
  open,
  onOpenChange,
  selectedProfile,
  targetProp,
  archiveSourceProfile,
  setArchiveSourceProfile,
  setTransferType,
  isPending,
  onConfirm,
}: {
  ar: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  selectedProfile: ProfileResult | null;
  targetProp: Property | undefined;
  archiveSourceProfile: boolean;
  setArchiveSourceProfile: (v: boolean) => void;
  setTransferType: (v: "PERMANENT" | "TASK_FORCE") => void;
  isPending: boolean;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-base flex items-center gap-2">
            <ArrowRightLeft className="w-5 h-5 text-amber-500 flex-shrink-0" />
            <span>
              {ar
                ? "تأكيد نقل وتسكين موظف من فندق آخر"
                : "Confirm Cross-Property Assignment"}
            </span>
          </DialogTitle>
        </DialogHeader>

        {selectedProfile && (
          <div className="space-y-4 pt-1">
            {/* ملخص الموظف وفندق الوجهة */}
            <div className="p-3 rounded-xl border bg-muted/40 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <UserCircle className="w-8 h-8 text-primary/70 flex-shrink-0" />
                <div className="min-w-0">
                  <p className="font-bold text-sm text-foreground truncate">
                    {selectedProfile.firstName} {selectedProfile.lastName}
                  </p>
                  <p className="text-xs text-muted-foreground font-mono truncate">
                    #{selectedProfile.profileId} •{" "}
                    {selectedProfile.jobTitle ||
                      selectedProfile.department ||
                      ""}
                  </p>
                </div>
              </div>
              <Badge
                variant="outline"
                className="border-amber-500/50 bg-amber-500/10 text-amber-800 dark:text-amber-200 text-xs font-semibold shrink-0"
              >
                {selectedProfile.propertyName ||
                  (ar ? "فندق خارجي" : "Old Hotel")}{" "}
                ➔ {targetProp?.name || (ar ? "الفندق الحالي" : "Target")}
              </Badge>
            </div>

            {/* السؤال الصريح: ماذا تريد أن تفعل بملف الموظف في الفندق القديم؟ */}
            <div className="space-y-2 pt-1">
              <label className="text-sm font-bold text-foreground block">
                {ar
                  ? `سؤال: ماذا تريد أن تفعل بملف الموظف في الفندق القديم (${selectedProfile.propertyName})؟`
                  : `What should happen to the profile in (${selectedProfile.propertyName})?`}
              </label>

              <div className="grid grid-cols-1 gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setArchiveSourceProfile(true);
                    setTransferType("PERMANENT");
                  }}
                  className={`p-3 rounded-xl border-2 text-start transition-all cursor-pointer relative ${
                    archiveSourceProfile
                      ? "bg-primary/10 border-primary shadow-xs ring-1 ring-primary/30"
                      : "bg-background border-border hover:bg-muted/40"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <div
                        className={`w-4 h-4 rounded-full border flex items-center justify-center ${
                          archiveSourceProfile
                            ? "border-primary bg-primary text-white"
                            : "border-muted-foreground"
                        }`}
                      >
                        {archiveSourceProfile && (
                          <div className="w-1.5 h-1.5 rounded-full bg-white" />
                        )}
                      </div>
                      <span className="text-xs font-bold text-foreground">
                        {ar
                          ? "1. نقله وحذفه من قائمة الفندق القديم (أرشفة لعدم التكرار)"
                          : "1. Transfer & Archive from Old Hotel"}
                      </span>
                    </div>
                    <Badge
                      variant="outline"
                      className="text-[10px] font-medium bg-muted/60 text-muted-foreground"
                    >
                      {ar ? "الموصى به" : "Recommended"}
                    </Badge>
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-1.5 ms-6 leading-relaxed">
                    {ar
                      ? "يتم نقل الموظف لهذا الفندق وأرشفة ملفه القديم لعدم تكرار اسمه في القوائم النشطة، مع بقاء كل سجلات الإقامة ولوج الغرف القديمة 100% دون مساس."
                      : "Permanently move employee, archiving old profile while fully preserving past room stay logs."}
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setArchiveSourceProfile(false);
                    setTransferType("TASK_FORCE");
                  }}
                  className={`p-3 rounded-xl border-2 text-start transition-all cursor-pointer relative ${
                    !archiveSourceProfile
                      ? "bg-primary/10 border-primary shadow-xs ring-1 ring-primary/30"
                      : "bg-background border-border hover:bg-muted/40"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <div
                        className={`w-4 h-4 rounded-full border flex items-center justify-center ${
                          !archiveSourceProfile
                            ? "border-primary bg-primary text-white"
                            : "border-muted-foreground"
                        }`}
                      >
                        {!archiveSourceProfile && (
                          <div className="w-1.5 h-1.5 rounded-full bg-white" />
                        )}
                      </div>
                      <span className="text-xs font-bold text-foreground">
                        {ar
                          ? "2. نقله وتسيب البروفايل موجود ونشط في الفندق القديم أيضاً"
                          : "2. Keep Profile Active in Both Hotels"}
                      </span>
                    </div>
                    <Badge
                      variant="outline"
                      className="text-[10px] font-medium bg-muted/60 text-muted-foreground"
                    >
                      {ar ? "انتداب / فرعين" : "Secondment / Dual"}
                    </Badge>
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-1.5 ms-6 leading-relaxed">
                    {ar
                      ? "تسكين الموظف هنا مع إبقاء ملفه الشخصي متاحاً ونشطاً في الفندق القديم أيضاً (مناسب للانتداب أو العمل المشترك بالفرعين)."
                      : "Assign resident here while keeping profile active in the source property (for Task Force / dual work)."}
                  </p>
                </button>
              </div>
            </div>

            {/* أزرار النافذة */}
            <div className="flex items-center justify-end gap-2 pt-3 border-t">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
              >
                {ar ? "إلغاء" : "Cancel"}
              </Button>
              <Button
                type="button"
                onClick={onConfirm}
                disabled={isPending}
                className="gap-2 bg-primary hover:bg-primary/90 font-bold"
              >
                {isPending && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>
                  {ar
                    ? "تأكيد التسكين والنقل الآن"
                    : "Confirm Assignment & Transfer"}
                </span>
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
