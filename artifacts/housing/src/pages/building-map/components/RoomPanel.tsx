import { useEffect } from "react";
import { Link } from "wouter";
import { BedDouble, CalendarDays, ExternalLink, Lock, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatDate } from "@/lib/date-utils";
import { getRoomStatusLabel } from "@/pages/housing/utils";
import {
  CHECKOUT_SOON_DAYS,
  linkableProfileId,
  type MapOccupant,
  type MapRoom,
} from "../model";
import {
  STATE_STYLE,
  daysLeftText,
  floorDisplay,
  stateLabel,
} from "../state-style";

type Props = {
  room: MapRoom;
  buildingName: string;
  floorLabel: string;
  floorDerived: boolean;
  ar: boolean;
  residentsVisible: boolean;
  canOpenProfiles: boolean;
  profileHref: (profileId: number) => string;
  /** Runs just before the browser moves to a resident's profile. */
  onOpenProfile: () => void;
  onClose: () => void;
};

function occupantName(o: MapOccupant, ar: boolean) {
  return (ar ? o.nameAr || o.nameEn : o.nameEn || o.nameAr) || "—";
}

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? "");
}

function DaysPill({ days, ar }: { days: number | null; ar: boolean }) {
  const tone =
    days == null
      ? "bg-muted text-muted-foreground"
      : days < 0
        ? "bg-red-100 text-red-700 dark:bg-red-500/20 dark:text-red-300"
        : days <= CHECKOUT_SOON_DAYS
          ? "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200"
          : "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300";
  return (
    <span
      className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", tone)}
    >
      {daysLeftText(days, ar)}
    </span>
  );
}

function OccupantCard({
  o,
  ar,
  href,
  onOpen,
}: {
  o: MapOccupant;
  ar: boolean;
  /** Address of the resident's profile; null when it can't be opened. */
  href: string | null;
  onOpen: () => void;
}) {
  const name = occupantName(o, ar);
  const dept = ar
    ? o.departmentAr || o.departmentEn
    : o.departmentEn || o.departmentAr;
  const job = ar ? o.jobTitleAr || o.jobTitleEn : o.jobTitleEn || o.jobTitleAr;
  const body = (
    <>
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-bold uppercase text-primary">
          {initials(name)}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p
              className={cn(
                "truncate font-semibold",
                href && "text-primary group-hover:underline",
              )}
              title={name}
            >
              {name}
            </p>
            {o.bedNumber != null && (
              <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                {o.isEntireRoom
                  ? ar
                    ? "الغرفة كاملة"
                    : "Whole room"
                  : `${ar ? "سرير" : "Bed"} ${o.bedNumber}`}
              </span>
            )}
          </div>
          <p className="truncate text-xs text-muted-foreground">
            {[o.profileCode, dept, job].filter(Boolean).join(" · ") || "—"}
          </p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <CalendarDays className="h-3.5 w-3.5" />
          {formatDate(o.checkInDate)}
          <span aria-hidden>{ar ? "←" : "→"}</span>
          {o.expectedCheckOutDate ? formatDate(o.expectedCheckOutDate) : "…"}
        </span>
        <DaysPill days={o.daysLeft} ar={ar} />
      </div>
      {href && (
        <span className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-primary">
          <ExternalLink className="h-3.5 w-3.5" />
          {ar ? "فتح البروفايل" : "Open profile"}
        </span>
      )}
    </>
  );
  const card = "block rounded-xl border bg-card p-3 shadow-xs";
  return (
    <li>
      {href ? (
        <Link
          href={href}
          onClick={onOpen}
          className={cn(
            card,
            "group transition-colors hover:border-primary hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
          )}
        >
          {body}
        </Link>
      ) : (
        <div className={card}>{body}</div>
      )}
    </li>
  );
}

