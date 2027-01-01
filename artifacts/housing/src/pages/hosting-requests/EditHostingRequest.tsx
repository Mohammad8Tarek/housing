import { useState, useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLanguage } from "@/context/LanguageContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DateInput } from "@/components/ui/date-input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import {
  refreshHostingQueries,
  visitNightsError,
  warnNoSigner,
} from "./hosting-request-helpers";
import { useVisitRoom, VisitRoomField } from "./VisitRoomField";
import { changed, dateOrderError, intRangeError } from "@/lib/field-rules";
import { useLocation, useParams } from "wouter";
import { FormSkeleton } from "@/components/ui/page-states";
import { ArrowLeft, Loader2, Upload, Paperclip } from "lucide-react";
import { useProperty } from "@/context/PropertyContext";

type ProfileResult = {
  id: number;
  profileId: string;
  firstName: string;
  lastName: string;
  jobTitle: string | null;
  department: string | null;
  accommodationRoom?: string | null;
  accommodationRoomType?: string | null;
  accommodationBuilding?: string | null;
  accommodationFloor?: string | null;
};

// Values the "Family Members Included" dropdown offers. A saved value outside
// this list is added as an extra option so the form still shows it.
const FAMILY_MEMBERS_OPTIONS = [
  { value: "Spouse", en: "Spouse", ar: "الزوج/الزوجة" },
  { value: "Children", en: "Children", ar: "الأبناء" },
  { value: "Parents", en: "Parents", ar: "الوالدين" },
  {
    value: "Spouse & Children",
    en: "Spouse & Children",
    ar: "الزوج/الزوجة والأبناء",
  },
];

