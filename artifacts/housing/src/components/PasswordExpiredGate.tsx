// Shown instead of the app when the signed-in user's password is past the
// expiry set in the security settings. The server refuses every other request
// until the password is changed, so there is nothing else to show.
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetMeQueryKey } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { KeyRound, LogOut } from "lucide-react";
import { ChangePasswordDialog } from "@/components/ChangePasswordDialog";

export function PasswordExpiredGate({
  ar,
  onLogout,
}: {
  ar: boolean;
  onLogout: () => void;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(true);
  return (
    <div
      className="min-h-[100dvh] flex items-center justify-center bg-background p-6"
      dir={ar ? "rtl" : "ltr"}
    >
      <div className="max-w-md w-full text-center space-y-4">
        <div className="w-16 h-16 mx-auto rounded-2xl bg-amber-500/10 flex items-center justify-center text-amber-600">
          <KeyRound className="w-8 h-8" />
        </div>
        <h1 className="text-xl font-bold">
          {ar ? "انتهت صلاحية كلمة المرور" : "Your password has expired"}
        </h1>
        <p className="text-sm text-muted-foreground">
          {ar
            ? "سياسة الأمان بتطلب تغيير كلمة المرور كل فترة. غيّرها دلوقتي وبعدها هتكمل شغلك عادي."
            : "The security policy asks for a new password from time to time. Change it now and you'll carry on as usual."}
        </p>
        <div className="flex gap-2 justify-center">
          <Button onClick={() => setOpen(true)}>
            {ar ? "تغيير كلمة المرور" : "Change password"}
          </Button>
          <Button variant="ghost" className="gap-2" onClick={onLogout}>
            <LogOut className="w-4 h-4" />
            {ar ? "تسجيل الخروج" : "Sign out"}
          </Button>
        </div>
      </div>
      <ChangePasswordDialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          // Once changed, /auth/me no longer reports passwordExpired.
          if (!o) qc.invalidateQueries({ queryKey: getGetMeQueryKey() });
        }}
      />
    </div>
  );
}
