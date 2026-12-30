import { useState, useRef, useEffect, useMemo } from "react";
import { toast } from "sonner";
import { useLanguage } from "@/context/LanguageContext";
import { useLookupValues, LOOKUP_CATEGORIES } from "@/hooks/use-lookup-values";
import { ProfileForm, EMPTY_FORM } from "../types";
import { FormRow } from "./FormRow";
import { Button } from "@/components/ui/button";
import { NationalitySelect } from "@/components/ui/nationality-select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { DateInput } from "@/components/ui/date-input";
import { ContractDetailsFields } from "./ContractDetailsFields";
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
  Camera,
  X,
  FileText,
  Building,
  Users,
  UserPlus,
  ShieldCheck,
  Calendar,
  Lock,
  Eye,
  AlertCircle,
  Sparkles,
  Languages,
  Loader2,
} from "lucide-react";
import { useProperty } from "@/context/PropertyContext";
import { transliterateToken } from "@/lib/bilingual-name-engine";
import {
  translateDepartment,
  translateJobTitle,
} from "@/lib/bilingual-hospitality-dict";
import { useCheckDuplicates } from "@/hooks/use-check-duplicates";
import {
  DocumentPreviewModal,
  type PreviewableDocument,
} from "@/components/ui/document-preview-modal";
import {
  codeError,
  nationalIdError,
  phoneError,
  emailError,
  nameError,
  birthDateError,
  dateOrderError,
} from "@/lib/field-rules";
import {
  BilingualLookupField,
  DiscardChangesDialog,
  StickyFormFooter,
} from "./profile-form-parts";
import {
  formSnapshot,
  fullNameFields,
  profilePhotoError,
  propertyDisplayName,
  scrollToFirstError,
} from "../profile-form-helpers";
import {
  arabicOf,
  fillFromHr,
  hrValues,
  isNewHere,
  type HrField,
  type HrValues,
} from "../hr-link-fill";
import { useHrLinkLookup } from "../use-hr-link-lookup";
import { HrLinkAddon } from "@/pages/settings/components/HrLinkAddon";
import {
  FIELD_LABEL,
  OWN_SIGN_IN,
  failureText,
  type ReviewRow,
} from "@/pages/settings/components/hr-link-shared";
import { requestError } from "@/pages/accommodation/waiting-list/types";
import { formatDate } from "@/lib/date-utils";

/** An employee HR Link put in the form, and what is left for a person. */
interface HrFilled {
  row: ReviewRow;
  /** Typed here, and different in HR. */
  kept: HrField[];
  /** Not shown to this person. */
  hidden: HrField[];
  /** HR does not have it, and the form needs it. */
  missing: HrField[];
}
const HR_EXPECTED: HrField[] = [
  "nationalId",
  "gender",
  "department",
  "jobTitle",
  "hireDate",
];

