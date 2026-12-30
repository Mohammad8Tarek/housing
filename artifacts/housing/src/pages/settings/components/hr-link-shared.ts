// Shared by the HR Employees tab's parts (HrLinkSection, HrLinkSources) and by
// the new profile form (pages/profiles/use-hr-link-lookup).
import { customFetch } from "@workspace/api-client-react";
import { readWithAddon, type HrRequest } from "@/lib/hr-link-addon";

export type Text = { ar: string; en: string };

/** An HR account as the server shows it: never with its password. */
export interface HrSource {
  id: number;
  label: string;
  isActive: boolean;
  url: string;
  username: string;
  branch: string;
  hasPassword: boolean;
}
export interface LinkStatus {
  sources: HrSource[];
  /** Else this browser reads with the person's own HR sign-in. */
  mayUseAccount: boolean;
  linked: boolean;
  online: boolean;
  keyHint: string | null;
  lastSeenAt: string | null;
}

export type Gender = "M" | "F";
export type RowKind =
  | "new"
  | "update"
  | "differs"
  | "same"
  | "check"
  | "duplicate"
  | "inactive";

export interface ReviewRow {
  code: string;
  nameEn: string;
  nameAr: string;
  location: string;
  department: string;
  jobTitle: string;
  level: string;
  hireDate: string;
  gender: Gender | null;
  active: boolean;
  nationalId: string;
  nationality: string;
  dateOfBirth: string;
  phone: string;
  email: string;
  address: string;
  contractEndDate: string;
  endedContract: string;
  section: string;
  contractType: string;
  contractStartDate: string;
  maritalStatus: string;
  photo: string;
  incomplete: boolean;
  kind: RowKind;
  /** `typed`: Housing has another value, replaced only when ticked */
  changes: { field: string; from: string; to: string; typed?: boolean }[];
  savedName?: string;
  idOwner?: string;
}
export type Review =
  | { status: "PENDING" | "RUNNING" }
  | {
      status: "FAILED";
      errorCode: string | null;
      branches: { name: string; number: string }[];
      /** Fields the server did not accept. */
      refused?: string[];
    }
  | {
      status: "DONE";
      kind: "ONE" | "ALL";
      counts: Record<RowKind, number>;
      newWithoutGender: number;
      incomplete: number;
      locations: string[];
      data: ReviewRow[];
      pagination: { total: number };
    };

export const FIELD_LABEL: Record<string, Text> = {
  name: { ar: "الاسم بالإنجليزي", en: "English name" },
  nameAr: { ar: "الاسم بالعربي", en: "Arabic name" },
  department: { ar: "القسم", en: "Department" },
  jobTitle: { ar: "الوظيفة", en: "Job title" },
  level: { ar: "الدرجة", en: "Level" },
  hireDate: { ar: "تاريخ التعيين", en: "Hire date" },
  worksAt: { ar: "مكان العمل", en: "Works at" },
  gender: { ar: "النوع", en: "Gender" },
  nationalId: { ar: "الرقم القومي", en: "National ID" },
  dateOfBirth: { ar: "تاريخ الميلاد", en: "Birth date" },
  nationality: { ar: "الجنسية", en: "Nationality" },
  phone: { ar: "الموبايل", en: "Mobile" },
  email: { ar: "الإيميل", en: "Email" },
  address: { ar: "العنوان", en: "Address" },
  contractEndDate: { ar: "نهاية العقد", en: "Contract end" },
  section: { ar: "القسم الفرعي", en: "Section" },
  contractType: { ar: "نوع العقد", en: "Contract type" },
  contractStartDate: { ar: "بداية العقد", en: "Contract start" },
  maritalStatus: { ar: "الحالة الاجتماعية", en: "Marital status" },
};

/** Why HR could not be read. */
export const FAILURE: Record<string, Text> = {
  TIMEOUT: {
    ar: "ما جاش رد في الوقت. سيب الصفحة مفتوحة (أو البرنامج شغال) وجرّب تاني.",
    en: "No answer came in time. Keep the page open (or the program running) and try again.",
  },
  HR_UNREACHABLE: {
    ar: "الجهاز اللي بيقرا مش قادر يفتح سيستم الـ HR. اتأكد إن الموقع بيفتح عليه.",
    en: "The computer that reads cannot open the HR system. Check that the site opens there.",
  },
  HR_LOGIN_FAILED: {
    ar: "سيستم الـ HR رفض الحساب. راجع اليوزر والباسورد والفرع في المصدر، واختبره.",
    en: "The HR system refused the account. Check the user, password and branch of the source, then test it.",
  },
  HR_LOGIN_PAGE: {
    ar: "صفحة دخول سيستم الـ HR شكلها مختلف عن اللي البرنامج يعرفه.",
    en: "The HR sign-in page is not one the link program knows.",
  },
  HR_BRANCH: {
    ar: "الفرع ناقص أو مش موجود في الـ HR.",
    en: "The branch is missing, or HR does not have it.",
  },
  HR_PASSWORD: {
    ar: "الباسورد المحفوظ ما بقاش يتقرا. اكتبه تاني في المصدر.",
    en: "The saved password can no longer be read. Type it again in the source.",
  },
  HR_INCOMPLETE: {
    ar: "سيستم الـ HR بعت جزء من الموظفين بس، فما عرضناش حاجة. جرّب تاني.",
    en: "The HR system sent only part of the employees, so nothing is shown. Try again.",
  },
  HR_REFUSED: {
    ar: "الـ HR بعت بيانات بشكل السيستم هنا ما يعرفوش، فما اتحفظش حاجة. ابعت أسماء الخانات دي للدعم.",
    en: "HR sent data in a form this system does not know, so nothing was kept. Send these field names to support.",
  },
  HR_SIGN_IN_FIRST: {
    ar: "مفيش حد داخل على سيستم الـ HR من المتصفح ده. افتح موقع الـ HR في تاب تاني وادخل بحسابك، وجرّب تاني.",
    en: "Nobody is signed in to HR in this browser. Open the HR site in another tab, sign in with your account, and try again.",
  },
  HR_UNEXPECTED: {
    ar: "سيستم الـ HR رد بشكل مش متوقع. ممكن يكون اتحدّث أو الحساب مالوش صلاحية على صفحة الموظفين.",
    en: "The HR system gave an unexpected answer. It may have been updated, or the account may not open the employees page.",
  },
};

