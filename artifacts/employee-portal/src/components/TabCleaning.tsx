import { useState } from "react";
import {
  BedDouble,
  CheckCircle2,
  Info,
  Loader2,
  Lock,
  Sparkles,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useTheme } from "../lib/theme";
import {
  PortalApiError,
  portalKeys,
  portalSend,
  useMyCleaning,
  type CleaningRoom,
} from "../lib/portal-queries";
import { cn } from "../lib/utils";
import { SkeletonCard } from "./SkeletonLoader";

/** A housekeeping worker's rooms for today: what is left, then what is done. */
export default function TabCleaning() {
  const { lang } = useTheme();
  const ar = lang === "ar";
  const qc = useQueryClient();
  const { data, isLoading, isError, refetch } = useMyCleaning();
  // One tap asks, the second marks the room clean: a slip of the thumb would
  // put a dirty room up for housing.
  const [asking, setAsking] = useState<number | null>(null);
  const [saving, setSaving] = useState<number | null>(null);

  const finish = async (room: CleaningRoom) => {
    setSaving(room.taskId);
    try {
      await portalSend(
        `/api/portal-data/my-cleaning/${room.taskId}/done`,
        "POST",
      );
      toast.success(
        ar ? `غرفة ${room.roomNumber} خلصت` : `Room ${room.roomNumber} is done`,
      );
    } catch (e) {
      toast.error(
        e instanceof PortalApiError && e.status !== 500
          ? (!ar && e.messageEn) || e.message
          : ar
            ? "ما اتسجلتش، جرب تاني"
            : "Not saved, please try again",
      );
    } finally {
      await qc.invalidateQueries({ queryKey: portalKeys.myCleaning });
      setAsking(null);
      setSaving(null);
    }
  };

  if (isLoading) return <SkeletonCard />;

  const rooms = data?.rooms ?? [];
  const left = rooms.filter((r) => r.state !== "DONE");
  const done = rooms.filter((r) => r.state === "DONE");

  return (
    <div className="max-w-xl mx-auto p-4 space-y-4">
      <div>
        <h2 className="text-xl font-bold text-foreground flex items-center gap-2">
          <Sparkles className="w-5 h-5 text-emerald-500" />
          <span>{ar ? "غرف النضافة النهاردة" : "Rooms to Clean Today"}</span>
        </h2>
        {rooms.length > 0 && (
          <>
            <p className="text-sm text-muted-foreground mt-1">
              {ar
                ? `خلصت ${done.length} من ${rooms.length}`
                : `${done.length} of ${rooms.length} done`}
            </p>
            <div
              className="h-2 rounded-full bg-muted mt-2 overflow-hidden"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={rooms.length}
              aria-valuenow={done.length}
            >
              <div
                className="h-full bg-emerald-500 transition-all"
                style={{ width: `${(done.length / rooms.length) * 100}%` }}
              />
            </div>
          </>
        )}
      </div>

      {left.length === 0 && (
        <div className="flex items-start gap-3 p-5 bg-card/75 border border-border/60 rounded-2xl text-start shadow-xs">
          <Info className="w-5 h-5 text-amber-500 mt-0.5 flex-shrink-0" />
          <div>
            <p className="text-sm font-bold text-foreground">
              {isError && !data
                ? ar
                  ? "القايمة ما فتحتش"
                  : "The list could not be loaded"
                : rooms.length > 0
                  ? ar
                    ? "خلصت كل غرفك النهاردة، تسلم إيدك"
                    : "All your rooms are done, well done"
                  : ar
                    ? "مفيش غرف ليك النهاردة لسه"
                    : "No rooms for you yet today"}
            </p>
            {isError && !data && (
              <button
                type="button"
                onClick={() => refetch()}
                className="text-sm font-semibold text-primary mt-2"
              >
                {ar ? "جرب تاني" : "Try again"}
              </button>
            )}
          </div>
        </div>
      )}

      <div className="space-y-3">
        {left.map((room) => (
          <div
            key={room.taskId}
            className="bg-card/85 border border-border/60 rounded-2xl p-4 shadow-xs space-y-3"
          >
            <RoomLine room={room} ar={ar} />
            {room.notes && (
              <p className="text-sm rounded-xl bg-amber-500/10 text-amber-700 dark:text-amber-300 px-3 py-2">
                {ar ? "المشرف رجّعها: " : "Sent back: "}
                {room.notes}
              </p>
            )}
            {room.state === "BLOCKED" ? (
              <p className="text-sm text-muted-foreground flex items-center gap-2">
                <Lock className="w-4 h-4 shrink-0" />
                {ar
                  ? "مقفولة دلوقتي، كلم المشرف"
                  : "Closed now, ask your supervisor"}
              </p>
            ) : asking === room.taskId ? (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={saving !== null}
                  onClick={() => finish(room)}
                  className="min-h-12 rounded-xl bg-emerald-600 text-white text-base font-bold flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  {saving === room.taskId && (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  )}
                  {ar ? "أيوه، نضيفة" : "Yes, it's clean"}
                </button>
                <button
                  type="button"
                  disabled={saving !== null}
                  onClick={() => setAsking(null)}
                  className="min-h-12 rounded-xl border border-border text-foreground text-base font-semibold"
                >
                  {ar ? "لسه" : "Not yet"}
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={saving !== null}
                onClick={() => setAsking(room.taskId)}
                className="w-full min-h-12 rounded-xl bg-primary text-primary-foreground text-base font-bold flex items-center justify-center gap-2 disabled:opacity-60"
              >
                <CheckCircle2 className="w-5 h-5" />
                {ar ? "خلصت الغرفة" : "Room done"}
              </button>
            )}
          </div>
        ))}
      </div>

      {done.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-bold text-muted-foreground">
            {ar ? "خلصوا" : "Done"}
          </h3>
          {done.map((room) => (
            <div
              key={room.taskId}
              className="flex items-center gap-3 bg-card/60 border border-border/40 rounded-2xl px-4 py-3"
            >
              <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0" />
              <RoomLine room={room} ar={ar} small />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function RoomLine({
  room,
  ar,
  small,
}: {
  room: CleaningRoom;
  ar: boolean;
  small?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3 flex-1 min-w-0">
      <div className="min-w-0">
        <p
          className={cn(
            "font-bold text-foreground",
            small ? "text-sm" : "text-lg",
          )}
        >
          {ar ? `غرفة ${room.roomNumber}` : `Room ${room.roomNumber}`}
        </p>
        <p className="text-sm text-muted-foreground truncate">
          {[
            room.buildingName,
            room.floorNumber &&
              (ar ? `الدور ${room.floorNumber}` : `Floor ${room.floorNumber}`),
          ]
            .filter(Boolean)
            .join(" • ")}
        </p>
      </div>
      {!small && (
        <span className="shrink-0 inline-flex items-center gap-1.5 text-xs font-semibold rounded-full bg-muted text-muted-foreground px-3 py-1">
          <BedDouble className="w-3.5 h-3.5" />
          {room.occupied
            ? ar
              ? "فيها سكان"
              : "Occupied"
            : ar
              ? "فاضية"
              : "Vacant"}
        </span>
      )}
    </div>
  );
}
