// Employees from the HR web system: ask for one employee number or for
// everyone, review what is new or changed, then save. A program in the hotel
// (interfaces/hr-link-bridge) reads HR; this screen makes its key and shows
// whether it is running. Separate from the HR Sync tab (HrSyncSection).
import { useEffect, useState, type ReactNode } from "react";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import {
  Check,
  Copy,
  Download,
  KeyRound,
  Loader2,
  Search,
  Unplug,
  Users,
} from "lucide-react";
import { toast } from "sonner";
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
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { DebouncedSearchInput } from "@/components/ui/debounced-search-input";
import { Input } from "@/components/ui/input";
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
import { requestError } from "@/pages/accommodation/waiting-list/types";
import { useProperty } from "@/context/PropertyContext";
import { formatDate, formatDateTime } from "@/lib/date-utils";
import type { Action, Module } from "@/lib/permissions";
import { maritalStatusText } from "@/pages/profiles/marital-status";
import { HrLinkSources } from "./HrLinkSources";
import { FAILURE, post, type LinkStatus, type Text } from "./hr-link-shared";

type Gender = "M" | "F";
type RowKind =
  | "new"
  | "update"
  | "differs"
  | "same"
  | "check"
  | "duplicate"
  | "inactive";

interface ReviewRow {
  code: string;
  nameEn: string;
  nameAr: string;
  location: string;
  department: string;
  jobTitle: string;
  level: string;
  hireDate: string;
  gender: Gender | null;
  active: boolean;
  nationalId: string;
  nationality: string;
  dateOfBirth: string;
  phone: string;
  email: string;
  address: string;
  contractEndDate: string;
  endedContract: string;
  section: string;
  contractType: string;
  contractStartDate: string;
  maritalStatus: string;
  photo: string;
  incomplete: boolean;
  kind: RowKind;
  /** `typed`: Housing has another value, replaced only when ticked */
  changes: { field: string; from: string; to: string; typed?: boolean }[];
  savedName?: string;
  idOwner?: string;
}
type Review =
  | { status: "PENDING" | "RUNNING" }
  | {
      status: "FAILED";
      errorCode: string | null;
      branches: { name: string; number: string }[];
    }
  | {
      status: "DONE";
      kind: "ONE" | "ALL";
      counts: Record<RowKind, number>;
      newWithoutGender: number;
      incomplete: number;
      locations: string[];
      data: ReviewRow[];
      pagination: { total: number };
    };
interface SaveResult {
  added: string[];
  updated: string[];
  needGender: string[];
  needCheck: string[];
  duplicates: string[];
  failed: string[];
}

const KIND_LABEL: Record<RowKind, Text> = {
  new: { ar: "جديد", en: "New" },
  update: { ar: "فيه تغيير", en: "Changed" },
  differs: { ar: "بياناته مختلفة", en: "Data differs" },
  same: { ar: "زي ما هو", en: "Same" },
  check: { ar: "رقم باسم تاني", en: "Different name" },
  duplicate: { ar: "مسجل برقم تاني", en: "Here under another number" },
  inactive: { ar: "مش نشط في الـ HR", en: "Not active in HR" },
};
const GENDER: Record<string, Text> = {
  M: { ar: "ذكر", en: "Male" },
  F: { ar: "أنثى", en: "Female" },
};
const DATE_FIELDS = [
  "hireDate",
  "dateOfBirth",
  "contractStartDate",
  "contractEndDate",
];
/** What is saved for a new employee, besides the columns of the table. */
const PERSONAL_FIELDS = [
  "gender",
  "nationalId",
  "dateOfBirth",
  "nationality",
  "phone",
  "email",
  "address",
  "maritalStatus",
  "section",
  "contractType",
  "contractStartDate",
  "contractEndDate",
] as const;
const FIELD_LABEL: Record<string, Text> = {
  name: { ar: "الاسم بالإنجليزي", en: "English name" },
  nameAr: { ar: "الاسم بالعربي", en: "Arabic name" },
  department: { ar: "القسم", en: "Department" },
  jobTitle: { ar: "الوظيفة", en: "Job title" },
  level: { ar: "الدرجة", en: "Level" },
  hireDate: { ar: "تاريخ التعيين", en: "Hire date" },
  worksAt: { ar: "مكان العمل", en: "Works at" },
  gender: { ar: "النوع", en: "Gender" },
  nationalId: { ar: "الرقم القومي", en: "National ID" },
  dateOfBirth: { ar: "تاريخ الميلاد", en: "Birth date" },
  nationality: { ar: "الجنسية", en: "Nationality" },
  phone: { ar: "الموبايل", en: "Mobile" },
  email: { ar: "الإيميل", en: "Email" },
  address: { ar: "العنوان", en: "Address" },
  contractEndDate: { ar: "نهاية العقد", en: "Contract end" },
  section: { ar: "القسم الفرعي", en: "Section" },
  contractType: { ar: "نوع العقد", en: "Contract type" },
  contractStartDate: { ar: "بداية العقد", en: "Contract start" },
  maritalStatus: { ar: "الحالة الاجتماعية", en: "Marital status" },
};
export function HrLinkSection({
  propertyId,
  language,
}: {
  propertyId: number | null;
  language: string;
}) {
  const ar = language === "ar";
  if (!propertyId)
    return (
      <Card>
        <CardContent className="py-8 text-center text-sm text-muted-foreground">
          {ar ? "اختار فندق واحد الأول." : "Choose one property first."}
        </CardContent>
      </Card>
    );
  // A new key per property: nothing chosen for one hotel is saved in another.
  return <HrLink key={propertyId} propertyId={propertyId} ar={ar} />;
}

