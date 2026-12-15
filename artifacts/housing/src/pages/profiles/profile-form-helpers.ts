// Pure helpers shared by the create and edit profile dialogs.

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
