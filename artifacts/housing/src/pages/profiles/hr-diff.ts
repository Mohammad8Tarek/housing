// Compares an employee fetched from HR with what the edit form holds, so the
// edit dialog can show what would change before anything is overwritten.

export type HrEmployee = {
  firstName?: string | null;
  lastName?: string | null;
  thirdName?: string | null;
  fourthName?: string | null;
  firstNameAr?: string | null;
  lastNameAr?: string | null;
  thirdNameAr?: string | null;
  fourthNameAr?: string | null;
  nationalId?: string | null;
  nationality?: string | null;
  address?: string | null;
  jobTitle?: string | null;
  jobTitleAr?: string | null;
  level?: string | null;
  phone?: string | null;
  department?: string | null;
  departmentAr?: string | null;
  hireDate?: string | null;
  dateOfBirth?: string | null;
  gender?: string | null;
  contractEndDate?: string | null;
  email?: string | null;
  emergencyContact?: string | null;
  companyName?: string | null;
  hotelName?: string | null;
};

export type HrLookupOption = {
  value: string;
  valueAr?: string | null;
  extraValue?: string | null;
};

/** The form fields an HR fetch can fill, plus the hire date kept beside it. */
export type HrFormFields = {
  firstName: string;
  lastName: string;
  thirdName: string;
  fourthName: string;
  firstNameAr: string;
  lastNameAr: string;
  thirdNameAr: string;
  fourthNameAr: string;
  nationalId: string;
  nationality: string;
  phone: string;
  email: string;
  address: string;
  gender: string;
  dateOfBirth: string;
  emergencyContact: string;
  hireDate: string;
  contractEndDate: string;
  department: string;
  departmentAr: string;
  jobTitle: string;
  jobTitleAr: string;
  level: string;
  companyName: string;
};

/** What the form holds now; missing values count as empty. */
export type HrCurrentValues = Partial<
  Record<keyof HrFormFields, string | null>
>;

export type HrChange = {
  key: string;
  labelEn: string;
  labelAr: string;
  from: string;
  to: string;
  patch: Partial<HrFormFields>;
};

const s = (v: unknown) => (v == null ? "" : String(v).trim());
const day = (v: unknown) => s(v).split(/[T ]/)[0];
const same = (a: string, b: string) =>
  a.replace(/\s+/g, " ").toLowerCase() === b.replace(/\s+/g, " ").toLowerCase();

function matchLookup(
  options: HrLookupOption[],
  en: string,
  arValue: string,
): HrLookupOption | undefined {
  return options.find(
    (o) =>
      (en && o.value.trim().toLowerCase() === en.toLowerCase()) ||
      (arValue && !!o.valueAr && o.valueAr.trim() === arValue),
  );
}

/**
 * One entry per field where HR has a value that differs from the form. An
 * empty HR value never clears what the form already holds.
 */
