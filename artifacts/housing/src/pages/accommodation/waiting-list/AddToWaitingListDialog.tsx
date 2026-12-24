import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { toast } from "sonner";
import { useLanguage } from "@/context/LanguageContext";
import { getProfileDisplayName } from "@/lib/profile-display-utils";
import { Button } from "@/components/ui/button";
import { DebouncedSearchInput } from "@/components/ui/debounced-search-input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { ProfileResult } from "../shared/profile-search";
import { bedLabel, requestError, type WaitingBedMatch } from "./types";

/** Puts an employee of one hotel on its waiting list. */
export function AddToWaitingListDialog({
  open,
  onOpenChange,
  propertyId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  propertyId: number;
}) {
  const { language } = useLanguage();
  const ar = language === "ar";
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<ProfileResult | null>(null);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSearch("");
    setSelected(null);
    setNotes("");
  }, [open]);

  const { data: results = [], isFetching } = useQuery({
    queryKey: ["waiting-list-profile-search", propertyId, search],
    queryFn: () =>
      customFetch<ProfileResult[]>(
        `/api/profiles/search?q=${encodeURIComponent(search)}&propertyId=${propertyId}`,
      ),
    enabled: open && !selected && search.trim().length > 0,
  });

  const save = async () => {
    if (!selected) return;
    setSaving(true);
    try {
      const added = await customFetch<{ match: WaitingBedMatch | null }>(
        "/api/bed-waiting-list",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ propertyId, profileId: selected.id, notes }),
        },
      );
      toast.success(
        ar ? "تمت الإضافة لقائمة الانتظار" : "Added to the waiting list",
        added.match
          ? {
              description: ar
                ? `فيه سرير مناسب فاضي دلوقتي: ${bedLabel(added.match, ar)}`
                : `A suitable bed is free now: ${bedLabel(added.match, ar)}`,
            }
          : undefined,
      );
      queryClient.invalidateQueries({ queryKey: ["/api/bed-waiting-list"] });
      queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
      onOpenChange(false);
    } catch (e) {
      toast.error(requestError(e, ar));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !saving && onOpenChange(v)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {ar ? "إضافة لقائمة الانتظار" : "Add to Waiting List"}
          </DialogTitle>
          <DialogDescription>
            {ar
              ? "اختار الموظف، والسيستم هينبهك أول ما سرير مناسب ليه يفضى."
              : "Pick an employee. You will be alerted when a suitable bed is free."}
          </DialogDescription>
        </DialogHeader>

        {selected ? (
          <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
            <div className="min-w-0">
              <p className="font-medium text-sm truncate">
                {getProfileDisplayName(selected, ar)}
              </p>
              <p className="text-xs text-muted-foreground truncate">
                {[selected.profileId, selected.jobTitle, selected.department]
                  .filter(Boolean)
                  .join(" • ")}
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setSelected(null)}
            >
              {ar ? "تغيير" : "Change"}
            </Button>
          </div>
        ) : (
          <div className="space-y-2">
            <DebouncedSearchInput
              value={search}
              onDebouncedChange={setSearch}
              autoFocus
              placeholder={
                ar ? "ابحث بالاسم أو الكود..." : "Search by name or code..."
              }
            />
            {search.trim() && (
              <div className="max-h-64 overflow-y-auto rounded-lg border divide-y">
                {results.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    disabled={!!p.accommodationRoom}
                    onClick={() => setSelected(p)}
                    className="w-full text-start px-3 py-2 hover:bg-muted disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    <p className="text-sm font-medium truncate">
                      {getProfileDisplayName(p, ar)}
                    </p>
                    <p className="text-xs text-muted-foreground truncate">
                      {[
                        p.profileId,
                        p.department,
                        p.accommodationRoom &&
                          (ar
                            ? `ساكن في غرفة ${p.accommodationRoom}`
                            : `Housed in room ${p.accommodationRoom}`),
                      ]
                        .filter(Boolean)
                        .join(" • ")}
                    </p>
                  </button>
                ))}
                {results.length === 0 && (
                  <p className="px-3 py-4 text-sm text-center text-muted-foreground">
                    {isFetching
                      ? ar
                        ? "جاري البحث..."
                        : "Searching..."
                      : ar
                        ? "مفيش نتائج في الفندق ده"
                        : "No results in this hotel"}
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        <div className="space-y-1.5">
          <label className="text-sm font-medium" htmlFor="waiting-notes">
            {ar ? "ملاحظات (اختياري)" : "Notes (optional)"}
          </label>
          <Input
            id="waiting-notes"
            value={notes}
            maxLength={500}
            onChange={(e) => setNotes(e.target.value)}
          />
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            {ar ? "إلغاء" : "Cancel"}
          </Button>
          <Button onClick={save} disabled={!selected || saving}>
            {saving
              ? ar
                ? "جاري الإضافة..."
                : "Adding..."
              : ar
                ? "إضافة"
                : "Add"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
