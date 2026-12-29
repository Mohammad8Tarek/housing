/** The values of a profile's maritalStatus, as people read them. */
export const MARITAL_STATUS: Record<string, { ar: string; en: string }> = {
  SINGLE: { ar: "أعزب", en: "Single" },
  MARRIED: { ar: "متزوج", en: "Married" },
  DIVORCED: { ar: "مطلق", en: "Divorced" },
  WIDOWED: { ar: "أرمل", en: "Widowed" },
};

/** What an unknown or hidden ("***") value is shown as: itself. */
export const maritalStatusText = (value: string, ar: boolean): string =>
  MARITAL_STATUS[value]?.[ar ? "ar" : "en"] ?? value;
