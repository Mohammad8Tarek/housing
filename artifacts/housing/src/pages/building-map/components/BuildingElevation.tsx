import { memo } from "react";
import { Building2, Clock, Sparkles, Wrench } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  MAP_ROOM_STATES,
  computeStats,
  type MapBuilding,
  type MapRoom,
  type MapRoomState,
} from "../model";
import {
  STATE_STYLE,
  daysLeftText,
  floorDisplay,
  stateLabel,
} from "../state-style";

type Props = {
  building: MapBuilding;
  ar: boolean;
  large: boolean;
  selectedRoomId: number | null;
  /** Rooms that pass the legend and search filters; the rest are dimmed. */
  isVisible: (room: MapRoom) => boolean;
  onSelectRoom: (room: MapRoom) => void;
};

const STATE_ICON: Partial<Record<MapRoomState, typeof Wrench>> = {
  maintenance: Wrench,
  checkout_soon: Clock,
  dirty: Sparkles,
};

/** Stacked bar of room states, used in the building header. */
export function StateBar({
  byState,
  total,
  className,
}: {
  byState: Record<MapRoomState, number>;
  total: number;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex h-2 w-full overflow-hidden rounded-full bg-muted",
        className,
      )}
    >
      {total > 0 &&
        MAP_ROOM_STATES.map((s) =>
          byState[s] > 0 ? (
            <div
              key={s}
              className={cn("h-full", STATE_STYLE[s].swatch)}
              style={{ width: `${(byState[s] / total) * 100}%` }}
            />
          ) : null,
        )}
    </div>
  );
}

function roomTitle(room: MapRoom, ar: boolean) {
  const lines = [
    `${ar ? "غرفة" : "Room"} ${room.roomNumber} · ${stateLabel(room.state, ar)}`,
    `${ar ? "الأسرّة" : "Beds"}: ${room.occupiedBeds}/${room.capacity}`,
  ];
  for (const o of room.occupants.slice(0, 4)) {
    const name = (ar ? o.nameAr || o.nameEn : o.nameEn || o.nameAr) || "—";
    lines.push(
      `• ${name}${o.daysLeft != null ? ` (${daysLeftText(o.daysLeft, ar)})` : ""}`,
    );
  }
  if (room.occupants.length > 4) lines.push(`+${room.occupants.length - 4}`);
  return lines.join("\n");
}

