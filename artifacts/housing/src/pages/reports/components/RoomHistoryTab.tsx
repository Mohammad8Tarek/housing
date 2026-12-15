// Room & bed history report: every stay, filterable by hotel, building, room,
// employee, dates and type (In House / Room Move / Property Move / Checked
// Out / policy exception), with the recorded reason and who did it.
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { History, RefreshCw } from "lucide-react";
import { loadStyledXlsx, writeSunriseWorkbook } from "@/lib/xlsx-brand";
import { formatDate, getExportFileName } from "@/lib/date-utils";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { DateInput } from "@/components/ui/date-input";
import { DebouncedSearchInput } from "@/components/ui/debounced-search-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { DataPagination } from "@/components/DataPagination";
import {
  STAY_TYPE_STYLES,
  fetchAllStayHistory,
  fetchStayHistory,
  stayDepartment,
  stayDoneBy,
  stayEnd,
  stayJobTitle,
  stayNames,
  stayReason,
  stayType,
  stayTypeLabel,
  type StayHistoryFilters,
} from "@/lib/stay-history";

interface RoomHistoryTabProps {
  ar: boolean;
  activePropertyId?: number | string | null;
  properties?: any[];
  buildings?: any[];
  rooms?: any[];
  onRegisterExport?: (actions: {
    exportExcel?: () => void;
    exportPDF?: () => void;
  }) => void;
}

const TYPES: { value: string; ar: string; en: string }[] = [
  { value: "all", ar: "كل الحركات", en: "All" },
  { value: "ACTIVE", ar: "ساكن حالياً", en: "In House" },
  { value: "ROOM_MOVE", ar: "نقل غرفة", en: "Room Move" },
  { value: "PROPERTY_MOVE", ar: "نقل فندق", en: "Property Move" },
  { value: "CHECKED_OUT", ar: "مغادرة", en: "Checked Out" },
  { value: "POLICY_EXCEPTION", ar: "مخالف للسياسة", en: "Policy exception" },
];

