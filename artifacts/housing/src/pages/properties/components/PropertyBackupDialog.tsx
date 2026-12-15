// Backup and restore of one property (System Super Admin only).
// The server side is artifacts/api-server/src/routes/property-backup.ts.
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertTriangle,
  CheckCircle2,
  DatabaseBackup,
  Download,
  Loader2,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { customFetch } from "@workspace/api-client-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Progress } from "@/components/ui/progress";
import { formatDateTime } from "@/lib/date-utils";
import { resolveApiUrl } from "@/lib/api-origin";
import { getSecurityHeaders } from "@/lib/security-signer";

const MIN_PASSPHRASE = 10;

interface BackupProperty {
  id: number;
  name: string;
}

interface JobState {
  jobId: string;
  kind: "backup" | "preview" | "restore";
  state: "running" | "done" | "failed";
  result: any;
  error: { code: string; message: string } | null;
  fileReady: boolean;
  fileName: string | null;
  /** what the server is doing now and its share done (0 to 1) */
  progress: { phase: string; fraction: number } | null;
}

/** One step of a running job: the bar shows real work, step by step. */
interface StepProgress {
  step: number;
  steps: number;
  /** share of this step done (0 to 1); null when it can't be measured */
  fraction: number | null;
}

interface UserSummary {
  inBackup: number;
  updated: number;
  created: number;
  skipped: number;
  removedFromProperty: number;
  deactivated: number;
}

function errorCode(err: unknown): string | undefined {
  return (err as any)?.data?.code;
}

function errorText(err: unknown): string {
  const data = (err as any)?.data;
  return data?.error || data?.message || (err as Error)?.message || "";
}

async function waitForJob(
  propertyId: number,
  jobId: string,
  isCancelled: () => boolean,
  onUpdate?: (job: JobState) => void,
): Promise<JobState> {
  for (;;) {
    if (isCancelled()) throw new Error("cancelled");
    const job = await customFetch<JobState>(
      `/api/properties/${propertyId}/backup-jobs/${jobId}`,
      { responseType: "json" },
    );
    onUpdate?.(job);
    if (job.state !== "running") return job;
    await new Promise((r) => setTimeout(r, 600));
  }
}

/** The same session and property headers that customFetch sends. */
function sessionHeaders(): Record<string, string> {
  const h: Record<string, string> = {};
  try {
    const sid =
      sessionStorage.getItem("session_id") ??
      localStorage.getItem("session_id");
    if (sid) h["x-session-id"] = sid;
    const prop = localStorage.getItem("activePropertyId");
    if (prop && prop !== "all" && !isNaN(Number(prop))) {
      h["x-property-id"] = prop;
    }
  } catch {
    // storage can be blocked; the cookie still carries the login
  }
  return h;
}

function requestError(status: number, data: any): Error {
  const err = new Error(
    data?.error || data?.message || `Request failed (${status})`,
  );
  (err as any).data = data;
  return err;
}

/** Uploads a file and reports the real share of bytes sent. */
function uploadWithProgress<T>(
  path: string,
  body: File,
  onProgress: (fraction: number) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", resolveApiUrl(path));
    xhr.withCredentials = true;
    const headers = {
      ...getSecurityHeaders("POST", path),
      ...sessionHeaders(),
      "content-type": "application/octet-stream",
      accept: "application/json",
    };
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      let data: any = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(1);
        resolve(data as T);
      } else {
        reject(requestError(xhr.status, data));
      }
    };
    xhr.onerror = () =>
      reject(new Error("The upload failed: check the connection"));
    xhr.send(body);
  });
}

