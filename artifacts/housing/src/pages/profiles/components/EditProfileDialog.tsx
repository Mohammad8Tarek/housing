import { useState, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useUpdateProfile,
  getListProfilesQueryKey,
} from "@workspace/api-client-react";
import { toast } from "sonner";
import { useLanguage } from "@/context/LanguageContext";
import { useLookupValues, LOOKUP_CATEGORIES } from "@/hooks/use-lookup-values";
import { EditEmpForm } from "../types";
import { FormRow } from "./FormRow";
import { ProfileAvatar } from "./ProfileAvatar";
import { StatusBadge } from "./StatusBadge";
import { Button } from "@/components/ui/button";
import { PermissionGate } from "@/components/ui/permission-gate";
import { NationalitySelect } from "@/components/ui/nationality-select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { DateInput } from "@/components/ui/date-input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Download,
  X,
  FileText,
  Building,
  Users,
  ShieldCheck,
  Calendar,
  Lock,
  Pencil,
  Camera,
  Eye,
  AlertCircle,
  Sparkles,
  Languages,
} from "lucide-react";
import {
  transliterateToken,
  splitCompoundName,
} from "@/lib/bilingual-name-engine";
import {
  translateDepartment,
  translateJobTitle,
} from "@/lib/bilingual-hospitality-dict";
import {
  resolveLookupSelectValue,
  withCurrentOption,
} from "@/lib/lookup-select";
import { useCheckDuplicates } from "@/hooks/use-check-duplicates";
import {
  DocumentPreviewModal,
  downloadDocument,
  type PreviewableDocument,
} from "@/components/ui/document-preview-modal";
import {
  changed,
  codeError,
  nationalIdError,
  phoneError,
  emailError,
  nameError,
  birthDateError,
  dateOrderError,
} from "@/lib/field-rules";

