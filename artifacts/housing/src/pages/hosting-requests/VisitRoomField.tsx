import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useLanguage } from "@/context/LanguageContext";
import { useDebounce } from "@/hooks/use-debounce";

interface VisitRoomInfo {
  id: number;
  roomType: string | null;
  building: string | null;
  floor: string | number | null;
  /** Someone lives in it now. */
  isOccupied: boolean;
  /** The booking that takes some of the visit's nights. */
  bookedPeriod: { ar: string; en: string } | null;
}

export interface VisitRoom {
  info: VisitRoomInfo | null;
  isSearching: boolean;
  /** Why the visit cannot have this room, or null. */
  problem: string | null;
}

/** The room with this number in the visit hotel, and whether it is free. */
export function useVisitRoom(visit: {
  number: string;
  hotelId: string | number;
  fromDate: string;
  toDate: string;
  exceptRequestId?: number;
}): VisitRoom {
  const { language } = useLanguage();
  const ar = language === "ar";

  const params = new URLSearchParams();
  const number = visit.number.trim();
  if (number && visit.hotelId) {
    params.set("number", number);
    params.set("propertyId", String(visit.hotelId));
    if (visit.fromDate && visit.toDate && visit.fromDate <= visit.toDate) {
      params.set("from", visit.fromDate);
      params.set("to", visit.toDate);
    }
    if (visit.exceptRequestId)
      params.set("exceptRequestId", String(visit.exceptRequestId));
  }
  const wanted = params.toString();
  const query = useDebounce(wanted, 400);

  const { data, isFetching, isError } = useQuery<VisitRoomInfo | null>({
    queryKey: ["hosting-visit-room", query],
    queryFn: async () => {
      const res = await fetch(`/api/rooms/by-number?${query}`);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error("Room lookup failed");
      return res.json();
    },
    enabled: !!query,
    // Rooms fill up while the form is open.
    staleTime: 0,
    retry: false,
  });

  // Until the lookup catches up with what is typed, its answer is for
  // another room or other dates.
  const isSearching = query !== wanted || (!!query && isFetching);
  if (!wanted || isSearching) return { info: null, isSearching, problem: null };

  const problem = isError
    ? ar
      ? "تعذر التأكد من الغرفة، حاول مرة أخرى"
      : "Could not check the room, try again"
    : !data
      ? ar
        ? `لا توجد غرفة برقم ${number} في فندق الزيارة`
        : `There is no room ${number} in the visit hotel`
      : data.isOccupied
        ? ar
          ? "هذه الغرفة ساكنة حالياً"
          : "This room is currently occupied"
        : data.bookedPeriod
          ? ar
            ? `الغرفة محجوزة ${data.bookedPeriod.ar}`
            : `The room is booked ${data.bookedPeriod.en}`
          : null;
  return { info: data ?? null, isSearching, problem };
}

/** The "Assigned Hosting Room" part of the create and edit forms. */
export function VisitRoomField({
  room,
  number,
  onNumberChange,
  required = true,
  readOnly = false,
}: {
  room: VisitRoom;
  number: string;
  onNumberChange: (number: string) => void;
  required?: boolean;
  readOnly?: boolean;
}) {
  const { language } = useLanguage();
  const ar = language === "ar";
  const details: [string, string | number | null | undefined][] = [
    [ar ? "نوع الغرفة" : "Room Type", room.info?.roomType],
    [ar ? "المبنى" : "Building", room.info?.building],
    [ar ? "الدور" : "Floor", room.info?.floor],
  ];
  return (
    <div className="space-y-4">
      <Label className="text-primary font-semibold">
        {ar ? "غرفة الاستضافة المعينة" : "Assigned Hosting Room"}
        {required && " *"}
      </Label>
      <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
        <div className="space-y-2">
          <Label className="flex justify-between">
            <span>{ar ? "رقم الغرفة" : "Room Number"}</span>
            {room.isSearching && (
              <Loader2 className="w-3 h-3 animate-spin text-muted-foreground" />
            )}
          </Label>
          <Input
            placeholder="101"
            maxLength={50}
            readOnly={readOnly}
            className={readOnly ? "bg-muted/50" : undefined}
            value={number}
            onChange={(e) => onNumberChange(e.target.value)}
          />
          {room.problem && !readOnly && (
            <p role="alert" className="text-xs text-rose-500">
              {room.problem}
            </p>
          )}
          {readOnly && (
            <p className="text-xs text-muted-foreground">
              {ar
                ? "الطلب وصل صفحة تسكين الاستضافات، وتغيير الغرفة يتم من هناك"
                : "The request is on the Guest Hosting page; change the room there"}
            </p>
          )}
        </div>
        {details.map(([label, value]) => (
          <div key={label} className="space-y-2">
            <Label>{label}</Label>
            <Input readOnly className="bg-muted/50" value={value ?? ""} />
          </div>
        ))}
      </div>
    </div>
  );
}
