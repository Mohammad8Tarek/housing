// Admin view of a user's two-step verification: on/off, and a reset for a
// user who lost their phone (they set it up again after signing in). The
// admin confirms the reset with their own password.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { formatDate } from "@/lib/date-utils";
import { Skeleton } from "@/components/ui/skeleton";

export function UserTwoFactorCard({
  ar,
  userId,
}: {
  ar: boolean;
  userId: number;
}) {
  const qc = useQueryClient();
  const key = ["/api/users", userId, "2fa"];
  const { data, isLoading } = useQuery({
    queryKey: key,
    queryFn: () =>
      customFetch<{ enabled: boolean; enabledAt: string | null }>(
        `/api/users/${userId}/2fa`,
      ),
  });
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [password, setPassword] = useState("");
  const closeConfirm = () => {
    setConfirmOpen(false);
    setPassword("");
  };
  const reset = useMutation({
    mutationFn: (pw: string) =>
      customFetch(`/api/users/${userId}/2fa/reset`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: pw }),
      }),
    onSuccess: () => {
      closeConfirm();
      toast.success(
        ar
          ? "تم إلغاء التحقق بخطوتين للمستخدم وتسجيل خروجه"
          : "Two-step verification reset and the user signed out",
      );
      qc.invalidateQueries({ queryKey: key });
      qc.invalidateQueries({ queryKey: ["sessions", userId] });
    },
    onError: (e: any) => {
      const code = e?.data?.code;
      toast.error(
        code === "REAUTH_FAILED" || code === "PASSWORD_REQUIRED"
          ? ar
            ? "كلمة المرور بتاعتك غير صحيحة"
            : "Your password is not correct"
          : ar
            ? "تعذر الإلغاء"
            : "Reset failed",
      );
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-[#C9A24D]" />
          {ar ? "التحقق بخطوتين" : "Two-step verification"}
        </CardTitle>
        <CardDescription>
          {ar
            ? "لو المستخدم ضيّع موبايله، الغي التحقق بخطوتين وهو يعمله تاني بعد ما يدخل."
            : "If the user lost their phone, reset it; they set it up again after signing in."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex items-center justify-between gap-3 flex-wrap">
        {isLoading || !data ? (
          <Skeleton className="h-6 w-28 rounded-full" />
        ) : data.enabled ? (
          <>
            <div className="text-sm flex items-center gap-2">
              <Badge className="bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/10">
                {ar ? "مفعّل" : "On"}
              </Badge>
              {data.enabledAt && (
                <span className="text-muted-foreground">
                  {ar ? "من" : "since"} {formatDate(data.enabledAt)}
                </span>
              )}
            </div>
            <Button
              variant="outline"
              className="text-destructive hover:text-destructive"
              disabled={reset.isPending}
              onClick={() => setConfirmOpen(true)}
            >
              {ar ? "إلغاء (ضاع الموبايل)" : "Reset (lost phone)"}
            </Button>
          </>
        ) : (
          <Badge variant="outline" className="text-muted-foreground">
            {ar ? "غير مفعّل" : "Off"}
          </Badge>
        )}
      </CardContent>
      <Dialog
        open={confirmOpen}
        onOpenChange={(o) => (o ? setConfirmOpen(true) : closeConfirm())}
      >
        <DialogContent className="max-w-sm" dir={ar ? "rtl" : "ltr"}>
          <DialogHeader>
            <DialogTitle>
              {ar ? "إلغاء التحقق بخطوتين" : "Reset two-step verification"}
            </DialogTitle>
            <DialogDescription>
              {ar
                ? "هيتلغي التحقق بخطوتين لهذا المستخدم ويتسجل خروجه من كل الأجهزة. اكتب كلمة المرور بتاعتك للتأكيد."
                : "This turns off the user's two-step verification and signs them out everywhere. Enter your own password to confirm."}
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (password) reset.mutate(password);
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="reset-2fa-password">
                {ar ? "كلمة المرور بتاعتك" : "Your password"}
              </Label>
              <Input
                id="reset-2fa-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={reset.isPending}
                autoFocus
              />
            </div>
            <DialogFooter className="gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={closeConfirm}
                disabled={reset.isPending}
              >
                {ar ? "إلغاء" : "Cancel"}
              </Button>
              <Button
                type="submit"
                variant="destructive"
                disabled={!password || reset.isPending}
              >
                {ar ? "إلغاء التحقق بخطوتين" : "Reset"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