export function RoomHistoryTab({
  ar,
  activePropertyId,
  properties = [],
  buildings = [],
  rooms = [],
  onRegisterExport,
}: RoomHistoryTabProps) {
  // All Properties mode starts on every hotel; otherwise the active one.
  const firstProp =
    activePropertyId === "all"
      ? "all"
      : activePropertyId
        ? String(activePropertyId)
        : properties[0]
          ? String(properties[0].id)
          : "";
  const [propertyId, setPropertyId] = useState<string>(firstProp);
  const [buildingId, setBuildingId] = useState("all");
  const [roomId, setRoomId] = useState("all");
  const [type, setType] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  useEffect(() => {
    if (!propertyId && firstProp) setPropertyId(firstProp);
  }, [firstProp, propertyId]);
  // Follow the property switcher: when the active property changes while the
  // report is open, start again from that property.
  useEffect(() => {
    if (!firstProp) return;
    setPropertyId(firstProp);
    setBuildingId("all");
    setRoomId("all");
    setPage(1);
  }, [activePropertyId]);

  const allHotels = propertyId === "all";
  const inProperty = (x: any) =>
    x?.propertyId == null || String(x.propertyId) === propertyId;
  const buildingOptions = useMemo(
    () => buildings.filter(inProperty),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [buildings, propertyId],
  );
  const roomOptions = useMemo(
    () =>
      rooms
        .filter(inProperty)
        .filter(
          (r: any) =>
            buildingId === "all" || String(r.buildingId) === buildingId,
        )
        .sort((a: any, b: any) =>
          String(a.roomNumber).localeCompare(String(b.roomNumber), undefined, {
            numeric: true,
          }),
        ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rooms, propertyId, buildingId],
  );

  // Building and room ids belong to one hotel, so they only filter there.
  const filters: StayHistoryFilters = {
    propertyId,
    buildingId: allHotels ? "all" : buildingId,
    roomId: allHotels ? "all" : roomId,
    type,
    from,
    to,
    search,
  };

  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: ["room-history-report", filters, page, pageSize],
    queryFn: () => fetchStayHistory({ ...filters, page, limit: pageSize }),
    enabled: !!propertyId,
  });
  const rows = data?.data ?? [];
  const total = data?.total ?? 0;

  const propLabel = (id: unknown) => {
    const p = properties.find((x) => String(x.id) === String(id));
    return p?.displayName || p?.name || "";
  };
  const propName = allHotels ? "All_Properties" : propLabel(propertyId);

  const toSheetRow = (r: any, i: number) => {
    const names = stayNames(r);
    return {
      "#": i + 1,
      [ar ? "الفندق" : "Property"]:
        r.propertyName || propLabel(r.propertyId) || "—",
      [ar ? "الاسم" : "Name"]: ar ? names.ar : names.en,
      [ar ? "الاسم بالإنجليزية" : "Name (AR)"]: ar ? names.en : names.ar,
      [ar ? "كود الموظف" : "Staff ID"]: r.profileCode || "—",
      [ar ? "القسم" : "Department"]: stayDepartment(r, ar),
      [ar ? "الوظيفة" : "Job Title"]: stayJobTitle(r, ar),
      [ar ? "المبنى" : "Building"]: r.buildingName || "—",
      [ar ? "الغرفة" : "Room"]: r.roomNumber || "—",
      [ar ? "السرير" : "Bed"]: r.isEntireRoom
        ? ar
          ? "الغرفة كاملة"
          : "Whole room"
        : (r.bedNumber ?? "—"),
      [ar ? "الدخول" : "Check-in"]: formatDate(r.checkInDate),
      [ar ? "الخروج" : "Check-out"]: formatDate(stayEnd(r)),
      [ar ? "الحالة" : "Status"]: stayTypeLabel(r, ar),
      [ar ? "نُقل إلى" : "Moved to"]: r.movedTo || "—",
      [ar ? "السبب" : "Reason"]: stayReason(r, ar),
      [ar ? "بواسطة" : "By"]: stayDoneBy(r, ar),
      [ar ? "ملاحظات" : "Notes"]: r.notes || "—",
    };
  };

  const exportExcel = async () => {
    if (!propertyId) return;
    try {
      const all = await fetchAllStayHistory(filters);
      if (!all.length) {
        toast.warning(ar ? "لا توجد بيانات للتصدير" : "Nothing to export");
        return;
      }
      const XLSX = await loadStyledXlsx();
      const ws = XLSX.utils.json_to_sheet(all.map(toSheetRow));
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Room History");
      await writeSunriseWorkbook(
        wb,
        getExportFileName(`Room_Bed_History_${propName || propertyId}`, "xlsx"),
        { rtl: ar },
      );
    } catch {
      toast.error(ar ? "تعذر التصدير" : "Export failed");
    }
  };

  useEffect(() => {
    onRegisterExport?.({ exportExcel });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    onRegisterExport,
    ar,
    propertyId,
    buildingId,
    roomId,
    type,
    from,
    to,
    search,
  ]);

  const reset = () => {
    setBuildingId("all");
    setRoomId("all");
    setType("all");
    setFrom("");
    setTo("");
    setSearch("");
    setPage(1);
  };
  const set =
    <T,>(fn: (v: T) => void) =>
    (v: T) => {
      fn(v);
      setPage(1);
    };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border bg-card p-4 shadow-xs space-y-3">
        <div className="flex items-center gap-2 font-semibold">
          <History className="w-4 h-4 text-indigo-500" />
          {ar ? "سجل الغرف والأسرة" : "Room & Bed History"}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">
              {ar ? "الفندق" : "Property"}
            </Label>
            <Select
              value={propertyId}
              onValueChange={set((v: string) => {
                setPropertyId(v);
                setBuildingId("all");
                setRoomId("all");
              })}
            >
              <SelectTrigger className="text-xs h-9">
                <SelectValue placeholder={ar ? "اختار فندق" : "Pick a hotel"} />
              </SelectTrigger>
              <SelectContent>
                {properties.length > 1 && (
                  <SelectItem value="all">
                    {ar ? "كل الفنادق" : "All properties"}
                  </SelectItem>
                )}
                {properties.map((p) => (
                  <SelectItem key={p.id} value={String(p.id)}>
                    {p.displayName || p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">
              {ar ? "المبنى" : "Building"}
            </Label>
            <Select
              value={allHotels ? "all" : buildingId}
              disabled={allHotels}
              onValueChange={set((v: string) => {
                setBuildingId(v);
                setRoomId("all");
              })}
            >
              <SelectTrigger className="text-xs h-9">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">
                  {ar ? "كل المباني" : "All buildings"}
                </SelectItem>
                {buildingOptions.map((b: any) => (
                  <SelectItem key={b.id} value={String(b.id)}>
                    {b.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">
              {ar ? "الغرفة" : "Room"}
            </Label>
            <Select
              value={allHotels ? "all" : roomId}
              disabled={allHotels}
              onValueChange={set(setRoomId)}
            >
              <SelectTrigger className="text-xs h-9">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">
                  {ar ? "كل الغرف" : "All rooms"}
                </SelectItem>
                {roomOptions.map((r: any) => (
                  <SelectItem key={r.id} value={String(r.id)}>
                    {r.roomNumber}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">
              {ar ? "الحالة / الحركة" : "Status / move"}
            </Label>
            <Select value={type} onValueChange={set(setType)}>
              <SelectTrigger className="text-xs h-9">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TYPES.map((t) => (
                  <SelectItem key={t.value} value={t.value}>
                    {ar ? t.ar : t.en}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">
              {ar ? "من تاريخ" : "From"}
            </Label>
            <DateInput
              value={from}
              onChange={set(setFrom)}
              className="text-xs h-9"
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">
              {ar ? "إلى تاريخ" : "To"}
            </Label>
            <DateInput
              value={to}
              onChange={set(setTo)}
              className="text-xs h-9"
            />
          </div>
        </div>
        <div className="flex flex-col sm:flex-row gap-2">
          <div className="flex-1">
            <DebouncedSearchInput
              value={search}
              onDebouncedChange={set(setSearch)}
              delay={300}
              placeholder={
                ar
                  ? "ابحث باسم الموظف أو كوده أو رقم الغرفة..."
                  : "Search by employee name, staff ID or room..."
              }
            />
          </div>
          <Button
            variant="outline"
            size="sm"
            className="h-9 text-xs"
            onClick={reset}
          >
            <RefreshCw className="w-3.5 h-3.5 me-1" />
            {ar ? "إعادة ضبط" : "Reset"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-9 text-xs"
            onClick={() => refetch()}
            disabled={isFetching}
          >
            {ar ? "تحديث" : "Refresh"}
          </Button>
        </div>
      </div>

      <div className="rounded-2xl border bg-card shadow-xs overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/30">
              {allHotels && <TableHead>{ar ? "الفندق" : "Property"}</TableHead>}
              <TableHead>{ar ? "الموظف" : "Employee"}</TableHead>
              <TableHead>{ar ? "الكود" : "Code"}</TableHead>
              <TableHead>{ar ? "القسم" : "Department"}</TableHead>
              <TableHead>{ar ? "الغرفة / السرير" : "Room / Bed"}</TableHead>
              <TableHead>{ar ? "الدخول" : "Check-in"}</TableHead>
              <TableHead>{ar ? "الخروج" : "Check-out"}</TableHead>
              <TableHead>{ar ? "الحالة" : "Status"}</TableHead>
              <TableHead>{ar ? "السبب" : "Reason"}</TableHead>
              <TableHead>{ar ? "بواسطة" : "By"}</TableHead>
              <TableHead>{ar ? "ملاحظات" : "Notes"}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!propertyId ? (
              <TableRow>
                <TableCell
                  colSpan={allHotels ? 11 : 10}
                  className="text-center py-8"
                >
                  {ar ? "اختار فندق" : "Pick a hotel"}
                </TableCell>
              </TableRow>
            ) : isLoading ? (
              <TableRow>
                <TableCell
                  colSpan={allHotels ? 11 : 10}
                  className="text-center py-8 text-muted-foreground"
                >
                  {ar ? "جاري التحميل..." : "Loading..."}
                </TableCell>
              </TableRow>
            ) : !rows.length ? (
              <TableRow>
                <TableCell
                  colSpan={allHotels ? 11 : 10}
                  className="text-center py-8 text-muted-foreground"
                >
                  {ar ? "مفيش سجلات بالفلاتر دي" : "No records match"}
                </TableCell>
              </TableRow>
            ) : (
              rows.map((r: any) => {
                const names = stayNames(r);
                return (
                  <TableRow
                    key={`${r.propertyId}-${r.id}`}
                    className="align-top"
                  >
                    {allHotels && (
                      <TableCell className="text-xs font-medium whitespace-nowrap">
                        {r.propertyName || propLabel(r.propertyId) || "—"}
                      </TableCell>
                    )}
                    <TableCell className="min-w-[160px] font-medium">
                      <div>{ar ? names.ar : names.en}</div>
                      {names.ar !== names.en && (
                        <div className="text-xs text-muted-foreground">
                          {ar ? names.en : names.ar}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {r.profileCode || "—"}
                    </TableCell>
                    <TableCell className="text-xs">
                      {stayDepartment(r, ar)}
                    </TableCell>
                    <TableCell className="text-xs whitespace-nowrap">
                      {[r.buildingName, r.roomNumber]
                        .filter(Boolean)
                        .join(" - ")}
                      {r.isEntireRoom
                        ? ar
                          ? " (الغرفة كاملة)"
                          : " (whole room)"
                        : r.bedNumber
                          ? ar
                            ? ` · سرير ${r.bedNumber}`
                            : ` · bed ${r.bedNumber}`
                          : ""}
                    </TableCell>
                    <TableCell className="text-xs whitespace-nowrap">
                      {formatDate(r.checkInDate)}
                    </TableCell>
                    <TableCell className="text-xs whitespace-nowrap">
                      {formatDate(stayEnd(r))}
                    </TableCell>
                    <TableCell>
                      <span
                        className={`px-2 py-0.5 rounded-full text-xs font-semibold whitespace-nowrap ${STAY_TYPE_STYLES[stayType(r)]}`}
                      >
                        {stayTypeLabel(r, ar)}
                      </span>
                      {r.movedTo && (
                        <div className="text-[11px] text-muted-foreground mt-1">
                          {ar ? "إلى: " : "To: "}
                          {r.movedTo}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-xs min-w-[180px] whitespace-pre-wrap">
                      {stayReason(r, ar)}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground min-w-[120px]">
                      {stayDoneBy(r, ar)}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground min-w-[200px] whitespace-pre-wrap break-words">
                      {r.notes || "—"}
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
        <div className="p-3 border-t">
          <DataPagination
            total={total}
            pageSize={pageSize}
            currentPage={page}
            onPageChange={setPage}
            onPageSizeChange={(n) => {
              setPageSize(n);
              setPage(1);
            }}
          />
        </div>
      </div>
    </div>
  );
}
