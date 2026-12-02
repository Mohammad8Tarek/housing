import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Printer, BedDouble, Building2, Users, Loader2 } from "lucide-react";
import { buildRoomRosterHtml } from "../utils/room-roster-report";
import { AnalyticsPrintModal } from "./AnalyticsPrintModal";

interface RoomRosterTabProps {
  ar: boolean;
  activePropertyId?: number | null | string;
  properties: any[];
  settings?: any;
  onRegisterExport?: (handlers: {
    exportExcel?: () => void;
    exportPDF?: () => void;
  }) => void;
}

export function RoomRosterTab({
  ar,
  activePropertyId,
  properties,
  settings,
  onRegisterExport,
}: RoomRosterTabProps) {
  const [includeEmpty, setIncludeEmpty] = useState(true);
  const [printOpen, setPrintOpen] = useState(false);
  const [printHtml, setPrintHtml] = useState("");
  const [building, setBuilding] = useState<string>("all");

  const propertyId =
    typeof activePropertyId === "number"
      ? activePropertyId
      : properties?.[0]?.id;
  const propObj = properties?.find((p: any) => p.id === propertyId);

  const { data, isLoading } = useQuery({
    queryKey: ["/api/dashboard/housing-breakdown", propertyId, "roster"],
    queryFn: async () => {
      const res = await fetch(
        `/api/dashboard/housing-breakdown?propertyId=${propertyId}`,
        { credentials: "include" },
      );
      if (!res.ok) throw new Error("Failed to fetch housing breakdown");
      return res.json();
    },
    enabled: !!propertyId,
    staleTime: 15000,
  });

  const allBuildings = (data?.buildings || []) as any[];

  const filteredBuildings = useMemo(
    () =>
      building === "all"
        ? allBuildings
        : allBuildings.filter((b) => String(b.id) === building),
    [allBuildings, building],
  );

  const stats = useMemo(() => {
    let rooms = 0,
      beds = 0,
      residents = 0;
    for (const b of filteredBuildings)
      for (const f of b.floors || [])
        for (const r of f.rooms || []) {
          rooms++;
          const res = r.residents?.length || 0;
          residents += res;
          beds += Math.max(Number(r.capacity) || 0, res, 1);
        }
    return { rooms, beds, residents };
  }, [filteredBuildings]);

  const handlePrint = async () => {
    if (!filteredBuildings.length) {
      toast.warning(
        ar
          ? "لا توجد غرف لعرضها في الكشف"
          : "No rooms to include in the roster",
      );
      return;
    }
    try {
      const html = await buildRoomRosterHtml({
        buildings: filteredBuildings,
        propertyName: propObj?.name || "",
        propAddress: propObj?.address || "",
        settings,
        language: ar ? "ar" : "en",
        includeEmpty,
        embed: true,
      });
      setPrintHtml(html);
      setPrintOpen(true);
    } catch {
      toast.error(
        ar ? "تعذّر تجهيز الكشف للطباعة" : "Failed to prepare roster",
      );
    }
  };

  useEffect(() => {
    onRegisterExport?.({ exportPDF: handlePrint });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onRegisterExport, filteredBuildings, includeEmpty, ar]);

  return (
    <div className="space-y-4">
      <div className="bg-card border border-border/70 rounded-xl p-4 shadow-xs">
        <div className="flex items-center gap-2.5 mb-1">
          <div className="p-2 rounded-lg bg-teal-500/10 text-teal-600 shrink-0">
            <BedDouble className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-foreground">
              {ar ? "كشف سكان الغرف" : "Room Occupancy Roster"}
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              {ar
                ? "كشف مجمّع بالغرف يعرض الساكنين (الاسم، الوظيفة، القسم، العنوان، رقم البطاقة، الشركة) مع أسِرّة خالية للتوقيع"
                : "Per-room roster of residents (name, job, department, address, national ID, company) with blank beds for sign-in"}
            </p>
          </div>
        </div>
      </div>

      {/* Toolbar */}
      <div className="bg-card border border-border/70 rounded-xl p-3 shadow-xs flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
        <div className="flex items-center gap-3 flex-wrap">
          <select
            value={building}
            onChange={(e) => setBuilding(e.target.value)}
            className="h-9 rounded-md border border-border bg-background px-3 text-sm"
            aria-label={ar ? "المبنى" : "Building"}
          >
            <option value="all">{ar ? "كل المباني" : "All buildings"}</option>
            {allBuildings.map((b) => (
              <option key={b.id} value={String(b.id)}>
                {b.name}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-2 text-sm cursor-pointer select-none">
            <Checkbox
              checked={includeEmpty}
              onCheckedChange={(v) => setIncludeEmpty(Boolean(v))}
            />
            {ar ? "إظهار الأسِرّة الفاضية" : "Show vacant beds"}
          </label>
        </div>
        <Button onClick={handlePrint} disabled={isLoading} className="gap-1.5">
          {isLoading ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <Printer className="w-4 h-4" />
          )}
          {ar ? "معاينة وطباعة" : "Preview & Print"}
        </Button>
      </div>

      {/* Summary */}
      <div className="grid grid-cols-3 gap-3">
        <div className="bg-card border border-border/70 rounded-xl p-3 text-center shadow-2xs">
          <Building2 className="w-4 h-4 mx-auto text-indigo-500 mb-1" />
          <p className="text-xl font-extrabold tabular-nums text-foreground">
            {stats.rooms}
          </p>
          <p className="text-[11px] text-muted-foreground">
            {ar ? "غرفة" : "Rooms"}
          </p>
        </div>
        <div className="bg-card border border-border/70 rounded-xl p-3 text-center shadow-2xs">
          <BedDouble className="w-4 h-4 mx-auto text-teal-600 mb-1" />
          <p className="text-xl font-extrabold tabular-nums text-foreground">
            {stats.beds}
          </p>
          <p className="text-[11px] text-muted-foreground">
            {ar ? "سرير" : "Beds"}
          </p>
        </div>
        <div className="bg-card border border-border/70 rounded-xl p-3 text-center shadow-2xs">
          <Users className="w-4 h-4 mx-auto text-primary mb-1" />
          <p className="text-xl font-extrabold tabular-nums text-foreground">
            {stats.residents}
          </p>
          <p className="text-[11px] text-muted-foreground">
            {ar ? "مقيم" : "Residents"}
          </p>
        </div>
      </div>

      <AnalyticsPrintModal
        open={printOpen}
        onOpenChange={setPrintOpen}
        html={printHtml}
        ar={ar}
      />
    </div>
  );
}
