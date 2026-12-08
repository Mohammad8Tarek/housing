import { useState, useEffect } from "react";
import { showPrintPreview } from "@/lib/print-preview";
import { useQuery } from "@tanstack/react-query";
import { useAuditLog, useListActivityLogs } from "@workspace/api-client-react";
import { useProperty } from "@/context/PropertyContext";
import { useLanguage } from "@/context/LanguageContext";
import { usePermission } from "@/hooks/use-permission";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { TableSkeleton } from "@/components/ui/page-states";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { DebouncedSearchInput } from "@/components/ui/debounced-search-input";
import { DateInput } from "@/components/ui/date-input";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { format } from "date-fns";
import {
  formatDate,
  formatDateTime,
  getExportFileName,
} from "@/lib/date-utils";
import { loadStyledXlsx, writeSunriseWorkbook } from "@/lib/xlsx-brand";
import {
  Activity,
  Download,
  Globe,
  KeyRound,
  Monitor,
  Printer,
  ShieldAlert,
  Copy,
  Eye,
  Terminal,
} from "lucide-react";
import { DataPagination } from "@/components/DataPagination";
import {
  ColumnChooser,
  useColumnVisibility,
} from "@/components/ui/column-chooser";

// How often the audit views refresh in the background (live tail). No manual
// refresh button — new events surface on their own.
const LIVE_REFRESH_MS = 20000;

const MODULES = [
  "all",
  "auth",
  "system",
  "dashboard",
  "housing",
  "housekeeping",
  "profiles",
  "accommodation",
  "reservations",
  "hosting_requests",
  "guest_hosting",
  "maintenance",
  "reports",
  "users",
  "settings",
  "activity_log",
  "properties",
  "documents",
  "evaluations",
  "portal_content",
  "activities",
  "smart_locks",
  "whatsapp",
  "inventory",
  "workers",
  "hr_sync",
  "portal_notifications",
];

// Two columns describe every event: `actionType` is the CATEGORY (the bucket:
// CREATE/UPDATE/DELETE/SECURITY/AUTH/…) and `action` is the SPECIFIC event
// (LOGIN, LOGIN_FAILED, "إضافة غرفة جديدة: رقم 101", …). The page filters on
// the category only — a single dropdown driven by the real distinct values
// present (facets), so it can never offer a value that isn't in the data or
// contradict another filter. A specific event is reached via the search box.
const ACTION_TYPE_LABELS: Record<string, { ar: string; en: string }> = {
  CREATE: { ar: "إنشاء", en: "Create" },
  UPDATE: { ar: "تعديل", en: "Update" },
  DELETE: { ar: "حذف", en: "Delete" },
  STATUS_CHANGE: { ar: "تغيير حالة", en: "Status change" },
  UPDATE_STATUS: { ar: "تغيير حالة", en: "Status change" },
  PERMISSIONS_CHANGE: { ar: "تغيير صلاحيات", en: "Permissions change" },
  CHECKIN: { ar: "تسجيل وصول", en: "Check-in" },
  CHECKOUT: { ar: "مغادرة", en: "Check-out" },
  TRANSFER: { ar: "نقل", en: "Transfer" },
  ISSUE_KEY: { ar: "إصدار مفتاح", en: "Issue key" },
  REVOKE_KEY: { ar: "إلغاء مفتاح", en: "Revoke key" },
  APPROVE: { ar: "اعتماد", en: "Approve" },
  AUTH: { ar: "دخول/خروج", en: "Auth" },
  SECURITY: { ar: "أمان", en: "Security" },
  INFO: { ar: "معلومات", en: "Info" },
};
const prettyActionType = (t: string, ar: boolean) => {
  const hit = ACTION_TYPE_LABELS[(t ?? "").toUpperCase()];
  return hit ? (ar ? hit.ar : hit.en) : t;
};

const SEVERITY_LABELS: Record<string, { ar: string; en: string }> = {
  info: { ar: "معلومات", en: "Info" },
  warning: { ar: "تحذير", en: "Warning" },
  high: { ar: "مرتفع", en: "High" },
  critical: { ar: "حرج", en: "Critical" },
  error: { ar: "خطأ", en: "Error" },
};
const prettySeverity = (s: string, ar: boolean) => {
  const hit = SEVERITY_LABELS[(s ?? "").toLowerCase()];
  return hit ? (ar ? hit.ar : hit.en) : s;
};
// Shown only until the live facets arrive, so the severity filter is never
// empty on first paint. Facets then replace it with the levels actually present.
const SEVERITY_FALLBACK = ["info", "warning", "high"];
const KEY_ACTIONS = [
  "all",
  "issue",
  "revoke",
  "extend",
  "reissue",
  "mobile_issue",
  "mobile_unlock",
];

const actionColor = (action: string) => {
  const a = (action ?? "").toUpperCase();
  if (a === "LOGIN_FAILED" || a.includes("SECURITY"))
    return "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300";
  if (a.includes("DELETE"))
    return "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300";
  if (a === "LOGIN" || a.includes("AUTH"))
    return "bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300";
  if (a === "LOGOUT")
    return "bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300";
  if (a.includes("CREATE") || a.includes("CHECKIN"))
    return "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300";
  if (a.includes("UPDATE") || a.includes("CHANGE"))
    return "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300";
  if (a.includes("CHECKOUT"))
    return "bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300";
  return "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400";
};

const keyActionColor = (action: string) => {
  const a = (action ?? "").toLowerCase();
  if (a === "issue")
    return "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300";
  if (a === "revoke")
    return "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300";
  if (a === "extend")
    return "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300";
  if (a === "reissue")
    return "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300";
  if (a === "mobile_issue")
    return "bg-teal-100 text-teal-800 dark:bg-teal-900/40 dark:text-teal-300";
  if (a === "mobile_unlock")
    return "bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-300";
  return "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400";
};

const prettyKeyAction = (action: string, ar: boolean) => {
  const a = (action ?? "").toLowerCase();
  if (a === "issue") return ar ? "إصدار" : "Issue";
  if (a === "revoke") return ar ? "إلغاء" : "Revoke";
  if (a === "extend") return ar ? "تمديد" : "Extend";
  if (a === "reissue") return ar ? "إعادة إصدار" : "Reissue";
  if (a === "mobile_issue") return ar ? "مفتاح موبايل" : "Mobile key";
  if (a === "mobile_unlock") return ar ? "فتح من الموبايل" : "Mobile unlock";
  return a ? a.charAt(0).toUpperCase() + a.slice(1) : "-";
};

const parseDetails = (
  rawDetails: any,
): { isJson: boolean; data: any; summary?: string; roomNumber?: string } => {
  if (!rawDetails) return { isJson: false, data: null };
  if (typeof rawDetails === "object") {
    const roomNumber =
      rawDetails.roomNumber ||
      (rawDetails.fromRoomNumber
        ? `${rawDetails.fromRoomNumber} ➔ ${rawDetails.toRoomNumber}`
        : undefined);
    return {
      isJson: true,
      data: rawDetails,
      summary: rawDetails.summary || rawDetails.message || undefined,
      roomNumber,
    };
  }
  try {
    const parsed = JSON.parse(rawDetails);
    const isJson = typeof parsed === "object" && parsed !== null;
    const roomNumber = isJson
      ? parsed.roomNumber ||
        (parsed.fromRoomNumber
          ? `${parsed.fromRoomNumber} ➔ ${parsed.toRoomNumber}`
          : undefined)
      : undefined;
    return {
      isJson,
      data: parsed,
      summary: parsed?.summary || parsed?.message || undefined,
      roomNumber,
    };
  } catch {
    return { isJson: false, data: rawDetails, summary: String(rawDetails) };
  }
};

