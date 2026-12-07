/**
 * MobileKeyCard — lets a resident request a mobile (digital) key for their own
 * room and, where the lock is online, open the door from the phone. It renders
 * nothing unless the property's lock vendor advertises one of these abilities
 * (see getLockCapabilities on the server), so it stays invisible until an Onity
 * (or other) HTTP endpoint is configured in Settings → Door Locks.
 *
 * The "Open with Bluetooth" step is where the vendor SDK takes over on-device
 * using the issued credential; until that SDK is wired, the button explains the
 * key is ready and will open over Bluetooth once the device app supports it.
 */
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useTheme } from "../lib/theme";
import { useMobileKey, portalKeys, portalSend } from "../lib/portal-queries";
import MaterialIcon from "./MaterialIcon";

export default function MobileKeyCard() {
  const { lang } = useTheme();
  const isRtl = lang === "ar";
  const qc = useQueryClient();
  const { data } = useMobileKey();
  const [requesting, setRequesting] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const caps = data?.capabilities;
  const key = data?.key ?? null;
  // Hide entirely when the vendor offers neither ability for this property.
  if (!caps || (!caps.mobileKey && !caps.onlineUnlock)) return null;

  const flash = (ok: boolean, text: string) => {
    setMsg({ ok, text });
    window.setTimeout(() => setMsg(null), 4000);
  };

  const requestKey = async () => {
    setRequesting(true);
    setMsg(null);
    try {
      await portalSend("/api/portal-data/my-mobile-key/request", "POST");
      await qc.invalidateQueries({ queryKey: portalKeys.mobileKey });
      flash(
        true,
        isRtl ? "تم إصدار مفتاح الموبايل" : "Mobile key issued to your phone",
      );
    } catch (e: any) {
      flash(
        false,
        e?.message ||
          (isRtl ? "تعذّر إصدار المفتاح" : "Could not issue the key"),
      );
    } finally {
      setRequesting(false);
    }
  };

  const unlock = async () => {
    setUnlocking(true);
    setMsg(null);
    try {
      await portalSend("/api/portal-data/my-mobile-key/unlock", "POST");
      flash(true, isRtl ? "تم فتح الباب" : "Door unlocked");
    } catch (e: any) {
      flash(
        false,
        e?.message || (isRtl ? "تعذّر فتح الباب" : "Could not open the door"),
      );
    } finally {
      setUnlocking(false);
    }
  };

  const openWithBluetooth = () => {
    if (key?.passUrl) {
      window.location.href = key.passUrl;
      return;
    }
    flash(
      true,
      isRtl
        ? "المفتاح جاهز وسيفتح عبر البلوتوث عند تحديث التطبيق"
        : "Key is ready; it will open over Bluetooth once the app supports it",
    );
  };

  return (
    <div className="rounded-3xl p-4 text-white bg-gradient-to-br from-[#134E4A] via-[#115E59] to-[#134E4A] border border-white/10 shadow-lg">
      <div className="flex items-center gap-2.5">
        <div className="w-10 h-10 rounded-2xl bg-white/10 flex items-center justify-center">
          <MaterialIcon icon="key" size={20} className="text-[#7FD0C4]" />
        </div>
        <div className="min-w-0">
          <h3 className="text-sm font-bold">
            {isRtl ? "مفتاح الموبايل" : "Mobile Key"}
          </h3>
          <p className="text-[11px] text-white/60">
            {key
              ? isRtl
                ? "مفتاحك الرقمي جاهز على هذا الجهاز"
                : "Your digital key is ready on this device"
              : isRtl
                ? "اطلب مفتاحًا رقميًا لغرفتك"
                : "Request a digital key for your room"}
          </p>
        </div>
      </div>

      {msg && (
        <div
          role="status"
          className={`mt-3 text-[11px] font-semibold rounded-lg px-3 py-2 ${
            msg.ok
              ? "bg-emerald-400/15 text-emerald-200"
              : "bg-rose-400/15 text-rose-200"
          }`}
        >
          {msg.text}
        </div>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        {caps.onlineUnlock && (
          <button
            onClick={unlock}
            disabled={unlocking}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#2AA8AB] text-white text-xs font-bold hover:bg-[#1E8385] transition-all disabled:opacity-50"
          >
            {unlocking ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <MaterialIcon icon="lock_open" size={16} />
            )}
            {isRtl ? "افتح الباب الآن" : "Open door now"}
          </button>
        )}

        {caps.mobileKey &&
          (key ? (
            <button
              onClick={openWithBluetooth}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 text-white text-xs font-bold hover:bg-white/15 transition-all"
            >
              <MaterialIcon icon="bluetooth" size={16} />
              {isRtl ? "افتح بالبلوتوث" : "Open with Bluetooth"}
            </button>
          ) : (
            <button
              onClick={requestKey}
              disabled={requesting}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 text-white text-xs font-bold hover:bg-white/15 transition-all disabled:opacity-50"
            >
              {requesting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <MaterialIcon icon="add_moderator" size={16} />
              )}
              {isRtl ? "اطلب مفتاح الموبايل" : "Request mobile key"}
            </button>
          ))}

        {caps.mobileKey && key && (
          <button
            onClick={requestKey}
            disabled={requesting}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-white/70 text-xs font-semibold hover:text-white hover:bg-white/10 transition-all disabled:opacity-50"
          >
            {requesting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <MaterialIcon icon="refresh" size={16} />
            )}
            {isRtl ? "تجديد" : "Renew"}
          </button>
        )}
      </div>
    </div>
  );
}
