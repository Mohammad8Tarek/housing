export type PortalTab =
  | "overview"
  | "requests"
  | "documents"
  | "activities"
  | "evaluations"
  | "notifications"
  | "announcements"
  | "portal-settings"
  | "profile"
  | "my-room"
  | "roommates"
  | "food"
  | "transport"
  | "chat"
  | "cleaning";

const supportedTabs: PortalTab[] = [
  "overview",
  "documents",
  "requests",
  "activities",
  "evaluations",
  "notifications",
  "announcements",
  "profile",
  "portal-settings",
  "my-room",
  "roommates",
  "food",
  "transport",
  "chat",
  "cleaning",
];

export function normalizePortalTab(
  value: string | null | undefined,
): PortalTab {
  if (value === "more") return "portal-settings";
  if (value && supportedTabs.includes(value as PortalTab))
    return value as PortalTab;
  return "overview";
}

export function getPortalTabFromUrl(
  search = window.location.search,
): PortalTab {
  const params = new URLSearchParams(search);
  return normalizePortalTab(params.get("tab"));
}
