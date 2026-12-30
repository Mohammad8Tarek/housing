// Shared by the HR Employees tab's parts (HrLinkSection, HrLinkSources).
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
  linked: boolean;
  online: boolean;
  keyHint: string | null;
  lastSeenAt: string | null;
}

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
  HR_UNEXPECTED: {
    ar: "سيستم الـ HR رد بشكل مش متوقع. ممكن يكون اتحدّث أو الحساب مالوش صلاحية على صفحة الموظفين.",
    en: "The HR system gave an unexpected answer. It may have been updated, or the account may not open the employees page.",
  },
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