async function downloadJobFile(
  propertyId: number,
  job: JobState,
  onProgress?: (fraction: number | null) => void,
): Promise<void> {
  const res = await fetch(
    `/api/properties/${propertyId}/backup-jobs/${job.jobId}/file`,
    { credentials: "include", headers: sessionHeaders() },
  );
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw requestError(res.status, data);
  }
  // Content-Length is the file's real size, so the share is real bytes.
  const total = Number(res.headers.get("content-length")) || 0;
  let blob: Blob;
  if (res.body && total > 0) {
    const reader = res.body.getReader();
    const parts: Uint8Array[] = [];
    let received = 0;
    onProgress?.(0);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      received += value.length;
      onProgress?.(Math.min(1, received / total));
    }
    blob = new Blob(parts as BlobPart[], { type: "application/octet-stream" });
  } else {
    onProgress?.(null);
    blob = await res.blob();
  }
  onProgress?.(1);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = job.fileName ?? `property-${propertyId}.backup.enc`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** What is running right now; while set, the dialog cannot be closed. */
type BusyKind = "backup" | "checking" | "restoring";

export function PropertyBackupDialog({
  property,
  ar,
  onClose,
}: {
  property: BackupProperty | null;
  ar: boolean;
  onClose: () => void;
}) {
  const open = Boolean(property);
  const [busy, setBusy] = useState<BusyKind | null>(null);
  const [progress, setProgress] = useState<StepProgress | null>(null);
  useEffect(() => {
    if (!busy) setProgress(null);
  }, [busy]);

  // Leaving the page mid-job would lose the download, so ask the browser to warn.
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  // Only the X closes this dialog, so a stray click outside or Escape never
  // throws away a chosen file, a typed passphrase or a running job. The X is
  // hidden while a job runs.
  const block = (e: Event) => e.preventDefault();

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent
        className="max-w-2xl max-h-[90vh] overflow-y-auto"
        srTitle={ar ? "نسخة احتياطية واسترجاع" : "Backup and restore"}
        hideClose={Boolean(busy)}
        onPointerDownOutside={block}
        onInteractOutside={block}
        onEscapeKeyDown={block}
      >
        {property && (
          <BackupRestorePanel
            key={property.id}
            property={property}
            ar={ar}
            busy={busy}
            onBusy={setBusy}
            onProgress={setProgress}
          />
        )}
        {busy && <BusyOverlay kind={busy} progress={progress} ar={ar} />}
      </DialogContent>
    </Dialog>
  );
}

/** Server phases of a restore job, as steps 1 to 3 of the bar. */
const RESTORE_STEP: Record<string, number> = {
  verify: 1,
  safety: 2,
  restore: 3,
};

/** What each step of each job is, in the order they run. */
const STEP_LABELS: Record<BusyKind, { ar: string; en: string }[]> = {
  backup: [
    {
      ar: "تجميع بيانات العقار وتشفيرها",
      en: "Collecting and encrypting the data",
    },
    { ar: "تنزيل الملف", en: "Downloading the file" },
  ],
  checking: [
    { ar: "رفع الملف", en: "Uploading the file" },
    {
      ar: "فحص الملف وتجربة الاسترجاع بدون تغيير",
      en: "Checking the file with a dry run",
    },
  ],
  restoring: [
    { ar: "فحص الملف", en: "Checking the file" },
    {
      ar: "نسخة أمان من البيانات الحالية",
      en: "Safety copy of the current data",
    },
    { ar: "استرجاع البيانات", en: "Restoring the data" },
    { ar: "تنزيل نسخة الأمان", en: "Downloading the safety copy" },
  ],
};

