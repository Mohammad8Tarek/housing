// The browser add-on that reads HR from this computer: whether this browser
// has it, and how to put it in.
import { Copy, Download, Puzzle } from "lucide-react";
import { toast } from "sonner";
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
  ADDON_VERSION,
  addonFiles,
  siteOf,
  zip,
  type HrAddon,
} from "@/lib/hr-link-addon";
import { download, type HrSource } from "./hr-link-shared";

const BROWSER_PAGE = navigator.userAgent.includes("Edg/")
  ? "edge://extensions"
  : "chrome://extensions";

export function HrLinkAddon({
  addon,
  sources,
  ar,
}: {
  addon: HrAddon | null;
  sources: HrSource[];
  ar: boolean;
}) {
  const sites = [
    ...new Set([
      ...(addon?.sites ?? []),
      ...sources.flatMap((s) => siteOf(s.url) ?? []),
    ]),
  ];
  const current =
    addon?.version === ADDON_VERSION && addon.sites.length === sites.length;
  const save = () =>
    addonFiles(window.location.origin, sites).then(
      (files) => download("sunrise-hr-link.zip", zip(files)),
      () => toast.error(ar ? "تعذّر التنزيل" : "Could not download"),
    );
  const copy = () =>
    navigator.clipboard.writeText(BROWSER_PAGE).then(
      () => toast.success(ar ? "تم النسخ" : "Copied"),
      () => toast.error(ar ? "تعذّر النسخ" : "Could not copy"),
    );
  const page = (
    <span className="inline-flex items-center gap-1">
      <code dir="ltr" className="font-mono">
        {BROWSER_PAGE}
      </code>
      <Button
        size="icon"
        variant="ghost"
        className="h-6 w-6"
        onClick={() => void copy()}
        aria-label={ar ? "نسخ العنوان" : "Copy the address"}
      >
        <Copy className="w-3 h-3" />
      </Button>
    </span>
  );

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-bold flex flex-wrap items-center gap-2">
          <Puzzle className="w-4 h-4 text-primary" />
          {ar ? "إضافة المتصفح" : "Browser add-on"}
          <Badge
            variant={current ? "default" : "secondary"}
            className={current ? "bg-emerald-600" : undefined}
          >
            {current
              ? ar
                ? "شغالة على المتصفح ده"
                : "On in this browser"
              : addon
                ? ar
                  ? "محتاجة تحديث"
                  : "Needs an update"
                : ar
                  ? "مش على المتصفح ده"
                  : "Not in this browser"}
          </Badge>
        </CardTitle>
        <CardDescription className="text-xs">
          {ar
            ? "بتدخل على الـ HR من جهازك وترجّع البيانات هنا، من غير برنامج شغال. بتشتغل من أي جهاز بيفتح موقع الـ HR."
            : "It signs in to HR from your computer and brings the data here, with no program running. It works on any computer that opens the HR site."}
        </CardDescription>
      </CardHeader>
      {!current && (
        <CardContent className="space-y-3 text-sm">
          {sources.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {ar
                ? "ضيف مصدر واحفظه الأول، عشان الإضافة تتعمل لعنوانه بس."
                : "Add and save a source first: the add-on is made for its address only."}
            </p>
          ) : (
            <>
              <Button size="sm" onClick={() => void save()}>
                <Download className="w-4 h-4 me-1" />
                {ar ? "تنزيل الإضافة" : "Download add-on"}
              </Button>
              {addon ? (
                <p>
                  {ar
                    ? "فك الملف مكان القديم في نفس الفولدر. بعدها افتح "
                    : "Extract the file over the old one, in the same folder. Then open "}
                  {page}
                  {ar
                    ? "، ودوس علامة التحديث على SUNRISE HR Link، واعمل ريفريش هنا."
                    : ", press the reload sign on SUNRISE HR Link, and refresh this page."}
                </p>
              ) : (
                <ol className="list-decimal ps-5 space-y-1">
                  <li>
                    {ar
                      ? "فك الملف (Extract All) في فولدر مش هتمسحه."
                      : "Extract the file (Extract All) to a folder you will keep."}
                  </li>
                  <li>
                    {ar
                      ? "افتح العنوان ده في المتصفح: "
                      : "Open this address: "}
                    {page}
                  </li>
                  <li>
                    {ar ? "شغّل " : "Turn on "}
                    <bdi className="font-semibold">Developer mode</bdi>
                    {ar ? "، ودوس " : ", then press "}
                    <bdi className="font-semibold">Load unpacked</bdi>
                    {ar ? " واختار الفولدر." : " and choose the folder."}
                  </li>
                  <li>
                    {ar ? "اعمل ريفريش للصفحة دي." : "Refresh this page."}
                  </li>
                </ol>
              )}
            </>
          )}
        </CardContent>
      )}
    </Card>
  );
}