const RoomTile = memo(function RoomTile({
  room,
  ar,
  large,
  selected,
  dimmed,
  onSelect,
}: {
  room: MapRoom;
  ar: boolean;
  large: boolean;
  selected: boolean;
  dimmed: boolean;
  onSelect: (room: MapRoom) => void;
}) {
  const style = STATE_STYLE[room.state];
  const Icon = STATE_ICON[room.state];
  const maxDots = large ? 8 : 6;
  const dots = Math.min(room.capacity, maxDots);
  return (
    <button
      type="button"
      onClick={() => onSelect(room)}
      title={roomTitle(room, ar)}
      aria-label={`${ar ? "غرفة" : "Room"} ${room.roomNumber}, ${stateLabel(room.state, ar)}`}
      aria-pressed={selected}
      data-state={room.state}
      className={cn(
        "relative flex flex-col justify-between rounded-lg border-2 text-start shadow-xs transition-all duration-200",
        "hover:-translate-y-0.5 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
        large ? "h-[74px] w-[92px] p-2" : "h-[58px] w-[70px] p-1.5",
        style.tile,
        selected &&
          "z-10 -translate-y-0.5 scale-105 shadow-lg ring-2 ring-primary ring-offset-2 ring-offset-background",
        dimmed && "opacity-20 saturate-0 hover:opacity-60",
      )}
      style={style.pattern}
    >
      <div className="flex items-start justify-between gap-1">
        <span
          className={cn(
            "font-bold leading-none tabular-nums tracking-tight",
            large ? "text-base" : "text-[13px]",
          )}
          dir="ltr"
        >
          {room.roomNumber}
        </span>
        {Icon && (
          <Icon
            className={cn("shrink-0 opacity-80", large ? "h-4 w-4" : "h-3 w-3")}
          />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-[3px]">
        {Array.from({ length: dots }, (_, i) => (
          <span
            key={i}
            className={cn(
              "rounded-full",
              large ? "h-2 w-2" : "h-1.5 w-1.5",
              i < room.occupiedBeds
                ? "bg-current"
                : "border border-current opacity-45",
            )}
          />
        ))}
        {room.capacity > maxDots && (
          <span className="text-[9px] font-semibold leading-none opacity-75">
            +{room.capacity - maxDots}
          </span>
        )}
      </div>
    </button>
  );
});

export function BuildingElevation({
  building,
  ar,
  large,
  selectedRoomId,
  isVisible,
  onSelectRoom,
}: Props) {
  const { stats } = building;
  const name = ar ? building.nameAr || building.nameEn : building.nameEn;
  const floorsWithRooms = building.floors.filter((f) => f.rooms.length > 0);

  return (
    <section className="overflow-hidden rounded-2xl border bg-card shadow-sm">
      {/* Header */}
      <header className="flex flex-wrap items-center gap-4 border-b bg-gradient-to-b from-muted/60 to-transparent px-5 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Building2 className="h-5 w-5" />
          </div>
          <div>
            <h2
              className={cn(
                "font-bold leading-tight",
                large ? "text-xl" : "text-lg",
              )}
            >
              {name}
            </h2>
            <p className="text-xs text-muted-foreground">
              {floorsWithRooms.length} {ar ? "أدوار" : "floors"} · {stats.rooms}{" "}
              {ar ? "غرفة" : "rooms"} · {stats.beds} {ar ? "سرير" : "beds"}
            </p>
          </div>
        </div>
        <div className="ms-auto flex min-w-[220px] flex-1 items-center gap-4 sm:max-w-sm">
          <div className="flex-1 space-y-1.5">
            <div className="flex justify-between text-[11px] text-muted-foreground">
              <span>
                {stats.occupiedBeds}/{stats.beds}{" "}
                {ar ? "سرير مشغول" : "beds taken"}
              </span>
              <span>
                {stats.byState.vacant} {ar ? "غرفة شاغرة" : "vacant rooms"}
              </span>
            </div>
            <StateBar byState={stats.byState} total={stats.rooms} />
          </div>
          <div className="text-end">
            <div
              className={cn(
                "font-extrabold tabular-nums leading-none text-primary",
                large ? "text-4xl" : "text-3xl",
              )}
            >
              {stats.occupancyPct}%
            </div>
            <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
              {ar ? "إشغال" : "occupancy"}
            </div>
          </div>
        </div>
      </header>

      {/* Elevation: roof, floors (top → ground), ground line */}
      <div className="px-4 pb-5 pt-4 sm:px-6">
        {building.floors.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            {ar
              ? "لا توجد أدوار أو غرف مسجلة لهذا المبنى"
              : "No floors or rooms recorded for this building"}
          </p>
        ) : (
          <div className="mx-auto w-full">
            <div
              aria-hidden
              className="mx-6 h-3 rounded-t-md bg-gradient-to-b from-slate-400 to-slate-300 dark:from-slate-600 dark:to-slate-700"
              style={{ clipPath: "polygon(2% 0, 98% 0, 100% 100%, 0 100%)" }}
            />
            <div className="overflow-hidden rounded-b-sm border-x-4 border-slate-300 bg-slate-50/60 dark:border-slate-700 dark:bg-slate-900/30">
              {building.floors.map((floor, idx) => {
                const fs = computeStats(floor.rooms);
                return (
                  <div
                    key={floor.key}
                    className={cn(
                      "flex items-stretch",
                      idx > 0 &&
                        "border-t-2 border-slate-200 dark:border-slate-700/70",
                    )}
                  >
                    <div
                      className={cn(
                        "flex shrink-0 flex-col items-center justify-center gap-0.5 border-e bg-muted/70 px-2 text-center",
                        large ? "w-24" : "w-20",
                      )}
                      title={
                        floor.derived
                          ? ar
                            ? "الدور مستنتج من أرقام الغرف"
                            : "Floor inferred from room numbers"
                          : undefined
                      }
                    >
                      <span
                        className={cn(
                          "font-semibold leading-tight",
                          large ? "text-sm" : "text-xs",
                        )}
                      >
                        {floorDisplay(floor.label, floor.derived, ar)}
                        {floor.derived && " *"}
                      </span>
                      {fs.beds > 0 && (
                        <span className="text-[10px] tabular-nums text-muted-foreground">
                          {fs.occupancyPct}%
                        </span>
                      )}
                    </div>
                    <div
                      className={cn(
                        "flex min-h-[70px] flex-1 flex-wrap content-center gap-2",
                        large ? "p-3" : "p-2.5",
                      )}
                    >
                      {floor.rooms.length === 0 ? (
                        <span className="self-center text-xs text-muted-foreground">
                          {ar ? "لا توجد غرف" : "No rooms"}
                        </span>
                      ) : (
                        floor.rooms.map((room) => (
                          <RoomTile
                            key={room.id}
                            room={room}
                            ar={ar}
                            large={large}
                            selected={room.id === selectedRoomId}
                            dimmed={!isVisible(room)}
                            onSelect={onSelectRoom}
                          />
                        ))
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            <div
              aria-hidden
              className="-mx-2 h-2.5 rounded-full bg-gradient-to-r from-stone-300 via-stone-400 to-stone-300 dark:from-stone-700 dark:via-stone-600 dark:to-stone-700"
            />
          </div>
        )}
      </div>
    </section>
  );
}
