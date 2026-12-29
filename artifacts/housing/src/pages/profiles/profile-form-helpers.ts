// Pure helpers shared by the create and edit profile dialogs.
import {
  splitCompoundName,
  transliterateToken,
} from "@/lib/bilingual-name-engine";

export interface EnglishNameFields {
  firstName: string;
  lastName: string;
  thirdName: string;
  fourthName: string;
}
export interface ArabicNameFields {
  firstNameAr: string;
  lastNameAr: string;
  thirdNameAr: string;
  fourthNameAr: string;
}

const englishFields = (p: string[]): EnglishNameFields => ({
  firstName: p[0],
  lastName: p[1],
  thirdName: p[2],
  fourthName: p[3],
});
const arabicFields = (p: string[]): ArabicNameFields => ({
  firstNameAr: p[0],
  lastNameAr: p[1],
  thirdNameAr: p[2],
  fourthNameAr: p[3],
});

/**
 * The form fields for a full name typed in one language. The other language is
 * filled in by transliteration, unless `keepOther`: a name somebody typed (or
 * that was already saved) is never replaced by a guess. `otherFull` is the
 * text for the other language's box, null when it stays as it is.
 */
export function fullNameFields(
  full: string,
  language: "ar" | "en",
  keepOther: boolean,
): {
  fields: Partial<EnglishNameFields & ArabicNameFields>;
  otherFull: string | null;
} {
  const split = splitCompoundName(full, language === "ar");
  const parts = [split.first, split.second, split.third, split.fourth];
  const own = language === "ar" ? arabicFields(parts) : englishFields(parts);
  if (keepOther) return { fields: own, otherFull: null };
  const target = language === "ar" ? "en" : "ar";
  const other = parts.map((p) => (p ? transliterateToken(p, target) : ""));
  return {
    fields: {
      ...own,
      ...(target === "ar" ? arabicFields(other) : englishFields(other)),
    },
    otherFull: other.filter(Boolean).join(" "),
  };
}

/** Largest profile photo accepted by the create and edit dialogs. */
export const PROFILE_PHOTO_MAX_BYTES = 2 * 1024 * 1024;

/** Error text for a picked profile photo, or null when it can be used. */
export function profilePhotoError(
  file: Pick<File, "type" | "size">,
  ar: boolean,
): string | null {
  if (!file.type.startsWith("image/"))
    return ar
      ? "الصورة لازم تكون ملف صورة (JPG أو PNG)"
      : "The photo must be an image file (JPG or PNG)";
  if (file.size > PROFILE_PHOTO_MAX_BYTES)
    return ar
      ? "الصورة كبيرة جداً (الحد الأقصى 2 ميجا)"
      : "Photo is too large (max 2MB)";
  return null;
}

/** The name a property is shown by, used to fill "Works At / Hotel". */
export function propertyDisplayName(
  p: { name?: string | null; displayName?: string | null } | undefined,
): string {
  return (p?.displayName || p?.name || "").trim();
}

/**
 * After a failed save, bring the first field marked invalid into view and
 * focus it, so a mistake further down the long form is not missed.
 */
export function scrollToFirstError(container: HTMLElement | null) {
  if (!container) return;
  requestAnimationFrame(() => {
    const el = container.querySelector<HTMLElement>(
      '[aria-invalid="true"], [data-invalid="true"]',
    );
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    const focusable = el.matches("input, button, textarea, select")
      ? el
      : el.querySelector<HTMLElement>("input, button, textarea, select");
    focusable?.focus({ preventScroll: true });
  });
}

/** Comparable snapshot of a profile form, used to tell whether it changed. */
export function formSnapshot(
  form: Record<string, unknown>,
  extra?: unknown,
): string {
  const { idDocuments, ...rest } = form as {
    idDocuments?: { fileName?: string; fileData?: string }[];
  } & Record<string, unknown>;
  const docs = (idDocuments || []).map(
    (d) => `${d.fileName}:${d.fileData?.length ?? 0}`,
  );
  return JSON.stringify([rest, docs, extra ?? null]);
}