export function RoomPanel({
  room,
  buildingName,
  floorLabel,
  floorDerived,
  ar,
  residentsVisible,
  canOpenProfiles,
  profileHref,
  onOpenProfile,
  onClose,
}: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const style = STATE_STYLE[room.state];
  const bedOwner = new Map<number, MapOccupant>();
  for (const o of room.occupants)
    if (o.bedNumber != null) bedOwner.set(o.bedNumber, o);
  const entire = room.occupants.some((o) => o.isEntireRoom);
  const hrefFor = (o: MapOccupant | undefined) => {
    const id = canOpenProfiles && o ? linkableProfileId(o) : null;
    return id != null ? profileHref(id) : null;
  };

  const facts: [string, string][] = [
    [ar ? "المبنى" : "Building", buildingName],
    [ar ? "الدور" : "Floor", floorDisplay(floorLabel, floorDerived, ar)],
    [ar ? "النوع" : "Type", room.roomType || "—"],
    [ar ? "الأسرّة" : "Beds", `${room.occupiedBeds} / ${room.capacity}`],
    [
      ar ? "حالة الغرفة" : "Room status",
      getRoomStatusLabel(room.rawStatus, ar),
    ],
  ];
  if (room.gender) facts.push([ar ? "النوع المسموح" : "Gender", room.gender]);

  return (
    <aside
      role="dialog"
      aria-label={`${ar ? "غرفة" : "Room"} ${room.roomNumber}`}
      className="fixed inset-y-0 end-0 z-50 flex w-full max-w-[400px] flex-col border-s bg-background shadow-2xl animate-in fade-in slide-in-from-bottom-4 duration-300"
    >
      <div
        className={cn(
          "border-b px-5 pb-4 pt-5",
          style.tile,
          "border-x-0 border-t-0",
        )}
        style={style.pattern}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-medium opacity-80">
              {ar ? "غرفة" : "Room"}
            </p>
            <h3
              className="text-3xl font-extrabold leading-none tabular-nums"
              dir="ltr"
            >
              {room.roomNumber}
            </h3>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 shrink-0"
            onClick={onClose}
            aria-label={ar ? "إغلاق" : "Close"}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
        <span
          className={cn(
            "mt-3 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold",
            style.badge,
          )}
        >
          <span className={cn("h-2 w-2 rounded-full", style.swatch)} />
          {stateLabel(room.state, ar)}
        </span>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
          {facts.map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="text-[11px] text-muted-foreground">{k}</dt>
              <dd className="truncate font-medium" title={v}>
                {v}
              </dd>
            </div>
          ))}
        </dl>

        {residentsVisible && (
          <div>
            <p className="mb-2 text-xs font-semibold text-muted-foreground">
              {ar ? "توزيع الأسرّة" : "Beds"}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {Array.from({ length: room.capacity }, (_, i) => {
                const n = i + 1;
                const taken =
                  entire ||
                  bedOwner.has(n) ||
                  i < room.occupiedBeds - bedOwner.size;
                const owner = bedOwner.get(n);
                const href = hrefFor(owner);
                const chip = cn(
                  "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium",
                  taken
                    ? "border-indigo-300 bg-indigo-50 text-indigo-800 dark:border-indigo-500/50 dark:bg-indigo-500/15 dark:text-indigo-200"
                    : "border-dashed border-emerald-400 text-emerald-700 dark:text-emerald-300",
                );
                const label = (
                  <>
                    <BedDouble className="h-3 w-3" />
                    {n}
                  </>
                );
                return owner && href ? (
                  <Link
                    key={n}
                    href={href}
                    onClick={onOpenProfile}
                    title={occupantName(owner, ar)}
                    aria-label={`${ar ? "سرير" : "Bed"} ${n}: ${occupantName(owner, ar)}`}
                    className={cn(
                      chip,
                      "transition-shadow hover:ring-2 hover:ring-indigo-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
                    )}
                  >
                    {label}
                  </Link>
                ) : (
                  <span key={n} className={chip}>
                    {label}
                  </span>
                );
              })}
            </div>
          </div>
        )}

        <div>
          <p className="mb-2 text-xs font-semibold text-muted-foreground">
            {ar ? "السكان" : "Residents"}
            {residentsVisible &&
              room.occupants.length > 0 &&
              ` (${room.occupants.length})`}
          </p>
          {!residentsVisible ? (
            <div className="flex items-start gap-2 rounded-xl border border-dashed p-3 text-xs text-muted-foreground">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {ar
                ? "صلاحيتك لا تسمح بعرض أسماء السكان. الألوان مبنية على عدد الأسرّة المشغولة فقط."
                : "Your role can't see residents. Colours use the occupied bed count only."}
            </div>
          ) : room.occupants.length === 0 ? (
            <p className="rounded-xl border border-dashed p-4 text-center text-sm text-muted-foreground">
              {ar
                ? `لا يوجد سكان حالياً · ${room.freeBeds} سرير متاح`
                : `Nobody lives here now · ${room.freeBeds} bed${room.freeBeds === 1 ? "" : "s"} free`}
            </p>
          ) : (
            <ul className="space-y-2.5">
              {room.occupants.map((o) => (
                <OccupantCard
                  key={o.assignmentId}
                  o={o}
                  ar={ar}
                  href={hrefFor(o)}
                  onOpen={onOpenProfile}
                />
              ))}
            </ul>
          )}
        </div>
      </div>
    </aside>
  );
}