function BusyOverlay({
  kind,
  progress,
  ar,
}: {
  kind: BusyKind;
  progress: StepProgress | null;
  ar: boolean;
}) {
  const title =
    kind === "backup"
      ? ar
        ? "جاري عمل النسخة الاحتياطية"
        : "Creating the backup"
      : kind === "checking"
        ? ar
          ? "جاري رفع الملف وفحصه"
          : "Uploading and checking the file"
        : ar
          ? "جاري الاسترجاع"
          : "Restoring";
  const p = progress ?? {
    step: 1,
    steps: STEP_LABELS[kind].length,
    fraction: 0,
  };
  const stepShare = p.fraction ?? 0;
  // Every step counts the same; inside a step the share is real work done
  // (rows written, bytes read, bytes sent or received).
  const overall = Math.round(((p.step - 1 + stepShare) / p.steps) * 100);
  const label = STEP_LABELS[kind][p.step - 1];
  return (
    <div
      role="status"
      aria-live="polite"
      className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 rounded-xl bg-background/90 backdrop-blur-sm text-center px-8"
    >
      <p className="text-base font-semibold">{title}</p>
      <div className="w-full max-w-sm space-y-2">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-3xl font-bold tabular-nums" dir="ltr">
            {overall}%
          </span>
          {p.fraction === null && (
            <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
          )}
        </div>
        <Progress
          value={overall}
          className="h-3"
          aria-label={ar ? "نسبة التقدم" : "Progress"}
        />
        <p className="text-sm text-muted-foreground text-start">
          {ar
            ? `الخطوة ${p.step} من ${p.steps}: ${label?.ar ?? ""}`
            : `Step ${p.step} of ${p.steps}: ${label?.en ?? ""}`}
          {p.fraction !== null && (
            <span className="tabular-nums" dir="ltr">
              {" "}
              ({Math.round(p.fraction * 100)}%)
            </span>
          )}
        </p>
      </div>
      <p className="text-sm text-muted-foreground max-w-sm">
        {ar
          ? "استنى لحد ما يخلص، ومتقفلش الصفحة. الشاشة هتفتح تاني لوحدها."
          : "Please wait until it finishes and keep this page open. The screen unlocks by itself."}
      </p>
    </div>
  );
}