export function hrChanges(
  current: HrCurrentValues,
  emp: HrEmployee,
  lists: { departments: HrLookupOption[]; jobTitles: HrLookupOption[] },
): HrChange[] {
  const out: HrChange[] = [];

  const nameParts = (a: unknown[]) => a.map(s).filter(Boolean).join(" ");
  const enName = nameParts([
    emp.firstName,
    emp.lastName,
    emp.thirdName,
    emp.fourthName,
  ]);
  const curEn = nameParts([
    current.firstName,
    current.lastName,
    current.thirdName,
    current.fourthName,
  ]);
  if (enName && !same(enName, curEn))
    out.push({
      key: "nameEn",
      labelEn: "Name (English)",
      labelAr: "الاسم بالإنجليزي",
      from: curEn,
      to: enName,
      patch: {
        firstName: s(emp.firstName),
        lastName: s(emp.lastName),
        thirdName: s(emp.thirdName),
        fourthName: s(emp.fourthName),
      },
    });

  const arName = nameParts([
    emp.firstNameAr,
    emp.lastNameAr,
    emp.thirdNameAr,
    emp.fourthNameAr,
  ]);
  const curAr = nameParts([
    current.firstNameAr,
    current.lastNameAr,
    current.thirdNameAr,
    current.fourthNameAr,
  ]);
  if (arName && !same(arName, curAr))
    out.push({
      key: "nameAr",
      labelEn: "Name (Arabic)",
      labelAr: "الاسم بالعربي",
      from: curAr,
      to: arName,
      patch: {
        firstNameAr: s(emp.firstNameAr),
        lastNameAr: s(emp.lastNameAr),
        thirdNameAr: s(emp.thirdNameAr),
        fourthNameAr: s(emp.fourthNameAr),
      },
    });

  const simple: [keyof HrFormFields, string, string, unknown, boolean?][] = [
    [
      "nationalId",
      "National ID / Passport",
      "الرقم القومي / الباسبور",
      emp.nationalId,
    ],
    ["nationality", "Nationality", "الجنسية", emp.nationality],
    ["phone", "Phone", "التليفون", emp.phone],
    ["email", "Email", "الإيميل", emp.email],
    ["gender", "Gender", "النوع", emp.gender],
    ["dateOfBirth", "Date of Birth", "تاريخ الميلاد", emp.dateOfBirth, true],
    ["address", "Address", "العنوان", emp.address],
    [
      "emergencyContact",
      "Emergency Contact",
      "رقم الطوارئ",
      emp.emergencyContact,
    ],
    ["hireDate", "Hire Date", "تاريخ التعيين", emp.hireDate, true],
    [
      "contractEndDate",
      "Contract End",
      "نهاية العقد",
      emp.contractEndDate,
      true,
    ],
    ["companyName", "Works At", "مكان العمل", emp.companyName || emp.hotelName],
  ];
  for (const [field, labelEn, labelAr, raw, isDate] of simple) {
    const to = isDate ? day(raw) : s(raw);
    const from = isDate ? day(current[field]) : s(current[field]);
    if (to && !same(to, from))
      out.push({
        key: field,
        labelEn,
        labelAr,
        from,
        to,
        patch: { [field]: to },
      });
  }

  const deptEn = s(emp.department);
  const deptAr = s(emp.departmentAr);
  const dept = matchLookup(lists.departments, deptEn, deptAr);
  const newDept = dept ? dept.value : deptEn;
  const newDeptAr = s(dept?.valueAr) || deptAr;
  if (
    (newDept && !same(newDept, s(current.department))) ||
    (!newDept && newDeptAr && newDeptAr !== s(current.departmentAr))
  )
    out.push({
      key: "department",
      labelEn: "Department",
      labelAr: "القسم",
      from: s(current.department) || s(current.departmentAr),
      to: newDept || newDeptAr,
      patch: {
        department: newDept || s(current.department),
        departmentAr: newDeptAr,
      },
    });

  const jobEn = s(emp.jobTitle);
  const jobAr = s(emp.jobTitleAr);
  const job = matchLookup(lists.jobTitles, jobEn, jobAr);
  const newJob = job ? job.value : jobEn;
  const newJobAr = s(job?.valueAr) || jobAr;
  if (
    (newJob && !same(newJob, s(current.jobTitle))) ||
    (!newJob && newJobAr && newJobAr !== s(current.jobTitleAr))
  )
    out.push({
      key: "jobTitle",
      labelEn: "Job Title",
      labelAr: "المسمى الوظيفي",
      from: s(current.jobTitle) || s(current.jobTitleAr),
      to: newJob || newJobAr,
      patch: { jobTitle: newJob || s(current.jobTitle), jobTitleAr: newJobAr },
    });

  const level = s(emp.level) || s(job?.extraValue);
  if (level && !same(level, s(current.level)))
    out.push({
      key: "level",
      labelEn: "Level",
      labelAr: "المستوى",
      from: s(current.level),
      to: level,
      patch: { level },
    });

  return out;
}
