// The HR accounts employees are read with, one card each, set up in a dialog
// like HR Sync's sources: label, address, user, password and branch. The test
// runs through the link program in the hotel, as every read does.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Edit,
  Eye,
  EyeOff,
  FlaskConical,
  Loader2,
  Plus,
  Server,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { PermissionGate } from "@/components/ui/permission-gate";
import { Switch } from "@/components/ui/switch";
import { useProperty } from "@/context/PropertyContext";
import { requestError } from "@/pages/accommodation/waiting-list/types";
import {
  FAILURE,
  REACH,
  post,
  type HrSource,
  type Reach,
} from "./hr-link-shared";

type Draft = Omit<HrSource, "id" | "hasPassword"> & {
  id: number | null;
  hasPassword: boolean;
  password: string;
};
const NEW: Draft = {
  id: null,
  label: "",
  isActive: true,
  url: "",
  username: "",
  password: "",
  branch: "",
  direct: false,
  hasPassword: false,
};

type TestAnswer =
  | { status: "PENDING" | "RUNNING" }
  | {
      status: "FAILED";
      errorCode: string | null;
      branches: { name: string; number: string }[];
    }
  | { status: "DONE"; total: number; locations: string[] };

export function HrLinkSources({
  propertyId,
  sources,
  ar,
}: {
  propertyId: number;
  sources: HrSource[];
  ar: boolean;
}) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [removing, setRemoving] = useState<HrSource | null>(null);
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: ["/api/hr-link/status", propertyId],
    });

  const remove = useMutation({
    mutationFn: (id: number) =>
      customFetch(`/api/hr-link/sources/${id}?propertyId=${propertyId}`, {
        method: "DELETE",
      }),
    onSuccess: () => {
      void refresh();
      toast.success(ar ? "تم حذف المصدر" : "The source was removed");
    },
    onError: (e) => toast.error(requestError(e, ar)),
  });

  return (
    <Card>
      <CardHeader className="pb-3 flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
        <div className="space-y-1.5">
          <CardTitle className="text-base font-bold flex items-center gap-2">
            <Server className="w-4 h-4 text-primary" />
            {ar ? "مصادر الـ HR" : "HR sources"}
          </CardTitle>
          <CardDescription className="text-xs">
            {ar
              ? "الحسابات والفروع اللي الموظفين بيتجابوا منها. ممكن تضيف أكتر من مصدر، ومن أي فرع."
              : "The accounts and branches employees are read from. Add as many as you need, from any branch."}
          </CardDescription>
        </div>
        <PermissionGate
          anyPermission={[
            ["hr_sync", "edit"],
            ["settings", "edit"],
          ]}
        >
          <Button size="sm" onClick={() => setDraft(NEW)}>
            <Plus className="w-4 h-4 me-1" />
            {ar ? "إضافة مصدر" : "Add Source"}
          </Button>
        </PermissionGate>
      </CardHeader>
      <CardContent>
        {sources.length === 0 ? (
          <div className="text-center p-6 border border-dashed rounded-xl bg-muted/30">
            <Server className="w-8 h-8 text-muted-foreground/50 mx-auto mb-2" />
            <p className="text-sm font-medium text-muted-foreground">
              {ar ? "لا توجد مصادر مضافة بعد." : "No sources added yet."}
            </p>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {sources.map((s) => (
              <Card
                key={s.id}
                className={s.isActive ? undefined : "opacity-60 bg-muted/30"}
              >
                <CardContent className="p-4 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-bold truncate">{s.label}</p>
                      <p
                        dir="ltr"
                        className="text-[11px] text-muted-foreground font-mono truncate"
                      >
                        {s.username}
                      </p>
                    </div>
                    <Badge
                      variant={s.isActive ? "default" : "secondary"}
                      className="text-[10px] shrink-0"
                    >
                      {s.isActive
                        ? ar
                          ? "نشط"
                          : "Active"
                        : ar
                          ? "معطل"
                          : "Off"}
                    </Badge>
                  </div>
                  <p className="text-xs">
                    <span className="text-muted-foreground">
                      {ar ? "الفرع: " : "Branch: "}
                    </span>
                    <bdi>{s.branch || "—"}</bdi>
                  </p>
                  <PermissionGate
                    anyPermission={[
                      ["hr_sync", "edit"],
                      ["settings", "edit"],
                    ]}
                  >
                    <ReachCheck
                      // A changed address makes the old answer wrong.
                      key={s.url}
                      propertyId={propertyId}
                      sourceId={s.id}
                      ar={ar}
                    />
                    <div className="flex justify-end gap-1 border-t pt-2">
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7"
                        aria-label={ar ? "تعديل" : "Edit"}
                        onClick={() => setDraft({ ...s, password: "" })}
                      >
                        <Edit className="w-3.5 h-3.5" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7 hover:text-red-500 hover:bg-red-500/10"
                        aria-label={ar ? "حذف" : "Delete"}
                        onClick={() => setRemoving(s)}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </PermissionGate>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </CardContent>

      {draft && (
        <SourceDialog
          propertyId={propertyId}
          initial={draft}
          ar={ar}
          onClose={() => setDraft(null)}
          onSaved={() => {
            setDraft(null);
            void refresh();
          }}
        />
      )}
      <AlertDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {ar ? "حذف المصدر؟" : "Remove the source?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {ar
                ? `هيتمسح حساب ${removing?.label}. الموظفين اللي اتحفظوا مش هيتأثروا.`
                : `The account of ${removing?.label} is deleted. Employees already saved are not affected.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{ar ? "رجوع" : "Back"}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => removing && remove.mutate(removing.id)}
            >
              {ar ? "حذف" : "Remove"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

/** Asks the server to open the HR sign-in page without the program. */
function ReachCheck({
  propertyId,
  sourceId,
  ar,
}: {
  propertyId: number;
  sourceId: number;
  ar: boolean;
}) {
  const check = useMutation({
    mutationFn: () =>
      post<{ site: Reach; secure: Reach | null }>(
        `/api/hr-link/sources/${sourceId}/reach`,
        { propertyId },
      ),
    onError: (e) => toast.error(requestError(e, ar)),
  });
  const say = (r: Reach) => {
    const text = REACH[r.outcome] ?? REACH.NO_ANSWER!;
    return `${ar ? text.ar : text.en}${r.status && r.outcome !== "SIGN_IN_PAGE" ? ` (${r.status})` : ""}`;
  };
  const { site, secure } = check.data ?? {};
  return (
    <div className="space-y-1">
      <Button
        size="sm"
        variant="outline"
        disabled={check.isPending}
        onClick={() => check.mutate()}
      >
        {check.isPending ? (
          <Loader2 className="w-4 h-4 me-1 animate-spin" />
        ) : (
          <Server className="w-4 h-4 me-1" />
        )}
        {ar ? "جرّب من غير برنامج" : "Try without the program"}
      </Button>
      <div aria-live="polite" className="space-y-1 text-xs">
        {site && (
          <p
            className={
              site.outcome === "SIGN_IN_PAGE"
                ? "text-emerald-700 dark:text-emerald-400"
                : "text-destructive"
            }
          >
            {say(site)}
          </p>
        )}
        {secure && (
          <p className="text-muted-foreground">
            {secure.outcome === "SIGN_IN_PAGE"
              ? ar
                ? "وبيفتح بـ https كمان. اكتب العنوان بـ https في المصدر."
                : "It also opens over https. Use the https address in the source."
              : ar
                ? "مش بيفتح بـ https، فالاتصال بيه من غير تشفير."
                : "It does not open over https, so a connection to it is not encrypted."}
          </p>
        )}
      </div>
    </div>
  );
}

function SourceDialog({
  propertyId,
  initial,
  ar,
  onClose,
  onSaved,
}: {
  propertyId: number;
  initial: Draft;
  ar: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { properties } = useProperty();
  const hotel = properties.find((p) => p.id === propertyId);
  const [draft, setDraft] = useState(initial);
  const [showPassword, setShowPassword] = useState(false);
  const [testId, setTestId] = useState<number | null>(null);
  const set = (over: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...over }));
    // An old result says nothing about what is typed now.
    setTestId(null);
    test.reset();
  };
  const account = {
    propertyId,
    url: draft.url.trim(),
    username: draft.username.trim(),
    branch: draft.branch.trim(),
    direct: draft.direct,
    // Left out: the saved one stays.
    ...(draft.password && { password: draft.password }),
  };

  const test = useMutation({
    mutationFn: () =>
      post<{ id: number }>("/api/hr-link/read", {
        ...account,
        kind: "TEST",
        ...(draft.id !== null && { sourceId: draft.id }),
      }),
    onMutate: () => setTestId(null),
    onSuccess: ({ id }) => setTestId(id),
  });
  const { data: answer, error: answerError } = useQuery({
    queryKey: ["/api/hr-link/read", propertyId, testId],
    queryFn: () =>
      customFetch<TestAnswer>(
        `/api/hr-link/read/${testId}?propertyId=${propertyId}`,
      ),
    enabled: testId !== null,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === "PENDING" || status === "RUNNING" ? 1_500 : false;
    },
  });
  const testing =
    test.isPending ||
    (testId !== null &&
      !answerError &&
      answer?.status !== "DONE" &&
      answer?.status !== "FAILED");
  const problem = test.error ?? answerError;
  const failure =
    answer?.status === "FAILED"
      ? (FAILURE[answer.errorCode ?? ""] ?? FAILURE.HR_UNEXPECTED!)
      : null;
  const result = problem
    ? requestError(problem, ar)
    : failure
      ? failure[ar ? "ar" : "en"]
      : answer?.status === "DONE"
        ? ar
          ? `الاتصال ناجح. الحساب شايف ${answer.total} موظف${answer.locations.length ? ` في ${answer.locations.join("، ")}` : ""}.`
          : `Connected. The account sees ${answer.total} employees${answer.locations.length ? ` in ${answer.locations.join(", ")}` : ""}.`
        : null;
  const good = !problem && answer?.status === "DONE";

  const save = useMutation({
    mutationFn: () => {
      const body = {
        ...account,
        label: draft.label.trim(),
        isActive: draft.isActive,
      };
      return draft.id === null
        ? post("/api/hr-link/sources", body)
        : customFetch(`/api/hr-link/sources/${draft.id}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
    },
    onSuccess: () => {
      toast.success(ar ? "تم حفظ المصدر" : "The source was saved");
      onSaved();
    },
    onError: (e) => toast.error(requestError(e, ar)),
  });
  const complete =
    !!account.url &&
    !!account.username &&
    (!!draft.password || draft.hasPassword);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {draft.id === null
              ? ar
                ? "إضافة مصدر HR جديد"
                : "Add New HR Source"
              : ar
                ? "تعديل مصدر الـ HR"
                : "Edit HR Source"}
          </DialogTitle>
          <DialogDescription>
            {ar
              ? `الموظفين هيتضافوا في: ${hotel?.displayName || hotel?.name || ""}`
              : `Employees are added to: ${hotel?.displayName || hotel?.name || ""}`}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2 text-xs">
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="sm:col-span-2 block">
              <span className="font-semibold block mb-1">
                {ar ? "اسم المصدر *" : "Source Label *"}
              </span>
              <Input
                value={draft.label}
                maxLength={100}
                onChange={(e) => setDraft({ ...draft, label: e.target.value })}
                placeholder={ar ? "مثال: فندق أ" : "e.g. Hotel A"}
              />
            </label>
            <div>
              <span className="font-semibold block mb-1">
                {ar ? "الحالة" : "Status"}
              </span>
              <div className="flex items-center justify-between border rounded-md p-2 h-9">
                <span className="text-[11px] font-medium">
                  {draft.isActive
                    ? ar
                      ? "نشط"
                      : "Active"
                    : ar
                      ? "معطل"
                      : "Off"}
                </span>
                <Switch
                  aria-label={ar ? "الحالة" : "Status"}
                  checked={draft.isActive}
                  onCheckedChange={(isActive) =>
                    setDraft({ ...draft, isActive })
                  }
                />
              </div>
            </div>
          </div>
          <label className="block">
            <span className="font-semibold block mb-1">
              {ar ? "رابط سيستم الـ HR *" : "HR system URL *"}
            </span>
            <Input
              value={draft.url}
              maxLength={300}
              onChange={(e) => set({ url: e.target.value })}
              placeholder="http://"
              dir="ltr"
            />
          </label>
          <label className="block">
            <span className="font-semibold block mb-1">
              {ar ? "اسم المستخدم *" : "Username *"}
            </span>
            <Input
              value={draft.username}
              maxLength={200}
              autoComplete="off"
              onChange={(e) => set({ username: e.target.value })}
              dir="ltr"
            />
          </label>
          <div>
            <label
              htmlFor="hr-link-password"
              className="font-semibold block mb-1"
            >
              {ar ? "كلمة المرور *" : "Password *"}
            </label>
            <div className="relative" dir="ltr">
              <Input
                id="hr-link-password"
                type={showPassword ? "text" : "password"}
                value={draft.password}
                autoComplete="new-password"
                onChange={(e) => set({ password: e.target.value })}
                placeholder={draft.hasPassword ? "••••••••" : undefined}
                className="pr-8"
              />
              <button
                type="button"
                aria-label={
                  showPassword
                    ? ar
                      ? "إخفاء كلمة المرور"
                      : "Hide password"
                    : ar
                      ? "إظهار كلمة المرور"
                      : "Show password"
                }
                onClick={() => setShowPassword(!showPassword)}
                className="absolute inset-y-0 right-0 flex items-center pr-2.5 text-muted-foreground hover:text-foreground"
              >
                {showPassword ? (
                  <EyeOff className="w-3.5 h-3.5" />
                ) : (
                  <Eye className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
            {draft.hasPassword && (
              <p className="text-[11px] text-muted-foreground mt-1">
                {ar
                  ? "محفوظة ومتشفرة. سيبها فاضية لو مش هتغيرها."
                  : "Saved and encrypted. Leave it empty to keep it."}
              </p>
            )}
          </div>
          <label className="block">
            <span className="font-semibold block mb-1">
              {ar ? "الفرع" : "Branch"}
            </span>
            <Input
              value={draft.branch}
              maxLength={200}
              onChange={(e) => set({ branch: e.target.value })}
              placeholder={
                ar ? "اسم الفرع أو رقمه" : "The branch's name or number"
              }
            />
            <span className="block text-[11px] text-muted-foreground mt-1">
              {ar
                ? "مش عارفه؟ سيبه فاضي ودوس اختبار، وهتختاره من القايمة."
                : "Not sure? Leave it empty and press the test, then choose it from the list."}
            </span>
          </label>

          <div className="flex items-center justify-between gap-3 rounded-md border p-2">
            <div>
              <span id="hr-link-direct" className="font-semibold block">
                {ar ? "من غير برنامج" : "Without the program"}
              </span>
              <span className="block text-[11px] text-muted-foreground">
                {draft.direct && !/^https:/i.test(account.url)
                  ? ar
                    ? "محتاج عنوان https، عشان الباسورد ما يتبعتش من غير تشفير."
                    : "Needs an https address, so that the password is not sent unencrypted."
                  : ar
                    ? "السيرفر يفتح سيستم الـ HR بنفسه. جرّب الأول من زرار «جرّب من غير برنامج»."
                    : 'The server opens the HR system by itself. Check first with "Try without the program".'}
              </span>
            </div>
            <Switch
              aria-labelledby="hr-link-direct"
              checked={draft.direct}
              onCheckedChange={(direct) => set({ direct })}
            />
          </div>

          <div className="pt-2 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => test.mutate()}
              disabled={testing || !complete}
              className="gap-1.5 text-xs h-9 border-amber-500/40 hover:bg-amber-500/10 text-amber-600"
            >
              {testing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FlaskConical className="w-3.5 h-3.5 text-amber-500" />
              )}
              {ar ? "اختبار الاتصال والفرع" : "Test Hotel Connection"}
            </Button>
            {result && (
              <div
                role="status"
                className={`p-2 px-3 rounded-lg border text-[11px] flex items-center gap-2 ${good ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700" : "bg-red-500/10 border-red-500/30 text-red-700"}`}
              >
                {good ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                )}
                <span>{result}</span>
              </div>
            )}
          </div>
          {answer?.status === "FAILED" && answer.branches.length > 0 && (
            <div className="space-y-2">
              <p className="font-semibold">
                {ar ? "اختار الفرع:" : "Choose the branch:"}
              </p>
              <div className="flex flex-wrap gap-2">
                {answer.branches.map((b) => (
                  <Button
                    key={b.number}
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      // The number: HR may show the names in another language.
                      set({ branch: b.number })
                    }
                  >
                    {b.name} ({b.number})
                  </Button>
                ))}
              </div>
            </div>
          )}
        </div>
        <DialogFooter className="gap-2 sm:gap-0 mt-2">
          <Button variant="outline" onClick={onClose}>
            {ar ? "إلغاء" : "Cancel"}
          </Button>
          <Button
            onClick={() => save.mutate()}
            disabled={!complete || !draft.label.trim() || save.isPending}
            className="gap-1.5"
          >
            <Check className="w-4 h-4" />
            {ar ? "حفظ المصدر" : "Save Source"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
