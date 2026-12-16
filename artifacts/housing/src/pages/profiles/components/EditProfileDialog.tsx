import { useState, useRef, useEffect, useMemo } from "react";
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
import { DocumentExpiryFields } from "./DocumentExpiryFields";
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
  Loader2,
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
import { useProperty } from "@/context/PropertyContext";
import {
  BilingualLookupField,
  DiscardChangesDialog,
  FieldError,
  StickyFormFooter,
} from "./profile-form-parts";
import {
  formSnapshot,
  profilePhotoError,
  propertyDisplayName,
  scrollToFirstError,
} from "../profile-form-helpers";
import {
  hrChanges,
  type HrChange,
  type HrCurrentValues,
  type HrFormFields,
} from "../hr-diff";
import { HrChangesDialog } from "./HrChangesDialog";

type EditErrors = Partial<
  Record<keyof EditEmpForm | "hireDate", string | undefined>
>;

const NO_HR_CHANGES: HrChange[] = [];

/** Stored date as the "YYYY-MM-DD" the date picker takes. */
function toIsoDay(v: unknown): string {
  if (!v) return "";
  return String(v).split(/[T ]/)[0];
}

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
    idExpiryDate: toIsoDay(profile.idExpiryDate) || "",
    passportExpiryDate: toIsoDay(profile.passportExpiryDate) || "",
    openContract: profile.openContract ?? false,
    idDocuments: profile.idDocuments || [],
  });

  const initialHireDate = toIsoDay(profile.hireDate);
  const [hireDate, setHireDate] = useState(initialHireDate);
  const [errors, setErrors] = useState<EditErrors>({});
  const clearError = (key: keyof EditErrors) =>
    setErrors((p) => (p[key] ? { ...p, [key]: undefined } : p));
  // A new photo is only shown here until Save; it is uploaded with the rest.
  const [pendingPhoto, setPendingPhoto] = useState<string | null>(null);
  const bodyRef = useRef<HTMLFormElement>(null);
  const [confirmClose, setConfirmClose] = useState(false);

  // "Works At / Hotel" is filled with the property's name when empty.
  const { properties } = useProperty();
  const worksAtName = propertyDisplayName(
    properties?.find(
      (p) => p.id === (profile.propertyId || effectivePropertyId),
    ),
  );
  useEffect(() => {
    if (!worksAtName) return;
    setForm((p) =>
      p.employmentType !== "THIRD_PARTY" && !p.companyName.trim()
        ? { ...p, companyName: worksAtName }
        : p,
    );
  }, [worksAtName, form.employmentType]);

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

  /** Uploads the photo picked in this dialog; true when the server took it. */
  const uploadPendingPhoto = async (): Promise<boolean> => {
    if (!pendingPhoto) return true;
    setUploading(true);
    try {
      const res = await fetch(`/api/profiles/${profile.id}/photo`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ photoUrl: pendingPhoto }),
      });
      if (!res.ok) return false;
      setPendingPhoto(null);
      return true;
    } catch {
      return false;
    } finally {
      setUploading(false);
    }
  };

  const updateMutation = useUpdateProfile({
    mutation: {
      onSuccess: async () => {
        const photoSaved = await uploadPendingPhoto();
        invalidate();
        if (!photoSaved) {
          // The details are saved; keep the dialog open so the photo can be
          // tried again with Save.
          toast.error(
            ar
              ? "البيانات اتحفظت، بس الصورة ما اترفعتش. جرّب تحفظ تاني."
              : "Details saved, but the photo did not upload. Try Save again.",
          );
          return;
        }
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
    clearError(field);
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
    if (fileRef.current) fileRef.current.value = "";
    if (!file) return;
    const photoErr = profilePhotoError(file, ar);
    if (photoErr) {
      toast.error(photoErr);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setPendingPhoto(reader.result as string);
    reader.readAsDataURL(file);
  };

  // "Fetch from HR": what HR has that differs from the form is listed first,
  // and only the rows left ticked are copied into the form (saved on Save).
  const [isLookingUpHr, setIsLookingUpHr] = useState(false);
  const [hrPending, setHrPending] = useState<HrChange[] | null>(null);

  const handleLookupFromHr = async () => {
    const code = form.profileId?.trim();
    if (!code) {
      toast.error(
        ar ? "اكتب كود الموظف الأول" : "Enter the employee clock number first",
      );
      return;
    }
    setIsLookingUpHr(true);
    try {
      const resp = await fetch(
        `/api/hr-sync/esign/lookup?clockNo=${encodeURIComponent(code)}&propertyId=${effectivePropertyId}`,
        { credentials: "include" },
      );
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.error || "Failed to fetch from HR");
      if (data.notFound || !data.employee) {
        toast.warning(
          ar
            ? `مفيش موظف بالكود (${code}) في الـ HR`
            : `No employee found with code (${code}) in HR`,
        );
        return;
      }
      const current: HrCurrentValues = { ...form, hireDate };
      const changes = hrChanges(current, data.employee, {
        departments,
        jobTitles: allJobTitles,
      });
      if (changes.length === 0) {
        toast.success(
          ar
            ? "البيانات هنا مطابقة للـ HR، مفيش حاجة تتغير"
            : "This profile already matches HR",
        );
        return;
      }
      setHrPending(changes);
    } catch (err: any) {
      toast.error(
        err?.message ||
          (ar
            ? "فشل جلب بيانات الموظف من الـ HR"
            : "Failed to fetch employee from HR"),
      );
    } finally {
      setIsLookingUpHr(false);
    }
  };

  const applyHrChanges = (picked: HrChange[]) => {
    const patch: Partial<HrFormFields> = Object.assign(
      {},
      ...picked.map((c) => c.patch),
    );
    const { hireDate: newHire, ...formPatch } = patch;
    if (newHire) setHireDate(newHire);
    setForm((p) => ({ ...p, ...formPatch }));
    const join = (a: (string | undefined)[]) => a.filter(Boolean).join(" ");
    if (patch.firstName !== undefined)
      setFullEnglishInput(
        join([
          patch.firstName,
          patch.lastName,
          patch.thirdName,
          patch.fourthName,
        ]),
      );
    if (patch.firstNameAr !== undefined)
      setFullArabicInput(
        join([
          patch.firstNameAr,
          patch.lastNameAr,
          patch.thirdNameAr,
          patch.fourthNameAr,
        ]),
      );
    setErrors({});
    setHrPending(null);
    toast.success(
      ar
        ? `اتحطت ${picked.length} خانة من الـ HR. دوس حفظ عشان تتسجل.`
        : `${picked.length} field(s) filled from HR. Press Save to keep them.`,
    );
  };

  const { duplicates, hasDuplicates } = useCheckDuplicates({
    profileId: form.profileId,
    nationalId: form.nationalId,
    phone: form.phone,
    excludeId: profile.id,
    propertyId: effectivePropertyId,
    enabled: Boolean(profile?.id),
  });

  const [initialSnap] = useState(() =>
    formSnapshot(form, [initialHireDate, null]),
  );
  const isDirty = useMemo(() => {
    const comparable = {
      ...form,
      companyName:
        form.employmentType !== "THIRD_PARTY" &&
        !String(profile.companyName ?? "").trim() &&
        form.companyName === worksAtName
          ? ""
          : form.companyName,
    };
    return formSnapshot(comparable, [hireDate, pendingPhoto]) !== initialSnap;
  }, [
    form,
    hireDate,
    pendingPhoto,
    worksAtName,
    initialSnap,
    profile.companyName,
  ]);

  const isBusy = updateMutation.isPending || uploading;

  // Closing (Esc, a click outside, the X or Cancel) asks first when something
  // was changed, so edits are not lost by one stray click.
  const requestClose = () => {
    if (isBusy) return;
    if (isDirty) setConfirmClose(true);
    else onClose();
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (hasDuplicates) {
      toast.error(
        ar
          ? "يرجى تعديل البيانات المكررة المحددة باللون الأحمر قبل الحفظ"
          : "Please resolve duplicate fields before saving",
      );
      scrollToFirstError(bodyRef.current);
      return;
    }
    const internal = form.employmentType !== "THIRD_PARTY";
    const errs: EditErrors = {};
    if (!form.profileId?.trim())
      errs.profileId = ar ? "كود الموظف مطلوب" : "Clock number is required";
    if (!form.firstName?.trim() || !form.lastName?.trim())
      errs.firstName = ar
        ? "اكتب الاسم الأول والثاني على الأقل"
        : "Enter at least the first and second name";
    if (!form.nationalId?.trim())
      errs.nationalId = ar ? "رقم الهوية مطلوب" : "National ID is required";

    // Format checks, only on fields this edit changed, so profiles saved
    // before these rules can still be edited.
    const initialArNames: Record<string, unknown> = {
      firstNameAr: profile.firstNameAr ?? profile.first_name_ar,
      lastNameAr: profile.lastNameAr ?? profile.last_name_ar,
      thirdNameAr: profile.thirdNameAr ?? profile.third_name_ar,
      fourthNameAr: profile.fourthNameAr ?? profile.fourth_name_ar,
    };
    const put = (key: keyof EditErrors, msg: string | null | false) => {
      if (msg && !errs[key]) errs[key] = msg;
    };
    put(
      "profileId",
      changed(profile.profileId, form.profileId) &&
        codeError(form.profileId, ar),
    );
    put(
      "nationalId",
      changed(profile.nationalId, form.nationalId) &&
        nationalIdError(form.nationalId, ar, form.nationality),
    );
    put(
      "phone",
      changed(profile.phone, form.phone) && phoneError(form.phone, ar),
    );
    put(
      "email",
      changed(profile.email, form.email) && emailError(form.email, ar),
    );
    put(
      "firstName",
      (["firstName", "lastName", "thirdName", "fourthName"] as const)
        .map(
          (k) => changed(profile[k], form[k]) && nameError(form[k], ar, "en"),
        )
        .find(Boolean) || null,
    );
    put(
      "firstNameAr",
      (["firstNameAr", "lastNameAr", "thirdNameAr", "fourthNameAr"] as const)
        .map(
          (k) =>
            changed(initialArNames[k], form[k]) && nameError(form[k], ar, "ar"),
        )
        .find(Boolean) || null,
    );
    put(
      "dateOfBirth",
      changed(profile.dateOfBirth, form.dateOfBirth) &&
        birthDateError(form.dateOfBirth, ar),
    );

    if (internal) {
      // A stored hire date, department or job title can be changed but not
      // emptied; older profiles that never had one still save.
      if (!hireDate && initialHireDate)
        errs.hireDate = ar ? "تاريخ التعيين مطلوب" : "Hire date is required";
      if (!deptValue && (profile.department || profile.departmentAr))
        errs.department = ar ? "القسم مطلوب" : "Department is required";
      if (!jobTitleValue && (profile.jobTitle || profile.jobTitleAr))
        errs.jobTitle = ar ? "المسمى الوظيفي مطلوب" : "Job title is required";
      if (
        !form.openContract &&
        (changed(profile.contractEndDate, form.contractEndDate) ||
          hireDate !== initialHireDate)
      )
        put(
          "contractEndDate",
          dateOrderError(hireDate, form.contractEndDate, ar),
        );
    } else {
      if (!form.companyName?.trim())
        errs.companyName = ar ? "اسم الشركة مطلوب" : "Company name is required";
      if (!form.jobTitle?.trim())
        errs.jobTitle = ar
          ? "الوظيفة / المهنة مطلوبة"
          : "Job / occupation is required";
    }

    setErrors(errs);
    if (Object.values(errs).some(Boolean)) {
      toast.error(
        ar
          ? "فيه خانات محتاجة تتصلح، متعلّمة بالأحمر"
          : "Some fields need fixing; they are marked in red",
      );
      scrollToFirstError(bodyRef.current);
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
        // Only sent when this edit changed it, so a missing date stays as is.
        ...(form.employmentType !== "THIRD_PARTY" &&
        hireDate &&
        hireDate !== initialHireDate
          ? { hireDate }
          : {}),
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
      <Dialog
        open
        onOpenChange={(o) => {
          if (!o) requestClose();
        }}
      >
        <DialogContent className="max-w-3xl p-0">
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

          <form
            ref={bodyRef}
            onSubmit={handleSubmit}
            noValidate
            className="space-y-6 pt-2"
          >
            {/* Top Avatar Row */}
            <div className="flex items-center justify-between p-3.5 bg-muted/40 rounded-xl border">
              <div className="flex items-center gap-3.5">
                <div className="relative">
                  <ProfileAvatar
                    firstName={profile.firstName}
                    lastName={profile.lastName}
                    photoUrl={pendingPhoto || profile.photoUrl}
                    size="md"
                  />
                  {pendingPhoto && (
                    <button
                      type="button"
                      onClick={() => setPendingPhoto(null)}
                      className="absolute -top-1 -right-1 bg-destructive text-destructive-foreground rounded-full w-5 h-5 flex items-center justify-center shadow-md"
                      title={ar ? "إلغاء الصورة الجديدة" : "Undo new photo"}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
                <div>
                  <p className="font-bold text-base leading-tight">
                    {profile.firstName} {profile.lastName}
                  </p>
                  <p className="text-xs text-muted-foreground font-mono mt-0.5">
                    {profile.profileId} • {profile.department || "—"}
                  </p>
                  {pendingPhoto && (
                    <p className="text-[11px] text-amber-600 font-medium mt-0.5">
                      {ar
                        ? "الصورة الجديدة هتتحفظ لما تدوس حفظ"
                        : "The new photo is saved when you press Save"}
                    </p>
                  )}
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
                  {ar ? "تغيير الصورة" : "Change Photo"}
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
                    setForm((f) =>
                      f.employmentType === "INTERNAL"
                        ? f
                        : {
                            ...f,
                            employmentType: "INTERNAL",
                            companyName: worksAtName,
                          },
                    )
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
                      // The hotel's own name is not the contractor's company.
                      companyName:
                        f.companyName === worksAtName ? "" : f.companyName,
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

              {/* Clock number & National ID */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FormRow
                  label={
                    ar
                      ? "كود الموظف / رقم الساعة (Clock Number) *"
                      : "Employee / Clock No *"
                  }
                  invalid={!!(duplicates.profileId || errors.profileId)}
                >
                  <div className="flex gap-2">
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
                          : errors.profileId
                            ? "border-destructive"
                            : ""
                      }`}
                    />
                    {form.employmentType !== "THIRD_PARTY" && (
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={handleLookupFromHr}
                        disabled={isLookingUpHr || !form.profileId?.trim()}
                        className="shrink-0 gap-1.5 h-9 px-3 text-xs bg-primary/10 hover:bg-primary/20 text-primary border border-primary/20"
                        title={
                          ar
                            ? "جلب بيانات الموظف من الـ HR ومراجعة اللي هيتغير"
                            : "Fetch employee details from HR and review the changes"
                        }
                      >
                        {isLookingUpHr ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                        )}
                        <span>{ar ? "جلب من الـ HR" : "Fetch HR"}</span>
                      </Button>
                    )}
                  </div>
                  {duplicates.profileId ? (
                    <div className="flex items-center gap-1.5 text-xs text-destructive font-medium mt-1 animate-in fade-in slide-in-from-top-1">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {ar
                          ? `كود الموظف مسجل مسبقاً باسم: ${duplicates.profileId.name}`
                          : `Code already registered to: ${duplicates.profileId.name}`}
                      </span>
                    </div>
                  ) : (
                    <FieldError message={errors.profileId} />
                  )}
                </FormRow>

                <FormRow
                  label={
                    ar
                      ? "رقم الهوية / جواز السفر *"
                      : "National ID / Passport *"
                  }
                  invalid={!!(duplicates.nationalId || errors.nationalId)}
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
                        : errors.nationalId
                          ? "border-destructive"
                          : ""
                    }
                  />
                  {duplicates.nationalId ? (
                    <div className="flex items-center gap-1.5 text-xs text-destructive font-medium mt-1 animate-in fade-in slide-in-from-top-1">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {ar
                          ? `رقم الهوية مسجل مسبقاً للموظف: ${duplicates.nationalId.name} (كود: ${duplicates.nationalId.profileId})`
                          : `ID already registered to: ${duplicates.nationalId.name} (Code: ${duplicates.nationalId.profileId})`}
                      </span>
                    </div>
                  ) : (
                    <FieldError message={errors.nationalId} />
                  )}
                </FormRow>
              </div>

              <DocumentExpiryFields
                ar={ar}
                idExpiryDate={form.idExpiryDate}
                passportExpiryDate={form.passportExpiryDate}
                onChange={(key, iso) => set(key, iso)}
              />

              {/* Bilingual Name Inputs with Realtime Auto-Translation */}
              <div
                className="p-3.5 bg-background border rounded-xl space-y-3.5 shadow-2xs"
                data-invalid={
                  errors.firstName || errors.firstNameAr ? "true" : undefined
                }
              >
                <div className="flex items-center justify-between border-b pb-2">
                  <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
                    <Languages className="w-3.5 h-3.5 text-primary" />
                    {ar
                      ? "اسم الموظف باللغتين (English & العربية) *"
                      : "Employee Name (English & Arabic) *"}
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
                      onChange={(e) => {
                        clearError("firstName");
                        clearError("firstNameAr");
                        handleFullEnglishNameChange(e.target.value);
                      }}
                      maxLength={400}
                      placeholder="e.g. Mohamed Tarek Ahmed Mahmoud"
                      dir="ltr"
                      className={`h-9 font-medium ${errors.firstName ? "border-destructive" : ""}`}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block" />
                      {ar ? "الاسم بالكامل (عربي)" : "Full Name (Arabic)"}
                    </div>
                    <Input
                      value={fullArabicInput}
                      onChange={(e) => {
                        clearError("firstName");
                        clearError("firstNameAr");
                        handleFullArabicNameChange(e.target.value);
                      }}
                      maxLength={400}
                      placeholder={
                        ar
                          ? "مثال: محمد طارق أحمد محمود"
                          : "e.g. محمد طارق أحمد محمود"
                      }
                      dir="rtl"
                      className={`h-9 font-medium ${errors.firstNameAr ? "border-destructive" : ""}`}
                    />
                  </div>
                </div>
                <FieldError message={errors.firstName || errors.firstNameAr} />
                <p className="text-[10px] text-muted-foreground">
                  {ar
                    ? "اكتب الاسم رباعياً في خانة واحدة — يُقسَّم ويُترجم للغة الأخرى تلقائياً."
                    : "Type the full four-part name in one field — it is split and transliterated to the other language automatically."}
                </p>
              </div>

              {/* Nationality, Phone, Gender, DOB, Email, Emergency: 3 per row */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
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
                <FormRow
                  label={ar ? "الهاتف" : "Phone"}
                  invalid={!!(duplicates.phone || errors.phone)}
                >
                  <Input
                    value={form.phone}
                    onChange={(e) => set("phone", e.target.value)}
                    maxLength={20}
                    placeholder="+201..."
                    type="tel"
                    className={`h-9 ${
                      duplicates.phone
                        ? "border-destructive focus-visible:ring-destructive bg-destructive/5"
                        : errors.phone
                          ? "border-destructive"
                          : ""
                    }`}
                  />
                  {duplicates.phone ? (
                    <div className="flex items-center gap-1.5 text-xs text-destructive font-medium mt-1 animate-in fade-in slide-in-from-top-1">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {ar
                          ? `رقم الهاتف مسجل مسبقاً للموظف: ${duplicates.phone.name} (كود: ${duplicates.phone.profileId})`
                          : `Phone already registered to: ${duplicates.phone.name} (Code: ${duplicates.phone.profileId})`}
                      </span>
                    </div>
                  ) : (
                    <FieldError message={errors.phone} />
                  )}
                </FormRow>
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
                <FormRow
                  label={ar ? "تاريخ الميلاد" : "Date of Birth"}
                  invalid={!!errors.dateOfBirth}
                >
                  <DateInput
                    value={form.dateOfBirth}
                    onChange={(iso) => set("dateOfBirth", iso)}
                    className={
                      errors.dateOfBirth ? "h-9 border-destructive" : "h-9"
                    }
                  />
                  <FieldError message={errors.dateOfBirth} />
                </FormRow>
                <FormRow
                  label={ar ? "البريد الإلكتروني" : "Email"}
                  invalid={!!errors.email}
                >
                  <Input
                    value={form.email || ""}
                    onChange={(e) => set("email", e.target.value)}
                    maxLength={254}
                    placeholder="name@example.com"
                    type="email"
                    className={errors.email ? "h-9 border-destructive" : "h-9"}
                  />
                  <FieldError message={errors.email} />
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
                  <FormRow
                    label={ar ? "اسم الشركة *" : "Company Name *"}
                    invalid={!!errors.companyName}
                  >
                    <Input
                      value={form.companyName}
                      onChange={(e) => set("companyName", e.target.value)}
                      placeholder={
                        ar
                          ? "أدخل اسم شركة المقاول أو المورد..."
                          : "Enter company name..."
                      }
                      className={errors.companyName ? "border-destructive" : ""}
                    />
                    <FieldError message={errors.companyName} />
                  </FormRow>

                  <FormRow
                    label={ar ? "الوظيفة / المهنة *" : "Job / Occupation *"}
                    invalid={!!errors.jobTitle}
                  >
                    <Input
                      value={form.jobTitle}
                      onChange={(e) => set("jobTitle", e.target.value)}
                      placeholder={
                        ar
                          ? "مثال: أمن وحراسة، فني، نظافة، سائق..."
                          : "e.g. Security, Tech, Cleaner..."
                      }
                      className={errors.jobTitle ? "border-destructive" : ""}
                    />
                    <FieldError message={errors.jobTitle} />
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
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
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

                    <FormRow
                      label={
                        ar
                          ? `تاريخ التعيين${initialHireDate ? " *" : ""}`
                          : `Hire Date${initialHireDate ? " *" : ""}`
                      }
                      invalid={!!errors.hireDate}
                    >
                      <DateInput
                        value={hireDate}
                        onChange={(iso) => {
                          setHireDate(iso);
                          clearError("hireDate");
                          clearError("contractEndDate");
                        }}
                        className={
                          errors.hireDate ? "h-9 border-destructive" : "h-9"
                        }
                      />
                      <FieldError message={errors.hireDate} />
                    </FormRow>

                    <FormRow label={ar ? "حالة التسكين" : "Housing Status"}>
                      <div className="h-9 flex items-center">
                        <StatusBadge status={form.status} />
                      </div>
                    </FormRow>
                  </div>

                  {/* Contract End Date - Special Highlight Card for Internal Employees */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-800/50 rounded-lg">
                    <div
                      className="space-y-1.5"
                      data-invalid={errors.contractEndDate ? "true" : undefined}
                    >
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
                        min={hireDate || undefined}
                        className={`bg-background h-9 disabled:opacity-60 ${
                          errors.contractEndDate
                            ? "border-destructive"
                            : "border-amber-300 dark:border-amber-700"
                        }`}
                      />
                      <FieldError message={errors.contractEndDate} />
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

                  {/* Department + Job Title: pick once, Arabic filled from the list */}
                  <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
                    <div className="sm:col-span-2">
                      <BilingualLookupField
                        ar={ar}
                        label={ar ? "القسم" : "Department"}
                        required={
                          !!(profile.department || profile.departmentAr)
                        }
                        canPick={departments.length > 0}
                        manual={isManualDept}
                        onToggleManual={() => setIsManualDept(!isManualDept)}
                        error={errors.department}
                        picker={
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
                                departmentAr: arDept || "",
                                jobTitle: "",
                                jobTitleAr: "",
                                level: p.level || profile.level || "",
                              }));
                              clearError("department");
                            }}
                          >
                            <SelectTrigger
                              className={`h-9 w-full ${errors.department ? "border-destructive" : ""}`}
                            >
                              <SelectValue
                                placeholder={
                                  ar ? "اختر القسم..." : "Select department..."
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
                        }
                        enValue={form.department}
                        arValue={form.departmentAr || ""}
                        onEnChange={(v) => {
                          set("department", v);
                          if (!form.departmentAr) {
                            set("departmentAr", translateDepartment(v, "ar"));
                          }
                        }}
                        onArChange={(v) => {
                          set("departmentAr", v);
                          if (!form.department) {
                            set("department", translateDepartment(v, "en"));
                          }
                        }}
                        enPlaceholder={
                          ar ? "القسم بالإنجليزي" : "Department in English"
                        }
                        arPlaceholder={
                          ar
                            ? "القسم بالعربي، مثال: المكاتب الأمامية"
                            : "Department in Arabic"
                        }
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <BilingualLookupField
                        ar={ar}
                        label={ar ? "المسمى الوظيفي" : "Job Title"}
                        required={!!(profile.jobTitle || profile.jobTitleAr)}
                        canPick={allJobTitles.length > 0}
                        manual={isManualJobTitle}
                        onToggleManual={() =>
                          setIsManualJobTitle(!isManualJobTitle)
                        }
                        error={errors.jobTitle}
                        picker={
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
                                jobTitleAr: arTitle || "",
                                level: jt?.extraValue || p.level,
                              }));
                              clearError("jobTitle");
                            }}
                            disabled={!deptValue && departments.length > 0}
                          >
                            <SelectTrigger
                              className={`h-9 w-full ${errors.jobTitle ? "border-destructive" : ""}`}
                            >
                              <SelectValue
                                placeholder={
                                  !deptValue && departments.length > 0
                                    ? ar
                                      ? "اختر القسم أولاً"
                                      : "Pick the department first"
                                    : ar
                                      ? "اختر المسمى..."
                                      : "Select job title..."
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
                        }
                        enValue={form.jobTitle}
                        arValue={form.jobTitleAr || ""}
                        onEnChange={(v) => {
                          set("jobTitle", v);
                          if (!form.jobTitleAr) {
                            set("jobTitleAr", translateJobTitle(v, "ar"));
                          }
                        }}
                        onArChange={(v) => {
                          set("jobTitleAr", v);
                          if (!form.jobTitle) {
                            set("jobTitle", translateJobTitle(v, "en"));
                          }
                        }}
                        enPlaceholder={
                          ar ? "المسمى بالإنجليزي" : "Job title in English"
                        }
                        arPlaceholder={
                          ar
                            ? "المسمى بالعربي، مثال: موظف استقبال"
                            : "Job title in Arabic"
                        }
                      />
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
                          <p className="text-[10px] text-muted-foreground font-medium">
                            {ar
                              ? "بيتحدد من المسمى الوظيفي"
                              : "Set by the job title"}
                          </p>
                        </div>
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

            <StickyFormFooter>
              <Button type="button" variant="outline" onClick={requestClose}>
                {ar ? "إلغاء" : "Cancel"}
              </Button>
              <PermissionGate module="profiles" action="edit">
                <Button
                  type="submit"
                  disabled={isBusy || hasDuplicates}
                  className="font-semibold"
                >
                  {isBusy
                    ? ar
                      ? "جاري الحفظ..."
                      : "Saving..."
                    : ar
                      ? "حفظ التعديلات"
                      : "Save Changes"}
                </Button>
              </PermissionGate>
            </StickyFormFooter>
          </form>
        </DialogContent>
      </Dialog>

      <HrChangesDialog
        open={!!hrPending}
        ar={ar}
        changes={hrPending ?? NO_HR_CHANGES}
        onApply={applyHrChanges}
        onCancel={() => setHrPending(null)}
      />

      <DiscardChangesDialog
        open={confirmClose}
        ar={ar}
        onKeepEditing={() => setConfirmClose(false)}
        onDiscard={() => {
          setConfirmClose(false);
          onClose();
        }}
      />

      <DocumentPreviewModal
        doc={previewDoc}
        isOpen={!!previewDoc}
        onClose={() => setPreviewDoc(null)}
      />
    </>
  );
}
