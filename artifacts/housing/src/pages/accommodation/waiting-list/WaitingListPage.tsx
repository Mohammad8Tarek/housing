// Employees waiting for a bed. The server says which of them a suitable bed
// is free for right now (api-server/src/lib/bed-waiting-list.ts); housing them
// is done on the Room Assignment screen, opened with the person and bed picked.
import { useEffect, useState } from "react";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useLocation } from "wouter";
import { BedDouble, ListPlus, UserMinus } from "lucide-react";
import { toast } from "sonner";
import { customFetch } from "@workspace/api-client-react";
import { useLanguage } from "@/context/LanguageContext";
import { useProperty } from "@/context/PropertyContext";
import { formatDate } from "@/lib/date-utils";
import { getPropertySlug } from "@/lib/property-slug";
import { DataPagination } from "@/components/DataPagination";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DebouncedSearchInput } from "@/components/ui/debounced-search-input";
import {
  EmptyState,
  ErrorState,
  TableSkeleton,
} from "@/components/ui/page-states";
import { PermissionGate } from "@/components/ui/permission-gate";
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
import { AddToWaitingListDialog } from "./AddToWaitingListDialog";
import {
  bedLabel,
  requestError,
  type WaitingListResponse,
  type WaitingListRow,
} from "./types";

/** Whole days since `iso`. */
function daysWaiting(iso: string): number {
  return Math.max(
    0,
    Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000),
  );
}

