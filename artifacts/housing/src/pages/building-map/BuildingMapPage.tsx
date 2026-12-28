// Interactive building map: every building drawn floor by floor, every room
// coloured by its state, click a room to see who lives there. Built to be shown
// on a big screen (presentation mode = browser full screen, larger tiles,
// refreshes every minute).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BedDouble,
  Building2,
  Clock,
  Info,
  Map as MapIcon,
  Maximize2,
  Minimize2,
  RefreshCw,
  Search,
  Wrench,
  X,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { useProperty } from "@/context/PropertyContext";
import { usePermission } from "@/hooks/use-permission";
import { useAllRows } from "@/lib/use-all-rows";
import { todayISO } from "@/lib/date-utils";
import { getPropertySlug } from "@/lib/property-slug";
import { cn } from "@/lib/utils";
import {
  CHECKOUT_SOON_DAYS,
  MAP_ROOM_STATES,
  buildBuildingMap,
  mergeStats,
  roomIdFromSearch,
  roomMatchesQuery,
  scopeCoversProperty,
  type MapRoom,
  type MapRoomState,
} from "./model";
import { STATE_STYLE, stateLabel } from "./state-style";
import { BuildingElevation, StateBar } from "./components/BuildingElevation";
import { RoomPanel } from "./components/RoomPanel";

const REFRESH_MS = 60_000;

function OccupancyRing({ pct, size = 64 }: { pct: number; size?: number }) {
  const r = (size - 8) / 2;
  const c = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} className="-rotate-90" aria-hidden>
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        strokeWidth={7}
        className="fill-none stroke-muted"
      />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        strokeWidth={7}
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - Math.min(100, Math.max(0, pct)) / 100)}
        className="fill-none stroke-primary transition-[stroke-dashoffset] duration-700"
      />
    </svg>
  );
}

function Kpi({
  icon: Icon,
  label,
  value,
  sub,
  tone,
}: {
  icon: typeof BedDouble;
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  tone: string;
}) {
  return (
    <div className="flex items-center gap-3 rounded-2xl border bg-card p-4 shadow-xs">
      <div
        className={cn(
          "flex h-11 w-11 shrink-0 items-center justify-center rounded-xl",
          tone,
        )}
      >
        <Icon className="h-5 w-5" />
      </div>
      <div className="min-w-0">
        <p className="truncate text-xs text-muted-foreground">{label}</p>
        <p className="text-2xl font-extrabold leading-tight tabular-nums">
          {value}
        </p>
        {sub && (
          <p className="truncate text-[11px] text-muted-foreground">{sub}</p>
        )}
      </div>
    </div>
  );
}

