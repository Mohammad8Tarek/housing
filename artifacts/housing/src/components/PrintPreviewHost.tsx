import { useEffect, useState } from "react";
import { AnalyticsPrintModal } from "@/pages/reports/components/AnalyticsPrintModal";
import { registerPrintPreview } from "@/lib/print-preview";
import { useLanguage } from "@/context/LanguageContext";

/**
 * App-level host for the unified in-app print preview. Mounted once near the
 * app root; any `showPrintPreview(html)` call anywhere opens this single modal
 * instead of a popup window.
 */
export function PrintPreviewHost() {
  const [open, setOpen] = useState(false);
  const [html, setHtml] = useState("");
  const { language } = useLanguage();

  useEffect(
    () =>
      registerPrintPreview((h) => {
        setHtml(h);
        setOpen(true);
      }),
    [],
  );

  return (
    <AnalyticsPrintModal
      open={open}
      onOpenChange={setOpen}
      html={html}
      ar={language === "ar"}
    />
  );
}