/** Shown to someone who may look up without the saved HR account. */
export const OWN_SIGN_IN: Text = {
  ar: "السحب هيتم بدخولك إنت على الـ HR: افتح موقع الـ HR وادخل بحسابك من نفس المتصفح الأول.",
  en: "This reads with your own HR sign-in: open the HR site and sign in from this same browser first.",
};

/** What the server found when it opened the HR sign-in page by itself. */
export interface Reach {
  outcome: string;
  status: number | null;
  ms: number;
}
export const REACH: Record<string, Text> = {
  SIGN_IN_PAGE: {
    ar: "السيرفر فتح صفحة دخول الـ HR بنفسه، فينفع يشتغل من غير برنامج.",
    en: "The server opened the HR sign-in page by itself, so it can work without the program.",
  },
  OTHER_ANSWER: {
    ar: "الموقع رد على السيرفر، بس مش بصفحة الدخول. ممكن يكون بيمنعه.",
    en: "The site answered the server, but not with its sign-in page. It may be turning it away.",
  },
  OTHER_SITE: {
    ar: "العنوان بيحوّل على موقع تاني، فالسيرفر وقف.",
    en: "The address leads to another site, so the server stopped.",
  },
  NO_ANSWER: {
    ar: "الموقع ما ردش على السيرفر. غالبًا الحماية بتاعته بتمنعه، والمسؤول عنها يقدر يسمحله.",
    en: "The site did not answer the server. Its firewall probably blocks it, and whoever runs it can let it in.",
  },
  REFUSED: {
    ar: "الموقع قفل الاتصال مع السيرفر.",
    en: "The site closed the connection.",
  },
  UNKNOWN_HOST: {
    ar: "عنوان الـ HR مش موجود على الإنترنت.",
    en: "The HR address does not exist on the internet.",
  },
  BAD_CERTIFICATE: {
    ar: "شهادة الأمان بتاعة الموقع فيها مشكلة.",
    en: "There is a problem with the site's security certificate.",
  },
  INTERNAL_ADDRESS: {
    ar: "ده عنوان شبكة داخلية، والسيرفر ما يوصلوش.",
    en: "This is an address inside a private network, which the server cannot reach.",
  },
};

export const post = <T>(url: string, body: object) =>
  customFetch<T>(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

/**
 * Asks for a read and returns its number; GET /read/:id then has the answer.
 * `inBrowser`: the add-on reads, else the program in the hotel does.
 */
export async function startRead(
  body: { propertyId: number } & Record<string, unknown>,
  inBrowser: boolean,
): Promise<number> {
  const request = await post<HrRequest>("/api/hr-link/read", {
    ...body,
    inBrowser,
  });
  const answer = (value: object) =>
    post(`/api/hr-link/read/${request.id}/answer`, {
      propertyId: body.propertyId,
      ...value,
    });
  if (inBrowser)
    void readWithAddon(request)
      .then(answer)
      .catch(() => answer({ errorCode: "HR_UNEXPECTED" }))
      .catch(() => {});
  return request.id;
}

/**
 * One employee by number: asks, and waits for the answer (the server gives up
 * by itself). null once `wanted` says nobody waits for it any more.
 */
export async function readOne(
  body: { propertyId: number; sourceId: number; employeeCode: string },
  inBrowser: boolean,
  wanted: () => boolean,
): Promise<Exclude<Review, { status: "PENDING" | "RUNNING" }> | null> {
  const id = await startRead({ ...body, kind: "ONE" }, inBrowser);
  while (wanted()) {
    const answer = await customFetch<Review>(
      `/api/hr-link/read/${id}?propertyId=${body.propertyId}`,
    );
    if (answer.status === "DONE" || answer.status === "FAILED") return answer;
    await new Promise((r) => setTimeout(r, 1_000));
  }
  return null;
}

/** Why a read failed, in words. */
export function failureText(
  answer: Extract<Review, { status: "FAILED" }>,
  ar: boolean,
): string {
  const text = FAILURE[answer.errorCode ?? ""] ?? FAILURE.HR_UNEXPECTED!;
  const branches = answer.branches.map((b) => b.name).join(ar ? "، " : ", ");
  return `${ar ? text.ar : text.en}${branches && ` ${ar ? "الفروع المتاحة: " : "Branches: "}${branches}`}`;
}

export function download(name: string, body: BlobPart) {
  // A plain type: a browser may rename a file whose name does not fit it.
  const href = URL.createObjectURL(
    new Blob([body], { type: "application/octet-stream" }),
  );
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}
