import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Smartphone } from "lucide-react";
import { customFetch } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { DebouncedSearchInput } from "@/components/ui/debounced-search-input";
import { Label } from "@/components/ui/label";
import { useLanguage } from "@/context/LanguageContext";
import { getProfileDisplayName } from "@/lib/profile-display-utils";
import type { ProfileResult } from "@/pages/accommodation/shared/profile-search";

export interface LinkedProfile {
  id: number;
  code: string;
  name: string;
}

/**
 * Links a housekeeping worker to their employee profile in this hotel, so their
 * rooms for the day show when they sign in to the employee portal.
 */
export function WorkerProfileLink({
  propertyId,
  value,
  onChange,
}: {
  propertyId: number;
  value: LinkedProfile | null;
  onChange: (value: LinkedProfile | null) => void;
}) {
  const { language } = useLanguage();
  const ar = language === "ar";
  const [search, setSearch] = useState("");

  const { data: results = [], isFetching } = useQuery({
    queryKey: ["worker-profile-search", propertyId, search],
    queryFn: () =>
      customFetch<ProfileResult[]>(
        `/api/profiles/search?q=${encodeURIComponent(search)}&propertyId=${propertyId}`,
      ),
    enabled: !value && search.trim().length > 0,
  });

  return (
    <div
      className="space-y-1.5"
      // Enter in the search box must not save the worker form around it.
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target instanceof HTMLInputElement)
          e.preventDefault();
      }}
    >
      <Label className="text-xs font-semibold flex items-center gap-1.5">
        <Smartphone className="w-3.5 h-3.5 text-muted-foreground" />
        <span>
          {ar ? "ملف الموظف في السيستم" : "Employee Profile in the System"}
        </span>
      </Label>
      {value ? (
        <div className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2">
          <p className="min-w-0 text-sm truncate">
            {[value.name, value.code].filter(Boolean).join(" • ")}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setSearch("");
              onChange(null);
            }}
          >
            {ar ? "فك الربط" : "Unlink"}
          </Button>
        </div>
      ) : (
        <>
          <DebouncedSearchInput
            value={search}
            onDebouncedChange={setSearch}
            placeholder={
              ar ? "ابحث بالاسم أو الكود..." : "Search by name or code..."
            }
          />
          {search.trim() && (
            <div className="max-h-40 overflow-y-auto rounded-lg border divide-y">
              {results.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() =>
                    onChange({
                      id: p.id,
                      code: p.profileId,
                      name: getProfileDisplayName(p, ar),
                    })
                  }
                  className="w-full text-start px-3 py-2 hover:bg-muted"
                >
                  <p className="text-sm font-medium truncate">
                    {getProfileDisplayName(p, ar)}
                  </p>
                  <p className="text-xs text-muted-foreground truncate">
                    {[p.profileId, p.department].filter(Boolean).join(" • ")}
                  </p>
                </button>
              ))}
              {results.length === 0 && (
                <p className="px-3 py-3 text-sm text-center text-muted-foreground">
                  {isFetching
                    ? ar
                      ? "جاري البحث..."
                      : "Searching..."
                    : ar
                      ? "مفيش نتائج في الفندق ده"
                      : "No results in this hotel"}
                </p>
              )}
            </div>
          )}
        </>
      )}
      <p className="text-xs text-muted-foreground">
        {ar
          ? "لما تربطه، غرف نضافته هتظهرله على موبايله في بوابة الموظفين."
          : "Once linked, their rooms to clean show on their phone in the employee portal."}
      </p>
    </div>
  );
}
