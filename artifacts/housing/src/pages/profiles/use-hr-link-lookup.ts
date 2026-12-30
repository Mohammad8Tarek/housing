// The new profile form's side of HR Link: which HR accounts this property has
// for this person, and how this browser can read them.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { usePermission } from "@/hooks/use-permission";
import { useHrAddon, wayToRead } from "@/lib/hr-link-addon";
import {
  readOne,
  type LinkStatus,
} from "@/pages/settings/components/hr-link-shared";

export function useHrLinkLookup(propertyId: number, isOpen: boolean) {
  const { can } = usePermission();
  const addon = useHrAddon();
  /** Chosen source; "sync" is the older HR Sync lookup. */
  const [chosen, setChosen] = useState<number | "sync" | null>(null);
  const { data: link, isLoading } = useQuery({
    queryKey: ["/api/hr-link/status", propertyId],
    queryFn: () =>
      customFetch<LinkStatus>(`/api/hr-link/status?propertyId=${propertyId}`),
    enabled: isOpen && propertyId > 0 && can("hr_link", "lookup"),
    refetchInterval: 15_000,
    retry: false,
  });
  const sources = link?.sources.filter((s) => s.isActive) ?? [];
  // Without a source here, the form fetches the way it always did.
  const source =
    chosen === "sync"
      ? undefined
      : (sources.find((s) => s.id === chosen) ?? sources[0]);
  const way = source && link ? wayToRead(source.url, addon, link) : null;
  return {
    /** Not known yet which way this property fetches. */
    isLoading,
    addon,
    sources,
    source,
    way,
    choose: setChosen,
    read: (employeeCode: string, wanted: () => boolean) =>
      readOne(
        { propertyId, sourceId: source!.id, employeeCode },
        way !== "PROGRAM",
        wanted,
      ),
  };
}