export default function BuildingMapPage() {
  const { language } = useLanguage();
  const ar = language === "ar";
  const { user } = useAuth();
  const { activePropertyId, properties, isSuperAdmin, setActivePropertyId } =
    useProperty();
  const { can } = usePermission();
  const residentsVisible = can("accommodation", "view");

  // The map always shows one property. Users with several can switch here
  // without changing the property chosen for the rest of the app.
  const [propertyId, setPropertyId] = useState<number | null>(
    typeof activePropertyId === "number" ? activePropertyId : null,
  );
  useEffect(() => {
    if (typeof activePropertyId === "number") setPropertyId(activePropertyId);
    else if (propertyId == null && properties.length > 0)
      setPropertyId(properties[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePropertyId, properties]);

  // can() answers for the app's chosen property; the map may show another one.
  const canOpenProfiles =
    can("profiles", "view") &&
    (isSuperAdmin ||
      scopeCoversProperty(
        (user as any)?.permissionScopes,
        "profiles",
        "view",
        propertyId,
      ));

  const enabled = propertyId != null;
  const params = { propertyId: propertyId ?? undefined };
  const bQ = useAllRows("/api/buildings", params, { enabled });
  const fQ = useAllRows("/api/floors", params, { enabled });
  const rQ = useAllRows("/api/rooms", params, {
    enabled,
    refetchInterval: REFRESH_MS,
  });
  const aQ = useAllRows(
    "/api/assignments",
    { ...params, status: "ACTIVE" },
    { enabled: enabled && residentsVisible, refetchInterval: REFRESH_MS },
  );

  const [buildingFilter, setBuildingFilter] = useState<number | "all">("all");
  const [hiddenStates, setHiddenStates] = useState<Set<MapRoomState>>(
    () => new Set(),
  );
  const [query, setQuery] = useState("");
  // Coming back from a profile, the address names the room to reopen.
  const [selectedRoomId, setSelectedRoomId] = useState<number | null>(() =>
    roomIdFromSearch(window.location.search),
  );

  const shownPropertyRef = useRef(propertyId);
  useEffect(() => {
    const previous = shownPropertyRef.current;
    shownPropertyRef.current = propertyId;
    // Only a real switch clears the choices, not the first property to load.
    if (previous == null || previous === propertyId) return;
    setBuildingFilter("all");
    setSelectedRoomId(null);
  }, [propertyId]);

  const today = todayISO();
  const map = useMemo(
    () =>
      buildBuildingMap({
        buildings: bQ.rows,
        floors: fQ.rows,
        rooms: rQ.rows,
        assignments: residentsVisible ? aQ.rows : null,
        todayISO: today,
      }),
    [bQ.rows, fQ.rows, rQ.rows, aQ.rows, residentsVisible, today],
  );

  const shown =
    buildingFilter === "all" ? map : map.filter((b) => b.id === buildingFilter);
  const stats = mergeStats(shown.map((b) => b.stats));

  const isVisible = useCallback(
    (room: MapRoom) =>
      !hiddenStates.has(room.state) && roomMatchesQuery(room, query),
    [hiddenStates, query],
  );
  const matchCount = useMemo(
    () =>
      query.trim()
        ? shown.reduce(
            (n, b) =>
              n +
              b.floors.reduce(
                (m, f) => m + f.rooms.filter((r) => isVisible(r)).length,
                0,
              ),
            0,
          )
        : null,
    [shown, isVisible, query],
  );

  const selected = useMemo(() => {
    if (selectedRoomId == null) return null;
    for (const b of map)
      for (const f of b.floors)
        for (const r of f.rooms)
          if (r.id === selectedRoomId)
            return { room: r, building: b, floor: f };
    return null;
  }, [map, selectedRoomId]);

  const toggleState = (s: MapRoomState) =>
    setHiddenStates((prev) => {
      const next = new Set(prev);
      if (next.has(s)) next.delete(s);
      else next.add(s);
      return next;
    });

  // Profile ids are per property, so the link names the property on the map and
  // the app follows it. Otherwise the same id would open in the other property.
  const mapSlug =
    propertyId != null
      ? getPropertySlug(
          properties.find((p) => p.id === propertyId) ?? { id: propertyId },
        )
      : "";
  const profileHref = (profileId: number) =>
    `/${mapSlug}/profiles/${profileId}`;
  const onOpenProfile = () => {
    // Leave the open room in the map's address so Back returns to it.
    window.history.replaceState(
      window.history.state,
      "",
      `/${mapSlug}/building-map?room=${selectedRoomId}`,
    );
    if (propertyId != null && propertyId !== activePropertyId)
      setActivePropertyId(propertyId);
  };

  // Presentation mode = the browser's full screen on this page only.
  const rootRef = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const onChange = () =>
      setFullscreen(document.fullscreenElement === rootRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void rootRef.current?.requestFullscreen?.();
  };

  const refreshing = rQ.isFetching || aQ.isFetching || bQ.isFetching;
  const refresh = () => {
    void bQ.refetch();
    void fQ.refetch();
    void rQ.refetch();
    if (residentsVisible) void aQ.refetch();
  };
  const updatedAt = rQ.dataUpdatedAt
    ? new Date(rQ.dataUpdatedAt).toLocaleTimeString(ar ? "ar-EG" : "en-GB", {
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;

  const loading = enabled && (bQ.isLoading || fQ.isLoading || rQ.isLoading);
  const error = bQ.error || fQ.error || rQ.error;
  const propertyName =
    properties.find((p) => p.id === propertyId)?.displayName ||
    properties.find((p) => p.id === propertyId)?.name ||
    "";

  if (!enabled && !loading) {
    return (
      <div className="p-8">
        <Alert>
          <Info className="h-4 w-4" />
          <AlertTitle>{ar ? "مطلوب" : "Required"}</AlertTitle>
          <AlertDescription>
            {ar ? "الرجاء اختيار فندق أولاً" : "Please select a hotel first"}
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      dir={ar ? "rtl" : "ltr"}
      className={cn(
        "space-y-5",
        fullscreen
          ? "h-full overflow-y-auto bg-background p-6 lg:p-8"
          : "p-4 sm:p-6",
      )}
    >
      {/* Title row */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-primary to-indigo-600 text-white shadow-md">
            <MapIcon className="h-5 w-5" />
          </div>
          <div>
            <h1
              className={cn(
                "font-extrabold tracking-tight",
                fullscreen ? "text-3xl" : "text-2xl",
              )}
            >
              {ar ? "خريطة المباني" : "Building Map"}
            </h1>
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
              </span>
              {propertyName && (
                <span className="font-medium text-foreground">
                  {propertyName}
                </span>
              )}
              {updatedAt && (
                <span>
                  · {ar ? "آخر تحديث" : "Updated"} {updatedAt}
                </span>
              )}
            </p>
          </div>
        </div>

        <div className="ms-auto flex flex-wrap items-center gap-2">
          {properties.length > 1 && (
            <select
              value={propertyId ?? ""}
              onChange={(e) => setPropertyId(Number(e.target.value))}
              className="h-9 rounded-md border bg-background px-3 text-sm shadow-xs"
              aria-label={ar ? "الفندق" : "Property"}
            >
              {properties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.displayName || p.name}
                </option>
              ))}
            </select>
          )}
          <Button
            variant="outline"
            size="sm"
            className="h-9 gap-1.5"
            onClick={refresh}
            disabled={refreshing}
          >
            <RefreshCw
              className={cn("h-4 w-4", refreshing && "animate-spin")}
            />
            {ar ? "تحديث" : "Refresh"}
          </Button>
          <Button size="sm" className="h-9 gap-1.5" onClick={toggleFullscreen}>
            {fullscreen ? (
              <Minimize2 className="h-4 w-4" />
            ) : (
              <Maximize2 className="h-4 w-4" />
            )}
            {fullscreen
              ? ar
                ? "إنهاء العرض"
                : "Exit presentation"
              : ar
                ? "وضع العرض"
                : "Presentation mode"}
          </Button>
        </div>
      </div>

      {error ? (
        <Alert variant="destructive">
          <Info className="h-4 w-4" />
          <AlertTitle>
            {ar ? "تعذر تحميل الخريطة" : "Couldn't load the map"}
          </AlertTitle>
          <AlertDescription>
            {ar ? "حاول التحديث بعد قليل." : "Try refreshing in a moment."}
          </AlertDescription>
        </Alert>
      ) : null}

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div className="col-span-2 flex items-center gap-4 rounded-2xl border bg-card p-4 shadow-xs lg:col-span-1">
          <div className="relative">
            <OccupancyRing
              pct={stats.occupancyPct}
              size={fullscreen ? 76 : 64}
            />
            <span className="absolute inset-0 flex items-center justify-center text-sm font-extrabold tabular-nums">
              {loading ? "…" : `${stats.occupancyPct}%`}
            </span>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">
              {ar ? "نسبة الإشغال" : "Occupancy"}
            </p>
            <p className="text-lg font-bold tabular-nums">
              {stats.occupiedBeds}/{stats.beds}
            </p>
            <p className="text-[11px] text-muted-foreground">
              {ar ? "سرير مشغول" : "beds taken"}
            </p>
          </div>
        </div>
        <Kpi
          icon={BedDouble}
          label={ar ? "أسرّة شاغرة" : "Vacant beds"}
          value={Math.max(0, stats.beds - stats.occupiedBeds)}
          sub={`${stats.byState.vacant} ${ar ? "غرفة شاغرة بالكامل" : "fully vacant rooms"}`}
          tone="bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
        />
        <Kpi
          icon={Clock}
          label={
            ar
              ? `مغادرات خلال ${CHECKOUT_SOON_DAYS} أيام`
              : `Check-outs in ${CHECKOUT_SOON_DAYS} days`
          }
          value={residentsVisible ? stats.checkoutsSoon : "—"}
          sub={`${stats.byState.checkout_soon} ${ar ? "غرفة" : "rooms"}`}
          tone="bg-amber-500/10 text-amber-600 dark:text-amber-400"
        />
        <Kpi
          icon={Wrench}
          label={ar ? "غرف في الصيانة" : "Rooms in maintenance"}
          value={stats.byState.maintenance}
          tone="bg-slate-500/10 text-slate-600 dark:text-slate-300"
        />
        <Kpi
          icon={Building2}
          label={ar ? "غرف بها سرير شاغر" : "Rooms with a free bed"}
          value={stats.byState.partial}
          sub={`${stats.byState.full} ${ar ? "غرفة مشغولة بالكامل" : "full rooms"}`}
          tone="bg-sky-500/10 text-sky-600 dark:text-sky-400"
        />
      </div>

      {/* Filters: buildings, legend (click to hide a state), search */}
      <div className="space-y-3 rounded-2xl border bg-card p-3 shadow-xs">
        <div className="flex flex-wrap items-center gap-2">
          <Building2 className="h-4 w-4 text-muted-foreground" />
          {[
            {
              id: "all" as const,
              label: ar ? "كل المباني" : "All buildings",
              pct: null as number | null,
            },
          ]
            .concat(
              map.map((b) => ({
                id: b.id as any,
                label: ar ? b.nameAr || b.nameEn : b.nameEn,
                pct: b.stats.occupancyPct,
              })),
            )
            .map((b) => (
              <button
                key={String(b.id)}
                type="button"
                onClick={() => setBuildingFilter(b.id)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors",
                  buildingFilter === b.id
                    ? "border-primary bg-primary text-primary-foreground shadow-sm"
                    : "bg-background hover:bg-muted",
                )}
              >
                {b.label}
                {b.pct != null && (
                  <span
                    className={cn(
                      "tabular-nums",
                      buildingFilter === b.id
                        ? "opacity-80"
                        : "text-muted-foreground",
                    )}
                  >
                    {b.pct}%
                  </span>
                )}
              </button>
            ))}
          <div className="relative ms-auto w-full sm:w-64">
            <Search className="pointer-events-none absolute start-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                residentsVisible
                  ? ar
                    ? "رقم غرفة أو اسم أو قسم…"
                    : "Room, name or department…"
                  : ar
                    ? "رقم الغرفة…"
                    : "Room number…"
              }
              className="h-9 ps-8 pe-8"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="absolute end-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
                aria-label={ar ? "مسح البحث" : "Clear search"}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t pt-3">
          <span className="text-xs font-medium text-muted-foreground">
            {ar ? "دليل الألوان:" : "Legend:"}
          </span>
          {MAP_ROOM_STATES.map((s) => {
            const off = hiddenStates.has(s);
            return (
              <button
                key={s}
                type="button"
                onClick={() => toggleState(s)}
                aria-pressed={!off}
                title={
                  ar
                    ? "اضغط لإخفاء أو إظهار هذه الحالة"
                    : "Click to hide or show this state"
                }
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border bg-background px-2.5 py-1 text-xs transition-all hover:bg-muted",
                  off && "opacity-40 line-through",
                )}
              >
                <span
                  className={cn("h-3 w-3 rounded-sm", STATE_STYLE[s].swatch)}
                  style={STATE_STYLE[s].pattern}
                />
                {stateLabel(s, ar)}
                <span className="font-semibold tabular-nums">
                  {stats.byState[s]}
                </span>
              </button>
            );
          })}
          {(hiddenStates.size > 0 || query) && (
            <button
              type="button"
              onClick={() => {
                setHiddenStates(new Set());
                setQuery("");
              }}
              className="text-xs font-medium text-primary hover:underline"
            >
              {ar ? "إظهار الكل" : "Show all"}
            </button>
          )}
          {matchCount != null && (
            <span className="ms-auto text-xs text-muted-foreground">
              {matchCount} {ar ? "غرفة مطابقة" : "matching rooms"}
            </span>
          )}
        </div>
        <StateBar
          byState={stats.byState}
          total={stats.rooms}
          className="h-1.5"
        />
      </div>

      {/* Buildings */}
      {loading ? (
        <div className="space-y-4">
          {[0, 1].map((i) => (
            <Skeleton key={i} className="h-72 w-full rounded-2xl" />
          ))}
        </div>
      ) : shown.length === 0 ? (
        <div className="rounded-2xl border border-dashed p-12 text-center text-sm text-muted-foreground">
          {ar
            ? "لا توجد مباني مسجلة لهذا الفندق"
            : "No buildings recorded for this property"}
        </div>
      ) : (
        <div className={cn("grid gap-5", selected && "lg:pe-[400px]")}>
          {shown.map((b) => (
            <BuildingElevation
              key={b.id}
              building={b}
              ar={ar}
              large={fullscreen}
              selectedRoomId={selectedRoomId}
              isVisible={isVisible}
              onSelectRoom={(r) =>
                setSelectedRoomId((cur) => (cur === r.id ? null : r.id))
              }
            />
          ))}
        </div>
      )}

      {!residentsVisible && !loading && (
        <p className="text-center text-[11px] text-muted-foreground">
          {ar
            ? "الألوان مبنية على عدد الأسرّة المشغولة، وأسماء السكان وتواريخ المغادرة تظهر لمن لديه صلاحية الإقامة."
            : "Colours use the occupied bed count. Resident names and check-out dates show for users with accommodation access."}
        </p>
      )}

      {selected && (
        <RoomPanel
          room={selected.room}
          buildingName={
            ar
              ? selected.building.nameAr || selected.building.nameEn
              : selected.building.nameEn
          }
          floorLabel={selected.floor.label}
          floorDerived={selected.floor.derived}
          ar={ar}
          residentsVisible={residentsVisible}
          canOpenProfiles={canOpenProfiles}
          profileHref={profileHref}
          onOpenProfile={onOpenProfile}
          onClose={() => setSelectedRoomId(null)}
        />
      )}
    </div>
  );
}
