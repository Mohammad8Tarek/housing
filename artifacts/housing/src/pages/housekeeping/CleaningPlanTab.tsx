// Today's cleaning plan: who cleans which room, and what is done. The worker
// finishes rooms from the employee portal; marking a room clean here or on the
// room status tab closes it too (api-server/src/lib/cleaning-plan.ts).
import { useEffect, useState } from "react";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  Brush,
  CheckCircle2,
  Share2,
  Smartphone,
  Undo2,
  UserMinus,
} from "lucide-react";
import { toast } from "sonner";
import { customFetch } from "@workspace/api-client-react";
import { useLanguage } from "@/context/LanguageContext";
import { usePermission } from "@/hooks/use-permission";
import { DataPagination } from "@/components/DataPagination";
import { Badge } from "@/components/ui/badge";
import { BulkActionBar } from "@/components/ui/bulk-action-bar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import {
  EmptyState,
  ErrorState,
  TableSkeleton,
} from "@/components/ui/page-states";
import { Progress } from "@/components/ui/progress";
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
import { requestError } from "../accommodation/waiting-list/types";

type PlanState = "UNASSIGNED" | "ASSIGNED" | "BLOCKED" | "DONE";

interface PlanRow {
  roomId: number;
  roomNumber: string;
  buildingName: string | null;
  floorNumber: string | null;
  occupied: boolean;
  state: PlanState;
  taskId: number | null;
  workerId: number | null;
  workerName: string | null;
  notes: string;
  doneAt: string | null;
  doneBy: string | null;
}

interface PlanWorker {
  id: number;
  name: string;
  available: boolean;
  phoneList: "READY" | "NO_PROFILE" | "NO_ACCOUNT";
  open: number;
  done: number;
}

interface PlanResponse {
  date: string;
  summary: Record<PlanState, number>;
  workers: PlanWorker[];
  data: PlanRow[];
  pagination: { total: number };
}

const PLAN_KEY = "/api/housekeeping-plan";

const STATES: Record<PlanState, { ar: string; en: string; className: string }> =
  {
    UNASSIGNED: {
      ar: "من غير عامل",
      en: "Not assigned",
      className:
        "bg-orange-100 text-orange-800 dark:bg-orange-950/80 dark:text-orange-300 border-orange-300 dark:border-orange-800",
    },
    ASSIGNED: {
      ar: "لسه ما خلصتش",
      en: "To clean",
      className:
        "bg-sky-100 text-sky-800 dark:bg-sky-950/80 dark:text-sky-300 border-sky-300 dark:border-sky-800",
    },
    BLOCKED: {
      ar: "مقفولة دلوقتي",
      en: "Closed now",
      className:
        "bg-amber-100 text-amber-800 dark:bg-amber-950/80 dark:text-amber-300 border-amber-300 dark:border-amber-800",
    },
    DONE: {
      ar: "خلصت",
      en: "Done",
      className:
        "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800",
    },
  };

const PHONE_LIST: Record<PlanWorker["phoneList"], { ar: string; en: string }> =
  {
    READY: { ar: "القايمة على موبايله", en: "List on their phone" },
    NO_PROFILE: {
      ar: "مش مربوط بملف موظف",
      en: "Not linked to an employee",
    },
    NO_ACCOUNT: {
      ar: "حساب البوابة مش شغال",
      en: "No working portal account",
    },
  };

const canPick = (r: PlanRow) => r.state !== "DONE";

