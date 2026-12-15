import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { formatDate } from "@/lib/date-utils";
import { History, Loader2 } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";
import { useProperty } from "@/context/PropertyContext";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  STAY_TYPE_STYLES,
  fetchStayHistory,
  stayDepartment,
  stayDoneBy,
  stayEnd,
  stayNames,
  stayReason,
  stayType,
  stayTypeLabel,
} from "@/lib/stay-history";

type Props = {
  room: any | null;
  onClose: () => void;
  /** Kept for callers; the log loads its own rows from the server. */
  assignments?: any[];
  profiles?: any[];
};

/** Every stay in one room, newest first, read from the server. */
export function RoomLogDialog({ room, onClose }: Props) {
  const { language } = useLanguage();
  const ar = language === "ar";
  const { activePropertyId } = useProperty();
  // In All Properties mode the rooms page lists the session's hotel, so the
  // log asks for that same hotel (no property in the request).
  const propertyId =
    room?.propertyId ?? (activePropertyId === "all" ? null : activePropertyId);
  const [openNote, setOpenNote] = useState<number | null>(null);

  const { data, isLoading, isError } = useQuery({
    queryKey: ["room-log", propertyId, room?.id],
    queryFn: () =>
      fetchStayHistory({
        propertyId,
        roomId: room.id,
        limit: 200,
      }),
    enabled: !!room?.id && !!activePropertyId,
  });

  if (!room) return null;
  const rows = [...(data?.data ?? [])].sort(
    (a, b) =>
      new Date(b.checkInDate).getTime() - new Date(a.checkInDate).getTime(),
  );

  return (
    <Dialog open={!!room} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-w-6xl max-h-[85vh] overflow-y-auto"
        srTitle={ar ? "سجل الغرفة" : "Room Log"}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <History className="w-5 h-5" />
            {ar ? "سجل الغرفة" : "Room Log"} — {room.roomNumber}
          </DialogTitle>
        </DialogHeader>
        {isLoading ? (
          <div className="flex justify-center py-8 text-muted-foreground">
            <Loader2 className="w-5 h-5 animate-spin" />
          </div>
        ) : isError ? (
          <p className="text-center py-8 text-destructive">
            {ar ? "تعذر تحميل سجل الغرفة" : "Could not load the room log"}
          </p>
        ) : !rows.length ? (
          <p className="text-center py-8 text-muted-foreground">
            {ar ? "لا يوجد سجل" : "No history yet"}
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/30">
                <TableHead>{ar ? "الموظف" : "Employee"}</TableHead>
                <TableHead>{ar ? "الكود" : "Code"}</TableHead>
                <TableHead>{ar ? "القسم" : "Department"}</TableHead>
                <TableHead>{ar ? "السرير" : "Bed"}</TableHead>
                <TableHead>{ar ? "الدخول" : "Check-in"}</TableHead>
                <TableHead>{ar ? "الخروج" : "Check-out"}</TableHead>
                <TableHead>{ar ? "الحالة" : "Status"}</TableHead>
                <TableHead>{ar ? "السبب" : "Reason"}</TableHead>
                <TableHead>{ar ? "بواسطة" : "By"}</TableHead>
                <TableHead>{ar ? "ملاحظات" : "Notes"}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((a) => {
                const names = stayNames(a);
                const note = String(a.notes || "").trim();
                const long = note.length > 40;
                return (
                  <TableRow key={a.id} className="align-top">
                    <TableCell className="font-medium min-w-[160px]">
                      <div>{ar ? names.ar : names.en}</div>
                      {names.ar !== names.en && (
                        <div className="text-xs text-muted-foreground">
                          {ar ? names.en : names.ar}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">
                      {a.profileCode || "—"}
                    </TableCell>
                    <TableCell className="text-xs">
                      {stayDepartment(a, ar)}
                    </TableCell>
                    <TableCell>
                      {a.isEntireRoom
                        ? ar
                          ? "الغرفة كاملة"
                          : "Whole room"
                        : (a.bedNumber ?? "—")}
                    </TableCell>
                    <TableCell className="text-sm whitespace-nowrap">
                      {formatDate(a.checkInDate)}
                    </TableCell>
                    <TableCell className="text-sm whitespace-nowrap">
                      {formatDate(stayEnd(a))}
                    </TableCell>
                    <TableCell>
                      <span
                        className={`px-2 py-0.5 rounded-full text-xs font-semibold whitespace-nowrap ${STAY_TYPE_STYLES[stayType(a)]}`}
                      >
                        {stayTypeLabel(a, ar)}
                      </span>
                      {a.movedTo && (
                        <div className="text-[11px] text-muted-foreground mt-1">
                          {ar ? "إلى: " : "To: "}
                          {a.movedTo}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-xs min-w-[160px] whitespace-pre-wrap">
                      {stayReason(a, ar)}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground min-w-[120px]">
                      {stayDoneBy(a, ar)}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground min-w-[160px]">
                      {!note ? (
                        "—"
                      ) : long && openNote !== a.id ? (
                        <button
                          type="button"
                          className="text-start hover:underline"
                          onClick={() => setOpenNote(a.id)}
                          title={note}
                        >
                          {note.slice(0, 40)}…
                        </button>
                      ) : (
                        <span className="whitespace-pre-wrap break-words">
                          {note}
                        </span>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </DialogContent>
    </Dialog>
  );
}