function BackupRestorePanel({
  property,
  ar,
  busy,
  onBusy,
  onProgress,
}: {
  property: BackupProperty;
  ar: boolean;
  busy: BusyKind | null;
  onBusy: (kind: BusyKind | null) => void;
  onProgress: (p: StepProgress) => void;
}) {
  const cancelled = useRef(false);
  useEffect(
    () => () => {
      cancelled.current = true;
    },
    [],
  );
  return (
    <div className="space-y-4">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2 text-lg font-bold">
          <DatabaseBackup className="w-5 h-5" />
          {ar ? "نسخة احتياطية واسترجاع" : "Backup and restore"}:{" "}
          {property.name}
        </DialogTitle>
        <DialogDescription>
          {ar
            ? "النسخة تشمل كل بيانات العقار: الإعدادات، المستخدمين بكلمات سرهم المشفرة، الملفات الشخصية، التسكين والسجل. الملف بيتشفر بكلمة سر بتختارها."
            : "The backup holds all of the property's data: settings, users with their hashed passwords, profiles, assignments and history. The file is encrypted with a passphrase you choose."}
        </DialogDescription>
      </DialogHeader>
      <Tabs defaultValue="backup">
        <TabsList className="grid w-full grid-cols-2">
          <TabsTrigger
            value="backup"
            className="gap-1.5"
            disabled={Boolean(busy)}
          >
            <Download className="w-4 h-4" />
            {ar ? "نسخة احتياطية" : "Back up"}
          </TabsTrigger>
          <TabsTrigger
            value="restore"
            className="gap-1.5"
            disabled={Boolean(busy)}
          >
            <Upload className="w-4 h-4" />
            {ar ? "استرجاع" : "Restore"}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="backup" className="pt-4">
          <BackupTab
            property={property}
            ar={ar}
            isCancelled={() => cancelled.current}
            onBusy={onBusy}
            onProgress={onProgress}
          />
        </TabsContent>
        <TabsContent value="restore" className="pt-4">
          <RestoreTab
            property={property}
            ar={ar}
            isCancelled={() => cancelled.current}
            onBusy={onBusy}
            onProgress={onProgress}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function BackupTab({
  property,
  ar,
  isCancelled,
  onBusy,
  onProgress,
}: {
  property: BackupProperty;
  ar: boolean;
  isCancelled: () => boolean;
  onBusy: (kind: BusyKind | null) => void;
  onProgress: (p: StepProgress) => void;
}) {
  const [pass, setPass] = useState("");
  const [pass2, setPass2] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<JobState | null>(null);

  const tooShort = pass.length > 0 && pass.length < MIN_PASSPHRASE;
  const mismatch = pass2.length > 0 && pass !== pass2;
  const canStart = !busy && pass.length >= MIN_PASSPHRASE && pass === pass2;

  useEffect(() => {
    onBusy(busy ? "backup" : null);
  }, [busy, onBusy]);

  const start = async () => {
    setBusy(true);
    setDone(null);
    onProgress({ step: 1, steps: 2, fraction: 0 });
    try {
      const { jobId } = await customFetch<{ jobId: string }>(
        `/api/properties/${property.id}/backups`,
        {
          method: "POST",
          body: JSON.stringify({ passphrase: pass }),
          responseType: "json",
        },
      );
      const job = await waitForJob(property.id, jobId, isCancelled, (j) =>
        onProgress({ step: 1, steps: 2, fraction: j.progress?.fraction ?? 0 }),
      );
      if (job.state === "failed") {
        toast.error(
          job.error?.message ?? (ar ? "فشلت النسخة" : "Backup failed"),
        );
        return;
      }
      await downloadJobFile(property.id, job, (fraction) =>
        onProgress({ step: 2, steps: 2, fraction }),
      );
      setDone(job);
      setPass("");
      setPass2("");
      toast.success(ar ? "تم تنزيل النسخة الاحتياطية" : "Backup downloaded");
    } catch (err) {
      if ((err as Error)?.message !== "cancelled") {
        toast.error(errorText(err) || (ar ? "فشلت النسخة" : "Backup failed"));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="pb-pass">
          {ar ? "كلمة سر الملف" : "File passphrase"}
        </Label>
        <PasswordInput
          id="pb-pass"
          autoComplete="new-password"
          value={pass}
          onChange={(e) => setPass(e.target.value)}
          disabled={busy}
        />
        {tooShort && (
          <p className="text-xs text-destructive">
            {ar
              ? `${MIN_PASSPHRASE} حروف على الأقل`
              : `At least ${MIN_PASSPHRASE} characters`}
          </p>
        )}
      </div>
      <div className="space-y-2">
        <Label htmlFor="pb-pass2">
          {ar ? "اكتب كلمة السر تاني" : "Type the passphrase again"}
        </Label>
        <PasswordInput
          id="pb-pass2"
          autoComplete="new-password"
          value={pass2}
          onChange={(e) => setPass2(e.target.value)}
          disabled={busy}
        />
        {mismatch && (
          <p className="text-xs text-destructive">
            {ar ? "كلمتين السر مش زي بعض" : "The passphrases don't match"}
          </p>
        )}
      </div>
      <Alert>
        <ShieldCheck className="w-4 h-4" />
        <AlertDescription>
          {ar
            ? "احتفظ بكلمة السر في مكان آمن. من غيرها الملف ما يتفتحش، ومحدش يقدر يرجعها. والملف فيه بيانات الموظفين والمستخدمين، فخليه على جهازك وما تبعتهوش لحد."
            : "Keep the passphrase somewhere safe: without it the file cannot be opened, and nobody can recover it. The file holds staff and user data, so keep it on your machine and don't send it to anyone."}
        </AlertDescription>
      </Alert>
      <Button onClick={start} disabled={!canStart} className="w-full gap-2">
        {busy ? (
          <Loader2 className="w-4 h-4 animate-spin" />
        ) : (
          <Download className="w-4 h-4" />
        )}
        {busy
          ? ar
            ? "جاري تجهيز النسخة..."
            : "Preparing the backup..."
          : ar
            ? "إنشاء نسخة وتنزيلها"
            : "Create and download backup"}
      </Button>
      {done?.result && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <CheckCircle2 className="w-4 h-4 text-green-600" />
          {ar
            ? `${done.fileName}: ${done.result.totalRows} سجل في ${done.result.tableCount} جدول، و${done.result.userCount} مستخدم`
            : `${done.fileName}: ${done.result.totalRows} records in ${done.result.tableCount} tables, ${done.result.userCount} users`}
        </p>
      )}
    </div>
  );
}

function RestoreTab({
  property,
  ar,
  isCancelled,
  onBusy,
  onProgress,
}: {
  property: BackupProperty;
  ar: boolean;
  isCancelled: () => boolean;
  onBusy: (kind: BusyKind | null) => void;
  onProgress: (p: StepProgress) => void;
}) {
  const queryClient = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [pass, setPass] = useState("");
  const [uploadId, setUploadId] = useState<string | null>(null);
  const [preview, setPreview] = useState<any | null>(null);
  const [confirmName, setConfirmName] = useState("");
  const [step, setStep] = useState<
    "idle" | "checking" | "restoring" | "restored"
  >("idle");
  const [restored, setRestored] = useState<any | null>(null);

  const reset = () => {
    setUploadId(null);
    setPreview(null);
    setConfirmName("");
  };

  const check = async () => {
    if (!file) return;
    setStep("checking");
    reset();
    onProgress({ step: 1, steps: 2, fraction: 0 });
    try {
      const up = await uploadWithProgress<{ uploadId: string }>(
        `/api/properties/${property.id}/restore/upload`,
        file,
        (fraction) => onProgress({ step: 1, steps: 2, fraction }),
      );
      onProgress({ step: 2, steps: 2, fraction: 0 });
      const { jobId } = await customFetch<{ jobId: string }>(
        `/api/properties/${property.id}/restore/preview`,
        {
          method: "POST",
          body: JSON.stringify({ uploadId: up.uploadId, passphrase: pass }),
          responseType: "json",
        },
      );
      const job = await waitForJob(property.id, jobId, isCancelled, (j) =>
        onProgress({ step: 2, steps: 2, fraction: j.progress?.fraction ?? 0 }),
      );
      if (job.state === "failed") {
        toast.error(previewError(job.error?.code, job.error?.message, ar));
        return;
      }
      setUploadId(up.uploadId);
      setPreview(job.result);
    } catch (err) {
      if ((err as Error)?.message !== "cancelled") {
        toast.error(previewError(errorCode(err), errorText(err), ar));
      }
    } finally {
      setStep((s) => (s === "checking" ? "idle" : s));
    }
  };

  const restore = async () => {
    if (!uploadId) return;
    setStep("restoring");
    onProgress({ step: 1, steps: 4, fraction: 0 });
    try {
      const { jobId } = await customFetch<{ jobId: string }>(
        `/api/properties/${property.id}/restore`,
        {
          method: "POST",
          body: JSON.stringify({ uploadId, passphrase: pass, confirmName }),
          responseType: "json",
        },
      );
      const job = await waitForJob(property.id, jobId, isCancelled, (j) => {
        const step = RESTORE_STEP[j.progress?.phase ?? ""] ?? 1;
        onProgress({ step, steps: 4, fraction: j.progress?.fraction ?? 0 });
      });
      // The safety backup exists once the restore started; save it either way.
      if (job.fileReady) {
        await downloadJobFile(property.id, job, (fraction) =>
          onProgress({ step: 4, steps: 4, fraction }),
        ).catch(() => {
          toast.error(
            ar
              ? "ما قدرناش ننزل نسخة الأمان، جرب تاني من الزرار"
              : "The safety backup could not be downloaded; try the button again",
          );
        });
      }
      if (job.state === "failed") {
        toast.error(previewError(job.error?.code, job.error?.message, ar));
        setStep("idle");
        reset();
        return;
      }
      setRestored(job);
      setStep("restored");
      setPass("");
      setFile(null);
      if (fileRef.current) fileRef.current.value = "";
      reset();
      await queryClient.invalidateQueries();
      toast.success(ar ? "تم استرجاع العقار" : "Property restored");
    } catch (err) {
      if ((err as Error)?.message !== "cancelled") {
        toast.error(
          errorText(err) || (ar ? "فشل الاسترجاع" : "Restore failed"),
        );
      }
      setStep("idle");
    }
  };

  const busy = step === "checking" || step === "restoring";

  useEffect(() => {
    onBusy(step === "checking" || step === "restoring" ? step : null);
  }, [step, onBusy]);
  const users: UserSummary | null = preview?.users ?? null;
  const nameMatches = confirmName.trim() === property.name.trim();

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="pb-file">
          {ar ? "ملف النسخة الاحتياطية" : "Backup file"}
        </Label>
        <Input
          id="pb-file"
          ref={fileRef}
          type="file"
          accept=".enc,.gz"
          disabled={busy}
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            reset();
            setRestored(null);
            setStep("idle");
          }}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="pb-rpass">
          {ar ? "كلمة سر الملف" : "File passphrase"}
        </Label>
        <PasswordInput
          id="pb-rpass"
          autoComplete="off"
          value={pass}
          disabled={busy || Boolean(preview)}
          onChange={(e) => setPass(e.target.value)}
        />
      </div>

      {!preview && (
        <Button
          onClick={check}
          disabled={!file || pass.length < MIN_PASSPHRASE || busy}
          variant="outline"
          className="w-full gap-2"
        >
          {step === "checking" ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <ShieldCheck className="w-4 h-4" />
          )}
          {step === "checking"
            ? ar
              ? "جاري فحص الملف وتجربة الاسترجاع..."
              : "Checking the file and trying the restore..."
            : ar
              ? "فحص الملف ومعاينة الاسترجاع"
              : "Check the file and preview"}
        </Button>
      )}

      {preview && (
        <div className="space-y-3 rounded-lg border p-4">
          <p className="font-semibold">
            {ar
              ? "المعاينة: ما اتغيرش حاجة لسه"
              : "Preview: nothing changed yet"}
          </p>
          <ul className="text-sm space-y-1 text-muted-foreground">
            <li>
              {ar ? "تاريخ النسخة: " : "Backup made: "}
              <span className="font-medium text-foreground">
                {formatDateTime(preview.backupCreatedAt)}
              </span>
            </li>
            <li>
              {ar
                ? `${preview.totalRows} سجل في ${preview.tableCount} جدول`
                : `${preview.totalRows} records in ${preview.tableCount} tables`}
            </li>
            {users && (
              <li>
                {ar
                  ? `المستخدمين: ${users.updated + users.created} هيرجعوا زي ما كانوا (منهم ${users.created} اتمسحوا وهيرجعوا)، و${users.removedFromProperty} اتضافوا بعد النسخة هيتشالوا من العقار (${users.deactivated} منهم هيتوقفوا لأن ده عقارهم الوحيد)`
                  : `Users: ${users.updated + users.created} put back as they were (${users.created} of them deleted since and created again); ${users.removedFromProperty} added since lose this property (${users.deactivated} of them are deactivated, as it was their only property)`}
              </li>
            )}
            {!users && (
              <li>
                {ar
                  ? "النسخة دي قديمة ومافيهاش مستخدمين، فالمستخدمين هيفضلوا زي ما هم"
                  : "This older backup has no users, so accounts stay as they are"}
              </li>
            )}
          </ul>
          {preview.nameInBackup &&
            preview.nameInBackup.trim() !== property.name.trim() && (
              <Alert variant="destructive">
                <AlertTriangle className="w-4 h-4" />
                <AlertDescription>
                  {ar
                    ? `النسخة اتعملت والعقار اسمه "${preview.nameInBackup}"، ودلوقتي اسمه "${property.name}". اتأكد إنه نفس العقار.`
                    : `The backup was made when the property was named "${preview.nameInBackup}"; it is now "${property.name}". Make sure it is the same property.`}
                </AlertDescription>
              </Alert>
            )}
          <Alert variant="destructive">
            <AlertTriangle className="w-4 h-4" />
            <AlertDescription>
              {ar
                ? "الاسترجاع هيستبدل كل بيانات العقار ده ببيانات النسخة. قبل ما يبدأ هنعمل نسخة أمان من البيانات الحالية بنفس كلمة السر وهتتنزل عندك تلقائي. المستخدمين اللي اتغيرت كلمة سرهم أو صلاحياتهم هيتعمل لهم تسجيل خروج."
                : "The restore replaces all of this property's data with the backup's. Before it starts, a safety backup of the current data is made with the same passphrase and downloaded for you. Users whose password or access changes are signed out."}
            </AlertDescription>
          </Alert>
          <div className="space-y-2">
            <Label htmlFor="pb-confirm">
              {ar
                ? `للتأكيد اكتب اسم العقار: ${property.name}`
                : `To confirm, type the property name: ${property.name}`}
            </Label>
            <Input
              id="pb-confirm"
              value={confirmName}
              disabled={busy}
              onChange={(e) => setConfirmName(e.target.value)}
            />
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                reset();
                setPass("");
              }}
            >
              {ar ? "إلغاء" : "Cancel"}
            </Button>
            <Button
              variant="destructive"
              className="flex-1 gap-2"
              disabled={!nameMatches || busy}
              onClick={restore}
            >
              {step === "restoring" ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Upload className="w-4 h-4" />
              )}
              {step === "restoring"
                ? ar
                  ? "جاري الاسترجاع..."
                  : "Restoring..."
                : ar
                  ? "استرجاع العقار من النسخة"
                  : "Restore the property"}
            </Button>
          </div>
        </div>
      )}

      {step === "restored" && restored?.result && (
        <div className="space-y-2 rounded-lg border p-4">
          <p className="flex items-center gap-2 font-semibold">
            <CheckCircle2 className="w-4 h-4 text-green-600" />
            {ar
              ? `تم الاسترجاع: ${restored.result.totalRows} سجل`
              : `Restored: ${restored.result.totalRows} records`}
          </p>
          <p className="text-sm text-muted-foreground">
            {ar
              ? `نسخة الأمان اتنزلت باسم ${restored.fileName}، وبنفس كلمة السر.`
              : `The safety backup was downloaded as ${restored.fileName}, with the same passphrase.`}
          </p>
          <Button
            variant="outline"
            size="sm"
            className="gap-2"
            onClick={() =>
              downloadJobFile(property.id, restored).catch(() =>
                toast.error(
                  ar
                    ? "نسخة الأمان مش موجودة على السيرفر دلوقتي"
                    : "The safety backup is no longer on the server",
                ),
              )
            }
          >
            <Download className="w-4 h-4" />
            {ar ? "تنزيل نسخة الأمان تاني" : "Download the safety backup again"}
          </Button>
        </div>
      )}
    </div>
  );
}