function clock(iso: string | null, ar: boolean): string {
  if (!iso) return "";
  return new Date(iso).toLocaleTimeString(ar ? "ar-EG-u-nu-latn" : "en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function CleaningPlanTab({ propertyId }: { propertyId: number }) {
  const { language } = useLanguage();
  const ar = language === "ar";
  const queryClient = useQueryClient();
  const { can } = usePermission();
  const canAssign = can("housekeeping", "assign");
  // The API accepts the same three for a room's status.
  const canMarkClean =
    can("housekeeping", "edit") ||
    can("housing", "edit") ||
    can("accommodation", "edit");

  const [search, setSearch] = useState("");
  const [state, setState] = useState<PlanState | "all">("all");
  const [workerId, setWorkerId] = useState("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [sharing, setSharing] = useState(false);
  const [returning, setReturning] = useState<PlanRow | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setPage(1);
  }, [propertyId, search, state, workerId]);
  useEffect(() => {
    setSelected(new Set());
  }, [propertyId, search, state, workerId, page, pageSize]);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: [PLAN_KEY, propertyId, search, state, workerId, page, pageSize],
    queryFn: () => {
      const qs = new URLSearchParams({
        propertyId: String(propertyId),
        page: String(page),
        limit: String(pageSize),
      });
      if (search.trim()) qs.set("search", search.trim());
      if (state !== "all") qs.set("state", state);
      if (workerId !== "all") qs.set("workerId", workerId);
      return customFetch<PlanResponse>(`${PLAN_KEY}?${qs}`);
    },
    placeholderData: keepPreviousData,
    // The live socket normally updates this at once; this covers a lost one.
    refetchInterval: 60_000,
  });

  const rows = data?.data ?? [];
  const workers = data?.workers ?? [];
  const available = workers.filter((w) => w.available);
  const summary = data?.summary;
  const total = summary
    ? summary.UNASSIGNED + summary.ASSIGNED + summary.BLOCKED + summary.DONE
    : 0;
  const pickable = rows.filter(canPick);
  const allPicked =
    pickable.length > 0 && pickable.every((r) => selected.has(r.roomId));

  /** Runs one change, tells the user, then reloads the plan and the rooms. */
  const run = async (
    change: () => Promise<{ text: string; description?: string }>,
  ): Promise<boolean> => {
    setBusy(true);
    try {
      const { text, description } = await change();
      toast.success(text, description ? { description } : undefined);
      setSelected(new Set());
      return true;
    } catch (e) {
      toast.error(requestError(e, ar));
      return false;
    } finally {
      setBusy(false);
      queryClient.invalidateQueries({ queryKey: [PLAN_KEY] });
      queryClient.invalidateQueries({ queryKey: ["/api/rooms"] });
    }
  };
  const send = <T,>(url: string, method: string, body: object) =>
    customFetch<T>(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ propertyId, ...body }),
    });

  const assign = (roomIds: number[], toWorker: number | null) =>
    run(async () => {
      const r = await send<{ assigned: number; skipped?: number }>(
        `${PLAN_KEY}/assign`,
        "POST",
        { roomIds, workerId: toWorker },
      );
      if (toWorker === null)
        return {
          text: ar ? "اتشالت من خطة النهاردة" : "Taken out of today's plan",
        };
      return {
        text: ar
          ? `اتوزع ${r.assigned} غرفة`
          : `${r.assigned} room(s) assigned`,
        description: r.skipped
          ? ar
            ? `${r.skipped} غرفة مش محتاجة نضافة أو مقفولة`
            : `${r.skipped} room(s) are clean or closed`
          : undefined,
      };
    });

  const markClean = (row: PlanRow) =>
    run(async () => {
      await send(`/api/rooms/${row.roomId}/status`, "PATCH", {
        status: row.occupied ? "occupied" : "available",
      });
      return {
        text: ar
          ? `غرفة ${row.roomNumber} اتسجلت نضيفة`
          : `Room ${row.roomNumber} marked clean`,
      };
    });

  if (isLoading) return <TableSkeleton rows={8} columns={5} />;
  if (error && !data)
    return (
      <ErrorState message={requestError(error, ar)} onRetry={() => refetch()} />
    );

  return (
    <div className="space-y-4">
      {/* Progress of the day */}
      <div className="rounded-xl border bg-card p-4 space-y-3">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <p className="text-lg font-bold">
              {ar
                ? `خلص ${summary?.DONE ?? 0} من ${total} غرفة النهاردة`
                : `${summary?.DONE ?? 0} of ${total} rooms done today`}
            </p>
            <p className="text-sm text-muted-foreground">
              {ar
                ? `${summary?.ASSIGNED ?? 0} مع العمال، ${summary?.UNASSIGNED ?? 0} من غير عامل`
                : `${summary?.ASSIGNED ?? 0} with workers, ${summary?.UNASSIGNED ?? 0} not assigned`}
              {!!summary?.BLOCKED &&
                (ar
                  ? `، ${summary.BLOCKED} مقفولة`
                  : `, ${summary.BLOCKED} closed`)}
            </p>
          </div>
          {canAssign && (
            <Button
              className="gap-2"
              onClick={() => setSharing(true)}
              disabled={!summary?.UNASSIGNED || available.length === 0}
            >
              <Share2 className="w-4 h-4" />
              {ar ? "توزيع الغرف على العمال" : "Share Rooms Out"}
            </Button>
          )}
        </div>
        <Progress
          value={total ? ((summary?.DONE ?? 0) / total) * 100 : 0}
          aria-label={ar ? "نسبة الغرف اللي خلصت" : "Rooms done"}
        />
      </div>

      {/* Workers */}
      {workers.length === 0 ? (
        <div className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
          {ar
            ? "مفيش عمال نضافة مسجلين في الفندق ده. ضيفهم من الإعدادات، تبويب الفنيين والعمال، بتخصص هاوس كيبنج ونظافة."
            : "No housekeeping workers in this hotel yet. Add them in Settings, Workers tab, with the Housekeeping specialty."}
        </div>
      ) : (
        <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
          {workers.map((w) => {
            const all = w.open + w.done;
            const picked = workerId === String(w.id);
            return (
              <button
                key={w.id}
                type="button"
                aria-pressed={picked}
                onClick={() => setWorkerId(picked ? "all" : String(w.id))}
                className={`text-start rounded-xl border bg-card p-3 space-y-2 transition-colors hover:border-primary/50 ${
                  picked ? "ring-2 ring-primary border-primary" : ""
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-sm truncate">
                    {w.name}
                  </span>
                  <span className="text-sm font-bold shrink-0">
                    {w.done}/{all}
                  </span>
                </div>
                <Progress value={all ? (w.done / all) * 100 : 0} />
                <p
                  className={`text-xs flex items-center gap-1 ${
                    w.phoneList === "READY"
                      ? "text-emerald-700 dark:text-emerald-400"
                      : "text-muted-foreground"
                  }`}
                >
                  <Smartphone className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">
                    {!w.available
                      ? ar
                        ? "في إجازة"
                        : "On leave"
                      : ar
                        ? PHONE_LIST[w.phoneList].ar
                        : PHONE_LIST[w.phoneList].en}
                  </span>
                </p>
              </button>
            );
          })}
        </div>
      )}

      {/* Filters */}
      <div className="flex gap-3 flex-wrap items-center">
        <DebouncedSearchInput
          className="flex-1 min-w-[200px]"
          placeholder={
            ar
              ? "بحث برقم الغرفة أو المبنى أو العامل..."
              : "Search by room, building or worker..."
          }
          value={search}
          onDebouncedChange={setSearch}
        />
        <Select
          value={state}
          onValueChange={(v) => setState(v as PlanState | "all")}
        >
          <SelectTrigger className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{ar ? "كل الغرف" : "All rooms"}</SelectItem>
            {(Object.keys(STATES) as PlanState[]).map((s) => (
              <SelectItem key={s} value={s}>
                {ar ? STATES[s].ar : STATES[s].en}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {canAssign && (
        <BulkActionBar
          count={selected.size}
          onClear={() => setSelected(new Set())}
          extraActions={
            <Select
              value=""
              disabled={busy}
              onValueChange={(v) => assign([...selected], Number(v))}
            >
              <SelectTrigger className="w-52 h-9 bg-background">
                <SelectValue
                  placeholder={ar ? "اديهم لعامل..." : "Give them to..."}
                />
              </SelectTrigger>
              <SelectContent>
                {available.map((w) => (
                  <SelectItem key={w.id} value={String(w.id)}>
                    {w.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
          actions={[
            {
              label: ar ? "شيلهم من الخطة" : "Take out of the plan",
              icon: <UserMinus className="w-3.5 h-3.5" />,
              disabled: busy,
              onClick: () => assign([...selected], null),
            },
          ]}
        />
      )}

      {/* Rooms */}
      <div className="border rounded-lg bg-card overflow-x-auto">
        {rows.length === 0 ? (
          <EmptyState
            icon={
              <Brush className="w-8 h-8 text-muted-foreground opacity-60" />
            }
            title={
              total === 0
                ? ar
                  ? "مفيش غرف محتاجة نضافة"
                  : "No rooms need cleaning"
                : ar
                  ? "مفيش غرف بالفلتر ده"
                  : "No rooms match the filters"
            }
          />
        ) : (
          <Table className="table-fixed min-w-[720px]">
            <TableHeader>
              <TableRow className="bg-muted/30">
                {canAssign && (
                  <TableHead className="w-[6%]">
                    <Checkbox
                      checked={allPicked}
                      disabled={pickable.length === 0}
                      aria-label={
                        ar ? "تحديد كل غرف الصفحة" : "Select all on page"
                      }
                      onCheckedChange={() =>
                        setSelected(
                          allPicked
                            ? new Set()
                            : new Set(pickable.map((r) => r.roomId)),
                        )
                      }
                    />
                  </TableHead>
                )}
                <TableHead className="w-[26%]">
                  {ar ? "الغرفة" : "Room"}
                </TableHead>
                <TableHead className="w-[24%]">
                  {ar ? "العامل" : "Worker"}
                </TableHead>
                <TableHead className="w-[24%]">
                  {ar ? "الحالة" : "Status"}
                </TableHead>
                <TableHead className="w-[20%] text-center">
                  {ar ? "إجراءات" : "Actions"}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.roomId}>
                  {canAssign && (
                    <TableCell>
                      <Checkbox
                        checked={selected.has(r.roomId)}
                        disabled={!canPick(r)}
                        aria-label={
                          ar
                            ? `تحديد غرفة ${r.roomNumber}`
                            : `Select room ${r.roomNumber}`
                        }
                        onCheckedChange={() =>
                          setSelected((prev) => {
                            const next = new Set(prev);
                            if (!next.delete(r.roomId)) next.add(r.roomId);
                            return next;
                          })
                        }
                      />
                    </TableCell>
                  )}
                  <TableCell>
                    <p className="font-medium text-sm">
                      {r.roomNumber}
                      <span className="text-xs font-normal text-muted-foreground ms-2">
                        {r.occupied
                          ? ar
                            ? "مسكونة"
                            : "Occupied"
                          : ar
                            ? "فاضية"
                            : "Vacant"}
                      </span>
                    </p>
                    <p className="text-xs text-muted-foreground truncate">
                      {[
                        r.buildingName,
                        r.floorNumber &&
                          (ar
                            ? `الطابق ${r.floorNumber}`
                            : `Floor ${r.floorNumber}`),
                      ]
                        .filter(Boolean)
                        .join(" • ")}
                    </p>
                  </TableCell>
                  <TableCell>
                    {canAssign &&
                    (r.state === "UNASSIGNED" || r.state === "ASSIGNED") ? (
                      <Select
                        value={r.workerId ? String(r.workerId) : ""}
                        disabled={busy}
                        onValueChange={(v) => assign([r.roomId], Number(v))}
                      >
                        <SelectTrigger
                          className="h-8 text-xs"
                          aria-label={
                            ar
                              ? `عامل غرفة ${r.roomNumber}`
                              : `Worker for room ${r.roomNumber}`
                          }
                        >
                          {/* The name on the task: its worker may be on leave,
                              so not among the choices. */}
                          <SelectValue
                            placeholder={ar ? "اختار عامل" : "Choose a worker"}
                          >
                            {r.workerName ?? undefined}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          {available.map((w) => (
                            <SelectItem key={w.id} value={String(w.id)}>
                              {w.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <span className="text-sm truncate block">
                        {r.workerName ?? "—"}
                      </span>
                    )}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant="outline"
                      className={STATES[r.state].className}
                    >
                      {ar ? STATES[r.state].ar : STATES[r.state].en}
                    </Badge>
                    {r.state === "DONE" ? (
                      <p className="text-xs text-muted-foreground truncate mt-1">
                        {[clock(r.doneAt, ar), r.doneBy]
                          .filter(Boolean)
                          .join(" • ")}
                      </p>
                    ) : (
                      r.notes && (
                        <p className="text-xs truncate mt-1" title={r.notes}>
                          {ar ? "رجعت: " : "Sent back: "}
                          {r.notes}
                        </p>
                      )
                    )}
                  </TableCell>
                  <TableCell className="text-center">
                    {canMarkClean &&
                      (r.state === "UNASSIGNED" || r.state === "ASSIGNED") && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="gap-1.5"
                          disabled={busy}
                          onClick={() => markClean(r)}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {ar ? "نضيفة" : "Mark clean"}
                        </Button>
                      )}
                    {canAssign && r.state === "DONE" && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="gap-1.5"
                        disabled={busy}
                        onClick={() => setReturning(r)}
                      >
                        <Undo2 className="w-3.5 h-3.5" />
                        {ar ? "رجّعها" : "Send back"}
                      </Button>
                    )}
                  </TableCell>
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

      <ShareRoomsDialog
        open={sharing}
        onOpenChange={setSharing}
        ar={ar}
        rooms={summary?.UNASSIGNED ?? 0}
        workers={available}
        busy={busy}
        onShare={async (workerIds) => {
          const ok = await run(async () => {
            const r = await send<{
              assigned: number;
              shares: { name: string; rooms: number }[];
            }>(`${PLAN_KEY}/distribute`, "POST", { workerIds });
            return {
              text: ar
                ? `اتوزع ${r.assigned} غرفة`
                : `${r.assigned} room(s) shared out`,
              description: r.shares
                .map((s) => `${s.name}: ${s.rooms}`)
                .join(ar ? "، " : ", "),
            };
          });
          if (ok) setSharing(false);
        }}
      />
      <ReturnRoomDialog
        row={returning}
        onClose={() => setReturning(null)}
        ar={ar}
        busy={busy}
        onReturn={async (row, notes) => {
          const ok = await run(async () => {
            await send(`${PLAN_KEY}/${row.taskId}/return`, "POST", { notes });
            return {
              text: ar
                ? `غرفة ${row.roomNumber} رجعت لـ ${row.workerName}`
                : `Room ${row.roomNumber} sent back to ${row.workerName}`,
            };
          });
          if (ok) setReturning(null);
        }}
      />
    </div>
  );
}

function ShareRoomsDialog({
  open,
  onOpenChange,
  ar,
  rooms,
  workers,
  busy,
  onShare,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ar: boolean;
  rooms: number;
  workers: PlanWorker[];
  busy: boolean;
  onShare: (workerIds: number[]) => void;
}) {
  // Everyone at work today, until someone is unticked.
  const [left, setLeft] = useState<Set<number>>(new Set());
  useEffect(() => {
    if (open) setLeft(new Set());
  }, [open]);
  const chosen = workers.filter((w) => !left.has(w.id));

  return (
    <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {ar ? "توزيع الغرف على العمال" : "Share Rooms Out"}
          </DialogTitle>
          <DialogDescription>
            {ar
              ? `${rooms} غرفة من غير عامل هتتقسم بالتساوي، وكل عامل ياخد غرف جنب بعض. الغرف اللي مع حد مش هتتغير.`
              : `${rooms} room(s) without a worker will be shared evenly, neighbouring rooms together. Rooms someone already has stay with them.`}
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-72 overflow-y-auto rounded-lg border divide-y">
          {workers.map((w) => (
            <label
              key={w.id}
              className="flex items-center gap-3 px-3 py-2.5 cursor-pointer hover:bg-muted"
            >
              <Checkbox
                checked={!left.has(w.id)}
                onCheckedChange={() =>
                  setLeft((prev) => {
                    const next = new Set(prev);
                    if (!next.delete(w.id)) next.add(w.id);
                    return next;
                  })
                }
              />
              <span className="flex-1 min-w-0 text-sm font-medium truncate">
                {w.name}
              </span>
              <span className="text-xs text-muted-foreground shrink-0">
                {ar ? `معاه ${w.open + w.done}` : `${w.open + w.done} already`}
              </span>
            </label>
          ))}
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            {ar ? "إلغاء" : "Cancel"}
          </Button>
          <Button
            onClick={() => onShare(chosen.map((w) => w.id))}
            disabled={busy || chosen.length === 0}
          >
            {ar ? `وزّع على ${chosen.length}` : `Share between ${chosen.length}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReturnRoomDialog({
  row,
  onClose,
  ar,
  busy,
  onReturn,
}: {
  row: PlanRow | null;
  onClose: () => void;
  ar: boolean;
  busy: boolean;
  onReturn: (row: PlanRow, notes: string) => void;
}) {
  const [notes, setNotes] = useState("");
  useEffect(() => {
    setNotes("");
  }, [row]);

  return (
    <Dialog open={!!row} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {ar
              ? `ترجيع غرفة ${row?.roomNumber ?? ""}`
              : `Send back room ${row?.roomNumber ?? ""}`}
          </DialogTitle>
          <DialogDescription>
            {ar
              ? `الغرفة هترجع محتاجة نضافة، وتظهر تاني في قايمة ${row?.workerName ?? ""}.`
              : `The room will need cleaning again and go back on ${row?.workerName ?? ""}'s list.`}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <label className="text-sm font-medium" htmlFor="return-notes">
            {ar
              ? "إيه اللي ناقص؟ (بيظهر للعامل)"
              : "What is missing? (the worker sees it)"}
          </label>
          <Input
            id="return-notes"
            value={notes}
            maxLength={500}
            onChange={(e) => setNotes(e.target.value)}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {ar ? "إلغاء" : "Cancel"}
          </Button>
          <Button onClick={() => row && onReturn(row, notes)} disabled={busy}>
            {ar ? "رجّعها" : "Send back"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