export default function WaitingListPage() {
  const { activePropertyId, properties, setActivePropertyId } = useProperty();
  const { language } = useLanguage();
  const ar = language === "ar";
  const queryClient = useQueryClient();
  const [, setLocation] = useLocation();
  const allMode = activePropertyId === "all";

  const [status, setStatus] = useState<"WAITING" | "CLOSED">("WAITING");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<WaitingListRow | null>(null);
  const open = status === "WAITING";

  useEffect(() => {
    setPage(1);
  }, [activePropertyId, status, search]);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: [
      "/api/bed-waiting-list",
      activePropertyId,
      status,
      search,
      page,
      pageSize,
    ],
    queryFn: () => {
      const qs = new URLSearchParams({
        propertyId: String(activePropertyId),
        status,
        page: String(page),
        limit: String(pageSize),
      });
      if (search.trim()) qs.set("search", search.trim());
      return customFetch<WaitingListResponse>(`/api/bed-waiting-list?${qs}`);
    },
    enabled: !!activePropertyId,
    placeholderData: keepPreviousData,
    // A bed can be freed by a screen that does not notify this one.
    refetchInterval: 30_000,
  });
  const rows = data?.data ?? [];

  const house = (row: WaitingListRow) => {
    if (!row.match) return;
    const qs = new URLSearchParams({
      profile: String(row.profileId),
      roomId: String(row.match.roomId),
    });
    if (row.match.bedNumber) qs.set("bed", String(row.match.bedNumber));
    // From All Properties, switch to the hotel the person waits in.
    const property = properties.find((p) => p.id === row.propertyId);
    if (allMode) setActivePropertyId(row.propertyId);
    setLocation(
      `/${getPropertySlug(property ?? { id: row.propertyId })}/accommodation/room-assignment?${qs}`,
    );
  };

  const remove = async () => {
    if (!removing) return;
    try {
      await customFetch(
        `/api/bed-waiting-list/${removing.id}?propertyId=${removing.propertyId}`,
        { method: "DELETE" },
      );
      toast.success(
        ar ? "تمت الإزالة من قائمة الانتظار" : "Removed from the waiting list",
      );
    } catch (e) {
      toast.error(requestError(e, ar));
    } finally {
      setRemoving(null);
      queryClient.invalidateQueries({ queryKey: ["/api/bed-waiting-list"] });
      queryClient.invalidateQueries({ queryKey: ["/api/notifications"] });
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <BedDouble className="w-6 h-6 text-primary" />
            {ar ? "قائمة انتظار الأسرّة" : "Bed Waiting List"}
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {ar
              ? "الأقدم في الانتظار أولاً، والجرس بينبهك لما سرير مناسب يفضى."
              : "Longest wait first. The bell alerts you when a suitable bed is free."}
          </p>
        </div>
        <PermissionGate module="accommodation" action="create">
          <Button
            onClick={() => setAdding(true)}
            disabled={typeof activePropertyId !== "number"}
            title={
              allMode
                ? ar
                  ? "اختار فندق الأول"
                  : "Choose a hotel first"
                : undefined
            }
            className="gap-2"
          >
            <ListPlus className="w-4 h-4" />
            {ar ? "إضافة موظف" : "Add Employee"}
          </Button>
        </PermissionGate>
      </div>

      <div className="flex gap-3 flex-wrap items-center">
        <DebouncedSearchInput
          className="flex-1 min-w-[200px]"
          placeholder={
            ar
              ? "بحث بالاسم أو الكود أو القسم..."
              : "Search by name, code or department..."
          }
          value={search}
          onDebouncedChange={setSearch}
        />
        <Select
          value={status}
          onValueChange={(v) => setStatus(v as "WAITING" | "CLOSED")}
        >
          <SelectTrigger className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="WAITING">
              {ar ? "في الانتظار" : "Waiting"}
            </SelectItem>
            <SelectItem value="CLOSED">
              {ar ? "انتهى انتظارهم" : "No longer waiting"}
            </SelectItem>
          </SelectContent>
        </Select>
        {open && !!data?.readyCount && (
          <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">
            {ar
              ? `${data.readyCount} ليهم سرير دلوقتي`
              : `${data.readyCount} can be housed now`}
          </Badge>
        )}
      </div>

      {isLoading ? (
        <TableSkeleton rows={6} columns={5} />
      ) : error ? (
        <ErrorState
          message={requestError(error, ar)}
          onRetry={() => refetch()}
        />
      ) : (
        <div className="border rounded-lg bg-card overflow-x-auto">
          {rows.length === 0 ? (
            <EmptyState
              icon={
                <BedDouble className="w-8 h-8 text-muted-foreground opacity-60" />
              }
              title={
                open
                  ? ar
                    ? "مفيش حد في الانتظار"
                    : "Nobody is waiting"
                  : ar
                    ? "مفيش سجلات"
                    : "No records"
              }
            />
          ) : (
            <Table className="table-fixed min-w-[760px]">
              <TableHeader>
                <TableRow className="bg-muted/30">
                  <TableHead className="w-[26%]">
                    {ar ? "الموظف" : "Employee"}
                  </TableHead>
                  <TableHead className="w-[20%]">
                    {ar ? "القسم والدرجة" : "Department & Level"}
                  </TableHead>
                  <TableHead className="w-[16%]">
                    {ar ? "مسجل من" : "Waiting Since"}
                  </TableHead>
                  <TableHead className="w-[24%]">
                    {open
                      ? ar
                        ? "السرير المناسب"
                        : "Suitable Bed"
                      : ar
                        ? "النتيجة"
                        : "Result"}
                  </TableHead>
                  {open && (
                    <TableHead className="w-[14%] text-center">
                      {ar ? "إجراءات" : "Actions"}
                    </TableHead>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={`${r.propertyId}-${r.id}`}>
                    <TableCell>
                      <p className="font-medium text-sm truncate">
                        {ar ? r.nameAr : r.name}
                      </p>
                      <p className="text-xs text-muted-foreground truncate">
                        {[r.profileCode, allMode && r.propertyName]
                          .filter(Boolean)
                          .join(" • ")}
                      </p>
                      {r.notes && (
                        <p className="text-xs truncate" title={r.notes}>
                          {r.notes}
                        </p>
                      )}
                    </TableCell>
                    <TableCell>
                      <p className="text-sm truncate">
                        {(ar && r.departmentAr) || r.department || "—"}
                      </p>
                      <p className="text-xs text-muted-foreground truncate">
                        {[
                          (ar && r.jobTitleAr) || r.jobTitle,
                          r.level &&
                            (ar ? `درجة ${r.level}` : `Level ${r.level}`),
                        ]
                          .filter(Boolean)
                          .join(" • ")}
                      </p>
                    </TableCell>
                    <TableCell>
                      <p className="text-sm">{formatDate(r.createdAt)}</p>
                      <p className="text-xs text-muted-foreground truncate">
                        {open
                          ? ar
                            ? `منتظر ${daysWaiting(r.createdAt)} يوم`
                            : `${daysWaiting(r.createdAt)} day(s)`
                          : r.createdBy}
                      </p>
                    </TableCell>
                    <TableCell>
                      {open ? (
                        <WaitingResult row={r} ar={ar} />
                      ) : (
                        <ClosedResult row={r} ar={ar} />
                      )}
                    </TableCell>
                    {open && (
                      <TableCell>
                        <div className="flex items-center justify-center gap-1">
                          {r.match && (
                            <PermissionGate
                              module="accommodation"
                              action="create"
                            >
                              <Button size="sm" onClick={() => house(r)}>
                                {ar ? "تسكين" : "House"}
                              </Button>
                            </PermissionGate>
                          )}
                          <PermissionGate
                            anyPermission={[
                              ["accommodation", "create"],
                              ["accommodation", "edit"],
                            ]}
                          >
                            <Button
                              size="icon"
                              variant="ghost"
                              onClick={() => setRemoving(r)}
                              title={
                                ar ? "إزالة من القائمة" : "Remove from the list"
                              }
                            >
                              <UserMinus className="w-4 h-4" />
                            </Button>
                          </PermissionGate>
                        </div>
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <DataPagination
            total={data?.pagination.total ?? 0}
            pageSize={pageSize}
            onPageSizeChange={(n) => {
              setPageSize(n);
              setPage(1);
            }}
            currentPage={page}
            onPageChange={setPage}
          />
        </div>
      )}

      {typeof activePropertyId === "number" && (
        <AddToWaitingListDialog
          open={adding}
          onOpenChange={setAdding}
          propertyId={activePropertyId}
        />
      )}

      <AlertDialog
        open={!!removing}
        onOpenChange={(v) => !v && setRemoving(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {ar
                ? "إزالة من قائمة الانتظار؟"
                : "Remove from the waiting list?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {ar
                ? `مش هيوصلك تنبيه تاني لـ ${removing?.nameAr ?? ""} لما سرير يفضى.`
                : `You will no longer be alerted when a bed is free for ${removing?.name ?? ""}.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{ar ? "رجوع" : "Back"}</AlertDialogCancel>
            <AlertDialogAction onClick={remove}>
              {ar ? "إزالة" : "Remove"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function WaitingResult({ row, ar }: { row: WaitingListRow; ar: boolean }) {
  if (row.block) {
    const text = ar ? row.block.ar : row.block.en;
    return (
      <p
        className="text-xs text-rose-600 dark:text-rose-400 line-clamp-2"
        title={text}
      >
        {text}
      </p>
    );
  }
  if (!row.match) {
    return (
      <span className="text-sm text-muted-foreground">
        {ar ? "مفيش لسه" : "None yet"}
      </span>
    );
  }
  const notes = [
    row.match.buildingName,
    row.match.needsCleaning && (ar ? "محتاجة تنظيف" : "Needs cleaning"),
    row.match.singleOccupant &&
      (ar
        ? "فيها ساكن واحد، محتاجة صلاحية"
        : "One resident inside, needs permission"),
  ].filter(Boolean) as string[];
  return (
    <>
      <p className="text-sm font-medium text-emerald-700 dark:text-emerald-400 truncate">
        {bedLabel(row.match, ar)}
      </p>
      <p
        className="text-xs text-muted-foreground line-clamp-2"
        title={notes.join(" • ")}
      >
        {notes.join(" • ")}
      </p>
    </>
  );
}

function ClosedResult({ row, ar }: { row: WaitingListRow; ar: boolean }) {
  const housed = row.status === "HOUSED";
  return (
    <>
      <p className="text-sm truncate">
        {housed
          ? `${ar ? "اتسكن" : "Housed"}${row.housedRoom ? `: ${row.housedRoom}` : ""}`
          : ar
            ? "اتشال من القائمة"
            : "Removed"}
      </p>
      <p className="text-xs text-muted-foreground truncate">
        {[formatDate(row.closedAt), !housed && row.closedBy]
          .filter(Boolean)
          .join(" • ")}
      </p>
    </>
  );
}