export default function EditHostingRequest() {
  const { language } = useLanguage();
  const ar = language === "ar";
  const [, setLocation] = useLocation();
  const { properties, activePropertyId } = useProperty();
  const queryClient = useQueryClient();

  const [form, setForm] = useState({
    hotelId: "",
    clockNumber: "",
    visitHotelId: "",
    numberOfRooms: "",
    assignedRoomNumber: "",
    familyMembersCount: "",
    familyMembersIncluded: "",
    fromDate: "",
    toDate: "",
    consumedDays: 0,
    remarks: "",
  });

  const params = useParams();
  const requestId = params.id;

  const { data: requestRes, isLoading: isLoadingRequest } = useQuery({
    queryKey: ["hosting-requests", requestId],
    queryFn: async () => {
      const res = await fetch(`/api/hosting-requests/${requestId}`);
      if (!res.ok) throw new Error("Failed to fetch request");
      return res.json();
    },
    enabled: !!requestId,
  });

  const saved = requestRes?.data as
    | {
        id: number;
        requestNumber?: string;
        hotelId?: number | null;
        hotelName?: string | null;
        visitHotelId?: number | null;
        visitHotelName?: string | null;
        profileName?: string | null;
        clockNumber?: string | null;
        department?: string | null;
        position?: string | null;
        familyMembersIncluded?: string | null;
        assignedRoomNumber?: string | null;
        guestHostingId?: number | null;
      }
    | undefined;

  // Fill the form from the saved request once per request. Re-running this on
  // every refetch (e.g. window refocus) would throw away the user's edits.
  const initializedFor = useRef<number | null>(null);
  useEffect(() => {
    if (requestRes?.data && initializedFor.current !== requestRes.data.id) {
      const r = requestRes.data;
      initializedFor.current = r.id;
      setForm({
        hotelId: r.hotelId ? String(r.hotelId) : "",
        clockNumber: r.clockNumber ? String(r.clockNumber) : "",
        visitHotelId: r.visitHotelId ? String(r.visitHotelId) : "",
        numberOfRooms: r.numberOfRooms ? String(r.numberOfRooms) : "",
        assignedRoomNumber: r.assignedRoomNumber
          ? String(r.assignedRoomNumber)
          : "",
        familyMembersCount: r.familyMembersCount
          ? String(r.familyMembersCount)
          : "",
        familyMembersIncluded: r.familyMembersIncluded || "",
        fromDate: r.fromDate ? String(r.fromDate).split("T")[0] : "",
        toDate: r.toDate ? String(r.toDate).split("T")[0] : "",
        consumedDays: r.consumedDays || 0,
        remarks: r.remarks || "",
      });
    }
  }, [requestRes?.data]);

  const [profile, setProfile] = useState<ProfileResult | null>(null);
  const [isSearchingEmp, setIsSearchingEmp] = useState(false);
  const searchTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Auto-fetch profile by Clock Number
  useEffect(() => {
    if (!form.clockNumber || form.clockNumber.length < 2) {
      setProfile(null);
      return;
    }

    if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current);

    searchTimeoutRef.current = setTimeout(async () => {
      setIsSearchingEmp(true);
      try {
        // The profile lives in the request's home hotel.
        const propId = form.hotelId || saved?.hotelId || activePropertyId || "";
        const resp = await fetch(
          `/api/profiles/search?q=${encodeURIComponent(form.clockNumber)}&propertyId=${propId}`,
        );
        const data = await resp.json();
        if (Array.isArray(data) && data.length > 0) {
          // Only the profile with this exact clock number: a partial match
          // (e.g. "1290" for "129") would show another employee's data.
          const exact = data.find(
            (e) => String(e.profileId) === String(form.clockNumber),
          );
          setProfile(exact || null);
        } else {
          setProfile(null);
        }
      } catch (err) {
        setProfile(null);
      } finally {
        setIsSearchingEmp(false);
      }
    }, 500);

    return () => {
      if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current);
    };
  }, [form.clockNumber, form.hotelId, saved?.hotelId, activePropertyId]);

  const visitRoom = useVisitRoom({
    number: form.assignedRoomNumber,
    hotelId:
      form.visitHotelId ||
      form.hotelId ||
      saved?.hotelId ||
      activePropertyId ||
      "",
    fromDate: form.fromDate,
    toDate: form.toDate,
    exceptRequestId: saved?.id,
  });
  // Once the guests are on the Guest Hosting page, the room is changed there.
  const roomLocked = !!saved?.guestHostingId;
  const roomChanged =
    !roomLocked &&
    (changed(saved?.assignedRoomNumber, form.assignedRoomNumber) ||
      changed(saved?.visitHotelId, form.visitHotelId));

  const updateField = (field: string, value: any) => {
    setForm((prev) => {
      const updated = { ...prev, [field]: value };
      if (field === "fromDate" || field === "toDate") {
        const from = field === "fromDate" ? value : prev.fromDate;
        const to = field === "toDate" ? value : prev.toDate;
        if (from && to) {
          const diff = Math.max(
            0,
            Math.ceil(
              (new Date(to).getTime() - new Date(from).getTime()) /
                (1000 * 60 * 60 * 24),
            ),
          );
          updated.consumedDays = diff;
        }
      }
      return updated;
    });
  };

  const updateMutation = useMutation({
    mutationFn: async () => {
      // In a real scenario, attachments would be uploaded first or sent as FormData
      const res = await fetch(`/api/hosting-requests/${requestId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          hotelId: form.hotelId ? parseInt(form.hotelId) : undefined,
          visitHotelId: form.visitHotelId
            ? parseInt(form.visitHotelId)
            : undefined,
          numberOfRooms: parseInt(form.numberOfRooms),
          // Left out when unchanged: the server then keeps the saved room.
          assignedRoomId: roomChanged ? visitRoom.info?.id : undefined,
          familyMembersCount: parseInt(form.familyMembersCount),
          // Left out when empty: the server then keeps the saved value.
          familyMembersIncluded: form.familyMembersIncluded || undefined,
          fromDate: form.fromDate,
          toDate: form.toDate,
          consumedDays: form.consumedDays,
          // Always sent, so clearing the remarks ("") still clears them.
          remarks: form.remarks,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to update");
      return data;
    },
    onSuccess: ({ resubmitted, waitingWithNoSigner }) => {
      // The PUT answers without the request, so name it from what we loaded.
      const ref = saved?.requestNumber || requestId;
      refreshHostingQueries(queryClient);
      toast.success(
        resubmitted
          ? ar
            ? `تم تعديل الطلب ${ref} وإعادة إرساله للتوقيع`
            : `Request ${ref} updated and sent back for signing`
          : ar
            ? `تم تحديث الطلب ${ref}`
            : `Request ${ref} updated`,
      );
      warnNoSigner(waitingWithNoSigner, ar);
      setLocation(`/hosting-requests/${ref}`);
    },
    onError: (err: Error) => {
      toast.error(err.message);
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !form.hotelId ||
      !form.clockNumber ||
      !form.visitHotelId ||
      !form.numberOfRooms ||
      !form.familyMembersCount ||
      !form.fromDate ||
      !form.toDate
    ) {
      toast.error(
        ar ? "يرجى ملء الحقول المطلوبة (*)" : "Please fill required fields (*)",
      );
      return;
    }
    if (saved?.assignedRoomNumber && !form.assignedRoomNumber.trim()) {
      toast.error(
        ar ? "اكتب رقم غرفة الاستضافة" : "Enter the hosting room number",
      );
      return;
    }
    // Only check values that changed, so older requests can still be saved.
    const initial: any = requestRes?.data ?? {};
    const day = (v: unknown) => (v ? String(v).split("T")[0] : "");
    const checks: [string, string | null][] = [
      [
        ar ? "عدد الغرف" : "No of Rooms",
        changed(initial.numberOfRooms, form.numberOfRooms)
          ? intRangeError(form.numberOfRooms, 1, 20, ar)
          : null,
      ],
      [
        ar ? "أفراد العائلة" : "Family Members",
        changed(initial.familyMembersCount, form.familyMembersCount)
          ? intRangeError(form.familyMembersCount, 1, 50, ar)
          : null,
      ],
      [
        ar ? "التاريخ" : "Dates",
        changed(day(initial.fromDate), form.fromDate) ||
        changed(day(initial.toDate), form.toDate)
          ? dateOrderError(form.fromDate, form.toDate, ar) ||
            visitNightsError(form.consumedDays, ar)
          : null,
      ],
      [
        ar ? "غرفة الاستضافة" : "Hosting room",
        roomChanged && form.assignedRoomNumber.trim()
          ? visitRoom.problem
          : null,
      ],
    ];
    const failed = checks.find(([, err]) => err);
    if (failed) {
      toast.error(`${failed[0]}: ${failed[1]}`);
      return;
    }
    updateMutation.mutate();
  };

  if (isLoadingRequest) return <FormSkeleton fields={8} className="m-4" />;

  // Dropdown options that always include the saved value, so a hotel this
  // user's property list lacks (or a legacy family value) still shows.
  const propertyOptions = (id: string, savedName?: string | null) => {
    const list = (properties ?? []).map((p) => ({ id: p.id, name: p.name }));
    return id && !list.some((p) => String(p.id) === id)
      ? [{ id: Number(id), name: savedName || `#${id}` }, ...list]
      : list;
  };
  const hotelOptions = propertyOptions(form.hotelId, saved?.hotelName);
  const visitHotelOptions = propertyOptions(
    form.visitHotelId,
    saved?.visitHotelName,
  );
  const familyOptions =
    form.familyMembersIncluded &&
    !FAMILY_MEMBERS_OPTIONS.some((o) => o.value === form.familyMembersIncluded)
      ? [
          {
            value: form.familyMembersIncluded,
            en: form.familyMembersIncluded,
            ar: form.familyMembersIncluded,
          },
          ...FAMILY_MEMBERS_OPTIONS,
        ]
      : FAMILY_MEMBERS_OPTIONS;

  // Radix reports "" when the value it was handed is not (yet) among its
  // items; never let that wipe a saved value.
  const onSelect = (field: string) => (v: string) => {
    if (v) updateField(field, v);
  };

  // Profile block: the live profile when found, else what the request saved.
  const shownName = profile
    ? `${profile.firstName} ${profile.lastName}`
    : saved?.profileName || "";
  const shownDepartment = profile?.department || saved?.department || "";
  const shownPosition = profile?.jobTitle || saved?.position || "";

  return (
    <div className="space-y-6 p-1">
      <div className="flex items-center gap-4">
        <Button
          variant="ghost"
          size="icon"
          aria-label={ar ? "رجوع" : "Back"}
          onClick={() => setLocation(`/hosting-requests/${requestId}`)}
        >
          <ArrowLeft className="w-5 h-5 rtl:rotate-180" />
        </Button>
        <div>
          <h1 className="text-2xl font-bold text-foreground">
            {ar ? "تعديل طلب استضافة" : "Edit Hosting Request"}
          </h1>
          <p className="text-muted-foreground text-sm mt-1">
            {ar ? "طلبات" : "requests"}
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Section 1: Request Information */}
        <Card className="border-t-4 border-t-primary/20">
          <CardHeader className="bg-muted/30 pb-4">
            <CardTitle className="text-lg flex items-center gap-2">
              <Paperclip className="w-5 h-5" />
              {ar ? "معلومات الطلب" : "Request Information"}
            </CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-1 md:grid-cols-3 gap-6 pt-6">
            <div className="space-y-2">
              <Label>{ar ? "الفندق *" : "Hotel *"}</Label>
              <Select value={form.hotelId} onValueChange={onSelect("hotelId")}>
                <SelectTrigger>
                  <SelectValue
                    placeholder={ar ? "اختر الفندق" : "Select Hotel"}
                  />
                </SelectTrigger>
                <SelectContent>
                  {hotelOptions.map((p) => (
                    <SelectItem key={p.id} value={String(p.id)}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label className="flex justify-between">
                <span>{ar ? "رقم البصمة *" : "Clock Number *"}</span>
                {isSearchingEmp && (
                  <Loader2 className="w-3 h-3 animate-spin text-muted-foreground" />
                )}
              </Label>
              {/* The server keeps the request's employee; editing it here
                  would only show another profile's data. */}
              <Input
                readOnly
                className="bg-muted/50"
                placeholder="12345"
                value={form.clockNumber}
              />
            </div>

            <div className="space-y-2">
              <Label>{ar ? "فندق الزيارة *" : "Visit Hotel *"}</Label>
              <Select
                value={form.visitHotelId}
                onValueChange={onSelect("visitHotelId")}
              >
                <SelectTrigger>
                  <SelectValue
                    placeholder={
                      ar ? "اختر فندق الزيارة" : "Select Visit Hotel"
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  {visitHotelOptions.map((p) => (
                    <SelectItem key={p.id} value={String(p.id)}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </CardContent>
        </Card>

        {/* Section 2: Profile Data */}
        <Card className="border-t-4 border-t-primary/20 bg-muted/10">
          <CardHeader className="bg-muted/30 pb-4 flex flex-row items-center gap-3 space-y-0">
            <CardTitle className="text-lg flex items-center gap-2">
              {ar ? "بيانات الموظف" : "Profile Data"}
            </CardTitle>
            <span className="px-2 py-0.5 text-[10px] uppercase font-semibold bg-blue-100 text-blue-700 rounded-full">
              {ar ? "تعبئة تلقائية" : "Auto-filled"}
            </span>
          </CardHeader>
          <CardContent className="grid grid-cols-1 md:grid-cols-3 gap-6 pt-6">
            <div className="space-y-2">
              <Label>{ar ? "الاسم *" : "Name *"}</Label>
              <Input
                readOnly
                className="bg-muted/50"
                value={shownName}
                placeholder={ar ? "الاسم" : "Name"}
              />
            </div>
            <div className="space-y-2">
              <Label>{ar ? "القسم *" : "Department *"}</Label>
              <Input
                readOnly
                className="bg-muted/50"
                value={shownDepartment}
                placeholder={ar ? "القسم" : "Department"}
              />
            </div>
            <div className="space-y-2">
              <Label>{ar ? "المنصب *" : "Position *"}</Label>
              <Input
                readOnly
                className="bg-muted/50"
                value={shownPosition}
                placeholder={ar ? "المنصب" : "Position"}
              />
            </div>
            <div className="space-y-2">
              <Label>{ar ? "المبنى" : "Building"}</Label>
              <Input
                readOnly
                className="bg-muted/50"
                value={profile?.accommodationBuilding || ""}
                placeholder={ar ? "المبنى" : "Building"}
              />
            </div>
            <div className="space-y-2">
              <Label>{ar ? "الدور" : "Floor"}</Label>
              <Input
                readOnly
                className="bg-muted/50"
                value={profile?.accommodationFloor || ""}
                placeholder={ar ? "الدور" : "Floor"}
              />
            </div>
            <div className="space-y-2">
              <Label>{ar ? "رقم الغرفة" : "Room Number"}</Label>
              <Input
                readOnly
                className="bg-muted/50"
                value={profile?.accommodationRoom || ""}
                placeholder={ar ? "رقم الغرفة" : "Room Number"}
              />
            </div>
            <div className="space-y-2">
              <Label>{ar ? "نوع الغرفة" : "Room Type"}</Label>
              <Input
                readOnly
                className="bg-muted/50"
                value={profile?.accommodationRoomType || ""}
                placeholder={ar ? "نوع الغرفة" : "Room Type"}
              />
            </div>
          </CardContent>
        </Card>

        {/* Section 3: Visit Details */}
        <Card className="border-t-4 border-t-primary/20">
          <CardHeader className="bg-muted/30 pb-4">
            <CardTitle className="text-lg flex items-center gap-2">
              {ar ? "تفاصيل الزيارة" : "Visit Details"}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-6 pt-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              <div className="space-y-2">
                <Label>{ar ? "عدد الغرف *" : "No of Rooms *"}</Label>
                <Input
                  type="number"
                  min={1}
                  max={20}
                  step={1}
                  required
                  value={form.numberOfRooms}
                  onChange={(e) => updateField("numberOfRooms", e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label>{ar ? "أفراد العائلة *" : "Family Members *"}</Label>
                <Input
                  type="number"
                  min={1}
                  max={50}
                  step={1}
                  required
                  value={form.familyMembersCount}
                  onChange={(e) =>
                    updateField("familyMembersCount", e.target.value)
                  }
                />
              </div>
              <div className="space-y-2">
                <Label>
                  {ar
                    ? "أفراد العائلة المشمولين *"
                    : "Family Members Included *"}
                </Label>
                <Select
                  value={form.familyMembersIncluded}
                  onValueChange={onSelect("familyMembersIncluded")}
                >
                  <SelectTrigger>
                    <SelectValue placeholder={ar ? "اختر" : "Select"} />
                  </SelectTrigger>
                  <SelectContent>
                    {familyOptions.map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        {ar ? o.ar : o.en}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              <div className="space-y-2">
                <Label>{ar ? "من *" : "From *"}</Label>
                <DateInput
                  value={form.fromDate}
                  onChange={(iso) => updateField("fromDate", iso)}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label>{ar ? "إلى *" : "To *"}</Label>
                <DateInput
                  value={form.toDate}
                  onChange={(iso) => updateField("toDate", iso)}
                  min={form.fromDate || undefined}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label>{ar ? "الأيام المستهلكة *" : "Consumed Days *"}</Label>
                <Input
                  type="number"
                  value={form.consumedDays}
                  readOnly
                  className="bg-muted/50"
                />
              </div>
            </div>

            <VisitRoomField
              room={visitRoom}
              number={form.assignedRoomNumber}
              onNumberChange={(v) => updateField("assignedRoomNumber", v)}
              required={!!saved?.assignedRoomNumber}
              readOnly={roomLocked}
            />

            <div className="space-y-2">
              <Label>{ar ? "ملاحظات" : "Remarks"}</Label>
              <Textarea
                rows={3}
                maxLength={2000}
                value={form.remarks}
                onChange={(e) => updateField("remarks", e.target.value)}
              />
            </div>
          </CardContent>
        </Card>

        {/* Section 4: Attachments */}
        <Card className="border-t-4 border-t-primary/20">
          <CardHeader className="bg-muted/30 pb-4">
            <CardTitle className="text-lg flex items-center gap-2">
              <Paperclip className="w-5 h-5 transform rotate-45" />
              {ar ? "المرفقات" : "Attachments"}
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-6">
            <div className="border-2 border-dashed rounded-xl p-8 flex flex-col items-center justify-center text-muted-foreground gap-3 hover:bg-muted/30 transition-colors cursor-pointer">
              <div className="p-3 bg-primary/10 rounded-full text-primary">
                <Upload className="w-6 h-6" />
              </div>
              <div className="text-center">
                <p className="font-semibold text-foreground">
                  {ar
                    ? "انقر للرفع أو اسحب الملفات هنا"
                    : "Click to upload or drag files here"}
                </p>
                <p className="text-sm mt-1">
                  {ar
                    ? "الحد الأقصى لحجم الملف 5 ميجابايت"
                    : "Max file size 5MB"}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        <div className="flex justify-end gap-3 pb-8">
          <Button
            type="button"
            variant="outline"
            onClick={() => setLocation(`/hosting-requests/${requestId}`)}
          >
            {ar ? "إلغاء" : "Cancel"}
          </Button>
          <Button
            type="submit"
            disabled={updateMutation.isPending || visitRoom.isSearching}
          >
            {updateMutation.isPending ? (
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
            ) : null}
            {requestRes?.data?.status === "returned"
              ? ar
                ? "حفظ وإعادة الإرسال للتوقيع"
                : "Save & resend for signing"
              : ar
                ? "حفظ التعديلات"
                : "Save changes"}
          </Button>
        </div>
      </form>
    </div>
  );
}