function HrFilledNote({ filled, ar }: { filled: HrFilled; ar: boolean }) {
  const { row } = filled;
  const names = (fields: HrField[]) =>
    fields
      .map((f) =>
        f === "photo"
          ? ar
            ? "الصورة"
            : "Photo"
          : FIELD_LABEL[f]?.[ar ? "ar" : "en"],
      )
      .join(ar ? "، " : ", ");
  const notes = [
    row.kind === "inactive" &&
      (ar ? "الموظف ده مش نشط في الـ HR." : "Not active in HR."),
    row.idOwner &&
      (ar
        ? `الرقم القومي ده مسجل هنا لموظف تاني: ${row.idOwner}.`
        : `This national ID is here already, for: ${row.idOwner}.`),
    filled.kept.length > 0 &&
      (ar
        ? `سيبنا اللي إنت كاتبه، وهو مختلف عن الـ HR: ${names(filled.kept)}.`
        : `Left as you typed, though HR differs: ${names(filled.kept)}.`),
    filled.missing.length > 0 &&
      (ar
        ? `مش موجود في الـ HR، فاكتبه أو راجعه: ${names(filled.missing)}.`
        : `Not in HR, so fill in or check: ${names(filled.missing)}.`),
    filled.hidden.length > 0 &&
      (ar
        ? `صلاحيتك ما بتعرضش البيانات دي، فاكتبها بنفسك: ${names(filled.hidden)}.`
        : `Your permissions do not show these, so type them: ${names(filled.hidden)}.`),
    row.endedContract &&
      (ar
        ? `عقده في الـ HR خلص يوم ${formatDate(row.endedContract)}، فسيبنا نهاية العقد فاضية.`
        : `The contract in HR ended on ${formatDate(row.endedContract)}, so the end date is left empty.`),
    row.incomplete &&
      (ar
        ? "جزء من بياناته ما اتقراش من الـ HR المرة دي."
        : "Part of the data could not be read from HR this time."),
  ].filter(Boolean);
  return (
    <div
      role="status"
      className="rounded-lg border bg-background p-2.5 text-xs space-y-1"
    >
      <p className="font-medium">
        {ar ? "من الـ HR: " : "From HR: "}
        <bdi>{(ar ? row.nameAr || row.nameEn : row.nameEn) || row.code}</bdi>
        {row.location && (
          <>
            {" • "}
            <bdi>{row.location}</bdi>
          </>
        )}
        {ar ? ". راجع البيانات قبل الحفظ." : ". Check the data before saving."}
      </p>
      {notes.length > 0 && (
        <ul className="list-disc ps-4 text-amber-700 dark:text-amber-400">
          {notes.map((note) => (
            <li key={String(note)}>{note}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ProfileDialog({
  propertyId,
  isOpen,
  onOpenChange,
  onSave,
  isSaving,
}: {
  propertyId?: number | "all";
  isOpen: boolean;
  onOpenChange: (o: boolean) => void;
  onSave: (
    data: ProfileForm,
    photo?: string,
    targetPropertyId?: number,
  ) => void;
  isSaving: boolean;
}) {
  const { language } = useLanguage();
  const ar = language === "ar";
  const { properties, activePropertyId: contextPropertyId } = useProperty();

  const [selectedPropertyId, setSelectedPropertyId] = useState<number>(() => {
    if (typeof propertyId === "number" && propertyId > 0) return propertyId;
    if (typeof contextPropertyId === "number" && contextPropertyId > 0)
      return contextPropertyId;
    const first = properties?.find((p) => p.id > 0);
    return first ? first.id : 1;
  });

  useEffect(() => {
    if (typeof propertyId === "number" && propertyId > 0) {
      setSelectedPropertyId(propertyId);
    } else if (typeof contextPropertyId === "number" && contextPropertyId > 0) {
      setSelectedPropertyId(contextPropertyId);
    }
  }, [propertyId, contextPropertyId]);

  const effectivePropertyId =
    typeof propertyId === "number" && propertyId > 0
      ? propertyId
      : selectedPropertyId;

  const [form, setForm] = useState<ProfileForm>(EMPTY_FORM);
  const [errors, setErrors] = useState<
    Partial<Record<keyof ProfileForm, string>>
  >({});
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [photoData, setPhotoData] = useState<string | null>(null);
  const [previewDoc, setPreviewDoc] = useState<PreviewableDocument | null>(
    null,
  );
  const photoRef = useRef<HTMLInputElement>(null);
  const docsRef = useRef<HTMLInputElement>(null);

  const handlePhotoSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const photoErr = profilePhotoError(file, ar);
    if (photoErr) {
      toast.error(photoErr);
      if (photoRef.current) photoRef.current.value = "";
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      setPhotoPreview(result);
      setPhotoData(result);
    };
    reader.readAsDataURL(file);
  };

  const clearPhoto = () => {
    setPhotoPreview(null);
    setPhotoData(null);
    if (photoRef.current) photoRef.current.value = "";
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

  const set = (key: keyof ProfileForm, val: any) => {
    setForm((p) => ({ ...p, [key]: val }));
    if (errors[key]) setErrors((p) => ({ ...p, [key]: undefined }));
  };

  // Which full names somebody typed (or HR supplied): the other box then keeps
  // its own text instead of being filled in by transliteration.
  const typedName = useRef({ ar: false, en: false });
  const clearNameErrors = () =>
    setErrors((p) => ({
      ...p,
      firstName: undefined,
      lastName: undefined,
      firstNameAr: undefined,
    }));

  const [fullArabicInput, setFullArabicInput] = useState("");
  const [fullEnglishInput, setFullEnglishInput] = useState("");
  const [isManualDept, setIsManualDept] = useState(false);
  const [isManualJobTitle, setIsManualJobTitle] = useState(false);

  const handleFullArabicNameChange = (val: string) => {
    setFullArabicInput(val);
    clearNameErrors();
    typedName.current.ar = Boolean(val.trim());
    const { fields, otherFull } = fullNameFields(
      val,
      "ar",
      typedName.current.en,
    );
    setForm((prev) => ({ ...prev, ...fields }));
    if (otherFull !== null) setFullEnglishInput(otherFull);
  };

  const handleFullEnglishNameChange = (val: string) => {
    setFullEnglishInput(val);
    clearNameErrors();
    typedName.current.en = Boolean(val.trim());
    const { fields, otherFull } = fullNameFields(
      val,
      "en",
      typedName.current.ar,
    );
    setForm((prev) => ({ ...prev, ...fields }));
    if (otherFull !== null) setFullArabicInput(otherFull);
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
    setFullEnglishInput([fnEn, lnEn, tnEn, foEn].filter(Boolean).join(" "));
    setFullArabicInput([fnAr, lnAr, tnAr, foAr].filter(Boolean).join(" "));
    toast.success(
      ar
        ? "تمت الترجمة والتعريب الصوتي للأسماء تلقائياً"
        : "Names auto-transliterated successfully",
    );
  };

  // "Works At / Hotel" is filled with the chosen property's name. A value
  // equal to that name counts as untouched when telling if the form changed.
  const worksAtName = propertyDisplayName(
    properties?.find((p) => p.id === effectivePropertyId),
  );
  const lastAutoWorksAt = useRef("");
  const bodyRef = useRef<HTMLDivElement>(null);
  const [initialSnap, setInitialSnap] = useState("");

  /** What HR Link put in the form, and the code it was for. */
  const fromHr = useRef<{ code: string; start: HrValues; last: HrValues }>({
    code: "",
    start: {},
    last: {},
  });
  const [hrRow, setHrRow] = useState<HrFilled | null>(null);
  const [isReadingHr, setIsReadingHr] = useState(false);
  const [addonOpen, setAddonOpen] = useState(false);
  /** The read being waited for; another number means nobody waits for it. */
  const hrLinkRead = useRef(0);
  const stopHrLink = () => {
    hrLinkRead.current++;
    setIsReadingHr(false);
    setHrRow(null);
  };
  const [confirmClose, setConfirmClose] = useState(false);

  useEffect(() => {
    if (isOpen) {
      const fresh: ProfileForm = {
        ...EMPTY_FORM,
        profileId: "",
        hireDate: new Date().toISOString().split("T")[0],
      };
      setForm(fresh);
      setInitialSnap(formSnapshot(fresh, null));
      setConfirmClose(false);
      lastAutoWorksAt.current = "";
      setErrors({});
      setPhotoPreview(null);
      setPhotoData(null);
      setFullArabicInput("");
      setFullEnglishInput("");
      typedName.current = { ar: false, en: false };
      fromHr.current = {
        code: "",
        start: { hireDate: fresh.hireDate, gender: fresh.gender },
        last: {},
      };
    }
    stopHrLink();
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !worksAtName) return;
    const previousAuto = lastAutoWorksAt.current;
    setForm((p) => {
      if (p.employmentType === "THIRD_PARTY") return p;
      if (p.companyName.trim() && p.companyName !== previousAuto) return p;
      if (p.companyName === worksAtName) return p;
      return { ...p, companyName: worksAtName };
    });
    lastAutoWorksAt.current = worksAtName;
  }, [isOpen, worksAtName, form.employmentType]);

  const isDirty = useMemo(() => {
    if (!isOpen || !initialSnap) return false;
    const comparable = {
      ...form,
      companyName:
        form.companyName === worksAtName &&
        form.employmentType !== "THIRD_PARTY"
          ? ""
          : form.companyName,
    };
    return formSnapshot(comparable, photoData) !== initialSnap;
  }, [isOpen, initialSnap, form, photoData, worksAtName]);

  // Closing (Esc, a click outside, the X or Cancel) asks first when something
  // was typed, so a long form is not lost by one stray click.
  const requestClose = () => {
    if (isSaving) return;
    if (isDirty) setConfirmClose(true);
    else onOpenChange(false);
  };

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

  const filteredJobTitles = useMemo(() => {
    if (!form.department) return allJobTitles;
    return allJobTitles.filter(
      (t) => !t.parentValue || t.parentValue === form.department,
    );
  }, [allJobTitles, form.department]);

  const currentJobTitleObj = useMemo(() => {
    return allJobTitles.find((t) => t.value === form.jobTitle);
  }, [allJobTitles, form.jobTitle]);

  const { duplicates, hasDuplicates } = useCheckDuplicates({
    profileId: form.profileId,
    nationalId: form.nationalId,
    phone: form.phone,
    propertyId: effectivePropertyId,
    enabled: isOpen,
  });

  const [isLookingUpHr, setIsLookingUpHr] = useState(false);

  // HR Link: the property's HR accounts, read from this browser. Without one,
  // the button below stays HR Sync's.
  const hrLink = useHrLinkLookup(effectivePropertyId, isOpen);
  useEffect(stopHrLink, [effectivePropertyId]);
  // A read takes a while and the form can be typed in meanwhile.
  const latest = useRef({ form, fullEnglishInput, fullArabicInput, photoData });
  useEffect(() => {
    latest.current = { form, fullEnglishInput, fullArabicInput, photoData };
  });

  /** Fills the form from HR; returns the fields that stay as they were typed. */
  const putFromHr = (code: string, hr: HrValues) => {
    const now = latest.current;
    const { set, last, typed, kept } = fillFromHr(
      {
        ...now.form,
        // A name made by transliteration was not typed.
        name: typedName.current.en ? now.fullEnglishInput : "",
        nameAr: typedName.current.ar ? now.fullArabicInput : "",
        photo: now.photoData ?? "",
      },
      fromHr.current.start,
      fromHr.current.last,
      // An open contract has no end date by design.
      now.form.openContract ? { ...hr, contractEndDate: "" } : hr,
    );
    fromHr.current = { ...fromHr.current, code, last };
    const { name, nameAr, photo, ...fields } = set;
    if (name !== undefined) handleFullEnglishNameChange(name);
    if (nameAr !== undefined) handleFullArabicNameChange(nameAr);
    if (photo !== undefined) {
      setPhotoPreview(photo || null);
      setPhotoData(photo || null);
    }
    const { department, jobTitle } = fields;
    setForm((p) => ({
      ...p,
      ...fields,
      ...(department !== undefined && {
        departmentAr: arabicOf(department, departments, translateDepartment),
      }),
      ...(jobTitle !== undefined && {
        jobTitleAr: arabicOf(jobTitle, allJobTitles, translateJobTitle),
      }),
    }));
    // The list only shows what is in it, and only this department's jobs.
    const inDepartment = department ?? now.form.department;
    if (department !== undefined)
      setIsManualDept(
        !!department && !departments.some((d) => d.value === department),
      );
    if (jobTitle !== undefined)
      setIsManualJobTitle(
        !!jobTitle &&
          !allJobTitles.some(
            (t) =>
              t.value === jobTitle &&
              (!t.parentValue || t.parentValue === inDepartment),
          ),
      );
    setErrors((p) => {
      const left = { ...p };
      for (const field of Object.keys(fields))
        delete left[field as keyof ProfileForm];
      return left;
    });
    return { typed, kept };
  };

  const lookupFromHrLink = async (code: string) => {
    if (!hrLink.way) {
      setAddonOpen(true);
      return;
    }
    if (duplicates.profileId) {
      toast.warning(
        ar
          ? `الكود ده مسجل هنا باسم ${duplicates.profileId.name}. عدّل بروفايله بدل ما تضيفه تاني.`
          : `This code is here already, for ${duplicates.profileId.name}. Edit that profile instead of adding it again.`,
      );
      return;
    }
    const mine = ++hrLinkRead.current;
    const wanted = () => hrLinkRead.current === mine;
    setHrRow(null);
    setIsReadingHr(true);
    try {
      const answer = await hrLink.read(code, wanted);
      if (!answer || !wanted()) return;
      const row = answer.status === "DONE" ? answer.data[0] : undefined;
      if (!row || !isNewHere(row)) {
        // The data of the employee fetched before must not get this code.
        if (fromHr.current.code !== code) putFromHr(code, {});
        if (answer.status === "FAILED") toast.error(failureText(answer, ar));
        else if (!row)
          toast.warning(
            ar
              ? `مفيش موظف بالكود ${code} في الـ HR (${hrLink.source?.label})`
              : `HR has no employee with code ${code} (${hrLink.source?.label})`,
          );
        else {
          const name = row.savedName || row.nameAr || row.nameEn;
          toast.warning(
            ar
              ? `الكود ده مسجل هنا باسم ${name}. عدّل بروفايله بدل ما تضيفه تاني.`
              : `This code is here already, for ${name}. Edit that profile instead of adding it again.`,
          );
        }
        return;
      }
      const { values, hidden } = hrValues(row, {
        departments,
        jobTitles: allJobTitles,
      });
      const { typed, kept } = putFromHr(code, values);
      const toType = (f: HrField) => !typed.includes(f);
      setHrRow({
        row,
        kept,
        hidden: hidden.filter(toType),
        missing: HR_EXPECTED.filter(
          (f) => !values[f] && !hidden.includes(f) && toType(f),
        ),
      });
    } catch (err) {
      if (wanted()) toast.error(requestError(err, ar));
    } finally {
      if (wanted()) setIsReadingHr(false);
    }
  };

  const fetchFromHr = () => {
    const code = form.profileId?.trim();
    if (code && hrLink.source) void lookupFromHrLink(code);
    else void handleLookupFromHr();
  };

  const handleLookupFromHr = async () => {
    const code = form.profileId?.trim();
    if (!code) {
      toast.error(
        ar
          ? "يرجى كتابة الرقم الوظيفي / كود الموظف أولاً"
          : "Please enter Employee Code / Clock Number first",
      );
      return;
    }

    setIsLookingUpHr(true);
    try {
      const resp = await fetch(
        `/api/hr-sync/esign/lookup?clockNo=${encodeURIComponent(code)}&propertyId=${effectivePropertyId}`,
        { credentials: "include" },
      );
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || "Failed to fetch from HR");
      }

      if (data.notFound || !data.employee) {
        toast.warning(
          ar
            ? `لم يتم العثور على أي موظف يحمل الكود (${code}) في نظام الـ HR الفندقي`
            : `No employee found with code (${code}) in HR system`,
        );
        return;
      }

      const emp = data.employee;

      const cleanDob = emp.dateOfBirth
        ? String(emp.dateOfBirth).split(/[T ]/)[0]
        : "";
      const cleanHire = emp.hireDate
        ? String(emp.hireDate).split(/[T ]/)[0]
        : "";
      const cleanContract = emp.contractEndDate
        ? String(emp.contractEndDate).split(/[T ]/)[0]
        : "";

      // Match Department with dropdown or toggle to manual input
      const rawDeptEn = (emp.department || "").trim();
      const rawDeptAr = (emp.departmentAr || "").trim();
      const deptMatch = departments.find(
        (d) =>
          (rawDeptEn &&
            d.value.trim().toLowerCase() === rawDeptEn.toLowerCase()) ||
          (rawDeptAr && d.valueAr && d.valueAr.trim() === rawDeptAr),
      );
      if (rawDeptEn && !deptMatch) {
        setIsManualDept(true);
      } else if (deptMatch) {
        setIsManualDept(false);
      }

      // Match Job Title with dropdown or toggle to manual input
      const rawJobEn = (emp.jobTitle || "").trim();
      const rawJobAr = (emp.jobTitleAr || "").trim();
      const jobMatch = allJobTitles.find(
        (j) =>
          (rawJobEn &&
            j.value.trim().toLowerCase() === rawJobEn.toLowerCase()) ||
          (rawJobAr && j.valueAr && j.valueAr.trim() === rawJobAr),
      );
      if (rawJobEn && !jobMatch) {
        setIsManualJobTitle(true);
      } else if (jobMatch) {
        setIsManualJobTitle(false);
      }

      const fullArName = [
        emp.firstNameAr,
        emp.lastNameAr,
        emp.thirdNameAr,
        emp.fourthNameAr,
      ]
        .filter(Boolean)
        .join(" ");
      if (fullArName) {
        setFullArabicInput(fullArName);
      }

      const fullEnName = [
        emp.firstName,
        emp.lastName,
        emp.thirdName,
        emp.fourthName,
      ]
        .filter(Boolean)
        .join(" ");
      if (fullEnName) {
        setFullEnglishInput(fullEnName);
      }

      setForm((prev) => ({
        ...prev,
        firstName: emp.firstName || prev.firstName,
        lastName: emp.lastName || prev.lastName,
        thirdName: emp.thirdName || prev.thirdName,
        fourthName: emp.fourthName || prev.fourthName,
        firstNameAr: emp.firstNameAr || prev.firstNameAr,
        lastNameAr: emp.lastNameAr || prev.lastNameAr,
        thirdNameAr: emp.thirdNameAr || prev.thirdNameAr,
        fourthNameAr: emp.fourthNameAr || prev.fourthNameAr,
        nationalId: emp.nationalId || prev.nationalId,
        nationality: emp.nationality || prev.nationality || "Egyptian",
        phone: emp.phone || prev.phone,
        address: emp.address || prev.address,
        gender: emp.gender || prev.gender,
        department: deptMatch ? deptMatch.value : rawDeptEn || prev.department,
        departmentAr: deptMatch?.valueAr || rawDeptAr || prev.departmentAr,
        jobTitle: jobMatch ? jobMatch.value : rawJobEn || prev.jobTitle,
        jobTitleAr: jobMatch?.valueAr || rawJobAr || prev.jobTitleAr,
        level: emp.level || jobMatch?.extraValue || prev.level,
        hireDate: cleanHire || prev.hireDate,
        dateOfBirth: cleanDob || prev.dateOfBirth,
        contractEndDate: cleanContract || prev.contractEndDate,
        companyName: emp.companyName || emp.hotelName || prev.companyName,
        email: emp.email || prev.email,
        emergencyContact: emp.emergencyContact || prev.emergencyContact,
      }));

      if (fullArName) typedName.current.ar = true;
      if (fullEnName) typedName.current.en = true;

      toast.success(
        ar
          ? `تم جلب وتعبئة بيانات الموظف (${emp.firstName || ""} ${emp.lastName || ""}) بنجاح من نظام الـ HR!`
          : `Fetched employee data for (${emp.firstName || ""} ${emp.lastName || ""}) from HR!`,
      );
    } catch (err: any) {
      toast.error(
        err?.message ||
          (ar
            ? "فشل جلب بيانات الموظف من سيرفر الـ HR"
            : "Failed to fetch employee from HR"),
      );
    } finally {
      setIsLookingUpHr(false);
    }
  };

  const validate = () => {
    if (hasDuplicates) {
      toast.error(
        ar
          ? "يرجى تعديل البيانات المكررة المحددة باللون الأحمر قبل الحفظ"
          : "Please resolve duplicate fields before saving",
      );
      scrollToFirstError(bodyRef.current);
      return false;
    }

    const errs: Partial<Record<keyof ProfileForm, string>> = {};
    const hasFirstName = Boolean(
      form.firstName?.trim() || form.firstNameAr?.trim(),
    );
    const hasLastName = Boolean(
      form.lastName?.trim() || form.lastNameAr?.trim(),
    );

    if (!hasFirstName) {
      errs.firstName = ar ? "الاسم الأول مطلوب" : "First name required";
    }
    if (!hasLastName) {
      errs.lastName = ar ? "الاسم الثاني مطلوب" : "Second name required";
    }
    if (!form.nationalId?.trim()) {
      errs.nationalId = ar ? "رقم الهوية مطلوب" : "National ID required";
    }

    // Format checks: reject values that don't belong in the field.
    const codeErr = codeError(form.profileId, ar);
    if (codeErr) errs.profileId = codeErr;
    const idErr = nationalIdError(form.nationalId, ar, form.nationality);
    if (idErr && !errs.nationalId) errs.nationalId = idErr;
    const phoneErr = phoneError(form.phone, ar);
    if (phoneErr) errs.phone = phoneErr;
    const emailErr = emailError(form.email, ar);
    if (emailErr) errs.email = emailErr;
    const enNameErr = [
      form.firstName,
      form.lastName,
      form.thirdName,
      form.fourthName,
    ]
      .map((v) => nameError(v, ar, "en"))
      .find(Boolean);
    if (enNameErr && !errs.firstName) errs.firstName = enNameErr;
    const arNameErr = [
      form.firstNameAr,
      form.lastNameAr,
      form.thirdNameAr,
      form.fourthNameAr,
    ]
      .map((v) => nameError(v, ar, "ar"))
      .find(Boolean);
    if (arNameErr) errs.firstNameAr = arNameErr;
    const dobErr = birthDateError(form.dateOfBirth, ar);
    if (dobErr) errs.dateOfBirth = dobErr;
    if (form.employmentType !== "THIRD_PARTY" && !form.openContract) {
      const orderErr = dateOrderError(form.hireDate, form.contractEndDate, ar);
      if (orderErr) errs.contractEndDate = orderErr;
    }

    if (form.employmentType === "THIRD_PARTY") {
      if (!form.companyName?.trim()) {
        errs.companyName = ar ? "اسم الشركة مطلوب" : "Company name required";
      }
      if (!form.jobTitle?.trim()) {
        errs.jobTitle = ar
          ? "الوظيفة / المهنة مطلوبة"
          : "Job/Occupation required";
      }
    } else {
      if (!form.department?.trim()) {
        errs.department = ar ? "القسم مطلوب" : "Department required";
      }
      if (!form.jobTitle?.trim()) {
        errs.jobTitle = ar ? "المسمى الوظيفي مطلوب" : "Job title required";
      }
      if (!form.hireDate) {
        errs.hireDate = ar ? "تاريخ التعيين مطلوب" : "Hire date required";
      }
    }

    setErrors(errs);
    const ok = Object.keys(errs).length === 0;
    if (!ok) {
      toast.error(
        ar
          ? "فيه خانات محتاجة تتصلح، متعلّمة بالأحمر"
          : "Some fields need fixing; they are marked in red",
      );
      scrollToFirstError(bodyRef.current);
    }
    return ok;
  };

  return (
    <>
      <Dialog
        open={isOpen}
        onOpenChange={(o) => {
          if (o) onOpenChange(true);
          else requestClose();
        }}
      >
        <DialogContent className="max-w-3xl p-0">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-xl font-bold">
              <UserPlus className="w-5 h-5 text-primary" />
              {ar ? "بروفايل جديد" : "New Profile"}
            </DialogTitle>
            <p className="text-xs text-muted-foreground">
              {ar
                ? "قم بإدخال البيانات الشخصية والوظيفية ورفع المستندات لإنشاء الملف الشخصي"
                : "Enter personal, work information, and upload ID documents"}
            </p>
          </DialogHeader>

          <div ref={bodyRef} className="space-y-6 pt-2">
            {/* Top: Avatar Upload */}
            <div className="flex justify-center">
              <div className="relative group">
                <div
                  className="w-24 h-24 rounded-full border-2 border-dashed border-muted-foreground/30 flex items-center justify-center overflow-hidden bg-muted cursor-pointer hover:border-primary transition-all shadow-xs hover:shadow"
                  onClick={() => photoRef.current?.click()}
                >
                  {photoPreview ? (
                    <img
                      loading="lazy"
                      decoding="async"
                      src={photoPreview}
                      alt="preview"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="flex flex-col items-center gap-1 text-muted-foreground">
                      <Camera className="w-6 h-6 text-primary/70" />
                      <span className="text-[11px] text-center leading-tight font-medium">
                        {ar ? "إضافة\nصورة" : "Add\nPhoto"}
                      </span>
                    </div>
                  )}
                </div>
                {photoPreview && (
                  <button
                    type="button"
                    onClick={clearPhoto}
                    className="absolute -top-1 -right-1 bg-destructive text-destructive-foreground rounded-full w-5 h-5 flex items-center justify-center text-xs shadow-md transition-transform hover:scale-110"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
                <input
                  ref={photoRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={handlePhotoSelect}
                />
              </div>
            </div>

            {/* Target Hotel / Property (Shown when propertyId is "all" or not a specific hotel) */}
            {(typeof propertyId !== "number" || propertyId <= 0) && (
              <div className="p-3.5 bg-primary/5 border border-primary/20 rounded-xl space-y-1.5">
                <Label className="text-xs font-bold text-primary flex items-center gap-1.5">
                  <Building className="w-4 h-4" />
                  {ar
                    ? "الفندق / المنشأة التابع لها الموظف *"
                    : "Target Hotel / Property *"}
                </Label>
                <Select
                  value={String(effectivePropertyId)}
                  onValueChange={(val) => setSelectedPropertyId(Number(val))}
                >
                  <SelectTrigger className="h-9 bg-background">
                    <SelectValue
                      placeholder={
                        ar ? "اختر الفندق..." : "Select hotel/property..."
                      }
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {properties
                      .filter((p) => p.id > 0)
                      .map((p) => (
                        <SelectItem key={p.id} value={String(p.id)}>
                          {p.name}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
            )}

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

              {/* ID & Identifiers Row */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FormRow
                  label={
                    ar
                      ? "الرقم الوظيفي / كود الموظف (Clock Number)"
                      : "Employee / Clock No"
                  }
                  invalid={!!(duplicates.profileId || errors.profileId)}
                >
                  <div className="flex gap-2">
                    <Input
                      value={form.profileId}
                      onChange={(e) => {
                        set("profileId", e.target.value);
                        stopHrLink();
                      }}
                      maxLength={30}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          if (!isReadingHr && !hrLink.isLoading) fetchFromHr();
                        }
                      }}
                      placeholder={ar ? "مثال: 1042 أو EMP-001" : "e.g. 1042"}
                      className={
                        duplicates.profileId
                          ? "border-destructive focus-visible:ring-destructive bg-destructive/5"
                          : errors.profileId
                            ? "border-destructive"
                            : ""
                      }
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={fetchFromHr}
                      disabled={
                        isLookingUpHr ||
                        isReadingHr ||
                        hrLink.isLoading ||
                        !form.profileId?.trim()
                      }
                      className="shrink-0 gap-1.5 h-9 px-3 text-xs bg-primary/10 hover:bg-primary/20 text-primary border border-primary/20"
                      title={
                        ar
                          ? "جلب بيانات الموظف تلقائياً من سيرفر الموارد البشرية"
                          : "Fetch employee details from HR"
                      }
                    >
                      {isLookingUpHr || isReadingHr ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                      )}
                      <span>{ar ? "جلب من الـ HR" : "Fetch HR"}</span>
                    </Button>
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
                  ) : errors.profileId ? (
                    <p className="text-xs text-destructive">
                      {errors.profileId}
                    </p>
                  ) : (
                    <p className="text-[10px] text-muted-foreground mt-1">
                      {ar
                        ? "اكتب الرقم الوظيفي واضغط (Enter) أو زر (جلب من الـ HR) للتعبئة التلقائية. لو سبته فاضي هيتعمل كود تلقائي."
                        : "Type the clock number and press Enter or Fetch HR to fill the form. Left empty, a code is generated."}
                    </p>
                  )}
                  {hrLink.sources.length > 0 && (
                    <div className="flex items-center gap-2 text-xs">
                      <span className="shrink-0 text-muted-foreground">
                        {ar ? "بيتجاب من" : "Fetched from"}
                      </span>
                      <Select
                        value={String(hrLink.source?.id ?? "sync")}
                        onValueChange={(v) => {
                          hrLink.choose(v === "sync" ? "sync" : Number(v));
                          stopHrLink();
                        }}
                      >
                        <SelectTrigger
                          className="h-8 text-xs"
                          aria-label={ar ? "مصدر الـ HR" : "HR source"}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {hrLink.sources.map((s) => (
                            <SelectItem key={s.id} value={String(s.id)}>
                              {s.label}
                            </SelectItem>
                          ))}
                          <SelectItem value="sync">HR Sync</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                  {hrLink.source && hrLink.way === "OWN_SIGN_IN" && (
                    <p className="text-[11px] text-muted-foreground">
                      {ar ? OWN_SIGN_IN.ar : OWN_SIGN_IN.en}
                    </p>
                  )}
                  {hrLink.source && !hrLink.way && (
                    <button
                      type="button"
                      onClick={() => setAddonOpen(true)}
                      className="text-[11px] text-primary hover:underline font-medium"
                    >
                      {ar
                        ? "المتصفح ده محتاج إضافة الـ HR الأول. ركّبها من هنا"
                        : "This browser needs the HR add-on first. Put it in"}
                    </button>
                  )}
                  {isReadingHr && (
                    <p
                      role="status"
                      className="text-[11px] text-muted-foreground"
                    >
                      {ar
                        ? "بنجيب البيانات من الـ HR. سيب الصفحة مفتوحة."
                        : "Reading from HR. Keep this page open."}
                    </p>
                  )}
                  {hrRow && <HrFilledNote filled={hrRow} ar={ar} />}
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
                  ) : errors.nationalId ? (
                    <p className="text-xs text-destructive">
                      {errors.nationalId}
                    </p>
                  ) : null}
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
                  errors.firstName || errors.lastName || errors.firstNameAr
                    ? "true"
                    : undefined
                }
              >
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
                      placeholder="e.g. Mohamed Tarek Ahmed Mahmoud"
                      dir="ltr"
                      maxLength={400}
                      className={
                        errors.firstName || errors.lastName
                          ? "border-destructive h-9 font-medium"
                          : "h-9 font-medium"
                      }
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
                      placeholder={
                        ar
                          ? "مثال: محمد طارق أحمد محمود"
                          : "e.g. محمد طارق أحمد محمود"
                      }
                      dir="rtl"
                      maxLength={400}
                      className={
                        errors.firstNameAr
                          ? "border-destructive h-9 font-medium"
                          : "h-9 font-medium"
                      }
                    />
                  </div>
                </div>
                {(errors.firstName ||
                  errors.lastName ||
                  errors.firstNameAr) && (
                  <p className="text-xs text-destructive">
                    {errors.firstName || errors.lastName || errors.firstNameAr}
                  </p>
                )}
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
                    placeholder="+201..."
                    type="tel"
                    maxLength={20}
                    className={`h-9 ${
                      duplicates.phone
                        ? "border-destructive focus-visible:ring-destructive bg-destructive/5"
                        : errors.phone
                          ? "border-destructive"
                          : ""
                    }`}
                  />
                  {!duplicates.phone && errors.phone && (
                    <p className="text-xs text-destructive">{errors.phone}</p>
                  )}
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
                  {errors.dateOfBirth && (
                    <p className="text-xs text-destructive">
                      {errors.dateOfBirth}
                    </p>
                  )}
                </FormRow>

                <FormRow
                  label={ar ? "البريد الإلكتروني" : "Email"}
                  invalid={!!errors.email}
                >
                  <Input
                    value={form.email || ""}
                    onChange={(e) => set("email", e.target.value)}
                    placeholder="name@example.com"
                    type="email"
                    maxLength={254}
                    className={errors.email ? "h-9 border-destructive" : "h-9"}
                  />
                  {errors.email && (
                    <p className="text-xs text-destructive">{errors.email}</p>
                  )}
                </FormRow>

                <FormRow
                  label={ar ? "جهة الاتصال للطوارئ" : "Emergency Contact"}
                >
                  <Input
                    value={form.emergencyContact || ""}
                    onChange={(e) => set("emergencyContact", e.target.value)}
                    placeholder={ar ? "اسم / رقم هاتف" : "Name / phone"}
                    maxLength={200}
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
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
                          : "Enter contractor/vendor company..."
                      }
                      className={errors.companyName ? "border-destructive" : ""}
                    />
                    {errors.companyName && (
                      <p className="text-xs text-destructive">
                        {errors.companyName}
                      </p>
                    )}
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
                    {errors.jobTitle && (
                      <p className="text-xs text-destructive">
                        {errors.jobTitle}
                      </p>
                    )}
                  </FormRow>
                </div>
              ) : (
                /* Internal Employee Full Work Information */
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
                        className={
                          errors.companyName ? "border-destructive" : ""
                        }
                      />
                      {errors.companyName && (
                        <p className="text-xs text-destructive">
                          {errors.companyName}
                        </p>
                      )}
                    </FormRow>

                    <FormRow
                      label={ar ? "تاريخ التعيين *" : "Hire Date *"}
                      invalid={!!errors.hireDate}
                    >
                      <DateInput
                        value={form.hireDate}
                        onChange={(iso) => set("hireDate", iso)}
                        className={errors.hireDate ? "border-destructive" : ""}
                      />
                      {errors.hireDate && (
                        <p className="text-xs text-destructive">
                          {errors.hireDate}
                        </p>
                      )}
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
                        min={form.hireDate || undefined}
                        className={`bg-background h-9 disabled:opacity-60 ${
                          errors.contractEndDate
                            ? "border-destructive"
                            : "border-amber-300 dark:border-amber-700"
                        }`}
                      />
                      {errors.contractEndDate && (
                        <p className="text-xs text-destructive">
                          {errors.contractEndDate}
                        </p>
                      )}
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

                  <ContractDetailsFields
                    ar={ar}
                    value={form}
                    onChange={(key, v) => set(key, v)}
                  />

                  {/* Department + Job Title: pick once, Arabic filled from the list */}
                  <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
                    <div className="sm:col-span-2">
                      <BilingualLookupField
                        ar={ar}
                        label={ar ? "القسم" : "Department"}
                        required
                        canPick={departments.length > 0}
                        manual={isManualDept}
                        onToggleManual={() => setIsManualDept(!isManualDept)}
                        error={errors.department}
                        picker={
                          <Select
                            value={form.department}
                            onValueChange={(v) => {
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
                                level: p.level || "",
                              }));
                              if (errors.department)
                                setErrors((p) => ({
                                  ...p,
                                  department: undefined,
                                }));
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
                              {departments.map((d) => (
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
                        required
                        canPick={allJobTitles.length > 0}
                        manual={isManualJobTitle}
                        onToggleManual={() =>
                          setIsManualJobTitle(!isManualJobTitle)
                        }
                        error={errors.jobTitle}
                        picker={
                          <Select
                            value={form.jobTitle}
                            onValueChange={(v) => {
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
                              if (errors.jobTitle)
                                setErrors((p) => ({
                                  ...p,
                                  jobTitle: undefined,
                                }));
                            }}
                            disabled={
                              !form.department && departments.length > 0
                            }
                          >
                            <SelectTrigger
                              className={`h-9 w-full ${errors.jobTitle ? "border-destructive" : ""}`}
                            >
                              <SelectValue
                                placeholder={
                                  !form.department && departments.length > 0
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
                              {filteredJobTitles.map((j) => (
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
                              placeholder={
                                ar ? "يُسحب تلقائياً..." : "Auto-assigned..."
                              }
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
                        {doc.fileData.startsWith("data:image") ? (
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
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            removeDoc(i);
                          }}
                          className="absolute top-1 right-1 w-6 h-6 bg-destructive text-destructive-foreground hover:bg-destructive/90 rounded-full flex items-center justify-center shadow transition-transform active:scale-90 z-20"
                          title={ar ? "إلغاء هذا المستند" : "Remove document"}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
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
          </div>

          <StickyFormFooter>
            <Button variant="outline" onClick={requestClose}>
              {ar ? "إلغاء" : "Cancel"}
            </Button>
            <Button
              onClick={() => {
                if (validate()) {
                  const autoId =
                    form.profileId.trim() ||
                    `${form.employmentType === "THIRD_PARTY" ? "TP" : "EMP"}-${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;

                  const fnEn =
                    form.firstName.trim() ||
                    (form.firstNameAr
                      ? transliterateToken(form.firstNameAr, "en")
                      : "");
                  const lnEn =
                    form.lastName.trim() ||
                    (form.lastNameAr
                      ? transliterateToken(form.lastNameAr, "en")
                      : "");
                  const tnEn =
                    form.thirdName?.trim() ||
                    (form.thirdNameAr
                      ? transliterateToken(form.thirdNameAr, "en")
                      : "");
                  const foEn =
                    form.fourthName?.trim() ||
                    (form.fourthNameAr
                      ? transliterateToken(form.fourthNameAr, "en")
                      : "");

                  const fnAr =
                    form.firstNameAr?.trim() ||
                    (form.firstName
                      ? transliterateToken(form.firstName, "ar")
                      : "");
                  const lnAr =
                    form.lastNameAr?.trim() ||
                    (form.lastName
                      ? transliterateToken(form.lastName, "ar")
                      : "");
                  const tnAr =
                    form.thirdNameAr?.trim() ||
                    (form.thirdName
                      ? transliterateToken(form.thirdName, "ar")
                      : "");
                  const foAr =
                    form.fourthNameAr?.trim() ||
                    (form.fourthName
                      ? transliterateToken(form.fourthName, "ar")
                      : "");

                  const cleanedForm: ProfileForm = {
                    ...form,
                    status: "UNASSIGNED",
                    profileId: autoId,
                    firstName: fnEn,
                    lastName: lnEn,
                    thirdName: tnEn,
                    fourthName: foEn,
                    firstNameAr: fnAr,
                    lastNameAr: lnAr,
                    thirdNameAr: tnAr,
                    fourthNameAr: foAr,
                    nationality:
                      form.nationality.trim() || (ar ? "مصر" : "Egyptian"),
                    hireDate:
                      form.employmentType === "THIRD_PARTY"
                        ? form.hireDate ||
                          new Date().toISOString().split("T")[0]
                        : form.hireDate,
                    department:
                      form.employmentType === "THIRD_PARTY"
                        ? "Third Party"
                        : form.department?.trim() ||
                          translateDepartment(form.departmentAr || "", "en"),
                    departmentAr:
                      form.employmentType === "THIRD_PARTY"
                        ? "طرف ثالث"
                        : form.departmentAr?.trim() ||
                          translateDepartment(form.department || "", "ar"),
                    jobTitle:
                      form.employmentType === "THIRD_PARTY"
                        ? form.jobTitle?.trim() || "Third Party Staff"
                        : form.jobTitle?.trim() ||
                          translateJobTitle(form.jobTitleAr || "", "en"),
                    jobTitleAr:
                      form.employmentType === "THIRD_PARTY"
                        ? form.jobTitleAr?.trim() || "عمالة طرف ثالث"
                        : form.jobTitleAr?.trim() ||
                          translateJobTitle(form.jobTitle || "", "ar"),
                    level:
                      form.employmentType === "THIRD_PARTY"
                        ? form.level.trim() || "طرف ثالث"
                        : form.level.trim() || "عامل",
                    openContract:
                      form.employmentType === "THIRD_PARTY"
                        ? false
                        : !!form.openContract,
                    contractEndDate:
                      form.employmentType === "THIRD_PARTY" || form.openContract
                        ? ""
                        : form.contractEndDate?.trim() || "",
                    dateOfBirth: form.dateOfBirth?.trim() || "",
                  };
                  onSave(
                    cleanedForm,
                    photoData ?? undefined,
                    effectivePropertyId,
                  );
                }
              }}
              disabled={isSaving}
              className="font-semibold"
            >
              {isSaving
                ? ar
                  ? "جاري الحفظ..."
                  : "Saving..."
                : ar
                  ? "حفظ البروفايل"
                  : "Save Profile"}
            </Button>
          </StickyFormFooter>
        </DialogContent>
      </Dialog>

      <DiscardChangesDialog
        open={confirmClose}
        ar={ar}
        onKeepEditing={() => setConfirmClose(false)}
        onDiscard={() => {
          setConfirmClose(false);
          onOpenChange(false);
        }}
      />

      <Dialog open={addonOpen} onOpenChange={setAddonOpen}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>
              {ar ? "إضافة المتصفح للـ HR" : "HR browser add-on"}
            </DialogTitle>
          </DialogHeader>
          <HrLinkAddon addon={hrLink.addon} sources={hrLink.sources} ar={ar} />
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