export function EditProfileDialog({
  profile,
  propertyId,
  onClose,
}: {
  profile: any;
  propertyId?: number | "all";
  onClose: () => void;
}) {
  const { language } = useLanguage();
  const ar = language === "ar";
  const queryClient = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const docsRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [previewDoc, setPreviewDoc] = useState<PreviewableDocument | null>(
    null,
  );

  const effectivePropertyId =
    typeof propertyId === "number" && propertyId > 0
      ? propertyId
      : profile.propertyId || 1;

  const [form, setForm] = useState<EditEmpForm>({
    profileId: profile.profileId ?? "",
    firstName: profile.firstName ?? "",
    lastName: profile.lastName ?? "",
    thirdName: profile.thirdName ?? "",
    fourthName: profile.fourthName ?? "",
    firstNameAr: profile.firstNameAr ?? profile.first_name_ar ?? "",
    lastNameAr: profile.lastNameAr ?? profile.last_name_ar ?? "",
    thirdNameAr: profile.thirdNameAr ?? profile.third_name_ar ?? "",
    fourthNameAr: profile.fourthNameAr ?? profile.fourth_name_ar ?? "",
    phone: profile.phone ?? "",
    address: profile.address ?? "",
    nationalId: profile.nationalId ?? "",
    nationality: profile.nationality ?? "",
    gender: profile.gender ?? "M",
    dateOfBirth: profile.dateOfBirth ?? "",
    department: profile.department ?? "",
    departmentAr: profile.departmentAr ?? profile.department_ar ?? "",
    jobTitle: profile.jobTitle ?? "",
    jobTitleAr: profile.jobTitleAr ?? profile.job_title_ar ?? "",
    level: profile.level ?? "",
    status: profile.status ?? "ACTIVE",
    employmentType: profile.employmentType ?? "INTERNAL",
    companyName: profile.companyName ?? "",
    email: profile.email ?? "",
    emergencyContact: profile.emergencyContact ?? "",
    contractEndDate: profile.contractEndDate ?? "",
    openContract: profile.openContract ?? false,
    idDocuments: profile.idDocuments || [],
  });

  const [fullArabicInput, setFullArabicInput] = useState(() =>
    [
      profile.firstNameAr ?? profile.first_name_ar,
      profile.lastNameAr ?? profile.last_name_ar,
      profile.thirdNameAr ?? profile.third_name_ar,
      profile.fourthNameAr ?? profile.fourth_name_ar,
    ]
      .filter(Boolean)
      .join(" "),
  );
  const [fullEnglishInput, setFullEnglishInput] = useState(() =>
    [profile.firstName, profile.lastName, profile.thirdName, profile.fourthName]
      .filter(Boolean)
      .join(" "),
  );
  const [isManualDept, setIsManualDept] = useState(false);
  const [isManualJobTitle, setIsManualJobTitle] = useState(false);

  const handleFullArabicNameChange = (val: string) => {
    setFullArabicInput(val);
    const parts = splitCompoundName(val, true);
    const p1 = parts.first;
    const p2 = parts.second;
    const p3 = parts.third;
    const p4 = parts.fourth;

    const fnEn = p1 ? transliterateToken(p1, "en") : "";
    const lnEn = p2 ? transliterateToken(p2, "en") : "";
    const tnEn = p3 ? transliterateToken(p3, "en") : "";
    const foEn = p4 ? transliterateToken(p4, "en") : "";

    setForm((prev) => ({
      ...prev,
      firstNameAr: p1,
      lastNameAr: p2,
      thirdNameAr: p3,
      fourthNameAr: p4,
      firstName: fnEn,
      lastName: lnEn,
      thirdName: tnEn,
      fourthName: foEn,
    }));
    setFullEnglishInput([fnEn, lnEn, tnEn, foEn].filter(Boolean).join(" "));
  };

  const handleFullEnglishNameChange = (val: string) => {
    setFullEnglishInput(val);
    const parts = splitCompoundName(val, false);
    const p1 = parts.first;
    const p2 = parts.second;
    const p3 = parts.third;
    const p4 = parts.fourth;

    const fnAr = p1 ? transliterateToken(p1, "ar") : "";
    const lnAr = p2 ? transliterateToken(p2, "ar") : "";
    const tnAr = p3 ? transliterateToken(p3, "ar") : "";
    const foAr = p4 ? transliterateToken(p4, "ar") : "";

    setForm((prev) => ({
      ...prev,
      firstName: p1,
      lastName: p2,
      thirdName: p3,
      fourthName: p4,
      firstNameAr: fnAr,
      lastNameAr: lnAr,
      thirdNameAr: tnAr,
      fourthNameAr: foAr,
    }));
    setFullArabicInput([fnAr, lnAr, tnAr, foAr].filter(Boolean).join(" "));
  };

  const handleAutoTranslateNames = () => {
    const fnAr = form.firstName
      ? transliterateToken(form.firstName, "ar")
      : form.firstNameAr;
    const lnAr = form.lastName
      ? transliterateToken(form.lastName, "ar")
      : form.lastNameAr;
    const tnAr = form.thirdName
      ? transliterateToken(form.thirdName, "ar")
      : form.thirdNameAr;
    const foAr = form.fourthName
      ? transliterateToken(form.fourthName, "ar")
      : form.fourthNameAr;

    const fnEn =
      !form.firstName && form.firstNameAr
        ? transliterateToken(form.firstNameAr, "en")
        : form.firstName;
    const lnEn =
      !form.lastName && form.lastNameAr
        ? transliterateToken(form.lastNameAr, "en")
        : form.lastName;
    const tnEn =
      !form.thirdName && form.thirdNameAr
        ? transliterateToken(form.thirdNameAr, "en")
        : form.thirdName;
    const foEn =
      !form.fourthName && form.fourthNameAr
        ? transliterateToken(form.fourthNameAr, "en")
        : form.fourthName;

    setForm((p) => ({
      ...p,
      firstName: fnEn || p.firstName,
      lastName: lnEn || p.lastName,
      thirdName: tnEn || p.thirdName,
      fourthName: foEn || p.fourthName,
      firstNameAr: fnAr || p.firstNameAr,
      lastNameAr: lnAr || p.lastNameAr,
      thirdNameAr: tnAr || p.thirdNameAr,
      fourthNameAr: foAr || p.fourthNameAr,
    }));
    toast.success(
      ar
        ? "تمت الترجمة والتعريب الصوتي للأسماء تلقائياً"
        : "Names auto-transliterated successfully",
    );
  };

  const handleDocSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;

    files.forEach((file) => {
      if (file.size > 5 * 1024 * 1024) {
        toast.error(
          ar
            ? `${file.name} كبير جداً (الأقصى 5 ميجا)`
            : `${file.name} is too large (max 5MB)`,
        );
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        setForm((prev) => ({
          ...prev,
          idDocuments: [
            ...(prev.idDocuments || []),
            {
              fileName: file.name,
              fileType: file.type || "image/jpeg",
              fileData: reader.result as string,
            },
          ],
        }));
      };
      reader.readAsDataURL(file);
    });
    if (docsRef.current) docsRef.current.value = "";
  };

  const removeDoc = (index: number) => {
    setForm((prev) => {
      const newDocs = [...(prev.idDocuments || [])];
      newDocs.splice(index, 1);
      return { ...prev, idDocuments: newDocs };
    });
  };

  const downloadDoc = (doc: any) => downloadDocument(doc);

  const { data: departments = [] } = useLookupValues(
    effectivePropertyId,
    LOOKUP_CATEGORIES.DEPARTMENT,
  );
  const { data: allJobTitles = [] } = useLookupValues(
    effectivePropertyId,
    LOOKUP_CATEGORIES.JOB_TITLE,
  );
  const { data: nationalities = [] } = useLookupValues(
    effectivePropertyId,
    LOOKUP_CATEGORIES.NATIONALITY,
  );

  // The value each lookup Select shows — and saves — for the stored value, so
  // a stored "Kitchen" still shows when the list spells it differently, only
  // the Arabic side is filled, or it is not in the list at all.
  const deptValue = resolveLookupSelectValue(
    form.department,
    form.departmentAr,
    departments,
    (v) => translateDepartment(v, "en"),
  );
  const jobTitleValue = resolveLookupSelectValue(
    form.jobTitle,
    form.jobTitleAr,
    allJobTitles,
    (v) => translateJobTitle(v, "en"),
  );
  const deptOptions = withCurrentOption(
    departments,
    deptValue,
    form.departmentAr,
  );

  const filteredJobTitles = deptValue
    ? allJobTitles.filter(
        (jt) =>
          !jt.parentValue ||
          jt.parentValue.trim().toLowerCase() === deptValue.toLowerCase(),
      )
    : allJobTitles;
  const jobTitleOptions = withCurrentOption(
    filteredJobTitles,
    jobTitleValue,
    form.jobTitleAr,
    allJobTitles,
  );

  const invalidate = () => {
    queryClient.invalidateQueries({
      queryKey: getListProfilesQueryKey({ propertyId: effectivePropertyId }),
    });
    queryClient.invalidateQueries({ queryKey: ["/api/profiles"] });
  };

  const updateMutation = useUpdateProfile({
    mutation: {
      onSuccess: () => {
        invalidate();
        toast.success(ar ? "تم التحديث بنجاح" : "Profile updated successfully");
        onClose();
      },
      onError: (e: any) =>
        toast.error(ar ? "خطأ في التحديث" : "Update error", {
          description: e.message,
        }),
    },
  });

  const set = (field: keyof EditEmpForm, value: string | boolean) => {
    setForm((p) => {
      const n = { ...p, [field]: value };
      if (field === "department") {
        n.jobTitle = "";
        n.level = "";
      }
      return n;
    });
  };

  const handlePhotoFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      toast.error(
        ar
          ? "الملف كبير جداً (الحد الأقصى 2 ميغابايت)"
          : "File too large (max 2MB)",
      );
      return;
    }
    setUploading(true);
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        await fetch(`/api/profiles/${profile.id}/photo`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ photoUrl: reader.result }),
        });
        toast.success(ar ? "تم تحديث الصورة" : "Photo updated");
        invalidate();
      } catch {
        toast.error(ar ? "خطأ في الرفع" : "Upload error");
      } finally {
        setUploading(false);
        if (fileRef.current) fileRef.current.value = "";
      }
    };
    reader.readAsDataURL(file);
  };

  const { duplicates, hasDuplicates } = useCheckDuplicates({
    profileId: form.profileId,
    nationalId: form.nationalId,
    phone: form.phone,
    excludeId: profile.id,
    propertyId: effectivePropertyId,
    enabled: Boolean(profile?.id),
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (hasDuplicates) {
      toast.error(
        ar
          ? "يرجى تعديل البيانات المكررة المحددة باللون الأحمر قبل الحفظ"
          : "Please resolve duplicate fields before saving",
      );
      return;
    }
    if (!form.profileId?.trim()) {
      toast.error(
        ar ? "كود الموظف مطلوب" : "Profile ID / Clock Number is required",
      );
      return;
    }
    if (!form.firstName?.trim()) {
      toast.error(ar ? "الاسم الأول مطلوب" : "First name is required");
      return;
    }
    if (!form.lastName?.trim()) {
      toast.error(ar ? "الاسم الثاني مطلوب" : "Last name is required");
      return;
    }
    if (!form.nationalId?.trim()) {
      toast.error(ar ? "رقم الهوية مطلوب" : "National ID is required");
      return;
    }
    // Format checks, only on fields this edit changed, so profiles saved
    // before these rules can still be edited.
    const initialArNames: Record<string, unknown> = {
      firstNameAr: profile.firstNameAr ?? profile.first_name_ar,
      lastNameAr: profile.lastNameAr ?? profile.last_name_ar,
      thirdNameAr: profile.thirdNameAr ?? profile.third_name_ar,
      fourthNameAr: profile.fourthNameAr ?? profile.fourth_name_ar,
    };
    const fieldErr =
      (changed(profile.profileId, form.profileId) &&
        codeError(form.profileId, ar)) ||
      (changed(profile.nationalId, form.nationalId) &&
        nationalIdError(form.nationalId, ar, form.nationality)) ||
      (changed(profile.phone, form.phone) && phoneError(form.phone, ar)) ||
      (changed(profile.email, form.email) && emailError(form.email, ar)) ||
      (["firstName", "lastName", "thirdName", "fourthName"] as const)
        .map(
          (k) => changed(profile[k], form[k]) && nameError(form[k], ar, "en"),
        )
        .find(Boolean) ||
      (["firstNameAr", "lastNameAr", "thirdNameAr", "fourthNameAr"] as const)
        .map(
          (k) =>
            changed(initialArNames[k], form[k]) && nameError(form[k], ar, "ar"),
        )
        .find(Boolean) ||
      (changed(profile.dateOfBirth, form.dateOfBirth) &&
        birthDateError(form.dateOfBirth, ar)) ||
      (form.employmentType !== "THIRD_PARTY" &&
        !form.openContract &&
        changed(profile.contractEndDate, form.contractEndDate) &&
        dateOrderError(profile.hireDate, form.contractEndDate, ar));
    if (fieldErr) {
      toast.error(fieldErr);
      return;
    }
    const { status: _omittedStatus, ...cleanData } = form;
    const finalDept =
      form.employmentType === "THIRD_PARTY" ? "Third Party" : deptValue;
    const finalDeptAr =
      form.employmentType === "THIRD_PARTY"
        ? "طرف ثالث"
        : form.departmentAr?.trim() || translateDepartment(deptValue, "ar");
    const finalTitle =
      form.employmentType === "THIRD_PARTY"
        ? form.jobTitle?.trim() || "Third Party Staff"
        : jobTitleValue;
    const finalTitleAr =
      form.employmentType === "THIRD_PARTY"
        ? form.jobTitleAr?.trim() || "عمالة طرف ثالث"
        : form.jobTitleAr?.trim() || translateJobTitle(jobTitleValue, "ar");

    updateMutation.mutate({
      id: profile.id,
      data: {
        ...cleanData,
        department: form.employmentType === "THIRD_PARTY" ? "" : finalDept,
        departmentAr: form.employmentType === "THIRD_PARTY" ? "" : finalDeptAr,
        jobTitle: finalTitle,
        jobTitleAr: finalTitleAr,
        level: form.employmentType === "THIRD_PARTY" ? "" : form.level,
        openContract:
          form.employmentType === "THIRD_PARTY" ? false : !!form.openContract,
        contractEndDate:
          form.employmentType !== "THIRD_PARTY" && !form.openContract
            ? form.contractEndDate || null
            : null,
      } as any,
    });
  };

  return (
    <>
      <Dialog open onOpenChange={onClose}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto p-6">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-xl font-bold">
              <Pencil className="w-5 h-5 text-amber-500" />
              {ar ? "تعديل البروفايل" : "Edit Profile"}
            </DialogTitle>
            <p className="text-xs text-muted-foreground">
              {ar
                ? `تعديل بيانات الملف الشخصي (${profile.profileId})`
                : `Edit profile information (${profile.profileId})`}
            </p>
          </DialogHeader>

          <form onSubmit={handleSubmit} className="space-y-6 pt-2">
            {/* Top Avatar Row */}
            <div className="flex items-center justify-between p-3.5 bg-muted/40 rounded-xl border">
              <div className="flex items-center gap-3.5">
                <ProfileAvatar
                  firstName={profile.firstName}
                  lastName={profile.lastName}
                  photoUrl={profile.photoUrl}
                  size="md"
                />
                <div>
                  <p className="font-bold text-base leading-tight">
                    {profile.firstName} {profile.lastName}
                  </p>
                  <p className="text-xs text-muted-foreground font-mono mt-0.5">
                    {profile.profileId} • {profile.department || "—"}
                  </p>
                </div>
              </div>
              <div>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={handlePhotoFile}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => fileRef.current?.click()}
                  disabled={uploading}
                  className="gap-2 text-xs h-9"
                >
                  <Camera className="w-4 h-4 text-primary" />
                  {uploading
                    ? ar
                      ? "جاري الرفع..."
                      : "Uploading..."
                    : ar
                      ? "تغيير الصورة"
                      : "Change Photo"}
                </Button>
              </div>
            </div>

            {/* Section 1: Employment Type */}
            <div className="space-y-2">
              <Label className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
                {ar ? "نوع التوظيف" : "Employment Type"}{" "}
                <span className="text-destructive">*</span>
              </Label>
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() =>
                    setForm((f) => ({
                      ...f,
                      employmentType: "INTERNAL",
                      companyName: "",
                    }))
                  }
                  className={`flex items-center gap-2.5 p-3.5 border-2 rounded-xl text-sm transition-all ${
                    form.employmentType === "INTERNAL"
                      ? "border-blue-500 bg-blue-50/70 dark:bg-blue-950/30 text-blue-800 dark:text-blue-300 ring-2 ring-blue-500/20"
                      : "border-border hover:border-muted-foreground bg-card"
                  }`}
                >
                  <Building className="w-4 h-4 text-blue-600" />
                  <span className="font-semibold">
                    {ar
                      ? "تعيين داخلي (موظف فندق)"
                      : "Internal (Hotel Employee)"}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setForm((f) => ({
                      ...f,
                      employmentType: "THIRD_PARTY",
                      contractEndDate: "",
                    }))
                  }
                  className={`flex items-center gap-2.5 p-3.5 border-2 rounded-xl text-sm transition-all ${
                    form.employmentType === "THIRD_PARTY"
                      ? "border-purple-500 bg-purple-50/70 dark:bg-purple-950/30 text-purple-800 dark:text-purple-300 ring-2 ring-purple-500/20"
                      : "border-border hover:border-muted-foreground bg-card"
                  }`}
                >
                  <Users className="w-4 h-4 text-purple-600" />
                  <span className="font-semibold">
                    {ar ? "طرف ثالث" : "Third-Party"}
                  </span>
                </button>
              </div>
            </div>

            {/* Section 2: Personal Information */}
            <div className="rounded-xl border bg-muted/20 p-4 space-y-4 shadow-2xs">
              <div className="flex items-center justify-between border-b pb-2">
                <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-primary" />
                  {ar
                    ? "1. البيانات الشخصية الأساسية"
                    : "1. Personal Information"}
                </p>
                <span className="text-xs text-muted-foreground font-mono">
                  {form.profileId}
                </span>
              </div>

              {/* Profile ID / Clock Number Row */}
              <div className="p-3.5 bg-background border rounded-xl shadow-2xs">
                <FormRow
                  label={
                    ar
                      ? "كود الموظف / رقم الساعة (Clock Number / ID) *"
                      : "Profile ID / Clock Number *"
                  }
                >
                  <Input
                    value={form.profileId}
                    onChange={(e) => set("profileId", e.target.value)}
                    maxLength={30}
                    placeholder={
                      ar
                        ? "مثال: EMP-001 أو رقم البصمة..."
                        : "e.g. EMP-001, Clock No..."
                    }
                    className={`h-9 font-mono font-semibold ${
                      duplicates.profileId
                        ? "border-destructive focus-visible:ring-destructive bg-destructive/5"
                        : ""
                    }`}
                    required
                  />
                  {duplicates.profileId && (
                    <div className="flex items-center gap-1.5 text-xs text-destructive font-medium mt-1 animate-in fade-in slide-in-from-top-1">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {ar
                          ? `كود الموظف مسجل مسبقاً باسم: ${duplicates.profileId.name}`
                          : `Code already registered to: ${duplicates.profileId.name}`}
                      </span>
                    </div>
                  )}
                </FormRow>
              </div>

              {/* Bilingual Name Inputs with Realtime Auto-Translation */}
              <div className="p-3.5 bg-background border rounded-xl space-y-3.5 shadow-2xs">
                <div className="flex items-center justify-between border-b pb-2">
                  <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
                    <Languages className="w-3.5 h-3.5 text-primary" />
                    {ar
                      ? "اسم الموظف باللغتين (English & العربية)"
                      : "Employee Name (English & Arabic)"}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleAutoTranslateNames}
                    className="h-7 text-xs gap-1.5 border-primary/30 text-primary hover:bg-primary/10"
                  >
                    {ar ? "تعريب وترجمة تلقائية" : "Auto-Transliterate"}
                  </Button>
                </div>

                {/* Full name — one field per language. Typing in either one
                    splits into the stored parts and auto-transliterates the other. */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-blue-500 inline-block" />
                      {ar ? "الاسم بالكامل (إنجليزي)" : "Full Name (English)"}
                    </div>
                    <Input
                      value={fullEnglishInput}
                      onChange={(e) =>
                        handleFullEnglishNameChange(e.target.value)
                      }
                      maxLength={400}
                      placeholder="e.g. Mohamed Tarek Ahmed Mahmoud"
                      dir="ltr"
                      required
                      className="h-9 font-medium"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block" />
                      {ar ? "الاسم بالكامل (عربي)" : "Full Name (Arabic)"}
                    </div>
                    <Input
                      value={fullArabicInput}
                      onChange={(e) =>
                        handleFullArabicNameChange(e.target.value)
                      }
                      maxLength={400}
                      placeholder={
                        ar
                          ? "مثال: محمد طارق أحمد محمود"
                          : "e.g. محمد طارق أحمد محمود"
                      }
                      dir="rtl"
                      className="h-9 font-medium"
                    />
                  </div>
                </div>
                <p className="text-[10px] text-muted-foreground">
                  {ar
                    ? "اكتب الاسم رباعياً في خانة واحدة — يُقسَّم ويُترجم للغة الأخرى تلقائياً."
                    : "Type the full four-part name in one field — it is split and transliterated to the other language automatically."}
                </p>
              </div>

              {/* National ID, Nationality, Phone, Gender, DOB */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <FormRow
                  label={
                    ar
                      ? "رقم الهوية / جواز السفر *"
                      : "National ID / Passport *"
                  }
                >
                  <Input
                    value={form.nationalId}
                    onChange={(e) => set("nationalId", e.target.value)}
                    maxLength={20}
                    placeholder={
                      ar
                        ? "الرقم القومي (14 رقم) أو رقم الجواز..."
                        : "14-digit National ID or Passport..."
                    }
                    className={
                      duplicates.nationalId
                        ? "border-destructive focus-visible:ring-destructive bg-destructive/5"
                        : ""
                    }
                    required
                  />
                  {duplicates.nationalId && (
                    <div className="flex items-center gap-1.5 text-xs text-destructive font-medium mt-1 animate-in fade-in slide-in-from-top-1">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {ar
                          ? `رقم الهوية مسجل مسبقاً للموظف: ${duplicates.nationalId.name} (كود: ${duplicates.nationalId.profileId})`
                          : `ID already registered to: ${duplicates.nationalId.name} (Code: ${duplicates.nationalId.profileId})`}
                      </span>
                    </div>
                  )}
                </FormRow>
                <FormRow label={ar ? "الجنسية" : "Nationality"}>
                  <NationalitySelect
                    value={form.nationality}
                    onChange={(v) => set("nationality", v)}
                    propertyId={effectivePropertyId}
                    placeholder={
                      ar ? "اختر الجنسية..." : "Select nationality..."
                    }
                  />
                </FormRow>
                <FormRow label={ar ? "الهاتف" : "Phone"}>
                  <Input
                    value={form.phone}
                    onChange={(e) => set("phone", e.target.value)}
                    maxLength={20}
                    type="tel"
                    className={`h-9 ${
                      duplicates.phone
                        ? "border-destructive focus-visible:ring-destructive bg-destructive/5"
                        : ""
                    }`}
                  />
                  {duplicates.phone && (
                    <div className="flex items-center gap-1.5 text-xs text-destructive font-medium mt-1 animate-in fade-in slide-in-from-top-1">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {ar
                          ? `رقم الهاتف مسجل مسبقاً للموظف: ${duplicates.phone.name} (كود: ${duplicates.phone.profileId})`
                          : `Phone already registered to: ${duplicates.phone.name} (Code: ${duplicates.phone.profileId})`}
                      </span>
                    </div>
                  )}
                </FormRow>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FormRow label={ar ? "الجنس" : "Gender"}>
                  <Select
                    value={form.gender}
                    onValueChange={(v) => set("gender", v)}
                  >
                    <SelectTrigger className="h-9">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="M">{ar ? "ذكر" : "Male"}</SelectItem>
                      <SelectItem value="F">
                        {ar ? "أنثى" : "Female"}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </FormRow>
                <FormRow label={ar ? "تاريخ الميلاد" : "Date of Birth"}>
                  <DateInput
                    value={form.dateOfBirth}
                    onChange={(iso) => set("dateOfBirth", iso)}
                    className="h-9"
                  />
                </FormRow>
                <FormRow label={ar ? "البريد الإلكتروني" : "Email"}>
                  <Input
                    value={form.email || ""}
                    onChange={(e) => set("email", e.target.value)}
                    maxLength={254}
                    placeholder="name@example.com"
                    type="email"
                    className="h-9"
                  />
                </FormRow>
                <FormRow
                  label={ar ? "جهة الاتصال للطوارئ" : "Emergency Contact"}
                >
                  <Input
                    value={form.emergencyContact || ""}
                    onChange={(e) => set("emergencyContact", e.target.value)}
                    maxLength={200}
                    placeholder={ar ? "اسم / رقم هاتف" : "Name / phone"}
                    className="h-9"
                  />
                </FormRow>
              </div>

              {/* Address */}
              <FormRow label={ar ? "العنوان بالكامل" : "Full Address"}>
                <Input
                  value={form.address}
                  onChange={(e) => set("address", e.target.value)}
                  maxLength={500}
                  placeholder={
                    ar ? "أدخل العنوان بالتفصيل..." : "Full address..."
                  }
                />
              </FormRow>
            </div>

            {/* Section 3: Work & Job Information */}
            <div className="rounded-xl border bg-muted/20 p-4 space-y-4 shadow-2xs">
              <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider border-b pb-2 flex items-center gap-1.5">
                <Building className="w-3.5 h-3.5 text-primary" />
                {ar ? "2. بيانات العمل والوظيفة" : "2. Work & Job Information"}
              </p>

              {form.employmentType === "THIRD_PARTY" ? (
                /* Third-Party Simplified Work Information */
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <FormRow label={ar ? "اسم الشركة *" : "Company Name *"}>
                    <Input
                      value={form.companyName}
                      onChange={(e) => set("companyName", e.target.value)}
                      placeholder={
                        ar
                          ? "أدخل اسم شركة المقاول أو المورد..."
                          : "Enter company name..."
                      }
                      required
                    />
                  </FormRow>

                  <FormRow
                    label={ar ? "الوظيفة / المهنة *" : "Job / Occupation *"}
                  >
                    <Input
                      value={form.jobTitle}
                      onChange={(e) => set("jobTitle", e.target.value)}
                      placeholder={
                        ar
                          ? "مثال: أمن وحراسة، فني، نظافة، سائق..."
                          : "e.g. Security, Tech, Cleaner..."
                      }
                      required
                    />
                  </FormRow>

                  <FormRow label={ar ? "حالة التسكين" : "Housing Status"}>
                    <div className="h-9 flex items-center">
                      <StatusBadge status={form.status} />
                    </div>
                  </FormRow>
                </div>
              ) : (
                /* Internal Employee Standard Work Information */
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <FormRow
                      label={ar ? "أين يعمل / الفندق" : "Works At / Hotel"}
                    >
                      <Input
                        value={form.companyName}
                        onChange={(e) => set("companyName", e.target.value)}
                        placeholder={
                          ar
                            ? "اسم الفندق التابع له الموظف..."
                            : "Enter hotel or workplace..."
                        }
                      />
                    </FormRow>

                    <FormRow label={ar ? "حالة التسكين" : "Housing Status"}>
                      <div className="h-9 flex items-center">
                        <StatusBadge status={form.status} />
                      </div>
                    </FormRow>
                  </div>

                  {/* Contract End Date - Special Highlight Card for Internal Employees */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-800/50 rounded-lg">
                    <div className="space-y-1.5">
                      <Label className="text-xs font-semibold text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
                        <Calendar className="w-3.5 h-3.5 text-amber-600" />
                        {ar
                          ? "تاريخ انتهاء العقد (خاص بالموظفين الداخليين)"
                          : "Contract End Date (Internal Employee)"}
                      </Label>
                      <DateInput
                        value={form.contractEndDate || ""}
                        onChange={(iso) => set("contractEndDate", iso)}
                        disabled={!!form.openContract}
                        min={profile.hireDate || undefined}
                        className="bg-background border-amber-300 dark:border-amber-700 h-9 disabled:opacity-60"
                      />
                      <label className="flex items-center gap-2 cursor-pointer pt-1">
                        <Checkbox
                          checked={!!form.openContract}
                          onCheckedChange={(val) => {
                            const open = val === true;
                            set("openContract", open);
                            if (open) set("contractEndDate", "");
                          }}
                        />
                        <span className="text-xs font-medium text-amber-900 dark:text-amber-200">
                          {ar
                            ? "عقد مفتوح (بدون تاريخ انتهاء)"
                            : "Open-ended contract (no end date)"}
                        </span>
                      </label>
                    </div>
                    <div className="flex items-center text-xs text-muted-foreground pt-3 sm:pt-0">
                      <p className="leading-relaxed">
                        {" "}
                        {form.openContract
                          ? ar
                            ? "عقد مفتوح: لن يُطلب تاريخ انتهاء، ويُمنح كارت المفتاح صلاحية افتراضية سنة واحدة عند التسكين."
                            : "Open-ended: no end date required; the smart key card gets a default 1-year validity on assignment."
                          : ar
                            ? "يُستخدم تلقائياً كتاريخ مغادرة الغرفة وانتهاء صلاحية كارت المفتاح عند التسكين."
                            : "Auto-populates room check-out date & smart key card expiry date upon assignment."}
                      </p>
                    </div>
                  </div>

                  {/* Department (EN & AR) + Level */}
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
                      <div className="sm:col-span-2">
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <Label className="text-sm font-medium">
                              {ar ? "القسم (إنجليزي)" : "Department (English)"}
                            </Label>
                            {departments.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setIsManualDept(!isManualDept)}
                                className="text-[11px] text-primary hover:underline font-medium"
                              >
                                {isManualDept
                                  ? ar
                                    ? "اختيار من القائمة"
                                    : "Select from list"
                                  : ar
                                    ? "كتابة يدوية"
                                    : "Type manual"}
                              </button>
                            )}
                          </div>
                          {departments.length > 0 && !isManualDept ? (
                            <Select
                              value={deptValue}
                              onValueChange={(v) => {
                                // Radix reports "" when the value it was given
                                // is not (yet) among its items; never let that
                                // wipe the stored department.
                                if (!v) return;
                                const matched = departments.find(
                                  (d) => d.value === v,
                                );
                                const arDept =
                                  matched?.valueAr ||
                                  translateDepartment(v, "ar");
                                setForm((p) => ({
                                  ...p,
                                  department: v,
                                  departmentAr: arDept || p.departmentAr || "",
                                  jobTitle: "",
                                  jobTitleAr: "",
                                  level: p.level || profile.level || "",
                                }));
                              }}
                            >
                              <SelectTrigger className="h-9 w-full">
                                <SelectValue
                                  placeholder={
                                    ar ? "اختر القسم..." : "Select dept..."
                                  }
                                />
                              </SelectTrigger>
                              <SelectContent>
                                {deptOptions.map((d) => (
                                  <SelectItem key={d.id} value={d.value}>
                                    {ar && d.valueAr
                                      ? `${d.valueAr} (${d.value})`
                                      : d.value}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          ) : (
                            <Input
                              value={form.department}
                              onChange={(e) => {
                                const v = e.target.value;
                                set("department", v);
                                if (!form.departmentAr) {
                                  set(
                                    "departmentAr",
                                    translateDepartment(v, "ar"),
                                  );
                                }
                              }}
                              placeholder={
                                ar ? "القسم بالإنجليزي" : "Department (EN)"
                              }
                              className="h-9 w-full"
                            />
                          )}
                        </div>
                      </div>

                      <div className="sm:col-span-2">
                        <FormRow
                          label={ar ? "القسم (عربي)" : "Department (Arabic)"}
                        >
                          <Input
                            value={form.departmentAr || ""}
                            onChange={(e) => {
                              const v = e.target.value;
                              set("departmentAr", v);
                              if (!form.department) {
                                set("department", translateDepartment(v, "en"));
                              }
                            }}
                            placeholder={
                              ar
                                ? "مثال: المكاتب الأمامية"
                                : "e.g. المكاتب الأمامية"
                            }
                            dir="rtl"
                            className="h-9"
                          />
                        </FormRow>
                      </div>

                      <div className="sm:col-span-1">
                        <FormRow label={ar ? "الدرجة / المستوى" : "Level"}>
                          <div className="space-y-1 w-full">
                            <div className="relative">
                              <Input
                                value={form.level || ""}
                                readOnly
                                disabled
                                placeholder={ar ? "غير محدد" : "Not specified"}
                                className={`h-9 bg-muted/60 font-semibold text-primary cursor-not-allowed select-none ${ar ? "pl-7 pr-3" : "pr-7 pl-3"}`}
                              />
                              <Lock
                                className={`w-3.5 h-3.5 text-amber-500 absolute top-1/2 -translate-y-1/2 pointer-events-none ${ar ? "left-2.5" : "right-2.5"}`}
                              />
                            </div>
                            <p className="text-[10px] text-muted-foreground flex items-center gap-1 font-medium">
                              <Lock className="w-3 h-3 text-amber-500 shrink-0" />
                              {ar
                                ? "يُسحب تلقائياً (غير قابل للتعديل)"
                                : "Direct level (read-only)"}
                            </p>
                          </div>
                        </FormRow>
                      </div>
                    </div>

                    {/* Job Title (EN & AR) */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <Label className="text-sm font-medium">
                            {ar
                              ? "المسمى الوظيفي (إنجليزي)"
                              : "Job Title (English)"}
                          </Label>
                          {allJobTitles.length > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                setIsManualJobTitle(!isManualJobTitle)
                              }
                              className="text-[11px] text-primary hover:underline font-medium"
                            >
                              {isManualJobTitle
                                ? ar
                                  ? "اختيار من القائمة"
                                  : "Select from list"
                                : ar
                                  ? "كتابة يدوية"
                                  : "Type manual"}
                            </button>
                          )}
                        </div>
                        {allJobTitles.length > 0 && !isManualJobTitle ? (
                          <Select
                            value={jobTitleValue}
                            onValueChange={(v) => {
                              // See the department Select: ignore Radix's "".
                              if (!v) return;
                              const jt = allJobTitles.find(
                                (t) => t.value === v,
                              );
                              const arTitle =
                                jt?.valueAr || translateJobTitle(v, "ar");
                              setForm((p) => ({
                                ...p,
                                jobTitle: v,
                                jobTitleAr: arTitle || p.jobTitleAr || "",
                                level: jt?.extraValue || p.level,
                              }));
                            }}
                            disabled={!deptValue && departments.length > 0}
                          >
                            <SelectTrigger className="h-9 w-full">
                              <SelectValue
                                placeholder={
                                  ar ? "اختر المسمى..." : "Select title..."
                                }
                              />
                            </SelectTrigger>
                            <SelectContent>
                              {jobTitleOptions.map((j) => (
                                <SelectItem key={j.id} value={j.value}>
                                  {ar && j.valueAr
                                    ? `${j.valueAr} (${j.value})`
                                    : j.value}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : (
                          <Input
                            value={form.jobTitle}
                            onChange={(e) => {
                              const v = e.target.value;
                              set("jobTitle", v);
                              if (!form.jobTitleAr) {
                                set("jobTitleAr", translateJobTitle(v, "ar"));
                              }
                            }}
                            placeholder={
                              ar ? "المسمى بالإنجليزي" : "Job Title (EN)"
                            }
                            className="h-9 w-full"
                          />
                        )}
                      </div>

                      <FormRow
                        label={
                          ar ? "المسمى الوظيفي (عربي)" : "Job Title (Arabic)"
                        }
                      >
                        <Input
                          value={form.jobTitleAr || ""}
                          onChange={(e) => {
                            const v = e.target.value;
                            set("jobTitleAr", v);
                            if (!form.jobTitle) {
                              set("jobTitle", translateJobTitle(v, "en"));
                            }
                          }}
                          placeholder={
                            ar ? "مثال: موظف استقبال" : "e.g. موظف استقبال"
                          }
                          dir="rtl"
                          className="h-9"
                        />
                      </FormRow>
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Section 4: Documents & Attachments */}
            <div className="rounded-xl border bg-muted/20 p-4 space-y-3 shadow-2xs">
              <div className="flex items-center justify-between border-b pb-2">
                <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-primary" />
                  {ar
                    ? "3. صور الهوية وجواز السفر والمستندات"
                    : "3. ID Documents & Passport Attachments"}
                </p>
                <span className="text-xs font-medium text-primary bg-primary/10 px-2 py-0.5 rounded-full">
                  {(form.idDocuments || []).length} {ar ? "مرفقات" : "files"}
                </span>
              </div>

              <input
                ref={docsRef}
                type="file"
                multiple
                accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={handleDocSelect}
              />
              <Button
                type="button"
                variant="outline"
                onClick={() => docsRef.current?.click()}
                className="w-full border-dashed h-11 gap-2 bg-background hover:bg-muted font-medium"
              >
                <FileText className="w-4 h-4 text-primary" />
                {ar
                  ? "+ إضافة صور البطاقة أو جواز السفر أو عقود العمل"
                  : "+ Add ID Cards, Passports or Contract Documents"}
              </Button>

              {form.idDocuments && form.idDocuments.length > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-1">
                  {form.idDocuments.map((doc, i) => (
                    <div
                      key={i}
                      className="relative group border rounded-lg overflow-hidden h-28 flex flex-col justify-between bg-card shadow-xs"
                    >
                      <div
                        className="relative h-20 w-full bg-muted/30 overflow-hidden flex items-center justify-center cursor-pointer group/thumb"
                        onClick={() =>
                          setPreviewDoc({
                            fileName: doc.fileName,
                            fileType: doc.fileType,
                            fileData: doc.fileData,
                            title: doc.fileName,
                          })
                        }
                        title={ar ? "انقر للمعاينة" : "Click to preview"}
                      >
                        {doc.fileData?.startsWith("data:image") ? (
                          <img
                            loading="lazy"
                            decoding="async"
                            src={doc.fileData}
                            alt={doc.fileName}
                            className="absolute inset-0 w-full h-full object-cover group-hover/thumb:scale-105 transition-transform"
                          />
                        ) : (
                          <div className="flex flex-col items-center justify-center text-muted-foreground group-hover/thumb:text-primary transition-colors">
                            <span className="text-xs font-mono font-bold">
                              PDF
                            </span>
                          </div>
                        )}
                        <div className="absolute inset-0 bg-black/30 opacity-0 group-hover/thumb:opacity-100 transition-opacity flex items-center justify-center pointer-events-none">
                          <Eye className="w-5 h-5 text-white drop-shadow" />
                        </div>
                        <div className="absolute top-1 right-1 flex items-center gap-1 z-20">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setPreviewDoc({
                                fileName: doc.fileName,
                                fileType: doc.fileType,
                                fileData: doc.fileData,
                                title: doc.fileName,
                              });
                            }}
                            className="w-6 h-6 bg-background/80 hover:bg-background text-foreground rounded-full flex items-center justify-center shadow text-xs"
                            title={ar ? "معاينة" : "Preview"}
                          >
                            <Eye className="w-3 h-3" />
                          </button>
                          {doc.fileData && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                downloadDoc(doc);
                              }}
                              className="w-6 h-6 bg-background/80 hover:bg-background text-foreground rounded-full flex items-center justify-center shadow text-xs"
                              title={ar ? "تحميل" : "Download"}
                            >
                              <Download className="w-3 h-3" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              removeDoc(i);
                            }}
                            className="w-6 h-6 bg-destructive text-destructive-foreground hover:bg-destructive/90 rounded-full flex items-center justify-center shadow text-xs transition-transform active:scale-90"
                            title={ar ? "حذف" : "Remove"}
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      <div
                        className="p-1.5 bg-background border-t cursor-pointer hover:bg-muted/50"
                        onClick={() =>
                          setPreviewDoc({
                            fileName: doc.fileName,
                            fileType: doc.fileType,
                            fileData: doc.fileData,
                            title: doc.fileName,
                          })
                        }
                      >
                        <span
                          className="text-[11px] font-medium truncate block"
                          title={doc.fileName}
                        >
                          {doc.fileName}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-4 border-t mt-4">
              <Button type="button" variant="outline" onClick={onClose}>
                {ar ? "إلغاء" : "Cancel"}
              </Button>
              <PermissionGate module="profiles" action="edit">
                <Button
                  type="submit"
                  disabled={updateMutation.isPending || hasDuplicates}
                  className="font-semibold"
                >
                  {updateMutation.isPending
                    ? ar
                      ? "جاري الحفظ..."
                      : "Saving..."
                    : ar
                      ? "حفظ التعديلات"
                      : "Save Changes"}
                </Button>
              </PermissionGate>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <DocumentPreviewModal
        doc={previewDoc}
        isOpen={!!previewDoc}
        onClose={() => setPreviewDoc(null)}
      />
    </>
  );
}