const formatDetails = (details: any) => {
  if (!details) return "";
  const parsed = parseDetails(details);
  if (parsed.summary) return parsed.summary;
  if (typeof details === "string") return details;
  try {
    return Object.entries(details)
      .map(
        ([key, value]) =>
          `${key}: ${typeof value === "object" ? JSON.stringify(value) : value}`,
      )
      .join(" | ");
  } catch {
    return String(details);
  }
};

const escapeCsv = (value: string | number | null | undefined): string => {
  if (value === null || value === undefined) return "";
  let str = String(value);
  // Protect against CSV formula injection
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  const needsQuoting =
    str.includes(",") ||
    str.includes('"') ||
    str.includes("\n") ||
    str.includes("\r");
  if (!needsQuoting) return str;
  return `"${str.replace(/"/g, '""')}"`;
};

const escapeHtml = (value: string | number | null | undefined) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

function downloadCsv(filename: string, rows: string[]) {
  // Prepend UTF-8 BOM (\uFEFF) so Excel on Windows properly displays Arabic text
  const blob = new Blob(["\uFEFF" + rows.join("\n")], {
    type: "text/csv;charset=utf-8;",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function ActivityLog() {
  const { activePropertyId } = useProperty();
  const { language } = useLanguage();
  const { can } = usePermission();
  const ar = language === "ar";
  const canViewActivityLog = can("activity_log", "view");
  const canExportActivityLog = can("activity_log", "export");
  const keyAuditPropertyId =
    typeof activePropertyId === "number" ? activePropertyId : 0;

  const [activeView, setActiveView] = useState<"activity" | "keys">("activity");
  const [selectedLog, setSelectedLog] = useState<any | null>(null);
  const [moduleFilter, setModuleFilter] = useState("all");
  const [actionTypeFilter, setActionTypeFilter] = useState("all");
  const [entityTypeFilter, setEntityTypeFilter] = useState("all");
  const [entityIdFilter, setEntityIdFilter] = useState<number | null>(null);
  const [severityFilter, setSeverityFilter] = useState("all");
  const [activityDateFrom, setActivityDateFrom] = useState("");
  const [activityDateTo, setActivityDateTo] = useState("");
  const [search, setSearch] = useState("");
  const [pageSize, setPageSize] = useState(20);
  const [currentPage, setCurrentPage] = useState(1);

  const [keySearch, setKeySearch] = useState("");
  const [keyActionFilter, setKeyActionFilter] = useState("all");
  const [keyDateFrom, setKeyDateFrom] = useState("");
  const [keyDateTo, setKeyDateTo] = useState("");
  const [keyPageSize, setKeyPageSize] = useState(20);
  const [keyCurrentPage, setKeyCurrentPage] = useState(1);

  const { data: keyLogsRaw = [], isLoading: isKeyLogsLoading } =
    useAuditLog(keyAuditPropertyId);
  const keyLogs: any[] = Array.isArray(keyLogsRaw)
    ? keyLogsRaw
    : ((keyLogsRaw as any)?.data as any[]) || [];

  const {
    data: logsResponse,
    isLoading,
    refetch,
  } = useListActivityLogs(
    {
      propertyId: activePropertyId,
      page: currentPage,
      limit: pageSize,
      search: search || undefined,
      module: moduleFilter === "all" ? undefined : moduleFilter,
      actionType: actionTypeFilter === "all" ? undefined : actionTypeFilter,
      entityType: entityTypeFilter === "all" ? undefined : entityTypeFilter,
      entityId: entityIdFilter ?? undefined,
      severity: severityFilter === "all" ? undefined : severityFilter,
      dateFrom: activityDateFrom || undefined,
      dateTo: activityDateTo || undefined,
    } as any,
    // Live tail: refresh quietly in the background so new events appear without
    // a manual refresh button. keepPreviousData avoids a flash while refetching.
    {
      query: {
        enabled: true,
        refetchInterval: LIVE_REFRESH_MS,
        placeholderData: (prev: any) => prev,
      } as any,
    },
  );

  // Distinct filter values present in the current scope (for precise dropdowns).
  const { data: facets } = useQuery<{
    modules: string[];
    actionTypes: string[];
    entityTypes: string[];
    severities: string[];
  }>({
    queryKey: ["activity-log-facets", activePropertyId],
    queryFn: async () => {
      const res = await fetch(
        `/api/activity-logs/facets?propertyId=${activePropertyId}`,
      );
      if (!res.ok)
        return {
          modules: [],
          actionTypes: [],
          entityTypes: [],
          severities: [],
        };
      return res.json();
    },
    refetchInterval: LIVE_REFRESH_MS,
  });

  // Compact aggregates for the header summary strip. Scoped to the active
  // property + current date range so the numbers match the table below.
  const { data: summary } = useQuery<{
    total: number;
    today: number;
    securityToday: number;
    logins: number;
    deletions: number;
    securityAlerts: number;
    topUsers: { name: string; count: number }[];
    topModules: { name: string; count: number }[];
  }>({
    // Scoped exactly like the table so the header cards and the rows always
    // agree: same property, date range, and every active filter.
    queryKey: [
      "activity-log-summary",
      activePropertyId,
      activityDateFrom,
      activityDateTo,
      moduleFilter,
      actionTypeFilter,
      entityTypeFilter,
      entityIdFilter,
      severityFilter,
      search,
    ],
    queryFn: async () => {
      const params = new URLSearchParams({
        propertyId: String(activePropertyId ?? "all"),
      });
      if (activityDateFrom) params.set("dateFrom", activityDateFrom);
      if (activityDateTo) params.set("dateTo", activityDateTo);
      if (moduleFilter !== "all") params.set("module", moduleFilter);
      if (actionTypeFilter !== "all")
        params.set("actionType", actionTypeFilter);
      if (entityTypeFilter !== "all")
        params.set("entityType", entityTypeFilter);
      if (entityIdFilter != null)
        params.set("entityId", String(entityIdFilter));
      if (severityFilter !== "all") params.set("severity", severityFilter);
      if (search) params.set("search", search);
      const res = await fetch(
        `/api/activity-logs/summary?${params.toString()}`,
      );
      if (!res.ok)
        return {
          total: 0,
          today: 0,
          securityToday: 0,
          logins: 0,
          deletions: 0,
          securityAlerts: 0,
          topUsers: [],
          topModules: [],
        };
      return res.json();
    },
    refetchInterval: LIVE_REFRESH_MS,
  });

  const paginated: any[] = Array.isArray(logsResponse)
    ? logsResponse
    : ((logsResponse as any)?.data as any[]) || [];
  const totalLogs =
    (logsResponse as any)?.pagination?.total || paginated.length;

  // Replaced client-side filtering and pagination with server-side response

  const filteredKeyLogs = keyLogs.filter((log: any) => {
    const action = (log.action ?? "").toLowerCase();
    const details = formatDetails(log.details).toLowerCase();
    const term = keySearch.toLowerCase();
    const createdAt = log.createdAt ? new Date(log.createdAt) : null;
    const fromOk =
      !keyDateFrom ||
      (createdAt && createdAt >= new Date(`${keyDateFrom}T00:00:00`));
    const toOk =
      !keyDateTo ||
      (createdAt && createdAt <= new Date(`${keyDateTo}T23:59:59`));
    const matchesAction =
      keyActionFilter === "all" || action === keyActionFilter;
    const matchesSearch =
      !term ||
      String(log.id ?? "").includes(term) ||
      String(log.keyId ?? "").includes(term) ||
      String(log.performedBy ?? "").includes(term) ||
      (log.cardNumber ?? "").toLowerCase().includes(term) ||
      (log.roomNumber ?? "").toLowerCase().includes(term) ||
      action.includes(term) ||
      details.includes(term);
    return matchesAction && matchesSearch && fromOk && toOk;
  });

  const paginatedKeyLogs = filteredKeyLogs.slice(
    (keyCurrentPage - 1) * keyPageSize,
    keyCurrentPage * keyPageSize,
  );

  const COLS = [
    {
      key: "datetime",
      label: "Date & Time",
      labelAr: "التاريخ والوقت",
      defaultVisible: true,
    },
    {
      key: "property",
      label: "Property",
      labelAr: "المنشأة",
      defaultVisible: true,
    },
    { key: "user", label: "User", labelAr: "المستخدم", defaultVisible: true },
    {
      key: "action",
      label: "Action",
      labelAr: "الإجراء",
      defaultVisible: true,
    },
    { key: "module", label: "Module", labelAr: "الوحدة", defaultVisible: true },
    {
      key: "ip",
      label: "IP Address",
      labelAr: "عنوان IP",
      defaultVisible: true,
    },
    {
      key: "details",
      label: "Details",
      labelAr: "التفاصيل",
      defaultVisible: true,
    },
  ];
  const { visible, toggle, showAll, hideAll, isVisible } =
    useColumnVisibility(COLS);

  // Permission gate must come AFTER every hook above so the hook order stays
  // stable across renders (an early return before the hooks violated the rules
  // of hooks and could crash when a user lacked activity_log.view).
  if (!canViewActivityLog) {
    return (
      <div className="min-h-[320px] flex flex-col items-center justify-center rounded-lg border border-red-200 bg-red-50/80 p-8 text-center">
        <ShieldAlert className="w-10 h-10 text-red-600" />
        <h2 className="mt-4 text-xl font-semibold">
          {ar ? "غير مسموح" : "Access denied"}
        </h2>
        <p className="mt-2 text-sm text-muted-foreground max-w-md">
          {ar
            ? "ليس لديك صلاحية عرض سجل النشاط. يرجى التواصل مع مشرف النظام."
            : "You do not have permission to view activity logs. Contact your administrator if you believe this is an error."}
        </p>
      </div>
    );
  }

  const exportActivityCsv = () => {
    const header = [
      "ID",
      "Timestamp",
      "Property",
      "Username",
      "Role",
      "Action",
      "Module",
      "Severity",
      "IP Address",
      "Details",
    ]
      .map(escapeCsv)
      .join(",");
    const rows = paginated.map((l: any) =>
      [
        l.id,
        l.timestamp,
        (l as any).propertyName ||
          (l.propertyId ? `Property #${l.propertyId}` : "Global"),
        l.username,
        l.userRole ?? "",
        l.action,
        l.module,
        (l as any).severity ?? "info",
        (l as any).ipAddress ?? "",
        formatDetails((l as any).details),
      ]
        .map(escapeCsv)
        .join(","),
    );
    downloadCsv(`activity-log-${format(new Date(), "yyyy-MM-dd")}.csv`, [
      header,
      ...rows,
    ]);
  };

  // Branded Excel export (Sunrise styling), mirroring the CSV columns.
  const exportActivityXlsx = async () => {
    try {
      const XLSX = await loadStyledXlsx();
      const header = [
        "ID",
        ar ? "التاريخ والوقت" : "Timestamp",
        ar ? "المنشأة" : "Property",
        ar ? "المستخدم" : "User",
        ar ? "الدور" : "Role",
        ar ? "الإجراء" : "Action",
        ar ? "الوحدة" : "Module",
        ar ? "الخطورة" : "Severity",
        "IP",
        ar ? "التفاصيل" : "Details",
      ];
      const rows = paginated.map((l: any) => [
        l.id,
        formatDateTime(l.timestamp, "-"),
        (l as any).propertyName ||
          (l.propertyId ? `#${l.propertyId}` : ar ? "عام" : "Global"),
        l.username,
        l.userRole ?? "",
        l.action,
        l.module,
        (l as any).severity ?? "info",
        (l as any).ipAddress ?? "",
        formatDetails((l as any).details),
      ]);
      const ws = XLSX.utils.aoa_to_sheet([header, ...rows]);
      ws["!cols"] = [
        { wch: 8 },
        { wch: 20 },
        { wch: 16 },
        { wch: 18 },
        { wch: 12 },
        { wch: 20 },
        { wch: 16 },
        { wch: 10 },
        { wch: 16 },
        { wch: 40 },
      ];
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(
        wb,
        ws,
        (ar ? "سجل النشاط" : "Activity Log").slice(0, 31),
      );
      await writeSunriseWorkbook(
        wb,
        getExportFileName("activity-log", "xlsx"),
        {
          rtl: ar,
        },
      );
    } catch (err) {
      console.error("Activity XLSX export failed:", err);
      toast.error(ar ? "تعذّر تصدير Excel" : "Excel export failed");
    }
  };

  // Quick date ranges for the activity filter (today / last N days).
  const applyQuickRange = (days: number) => {
    const to = new Date();
    const from = new Date();
    from.setDate(from.getDate() - (days - 1));
    const fmt = (d: Date) => format(d, "yyyy-MM-dd");
    setActivityDateFrom(fmt(from));
    setActivityDateTo(fmt(to));
    setCurrentPage(1);
  };
  const isQuickRangeActive = (days: number) => {
    if (!activityDateFrom || !activityDateTo) return false;
    const to = new Date();
    const from = new Date();
    from.setDate(from.getDate() - (days - 1));
    return (
      activityDateFrom === format(from, "yyyy-MM-dd") &&
      activityDateTo === format(to, "yyyy-MM-dd")
    );
  };

  const exportKeyCsv = () => {
    const header = [
      "ID",
      "Timestamp",
      "Action",
      "Key ID",
      "Room",
      "Card Number",
      "Performed By",
      "Details",
    ]
      .map(escapeCsv)
      .join(",");
    const rows = filteredKeyLogs.map((l: any) =>
      [
        l.id,
        l.createdAt,
        l.action,
        l.keyId ?? "",
        l.roomNumber ?? "",
        l.cardNumber ?? "",
        l.performedBy ?? "",
        formatDetails(l.details),
      ]
        .map(escapeCsv)
        .join(","),
    );
    downloadCsv(`key-audit-${format(new Date(), "yyyy-MM-dd")}.csv`, [
      header,
      ...rows,
    ]);
  };

  const printKeyReport = () => {
    const rows = filteredKeyLogs
      .map(
        (l: any) => `
      <tr>
        <td>${escapeHtml(formatDateTime(l.createdAt, "-"))}</td>
        <td>${escapeHtml(prettyKeyAction(l.action, ar))}</td>
        <td>${escapeHtml(l.roomNumber || "-")}</td>
        <td>${escapeHtml(l.cardNumber || "-")}</td>
        <td>${escapeHtml(l.keyId ?? "-")}</td>
        <td>${escapeHtml(l.performedBy ?? "-")}</td>
        <td>${escapeHtml(formatDetails(l.details) || "-")}</td>
      </tr>
    `,
      )
      .join("");

    const html = `
      <!doctype html>
      <html dir="${ar ? "rtl" : "ltr"}">
        <head>
          <meta charset="utf-8" />
          <title>${ar ? "تقرير سجل المفاتيح" : "Key Audit Report"}</title>
          <style>
            body { font-family: Arial, sans-serif; padding: 24px; color: #111827; }
            h1 { margin: 0; font-size: 22px; }
            .meta { margin: 8px 0 18px; color: #6b7280; font-size: 12px; }
            table { width: 100%; border-collapse: collapse; font-size: 12px; }
            th, td { border: 1px solid #d1d5db; padding: 8px; vertical-align: top; }
            th { background: #f3f4f6; text-align: ${ar ? "right" : "left"}; }
            tr:nth-child(even) td { background: #fafafa; }
          </style>
        </head>
        <body>
          <h1>${ar ? "تقرير سجل المفاتيح" : "Key Audit Report"}</h1>
          <div class="meta">
            ${ar ? "تاريخ الطباعة" : "Printed at"}: ${escapeHtml(formatDateTime(new Date()))}
            &nbsp; | &nbsp;
            ${ar ? "عدد السجلات" : "Records"}: ${filteredKeyLogs.length}
          </div>
          <table>
            <thead>
              <tr>
                <th>${ar ? "التاريخ والوقت" : "Date & Time"}</th>
                <th>${ar ? "الإجراء" : "Action"}</th>
                <th>${ar ? "الغرفة" : "Room"}</th>
                <th>${ar ? "رقم الكارت" : "Card Number"}</th>
                <th>${ar ? "رقم المفتاح" : "Key ID"}</th>
                <th>${ar ? "بواسطة" : "By"}</th>
                <th>${ar ? "التفاصيل" : "Details"}</th>
              </tr>
            </thead>
            <tbody>${rows || `<tr><td colspan="7">${ar ? "لا توجد سجلات" : "No records"}</td></tr>`}</tbody>
          </table>
        </body>
      </html>
    `;
    showPrintPreview(html);
  };

  const keyStats = [
    {
      label: ar ? "إجمالي العمليات" : "Total Events",
      value: filteredKeyLogs.length,
      color: "text-foreground",
    },
    {
      label: ar ? "إصدار" : "Issued",
      value: filteredKeyLogs.filter((l: any) => l.action === "issue").length,
      color: "text-green-600",
    },
    {
      label: ar ? "إلغاء" : "Revoked",
      value: filteredKeyLogs.filter((l: any) => l.action === "revoke").length,
      color: "text-red-600",
    },
    {
      label: ar ? "الغرف المتأثرة" : "Rooms",
      value: new Set(
        filteredKeyLogs.map((l: any) => l.roomNumber).filter(Boolean),
      ).size,
      color: "text-blue-600",
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Activity className="w-6 h-6 text-[#C9A24D]" />
            {ar ? "سجل النشاط" : "Activity Log"}
          </h1>
        </div>
        <div className="flex gap-2 self-start sm:self-auto">
          {activeView === "activity" ? (
            <>
              <ColumnChooser
                cols={COLS}
                visible={visible}
                onToggle={toggle}
                onShowAll={showAll}
                onHideAll={hideAll}
                ar={ar}
              />
              {canExportActivityLog && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={exportActivityCsv}
                  className="gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  {ar ? "تصدير CSV" : "Export CSV"}
                </Button>
              )}
              {canExportActivityLog && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={exportActivityXlsx}
                  className="gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  {ar ? "تصدير Excel" : "Export Excel"}
                </Button>
              )}
            </>
          ) : (
            <>
              {canExportActivityLog && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={exportKeyCsv}
                  className="gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  {ar ? "تصدير CSV" : "Export CSV"}
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={printKeyReport}
                className="gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" />
                {ar ? "طباعة تقرير" : "Print Report"}
              </Button>
            </>
          )}
        </div>
      </div>

      <div className="inline-flex rounded-lg border bg-muted/30 p-1">
        <button
          type="button"
          onClick={() => setActiveView("activity")}
          className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
            activeView === "activity"
              ? "bg-background text-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <Activity className="w-4 h-4" />
          {ar ? "سجل النشاط" : "Activity"}
        </button>
        <button
          type="button"
          onClick={() => setActiveView("keys")}
          className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
            activeView === "keys"
              ? "bg-background text-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <KeyRound className="w-4 h-4" />
          {ar ? "سجل المفاتيح" : "Keys"}
        </button>
      </div>

      {activeView === "activity" ? (
        <>
          <div className="flex gap-2 flex-wrap items-center">
            <DebouncedSearchInput
              placeholder={
                ar
                  ? "بحث بالمستخدم أو الإجراء أو IP..."
                  : "Search by user, action, IP..."
              }
              value={search}
              onDebouncedChange={(v) => {
                setSearch(v);
                setCurrentPage(1);
              }}
              delay={300}
              className="w-56"
            />
            <Select
              value={moduleFilter}
              onValueChange={(v) => {
                setModuleFilter(v);
                setCurrentPage(1);
              }}
            >
              <SelectTrigger className="w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MODULES.map((m) => (
                  <SelectItem key={m} value={m}>
                    {m === "all"
                      ? ar
                        ? "كل الوحدات"
                        : "All Modules"
                      : m === "hr_sync"
                        ? ar
                          ? "الموارد البشرية (HR Sync)"
                          : "HR Sync"
                        : m.charAt(0).toUpperCase() + m.slice(1)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {/* Single category filter (actionType), driven by the real values
                present so it never overlaps or contradicts another filter. */}
            <Select
              value={actionTypeFilter}
              onValueChange={(v) => {
                setActionTypeFilter(v);
                setCurrentPage(1);
              }}
            >
              <SelectTrigger className="w-40">
                <SelectValue placeholder={ar ? "نوع العملية" : "Action type"} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">
                  {ar ? "كل أنواع العمليات" : "All action types"}
                </SelectItem>
                {(facets?.actionTypes ?? []).map((t) => (
                  <SelectItem key={t} value={t}>
                    {prettyActionType(t, ar)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={severityFilter}
              onValueChange={(v) => {
                setSeverityFilter(v);
                setCurrentPage(1);
              }}
            >
              <SelectTrigger className="w-32">
                <SelectValue placeholder={ar ? "الخطورة" : "Severity"} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">
                  {ar ? "كل المستويات" : "All severity"}
                </SelectItem>
                {(facets?.severities?.length
                  ? facets.severities
                  : SEVERITY_FALLBACK
                ).map((s) => (
                  <SelectItem key={s} value={s}>
                    {prettySeverity(s, ar)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {(facets?.entityTypes?.length ?? 0) > 0 && (
              <Select
                value={entityTypeFilter}
                onValueChange={(v) => {
                  setEntityTypeFilter(v);
                  setCurrentPage(1);
                }}
              >
                <SelectTrigger className="w-36">
                  <SelectValue placeholder={ar ? "نوع الكيان" : "Entity"} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">
                    {ar ? "كل الكيانات" : "All entities"}
                  </SelectItem>
                  {facets!.entityTypes.map((t) => (
                    <SelectItem key={t} value={t}>
                      {t}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <DateInput
              value={activityDateFrom}
              onChange={(iso) => {
                setActivityDateFrom(iso);
                setCurrentPage(1);
              }}
              className="w-36"
              placeholder={ar ? "من تاريخ..." : "From date..."}
            />
            <DateInput
              value={activityDateTo}
              onChange={(iso) => {
                setActivityDateTo(iso);
                setCurrentPage(1);
              }}
              className="w-36"
              placeholder={ar ? "إلى تاريخ..." : "To date..."}
            />
            {entityIdFilter != null && (
              <Badge
                variant="outline"
                className="h-9 px-2 gap-1 border-sky-500/40 text-sky-700 dark:text-sky-400 bg-sky-50/60 dark:bg-sky-950/20"
              >
                {ar ? "كيان" : "Entity"} #{entityIdFilter}
                <button
                  type="button"
                  onClick={() => {
                    setEntityIdFilter(null);
                    setCurrentPage(1);
                  }}
                  className="hover:text-rose-600"
                >
                  ✕
                </button>
              </Badge>
            )}
            {(search ||
              moduleFilter !== "all" ||
              actionTypeFilter !== "all" ||
              entityTypeFilter !== "all" ||
              entityIdFilter != null ||
              severityFilter !== "all" ||
              activityDateFrom ||
              activityDateTo) && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSearch("");
                  setModuleFilter("all");
                  setActionTypeFilter("all");
                  setEntityTypeFilter("all");
                  setEntityIdFilter(null);
                  setSeverityFilter("all");
                  setActivityDateFrom("");
                  setActivityDateTo("");
                  setCurrentPage(1);
                }}
                className="h-9 px-2 text-xs text-muted-foreground hover:text-foreground"
              >
                {ar ? "إعادة ضبط" : "Reset"}
              </Button>
            )}
          </div>

          {/* Quick date ranges + live auto-refresh indicator */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-xs text-muted-foreground">
                {ar ? "فترة سريعة:" : "Quick range:"}
              </span>
              {[
                { d: 1, label: ar ? "اليوم" : "Today" },
                { d: 7, label: ar ? "آخر 7 أيام" : "Last 7 days" },
                { d: 30, label: ar ? "آخر 30 يوم" : "Last 30 days" },
              ].map((q) => (
                <Button
                  key={q.d}
                  variant={isQuickRangeActive(q.d) ? "default" : "outline"}
                  size="sm"
                  className="h-7 px-2.5 text-xs"
                  onClick={() => applyQuickRange(q.d)}
                >
                  {q.label}
                </Button>
              ))}
            </div>
            <span
              className="inline-flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400"
              title={ar ? "تحديث تلقائي مباشر" : "Auto-refreshing"}
            >
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
              </span>
              {ar ? "مباشر" : "Live"}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {[
              // Counts come from the server summary (whole filtered result set),
              // not the current page, so they reflect real totals.
              {
                label: ar ? "إجمالي السجلات" : "Total Records",
                value: summary?.total ?? totalLogs,
                color: "text-foreground",
              },
              {
                label: ar ? "تسجيلات دخول" : "Logins",
                value: summary?.logins ?? 0,
                color: "text-purple-600",
              },
              {
                label: ar ? "تحذيرات أمان" : "Security Alerts",
                value: summary?.securityAlerts ?? 0,
                color: "text-amber-600",
              },
              {
                label: ar ? "إجراءات حذف" : "Deletions",
                value: summary?.deletions ?? 0,
                color: "text-red-600",
              },
            ].map((stat) => (
              <div
                key={stat.label}
                className="border rounded-lg p-3 bg-card text-center"
              >
                <p className={`text-2xl font-bold ${stat.color}`}>
                  {stat.value}
                </p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {stat.label}
                </p>
              </div>
            ))}
          </div>

          {/* Top statistical summary (server-aggregated, scoped to filters) */}
          {summary &&
            (summary.topUsers.length > 0 || summary.topModules.length > 0) && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="border rounded-lg p-3 bg-card">
                  <p className="text-xs font-semibold text-muted-foreground mb-2">
                    {ar ? "الأكثر نشاطًا" : "Most active users"}
                  </p>
                  <div className="space-y-1">
                    {summary.topUsers.slice(0, 5).map((u) => (
                      <div
                        key={u.name}
                        className="flex items-center justify-between text-xs"
                      >
                        <span className="truncate">{u.name}</span>
                        <Badge variant="secondary" className="ms-2 shrink-0">
                          {u.count}
                        </Badge>
                      </div>
                    ))}
                    {summary.topUsers.length === 0 && (
                      <p className="text-xs text-muted-foreground">—</p>
                    )}
                  </div>
                </div>
                <div className="border rounded-lg p-3 bg-card">
                  <p className="text-xs font-semibold text-muted-foreground mb-2">
                    {ar ? "أكثر الوحدات نشاطًا" : "Top modules"}
                  </p>
                  <div className="space-y-1">
                    {summary.topModules.slice(0, 5).map((m) => (
                      <div
                        key={m.name}
                        className="flex items-center justify-between text-xs"
                      >
                        <span className="truncate">{m.name}</span>
                        <Badge variant="secondary" className="ms-2 shrink-0">
                          {m.count}
                        </Badge>
                      </div>
                    ))}
                    {summary.topModules.length === 0 && (
                      <p className="text-xs text-muted-foreground">—</p>
                    )}
                  </div>
                </div>
                <div className="border rounded-lg p-3 bg-card flex flex-col justify-center gap-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-muted-foreground">
                      {ar ? "نشاط اليوم" : "Today's activity"}
                    </span>
                    <span className="font-bold text-sky-600">
                      {summary.today}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-muted-foreground">
                      {ar ? "تنبيهات أمان اليوم" : "Security alerts today"}
                    </span>
                    <span className="font-bold text-amber-600">
                      {summary.securityToday}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-muted-foreground">
                      {ar ? "الإجمالي (حسب الفلاتر)" : "Total (scoped)"}
                    </span>
                    <span className="font-bold">{summary.total}</span>
                  </div>
                </div>
              </div>
            )}

          {isLoading ? (
            <TableSkeleton rows={6} columns={6} />
          ) : (
            <div className="border rounded-lg bg-card overflow-hidden">
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/30">
                    {isVisible("datetime") && (
                      <TableHead className="font-semibold whitespace-nowrap">
                        {ar ? "التاريخ والوقت" : "Date & Time"}
                      </TableHead>
                    )}
                    {isVisible("property") && (
                      <TableHead className="font-semibold whitespace-nowrap">
                        {ar ? "المنشأة" : "Property"}
                      </TableHead>
                    )}
                    {isVisible("user") && (
                      <TableHead className="font-semibold">
                        {ar ? "المستخدم" : "User"}
                      </TableHead>
                    )}
                    {isVisible("action") && (
                      <TableHead className="font-semibold">
                        {ar ? "الإجراء" : "Action"}
                      </TableHead>
                    )}
                    {isVisible("module") && (
                      <TableHead className="font-semibold">
                        {ar ? "الوحدة" : "Module"}
                      </TableHead>
                    )}
                    {isVisible("ip") && (
                      <TableHead className="font-semibold">
                        {ar ? "عنوان IP" : "IP Address"}
                      </TableHead>
                    )}
                    {isVisible("details") && (
                      <TableHead className="font-semibold">
                        {ar ? "التفاصيل" : "Details"}
                      </TableHead>
                    )}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paginated.map((log: any) => (
                    <TableRow
                      key={log.id}
                      className={`hover:bg-muted/20 ${(log as any).severity === "warning" ? "bg-amber-50/30 dark:bg-amber-950/10" : ""}`}
                    >
                      {isVisible("datetime") && (
                        <TableCell className="text-xs font-mono whitespace-nowrap">
                          <div className="font-medium text-foreground">
                            {formatDate(log.timestamp, "-")}
                          </div>
                          <div className="text-muted-foreground">
                            {log.timestamp
                              ? format(new Date(log.timestamp), "HH:mm:ss")
                              : ""}
                          </div>
                        </TableCell>
                      )}
                      {isVisible("property") && (
                        <TableCell className="text-xs whitespace-nowrap">
                          <Badge
                            variant="outline"
                            className="font-medium text-[11px] bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-800"
                          >
                            {(log as any).propertyName ||
                              (log.propertyId
                                ? `Hotel #${log.propertyId}`
                                : ar
                                  ? "النظام العام"
                                  : "Global")}
                          </Badge>
                        </TableCell>
                      )}
                      {isVisible("user") && (
                        <TableCell>
                          <div className="flex items-center gap-1.5">
                            <div className="w-6 h-6 rounded-full bg-primary/10 flex items-center justify-center text-[10px] font-bold text-primary flex-shrink-0">
                              {(log.username ?? "?").charAt(0).toUpperCase()}
                            </div>
                            <div className="min-w-0">
                              <p className="text-sm font-medium">
                                {log.username || "-"}
                              </p>
                              {log.userRole && (
                                <p className="text-[10px] text-muted-foreground capitalize">
                                  {log.userRole.replace(/_/g, " ")}
                                </p>
                              )}
                            </div>
                          </div>
                        </TableCell>
                      )}
                      {isVisible("action") && (
                        <TableCell>
                          <span
                            className={`px-2 py-0.5 rounded-full text-xs font-semibold ${actionColor(log.action)}`}
                          >
                            {log.action}
                          </span>
                          {(log as any).severity === "warning" && (
                            <ShieldAlert className="inline-block w-3 h-3 ml-1 text-amber-500" />
                          )}
                        </TableCell>
                      )}
                      {isVisible("module") && (
                        <TableCell>
                          {log.module && (
                            <Badge
                              variant="outline"
                              className="text-xs capitalize"
                            >
                              {log.module === "hr_sync"
                                ? ar
                                  ? "الموارد البشرية (HR)"
                                  : "HR Sync"
                                : log.module}
                            </Badge>
                          )}
                          {log.entityType &&
                            (log.entityId ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setEntityTypeFilter(log.entityType);
                                  setEntityIdFilter(Number(log.entityId));
                                  setCurrentPage(1);
                                }}
                                title={
                                  ar
                                    ? "عرض كل ما جرى على هذا الكيان"
                                    : "Show everything for this entity"
                                }
                                className="ml-1 text-[10px] text-sky-600 dark:text-sky-400 hover:underline"
                              >
                                {log.entityType} #{log.entityId}
                              </button>
                            ) : (
                              <span className="ml-1 text-[10px] text-muted-foreground">
                                {log.entityType}
                              </span>
                            ))}
                        </TableCell>
                      )}
                      {isVisible("ip") && (
                        <TableCell>
                          {(log as any).ipAddress ? (
                            <div className="flex items-center gap-1 text-xs font-mono text-muted-foreground">
                              <Globe className="w-3 h-3 flex-shrink-0" />
                              {(log as any).ipAddress}
                            </div>
                          ) : (
                            <span className="text-muted-foreground/30 text-xs">
                              -
                            </span>
                          )}
                          {(log as any).userAgent && (
                            <div className="flex items-center gap-1 mt-0.5">
                              <Monitor className="w-3 h-3 text-muted-foreground/30 flex-shrink-0" />
                              <span
                                className="text-[10px] text-muted-foreground/40 truncate max-w-[100px]"
                                title={(log as any).userAgent}
                              >
                                {(log as any).userAgent?.split(" ")[0]}
                              </span>
                            </div>
                          )}
                        </TableCell>
                      )}
                      {isVisible("details") && (
                        <TableCell className="text-sm text-muted-foreground max-w-[280px]">
                          {(() => {
                            const p = parseDetails((log as any).details);
                            return (
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 min-w-0 flex-1">
                                  {p.roomNumber && (
                                    <Badge
                                      variant="secondary"
                                      className="px-1.5 py-0 text-[10px] font-mono font-bold bg-blue-100/90 text-blue-800 dark:bg-blue-900/60 dark:text-blue-200 shrink-0"
                                      title={
                                        ar
                                          ? `الغرفة: ${p.roomNumber}`
                                          : `Room: ${p.roomNumber}`
                                      }
                                    >
                                      {p.roomNumber}
                                    </Badge>
                                  )}
                                  <p
                                    className="truncate text-xs text-foreground/80 font-medium"
                                    title={(log as any).details ?? ""}
                                  >
                                    {p.summary ||
                                      (typeof p.data === "string"
                                        ? p.data
                                        : (log as any).details) ||
                                      "-"}
                                  </p>
                                </div>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-6 px-1.5 text-[11px] gap-1 text-primary hover:bg-primary/10 flex-shrink-0"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedLog(log);
                                  }}
                                  title={
                                    ar
                                      ? "عرض التفاصيل الكاملة"
                                      : "View full details"
                                  }
                                >
                                  <Eye className="w-3 h-3" />
                                  {ar ? "تفاصيل" : "Details"}
                                </Button>
                              </div>
                            );
                          })()}
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                  {paginated.length === 0 && (
                    <TableRow>
                      <TableCell
                        colSpan={visible.size}
                        className="py-12 text-center"
                      >
                        <div className="flex flex-col items-center gap-2 text-muted-foreground">
                          <Activity className="w-8 h-8 opacity-30" />
                          <p className="font-medium">
                            {ar ? "لا توجد سجلات مطابقة" : "No matching logs"}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {ar
                              ? "ستظهر أحداث النظام هنا"
                              : "System activities will appear here"}
                          </p>
                        </div>
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>

              <Dialog
                open={!!selectedLog}
                onOpenChange={(open) => !open && setSelectedLog(null)}
              >
                <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
                  {selectedLog &&
                    (() => {
                      const detailsParsed = parseDetails(
                        (selectedLog as any).details,
                      );
                      return (
                        <div className="space-y-4">
                          <DialogHeader>
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span
                                  className={`px-2.5 py-1 rounded-full text-xs font-bold ${actionColor(selectedLog.action)}`}
                                >
                                  {selectedLog.action}
                                </span>
                                {selectedLog.module && (
                                  <Badge
                                    variant="outline"
                                    className="text-xs uppercase"
                                  >
                                    {selectedLog.module}
                                  </Badge>
                                )}
                                {(selectedLog as any).severity && (
                                  <Badge
                                    variant={
                                      (selectedLog as any).severity ===
                                        "warning" ||
                                      (selectedLog as any).severity ===
                                        "high" ||
                                      (selectedLog as any).severity === "error"
                                        ? "destructive"
                                        : "secondary"
                                    }
                                    className="text-xs uppercase"
                                  >
                                    {(selectedLog as any).severity}
                                  </Badge>
                                )}
                                {(selectedLog as any).propertyName && (
                                  <Badge
                                    variant="outline"
                                    className="text-xs bg-muted/40 font-medium"
                                  >
                                    {(selectedLog as any).propertyName}
                                  </Badge>
                                )}
                              </div>
                              <span className="text-xs text-muted-foreground font-mono">
                                {formatDateTime(selectedLog.timestamp, "-")}
                              </span>
                            </div>
                            <DialogTitle className="text-lg font-bold mt-2">
                              {ar
                                ? "تفاصيل العملية والنشاط"
                                : "Activity Log Details"}
                            </DialogTitle>
                            <DialogDescription className="text-xs text-muted-foreground">
                              {ar
                                ? `رقم السجل: #${selectedLog.id}`
                                : `Record ID: #${selectedLog.id}`}
                            </DialogDescription>
                          </DialogHeader>

                          {detailsParsed.summary && (
                            <div className="p-3.5 rounded-xl bg-primary/5 border border-primary/20 text-sm">
                              <p className="font-semibold text-primary mb-1">
                                {ar ? "ملخص الإجراء:" : "Action Summary:"}
                              </p>
                              <p className="text-foreground leading-relaxed">
                                {detailsParsed.summary}
                              </p>
                            </div>
                          )}

                          <div
                            className={`grid grid-cols-2 ${detailsParsed.roomNumber ? "sm:grid-cols-4" : "sm:grid-cols-4"} gap-2.5 text-xs`}
                          >
                            <div className="p-3 rounded-lg bg-muted/40 border">
                              <p className="text-muted-foreground font-medium mb-1">
                                {ar ? "المستخدم:" : "User:"}
                              </p>
                              <p className="font-semibold text-foreground">
                                {selectedLog.username || "-"}
                              </p>
                              {selectedLog.userRole && (
                                <p className="text-[10px] text-muted-foreground capitalize mt-0.5">
                                  {selectedLog.userRole}
                                </p>
                              )}
                            </div>
                            <div className="p-3 rounded-lg bg-muted/40 border">
                              <p className="text-muted-foreground font-medium mb-1">
                                {ar ? "المنشأة:" : "Property:"}
                              </p>
                              <p className="font-semibold text-foreground">
                                {(selectedLog as any).propertyName ||
                                  (selectedLog.propertyId
                                    ? `Hotel #${selectedLog.propertyId}`
                                    : ar
                                      ? "النظام العام"
                                      : "Global")}
                              </p>
                            </div>
                            {detailsParsed.roomNumber ? (
                              <div className="p-3 rounded-lg bg-blue-50/80 border border-blue-200 dark:bg-blue-950/40 dark:border-blue-800">
                                <p className="text-blue-700 dark:text-blue-300 font-semibold mb-1">
                                  {ar ? "رقم الغرفة:" : "Room Number:"}
                                </p>
                                <p className="font-mono font-bold text-blue-950 dark:text-blue-100 text-sm">
                                  {detailsParsed.roomNumber}
                                </p>
                              </div>
                            ) : (
                              <div className="p-3 rounded-lg bg-muted/40 border">
                                <p className="text-muted-foreground font-medium mb-1">
                                  {ar ? "العنصر المرتبط:" : "Entity:"}
                                </p>
                                <p className="font-semibold text-foreground">
                                  {selectedLog.entityType
                                    ? `${selectedLog.entityType} #${selectedLog.entityId || ""}`
                                    : "-"}
                                </p>
                              </div>
                            )}
                            <div className="p-3 rounded-lg bg-muted/40 border">
                              <p className="text-muted-foreground font-medium mb-1">
                                {ar ? "عنوان IP:" : "IP Address:"}
                              </p>
                              <p className="font-mono text-foreground">
                                {(selectedLog as any).ipAddress || "-"}
                              </p>
                            </div>
                          </div>

                          {(() => {
                            const d: any =
                              detailsParsed.isJson &&
                              detailsParsed.data &&
                              typeof detailsParsed.data === "object"
                                ? detailsParsed.data
                                : null;
                            if (!d) return null;
                            const hasAccess =
                              d.rolesChanged ||
                              d.permsChanged ||
                              d.deniedChanged ||
                              d.scopesChanged ||
                              d.addedPerms?.length ||
                              d.removedPerms?.length ||
                              d.addedDenied?.length ||
                              d.removedDenied?.length ||
                              d.changedScopeKeys?.length;
                            if (!hasAccess) return null;
                            const Chips = ({
                              items,
                              cls,
                              prefix,
                            }: {
                              items?: string[];
                              cls: string;
                              prefix: string;
                            }) =>
                              items && items.length ? (
                                <div className="flex flex-wrap gap-1" dir="ltr">
                                  {items.map((it) => (
                                    <span
                                      key={it}
                                      className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${cls}`}
                                    >
                                      {prefix}
                                      {it}
                                    </span>
                                  ))}
                                </div>
                              ) : null;
                            return (
                              <div className="rounded-xl border border-amber-500/30 bg-amber-50/50 dark:bg-amber-950/20 p-3.5 space-y-2.5">
                                <p className="text-xs font-bold text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                                  <ShieldAlert className="w-3.5 h-3.5" />
                                  {ar
                                    ? "تغيير الصلاحيات (قبل / بعد)"
                                    : "Access change (before / after)"}
                                </p>
                                {d.rolesChanged && (
                                  <div
                                    className="flex items-center gap-1.5 flex-wrap text-xs"
                                    dir="ltr"
                                  >
                                    <span className="font-medium">Role:</span>
                                    <span className="text-muted-foreground">
                                      [{(d.oldRoles ?? []).join(", ") || "—"}]
                                    </span>
                                    <span>→</span>
                                    <span className="font-semibold">
                                      [{(d.newRoles ?? []).join(", ") || "—"}]
                                    </span>
                                  </div>
                                )}
                                <Chips
                                  items={d.addedPerms}
                                  prefix="+ "
                                  cls="bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                                />
                                <Chips
                                  items={d.removedPerms}
                                  prefix="− "
                                  cls="bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300"
                                />
                                {(d.addedDenied?.length ||
                                  d.removedDenied?.length) && (
                                  <div className="space-y-1">
                                    <p className="text-[10px] font-bold text-rose-700 dark:text-rose-300">
                                      {ar ? "المنع الصريح:" : "Explicit deny:"}
                                    </p>
                                    <Chips
                                      items={d.addedDenied}
                                      prefix="⛔ "
                                      cls="bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300"
                                    />
                                    <Chips
                                      items={d.removedDenied}
                                      prefix="✓ "
                                      cls="bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                                    />
                                  </div>
                                )}
                                {d.changedScopeKeys?.length ? (
                                  <div className="space-y-1">
                                    <p className="text-[10px] font-bold text-sky-700 dark:text-sky-300">
                                      {ar ? "نطاق الفنادق:" : "Property scope:"}
                                    </p>
                                    <Chips
                                      items={d.changedScopeKeys}
                                      prefix="📍 "
                                      cls="bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300"
                                    />
                                  </div>
                                ) : null}
                              </div>
                            );
                          })()}

                          <div className="space-y-2">
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                                <Terminal className="w-3.5 h-3.5 text-primary" />
                                {ar
                                  ? "البيانات المسجلة (Payload & Parameters):"
                                  : "Recorded Payload & Data:"}
                              </span>
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-7 text-xs gap-1"
                                onClick={() => {
                                  const content =
                                    typeof detailsParsed.data === "object"
                                      ? JSON.stringify(
                                          detailsParsed.data,
                                          null,
                                          2,
                                        )
                                      : String(
                                          (selectedLog as any).details || "",
                                        );
                                  navigator.clipboard.writeText(content);
                                  toast.success(
                                    ar
                                      ? "تم نسخ التفاصيل للحافظة"
                                      : "Copied to clipboard",
                                  );
                                }}
                              >
                                <Copy className="w-3 h-3" />
                                {ar ? "نسخ JSON" : "Copy JSON"}
                              </Button>
                            </div>

                            <div className="rounded-xl border bg-slate-950 p-3.5 text-slate-50 text-xs font-mono overflow-x-auto max-h-[280px]">
                              {detailsParsed.isJson ? (
                                <pre className="whitespace-pre-wrap break-all leading-relaxed">
                                  {JSON.stringify(detailsParsed.data, null, 2)}
                                </pre>
                              ) : (
                                <p className="whitespace-pre-wrap leading-relaxed">
                                  {(selectedLog as any).details ||
                                    (ar
                                      ? "لا توجد تفاصيل إضافية"
                                      : "No extra details recorded")}
                                </p>
                              )}
                            </div>
                          </div>

                          {(selectedLog as any).userAgent && (
                            <div className="text-[11px] text-muted-foreground pt-1 border-t">
                              <span className="font-medium text-foreground">
                                {ar ? "المتصفح والنظام:" : "User Agent:"}{" "}
                              </span>
                              <span className="font-mono text-[10px] break-all">
                                {(selectedLog as any).userAgent}
                              </span>
                            </div>
                          )}
                        </div>
                      );
                    })()}
                </DialogContent>
              </Dialog>

              {totalLogs > 0 && (
                <DataPagination
                  total={totalLogs}
                  pageSize={pageSize}
                  onPageSizeChange={(size) => {
                    setPageSize(size);
                    setCurrentPage(1);
                  }}
                  currentPage={currentPage}
                  onPageChange={setCurrentPage}
                />
              )}
            </div>
          )}
        </>
      ) : (
        <>
          {!keyAuditPropertyId && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              {ar
                ? "اختر فرعا محددا لعرض سجل المفاتيح."
                : "Select a specific property to view key audit logs."}
            </div>
          )}

          <div className="flex gap-2 flex-wrap">
            <Input
              placeholder={
                ar
                  ? "بحث بالغرفة أو رقم الكارت أو التفاصيل..."
                  : "Search room, card number, details..."
              }
              value={keySearch}
              onChange={(e) => {
                setKeySearch(e.target.value);
                setKeyCurrentPage(1);
              }}
              className="w-72"
            />
            <Select
              value={keyActionFilter}
              onValueChange={(v) => {
                setKeyActionFilter(v);
                setKeyCurrentPage(1);
              }}
            >
              <SelectTrigger className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {KEY_ACTIONS.map((a) => (
                  <SelectItem key={a} value={a}>
                    {a === "all"
                      ? ar
                        ? "كل الإجراءات"
                        : "All Actions"
                      : prettyKeyAction(a, ar)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <DateInput
              value={keyDateFrom}
              onChange={(iso) => {
                setKeyDateFrom(iso);
                setKeyCurrentPage(1);
              }}
              className="w-44"
            />
            <DateInput
              value={keyDateTo}
              onChange={(iso) => {
                setKeyDateTo(iso);
                setKeyCurrentPage(1);
              }}
              className="w-44"
            />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {keyStats.map((stat) => (
              <div
                key={stat.label}
                className="border rounded-lg p-3 bg-card text-center"
              >
                <p className={`text-2xl font-bold ${stat.color}`}>
                  {stat.value}
                </p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {stat.label}
                </p>
              </div>
            ))}
          </div>

          {isKeyLogsLoading ? (
            <TableSkeleton rows={6} columns={6} />
          ) : (
            <div className="border rounded-lg bg-card overflow-hidden">
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/30">
                    <TableHead className="font-semibold whitespace-nowrap">
                      {ar ? "التاريخ والوقت" : "Date & Time"}
                    </TableHead>
                    <TableHead className="font-semibold">
                      {ar ? "الإجراء" : "Action"}
                    </TableHead>
                    <TableHead className="font-semibold">
                      {ar ? "الغرفة" : "Room"}
                    </TableHead>
                    <TableHead className="font-semibold">
                      {ar ? "رقم الكارت" : "Card Number"}
                    </TableHead>
                    <TableHead className="font-semibold">
                      {ar ? "المفتاح" : "Key"}
                    </TableHead>
                    <TableHead className="font-semibold">
                      {ar ? "بواسطة" : "By"}
                    </TableHead>
                    <TableHead className="font-semibold">
                      {ar ? "التفاصيل" : "Details"}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paginatedKeyLogs.map((log: any) => (
                    <TableRow key={log.id} className="hover:bg-muted/20">
                      <TableCell className="text-xs font-mono whitespace-nowrap">
                        <div className="font-medium text-foreground">
                          {formatDate(log.createdAt, "-")}
                        </div>
                        <div className="text-muted-foreground">
                          {log.createdAt
                            ? format(new Date(log.createdAt), "HH:mm:ss")
                            : ""}
                        </div>
                      </TableCell>
                      <TableCell>
                        <span
                          className={`px-2 py-0.5 rounded-full text-xs font-semibold ${keyActionColor(log.action)}`}
                        >
                          {prettyKeyAction(log.action, ar)}
                        </span>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className="font-mono">
                          {log.roomNumber || "-"}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        {log.cardNumber || "-"}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        #{log.keyId ?? "-"}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {log.performedBy ? `User #${log.performedBy}` : "-"}
                      </TableCell>
                      <TableCell className="max-w-[280px] text-sm text-muted-foreground">
                        <p
                          className="truncate"
                          title={formatDetails(log.details)}
                        >
                          {formatDetails(log.details) || "-"}
                        </p>
                      </TableCell>
                    </TableRow>
                  ))}
                  {filteredKeyLogs.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={7} className="py-12 text-center">
                        <div className="flex flex-col items-center gap-2 text-muted-foreground">
                          <KeyRound className="w-8 h-8 opacity-30" />
                          <p className="font-medium">
                            {ar
                              ? "لا توجد سجلات مفاتيح"
                              : "No key audit records found"}
                          </p>
                          <p className="text-sm">
                            {ar
                              ? "عمليات إصدار وإلغاء المفاتيح ستظهر هنا"
                              : "Key issue and revoke events will appear here"}
                          </p>
                        </div>
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
              {filteredKeyLogs.length > 0 && (
                <DataPagination
                  total={filteredKeyLogs.length}
                  pageSize={keyPageSize}
                  onPageSizeChange={(size) => {
                    setKeyPageSize(size);
                    setKeyCurrentPage(1);
                  }}
                  currentPage={keyCurrentPage}
                  onPageChange={setKeyCurrentPage}
                />
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