function previewError(
  code: string | undefined,
  message: string | undefined,
  ar: boolean,
): string {
  switch (code) {
    case "WRONG_PASSPHRASE":
      return ar ? "كلمة السر غلط" : "Wrong passphrase";
    case "PASSPHRASE_REQUIRED":
      return ar ? "الملف ده محتاج كلمة سر" : "This file needs its passphrase";
    case "BAD_FILE":
      return ar
        ? "الملف ده مش نسخة عقار سليمة، أو اتغير أو اتقطع"
        : "This is not an intact property backup (it may be changed or cut off)";
    case "TOO_LARGE":
      return ar ? "الملف أكبر من المسموح" : "The file is too large";
    case "UPLOAD_EXPIRED":
      return ar
        ? "الملف المرفوع انتهى، اختاره تاني"
        : "The uploaded file expired; choose it again";
    case "BUSY":
      return ar
        ? "فيه استرجاع شغال للعقار ده، أو البيانات مشغولة. جرب بعد دقيقة"
        : "The property is busy; try again in a minute";
    case "CANNOT_RESTORE":
      return ar
        ? `ما ينفعش نسترجع من الملف ده، وما اتغيرش حاجة: ${message ?? ""}`
        : `This file cannot be restored here, nothing was changed: ${message ?? ""}`;
    default:
      return (
        message ||
        (ar
          ? "حصلت مشكلة، وما اتغيرش حاجة"
          : "Something went wrong; nothing was changed")
      );
  }
}