function HrLink({ propertyId, ar }: { propertyId: number; ar: boolean }) {
  const [code, setCode] = useState("");
  /** What was asked for, and the source it is read from. */
  const [request, setRequest] = useState<{ id: number; from: string } | null>(
    null,
  );
  const [chosen, setChosen] = useState<number | null>(null);

  const { data: link } = useQuery({
    queryKey: ["/api/hr-link/status", propertyId],
    queryFn: () =>
      customFetch<LinkStatus>(`/api/hr-link/status?propertyId=${propertyId}`),
    refetchInterval: 15_000,
  });

  const sources = link?.sources.filter((s) => s.isActive) ?? [];
  const source = sources.find((s) => s.id === chosen) ?? sources[0];
  const ready = !!link?.online && !!source;

  const read = useMutation({
    mutationFn: (employeeCode: string | null) =>
      post<{ id: number }>("/api/hr-link/read", {
        propertyId,
        sourceId: source?.id,
        ...(employeeCode ? { kind: "ONE", employeeCode } : { kind: "ALL" }),
      }).then(({ id }) => ({
        id,
        from: [source?.label, source?.branch].filter(Boolean).join(" - "),
      })),
    onSuccess: setRequest,
    onError: (e) => toast.error(requestError(e, ar)),
  });

  return (
    <div className="space-y-4">
      <HrLinkSources
        propertyId={propertyId}
        sources={link?.sources ?? []}
        ar={ar}
      />
      <LinkCard propertyId={propertyId} link={link} ar={ar} />

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-bold flex items-center gap-2">
            <Users className="w-4 h-4 text-primary" />
            {ar ? "سحب الموظفين من الـ HR" : "Get employees from HR"}
          </CardTitle>
          <CardDescription className="text-xs">
            {ar
              ? "مفيش حاجة بتتحفظ غير لما تراجعها وتدوس حفظ. حالة الموظف وتسكينه مش بيتغيروا."
              : "Nothing is saved until you review it and press save. An employee's status and stay do not change."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <PermissionGate
            anyPermission={[
              ["hr_sync", "edit"],
              ["settings", "edit"],
            ]}
          >
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (code.trim()) read.mutate(code.trim());
              }}
            >
              {sources.length > 1 && (
                <Select
                  value={String(source?.id)}
                  onValueChange={(v) => setChosen(Number(v))}
                >
                  <SelectTrigger className="w-44">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {sources.map((s) => (
                      <SelectItem key={s.id} value={String(s.id)}>
                        {s.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <Input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                maxLength={30}
                placeholder={ar ? "الرقم الوظيفي" : "Employee number"}
                aria-label={ar ? "الرقم الوظيفي" : "Employee number"}
                className="w-44"
              />
              <Button
                type="submit"
                size="sm"
                disabled={!code.trim() || !ready || read.isPending}
              >
                <Search className="w-4 h-4 me-1" />
                {ar ? "هات الموظف" : "Get employee"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!ready || read.isPending}
                onClick={() => read.mutate(null)}
              >
                <Users className="w-4 h-4 me-1" />
                {ar ? "هات كل الموظفين" : "Get everyone"}
              </Button>
            </form>
            {link && !ready && (
              <p className="text-xs text-muted-foreground mt-2">
                {!source
                  ? ar
                    ? "ضيف مصدر نشط الأول."
                    : "Add an active source first."
                  : ar
                    ? "برنامج الربط مش شغال على جهاز الفندق. شغّله الأول."
                    : "The link program is not running on the hotel computer. Start it first."}
              </p>
            )}
          </PermissionGate>

          {request && (
            <ReviewList
              key={request.id}
              propertyId={propertyId}
              requestId={request.id}
              from={request.from}
              ar={ar}
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function download(name: string, text: string) {
  // A plain type: a browser may rename a file whose name does not fit it.
  const href = URL.createObjectURL(
    new Blob([text], { type: "application/octet-stream" }),
  );
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

/** The program's settings file: one per hotel, so one computer can serve two. */
const configName = (propertyId: number) =>
  `hr-link-bridge.config.${propertyId}.json`;
const downloadConfig = (propertyId: number, key: string) =>
  download(
    configName(propertyId),
    JSON.stringify({ housing: { url: window.location.origin, key } }, null, 2),
  );

async function downloadProgram() {
  const { default: text } =
    await import("../../../../../../interfaces/hr-link-bridge/hr-link-bridge.cjs?raw");
  download("hr-link-bridge.cjs", text);
}

const CAN_EDIT: [Module, Action][] = [
  ["hr_sync", "edit"],
  ["settings", "edit"],
];
const RUN_COMMAND = "node hr-link-bridge.cjs";

/** One step of starting the program: done, the one missing now, or later. */
function Step({
  number,
  state,
  title,
  children,
}: {
  number: number;
  state: "done" | "now" | "later";
  title: string;
  children: ReactNode;
}) {
  return (
    <li
      aria-current={state === "now" ? "step" : undefined}
      className={`flex gap-3 rounded-md border p-3 ${
        state === "now"
          ? "border-amber-300 bg-amber-50 dark:bg-amber-950/30"
          : ""
      }`}
    >
      <span
        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
          state === "done"
            ? "bg-emerald-600 text-white"
            : state === "now"
              ? "bg-primary text-primary-foreground"
              : "bg-muted text-muted-foreground"
        }`}
      >
        {state === "done" ? <Check className="w-4 h-4" /> : number}
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-sm font-semibold">{title}</p>
        {children}
      </div>
    </li>
  );
}

/** Whether the program in the hotel is running, and the steps to start it. */
function LinkCard({
  propertyId,
  link,
  ar,
}: {
  propertyId: number;
  link: LinkStatus | undefined;
  ar: boolean;
}) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState<"key" | "remove" | null>(null);
  const [apiKey, setApiKey] = useState<string | null>(null);
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: ["/api/hr-link/status", propertyId],
    });

  const createKey = useMutation({
    mutationFn: () =>
      post<{ apiKey: string }>("/api/hr-link/key", { propertyId }),
    onSuccess: (r) => {
      setApiKey(r.apiKey);
      downloadConfig(propertyId, r.apiKey);
      void refresh();
    },
    onError: (e) => toast.error(requestError(e, ar)),
  });
  const remove = useMutation({
    mutationFn: () =>
      customFetch(`/api/hr-link/key?propertyId=${propertyId}`, {
        method: "DELETE",
      }),
    onSuccess: () => {
      setApiKey(null);
      void refresh();
      toast.success(ar ? "تم إيقاف الربط" : "The link was removed");
    },
    onError: (e) => toast.error(requestError(e, ar)),
  });

  // The key is shown to this page once, so after a reload only a program that
  // has connected proves that the file was downloaded.
  const hasFile = !!apiKey || !!link?.lastSeenAt;

  const copy = (text: string) =>
    navigator.clipboard.writeText(text).then(
      () => toast.success(ar ? "تم النسخ" : "Copied"),
      () => toast.error(ar ? "تعذّر النسخ" : "Could not copy"),
    );

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-bold flex flex-wrap items-center gap-2">
          <KeyRound className="w-4 h-4 text-primary" />
          {ar ? "برنامج الربط على جهاز الفندق" : "Link program in the hotel"}
          {link && (
            <Badge
              variant={link.online ? "default" : "secondary"}
              className={link.online ? "bg-emerald-600" : undefined}
            >
              {link.online
                ? ar
                  ? "شغال"
                  : "Running"
                : link.linked
                  ? ar
                    ? "مش شغال"
                    : "Not running"
                  : ar
                    ? "لسه ما اتربطش"
                    : "Not set up"}
            </Badge>
          )}
        </CardTitle>
        <CardDescription className="text-xs">
          {ar
            ? "السيرفر هنا مش بيوصل لسيستم الـ HR، فبرنامج صغير على جهاز في الفندق بيقرا منه. الربط ده منفصل عن تبويب HR Sync."
            : "This server cannot reach the HR system, so a small program on a computer in the hotel reads it. This link is separate from the HR Sync tab."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {link?.linked && (
          <p className="text-xs text-muted-foreground">
            {ar ? "المفتاح الحالي آخره " : "Current key ends with "}
            <bdi className="font-mono">{link.keyHint}</bdi>
            {" • "}
            {link.lastSeenAt
              ? `${ar ? "آخر اتصال" : "last seen"} ${formatDateTime(link.lastSeenAt)}`
              : ar
                ? "ما اتصلش لسه"
                : "never connected"}
          </p>
        )}
        <ol className="space-y-2">
          <Step
            number={1}
            state={link?.lastSeenAt ? "done" : "later"}
            title={ar ? "نزّل البرنامج" : "Download the program"}
          >
            <p className="text-xs text-muted-foreground">
              {ar
                ? "مرة واحدة لكل جهاز. اسم الملف "
                : "Once per computer. The file is "}
              <bdi className="font-mono">hr-link-bridge.cjs</bdi>
            </p>
            <PermissionGate anyPermission={CAN_EDIT}>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void downloadProgram().catch(() =>
                    toast.error(ar ? "تعذّر التنزيل" : "Could not download"),
                  )
                }
              >
                <Download className="w-4 h-4 me-1" />
                {ar ? "تنزيل البرنامج" : "Download program"}
              </Button>
            </PermissionGate>
          </Step>
          <Step
            number={2}
            state={!link ? "later" : hasFile ? "done" : "now"}
            title={
              ar
                ? "نزّل ملف الإعدادات للبروبرتي دي"
                : "Download this property's settings file"
            }
          >
            <p className="text-xs text-muted-foreground">
              {ar
                ? "ملف تاني غير البرنامج، وفيه المفتاح. اسمه "
                : "A second file, not the program, with the key in it. It is "}
              <bdi className="font-mono">{configName(propertyId)}</bdi>
              {link?.linked &&
                !apiKey &&
                (ar
                  ? ". لو معاك كمّل على الخطوة 3. لو لأ نزّله تاني، والقديم هيقف."
                  : ". If you have it, go on to step 3. If not, download a new one; the old one stops working.")}
            </p>
            <PermissionGate anyPermission={CAN_EDIT}>
              <Button
                size="sm"
                variant={hasFile ? "outline" : "default"}
                disabled={!link || createKey.isPending}
                onClick={() =>
                  apiKey
                    ? downloadConfig(propertyId, apiKey)
                    : link?.linked
                      ? setConfirming("key")
                      : createKey.mutate()
                }
              >
                <KeyRound className="w-4 h-4 me-1" />
                {ar ? "تنزيل ملف الإعدادات" : "Download settings file"}
              </Button>
            </PermissionGate>
          </Step>
          <Step
            number={3}
            state={link?.online ? "done" : hasFile ? "now" : "later"}
            title={
              ar
                ? "شغّل البرنامج وسيبه مفتوح"
                : "Start the program and leave it open"
            }
          >
            <p className="text-xs text-muted-foreground">
              {ar
                ? "حط الملفين في فولدر واحد على جهاز بيفتح سيستم الـ HR وعليه Node.js 20 أو أحدث، وشغّل الأمر ده من الفولدر:"
                : "Put both files in one folder on a computer that opens the HR system and has Node.js 20 or later, then run this in that folder:"}
            </p>
            <div className="flex items-center gap-2">
              <code
                dir="ltr"
                className="rounded bg-muted px-2 py-1 text-xs break-all"
              >
                {RUN_COMMAND}
              </code>
              <Button
                size="icon"
                variant="outline"
                onClick={() => void copy(RUN_COMMAND)}
                title={ar ? "نسخ" : "Copy"}
                aria-label={ar ? "نسخ" : "Copy"}
              >
                <Copy className="w-4 h-4" />
              </Button>
            </div>
          </Step>
        </ol>
        {link?.linked && (
          <PermissionGate anyPermission={CAN_EDIT}>
            <Button
              size="sm"
              variant="ghost"
              disabled={remove.isPending}
              onClick={() => setConfirming("remove")}
            >
              <Unplug className="w-4 h-4 me-1" />
              {ar ? "إيقاف الربط" : "Remove link"}
            </Button>
          </PermissionGate>
        )}
      </CardContent>

      <AlertDialog
        open={confirming !== null}
        onOpenChange={(open) => !open && setConfirming(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirming === "remove"
                ? ar
                  ? "إيقاف الربط؟"
                  : "Remove the link?"
                : ar
                  ? "تنزيل ملف إعدادات جديد؟"
                  : "Download a new settings file?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {ar
                ? "البرنامج اللي شغال بالملف الحالي هيقف لحد ما تحط الملف الجديد مكانه. الموظفين اللي اتحفظوا مش هيتأثروا."
                : "The program using the current file stops until you replace it with the new one. Employees already saved are not affected."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{ar ? "رجوع" : "Back"}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() =>
                confirming === "remove" ? remove.mutate() : createKey.mutate()
              }
            >
              {confirming === "remove"
                ? ar
                  ? "إيقاف الربط"
                  : "Remove link"
                : ar
                  ? "تنزيل ملف جديد"
                  : "Download new file"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

/** What HR answered, compared with the profiles here, and the save buttons. */
function ReviewList({
  propertyId,
  requestId,
  from,
  ar,
}: {
  propertyId: number;
  requestId: number;
  /** The source's name and branch. */
  from: string;
  ar: boolean;
}) {
  const { properties } = useProperty();
  const hotel = properties.find((p) => p.id === propertyId);
  const queryClient = useQueryClient();
  const [show, setShow] = useState<RowKind | "all">("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [genders, setGenders] = useState<Record<string, Gender>>({});
  const [defaultGender, setDefaultGender] = useState<Gender | "none">("none");
  const [confirmed, setConfirmed] = useState<string[]>([]);
  /** Take HR's value for data typed here, by number; what kind of row it is. */
  const [takeHr, setTakeHr] = useState<Record<string, RowKind>>({});
  const t = (text: Text) => (ar ? text.ar : text.en);

  useEffect(() => {
    setPage(1);
  }, [show, search]);

  const { data, error } = useQuery({
    queryKey: [
      "/api/hr-link/read",
      propertyId,
      requestId,
      show,
      search,
      page,
      pageSize,
    ],
    queryFn: () => {
      const qs = new URLSearchParams({
        propertyId: String(propertyId),
        page: String(page),
        limit: String(pageSize),
      });
      if (show !== "all") qs.set("show", show);
      if (search.trim()) qs.set("search", search.trim());
      return customFetch<Review>(`/api/hr-link/read/${requestId}?${qs}`);
    },
    placeholderData: keepPreviousData,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === "PENDING" || status === "RUNNING" ? 1_500 : false;
    },
  });

  const save = useMutation({
    mutationFn: (what: { addNew: boolean; updateExisting: boolean }) =>
      post<SaveResult>("/api/hr-link/apply", {
        propertyId,
        requestId,
        ...what,
        confirmedCodes: confirmed,
        takeHrCodes: Object.keys(takeHr),
        genders,
        ...(defaultGender !== "none" && { defaultGender }),
      }),
    onSuccess: (r) => {
      void queryClient.invalidateQueries({ queryKey: ["/api/hr-link/read"] });
      void queryClient.invalidateQueries({ queryKey: ["/api/profiles"] });
      setConfirmed([]);
      setTakeHr({});
      const done = ar
        ? `تمت إضافة ${r.added.length} وتحديث ${r.updated.length}`
        : `${r.added.length} added, ${r.updated.length} updated`;
      if (r.failed.length)
        toast.error(
          ar
            ? `${done}. ما اتحفظش: ${r.failed.join("، ")}`
            : `${done}. Not saved: ${r.failed.join(", ")}`,
        );
      else if (r.duplicates.length)
        toast.warning(
          ar
            ? `${done}. ${r.duplicates.length} مسجلين هنا برقم تاني، فما اتضافوش.`
            : `${done}. ${r.duplicates.length} are here under another number, so not added.`,
        );
      else if (r.needGender.length)
        toast.warning(
          ar
            ? `${done}. ${r.needGender.length} محتاجين تحدد ذكر ولا أنثى الأول.`
            : `${done}. ${r.needGender.length} need male or female chosen first.`,
        );
      else toast.success(done);
    },
    onError: (e) => toast.error(requestError(e, ar)),
  });

  if (error)
    return (
      <p className="text-sm text-destructive">{requestError(error, ar)}</p>
    );
  if (data?.status === "FAILED")
    return (
      <p className="text-sm text-destructive">
        {t(FAILURE[data.errorCode ?? ""] ?? FAILURE.HR_UNEXPECTED!)}
        {data.branches.length > 0 &&
          ` ${ar ? "الفروع المتاحة: " : "Branches: "}${data.branches
            .map((b) => b.name)
            .join(ar ? "، " : ", ")}`}
      </p>
    );
  if (data?.status !== "DONE")
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="w-4 h-4 animate-spin" />
        {ar
          ? "بنجيب البيانات من الـ HR. كل الموظفين بياخدوا كام دقيقة."
          : "Reading from HR. Everyone takes a few minutes."}
      </p>
    );

  const { counts } = data;
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (total === 0)
    return (
      <p className="text-sm">
        {data.kind === "ONE"
          ? ar
            ? "مفيش موظف بالرقم ده في الـ HR للحساب المستخدم."
            : "HR has no employee with this number for the account in use."
          : ar
            ? "سيستم الـ HR ما رجّعش موظفين."
            : "HR returned no employees."}
      </p>
    );

  const updates =
    counts.update +
    confirmed.length +
    Object.values(takeHr).filter((k) => k === "differs").length;
  const shown = (field: string, value: string) =>
    DATE_FIELDS.includes(field)
      ? formatDate(value)
      : field === "gender"
        ? t(GENDER[value] ?? { ar: value, en: value })
        : field === "maritalStatus"
          ? maritalStatusText(value, ar)
          : value;
  const label = (field: string) =>
    t(FIELD_LABEL[field] ?? { ar: field, en: field });
  return (
    <div className="space-y-3">
      <p className="text-sm">
        {ar ? "من الـ HR: " : "From HR: "}
        <bdi className="font-semibold">{from}</bdi>
        {" • "}
        {ar ? "هيتحفظوا في: " : "Saved in: "}
        <bdi className="font-semibold">
          {hotel?.displayName || hotel?.name || ""}
        </bdi>
      </p>
      {data.locations.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {ar ? "الفنادق اللي في البيانات: " : "Hotels in this data: "}
          {data.locations.join(ar ? "، " : ", ")}
        </p>
      )}

      {data.incomplete > 0 && (
        <p className="text-xs text-amber-600">
          {ar
            ? `جزء من بيانات ${data.incomplete} موظف ما اتقراش من الـ HR، فمش هيتغير عندنا.`
            : `Part of the data of ${data.incomplete} employees could not be read from HR, so it stays as it is here.`}
        </p>
      )}
      {data.kind === "ALL" && (
        <p className="text-xs text-muted-foreground">
          {ar
            ? "الصور بتيجي لما تطلب موظف واحد برقمه."
            : "Photos come when you ask for one employee by number."}
        </p>
      )}

      {data.kind === "ALL" && (
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              "all",
              "new",
              "update",
              "differs",
              "check",
              "duplicate",
              "same",
              "inactive",
            ] as const
          )
            .filter((k) => k === "all" || k === show || counts[k] > 0)
            .map((k) => (
              <Button
                key={k}
                size="sm"
                variant={show === k ? "default" : "outline"}
                onClick={() => setShow(k)}
              >
                {k === "all" ? (ar ? "الكل" : "All") : t(KIND_LABEL[k])}{" "}
                {k === "all" ? total : counts[k]}
              </Button>
            ))}
          <DebouncedSearchInput
            value={search}
            onDebouncedChange={setSearch}
            placeholder={ar ? "بحث بالاسم أو الرقم" : "Search name or number"}
          />
        </div>
      )}

      <Table className="table-fixed min-w-[720px]">
        <TableHeader>
          <TableRow className="bg-muted/30">
            <TableHead className="w-[28%]">
              {ar ? "الموظف" : "Employee"}
            </TableHead>
            <TableHead className="w-[24%]">
              {ar ? "القسم والوظيفة" : "Department & Job"}
            </TableHead>
            <TableHead className="w-[14%]">
              {ar ? "الحالة" : "Result"}
            </TableHead>
            <TableHead className="w-[34%]">
              {ar ? "التفاصيل" : "Details"}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.data.map((r) => (
            <TableRow key={r.code}>
              <TableCell>
                <p className="font-medium text-sm truncate">
                  {(ar ? r.nameAr || r.nameEn : r.nameEn || r.nameAr) || "—"}
                </p>
                <p className="text-xs text-muted-foreground truncate">
                  {[r.code, r.location].filter(Boolean).join(" • ")}
                </p>
              </TableCell>
              <TableCell>
                <p className="text-sm truncate">{r.department || "—"}</p>
                <p className="text-xs text-muted-foreground truncate">
                  {[
                    r.jobTitle,
                    r.level && (ar ? `درجة ${r.level}` : `Level ${r.level}`),
                    r.hireDate && formatDate(r.hireDate),
                  ]
                    .filter(Boolean)
                    .join(" • ")}
                </p>
              </TableCell>
              <TableCell>
                <Badge
                  variant={
                    r.kind === "check"
                      ? "destructive"
                      : r.kind === "new" || r.kind === "update"
                        ? "default"
                        : "secondary"
                  }
                >
                  {t(KIND_LABEL[r.kind])}
                </Badge>
                {!r.active && r.kind !== "inactive" && (
                  <p className="text-xs text-destructive mt-1">
                    {t(KIND_LABEL.inactive)}
                  </p>
                )}
              </TableCell>
              <TableCell className="text-xs space-y-1">
                {r.photo && (
                  <img
                    src={r.photo}
                    alt={r.nameEn || r.nameAr}
                    className="w-12 h-12 rounded object-cover"
                  />
                )}
                {r.kind === "new" && !r.gender && (
                  <GenderSelect
                    ar={ar}
                    value={genders[r.code]}
                    onChange={(g) =>
                      setGenders((all) => ({ ...all, [r.code]: g }))
                    }
                  />
                )}
                {r.kind === "new" &&
                  PERSONAL_FIELDS.map((f) => {
                    const value = r[f];
                    return (
                      value && (
                        <p key={f} className="break-words">
                          <span className="text-muted-foreground">
                            {label(f)}:{" "}
                          </span>
                          <bdi>{shown(f, value)}</bdi>
                        </p>
                      )
                    );
                  })}
                {r.idOwner && (
                  <p className="text-destructive">
                    {ar
                      ? `الرقم القومي ده مسجل عندنا لـ ${r.idOwner}.`
                      : `This national ID is already here for ${r.idOwner}.`}
                  </p>
                )}
                {r.endedContract && (
                  <p>
                    {ar
                      ? `عقده في الـ HR منتهي من ${formatDate(r.endedContract)}، فتاريخ النهاية مش هيتحفظ.`
                      : `The contract ended in HR on ${formatDate(r.endedContract)}, so its end is not saved.`}
                  </p>
                )}
                {r.kind === "check" && (
                  <>
                    <p>
                      {ar
                        ? `الرقم ده عندنا باسم ${r.savedName}. ممكن يكون موظف في فندق تاني.`
                        : `This number is ${r.savedName} here. It may be another hotel's employee.`}
                    </p>
                    <label className="flex items-center gap-2">
                      <Checkbox
                        checked={confirmed.includes(r.code)}
                        onCheckedChange={(on) =>
                          setConfirmed((all) =>
                            on === true
                              ? [...all, r.code]
                              : all.filter((c) => c !== r.code),
                          )
                        }
                      />
                      {ar ? "نفس الشخص، حدّثه" : "Same person, update it"}
                    </label>
                  </>
                )}
                {r.changes
                  .filter((c) => c.field !== "photo")
                  .map((c) => (
                    <p key={c.field} className="break-words">
                      <span className="text-muted-foreground">
                        {label(c.field)}:{" "}
                      </span>
                      {c.typed && !takeHr[r.code] ? (
                        <>
                          <bdi className="font-medium">
                            {shown(c.field, c.from)}
                          </bdi>{" "}
                          <span className="text-muted-foreground">
                            {ar ? "(في الـ HR: " : "(in HR: "}
                            <bdi>{shown(c.field, c.to)}</bdi>)
                          </span>
                        </>
                      ) : (
                        <>
                          <bdi className="line-through opacity-60">
                            {shown(c.field, c.from)}
                          </bdi>{" "}
                          <bdi className="font-medium">
                            {shown(c.field, c.to)}
                          </bdi>
                        </>
                      )}
                    </p>
                  ))}
                {r.changes.some((c) => c.typed) && (
                  <label className="flex items-center gap-2">
                    <Checkbox
                      checked={!!takeHr[r.code]}
                      onCheckedChange={(on) =>
                        setTakeHr(({ [r.code]: _was, ...rest }) =>
                          on === true ? { ...rest, [r.code]: r.kind } : rest,
                        )
                      }
                    />
                    {ar
                      ? "خد قيمة الـ HR مكان المكتوب عندنا"
                      : "Take HR's value instead of ours"}
                  </label>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {data.kind === "ALL" && (
        <DataPagination
          total={data.pagination.total}
          pageSize={pageSize}
          onPageSizeChange={(n) => {
            setPageSize(n);
            setPage(1);
          }}
          currentPage={page}
          onPageChange={setPage}
        />
      )}

      {data.kind === "ALL" && data.newWithoutGender > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>
            {ar
              ? `الـ HR ما بعتش نوع ${data.newWithoutGender} موظف جديد. اللي ما تحددوش من الجدول اعتبره:`
              : `HR did not send the gender of ${data.newWithoutGender} new employees. Treat the ones not chosen in the table as:`}
          </span>
          <Select
            value={defaultGender}
            onValueChange={(v) => setDefaultGender(v as Gender | "none")}
          >
            <SelectTrigger className="w-40 h-8">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">
                {ar ? "ما تضيفهمش" : "Do not add"}
              </SelectItem>
              <SelectItem value="M">{ar ? "ذكر" : "Male"}</SelectItem>
              <SelectItem value="F">{ar ? "أنثى" : "Female"}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}

      <PermissionGate
        anyPermission={[
          ["hr_sync", "edit"],
          ["settings", "edit"],
        ]}
      >
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={counts.new === 0 || save.isPending}
            onClick={() => save.mutate({ addNew: true, updateExisting: false })}
          >
            {ar ? `إضافة الجديد (${counts.new})` : `Add new (${counts.new})`}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={updates === 0 || save.isPending}
            onClick={() => save.mutate({ addNew: false, updateExisting: true })}
          >
            {ar ? `تحديث الموجود (${updates})` : `Update existing (${updates})`}
          </Button>
        </div>
      </PermissionGate>
    </div>
  );
}

function GenderSelect({
  ar,
  value,
  onChange,
}: {
  ar: boolean;
  value: Gender | undefined;
  onChange: (g: Gender) => void;
}) {
  return (
    <Select value={value ?? ""} onValueChange={(v) => onChange(v as Gender)}>
      <SelectTrigger className="w-36 h-8">
        <SelectValue placeholder={ar ? "ذكر ولا أنثى؟" : "Male or female?"} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="M">{ar ? "ذكر" : "Male"}</SelectItem>
        <SelectItem value="F">{ar ? "أنثى" : "Female"}</SelectItem>
      </SelectContent>
    </Select>
  );
}
