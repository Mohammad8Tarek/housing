import { useState } from "react";
import { Tab } from "../types";
import { TABS } from "../constants";

/** The report named in the address (?tab=...), so links open that report. */
function tabFromUrl(): Tab {
  if (typeof window === "undefined") return "analytics";
  const t = new URLSearchParams(window.location.search).get("tab");
  return TABS.some((x) => x.id === t) ? (t as Tab) : "analytics";
}

/** A status filter named in the address (?status=...), e.g. from the bell. */
function statusFromUrl(): string {
  if (typeof window === "undefined") return "all";
  const params = new URLSearchParams(window.location.search);
  const s = params.get("status");
  return params.get("tab") && s && /^[a-z0-9_]{1,40}$/i.test(s) ? s : "all";
}

export function useReportFilters() {
  const [activeTab, setActiveTab] = useState<Tab>(tabFromUrl);
  const [filterProperty, setFilterProperty] = useState<string>("all");
  const [filterBuilding, setFilterBuilding] = useState<string>("all");
  const [filterFloor, setFilterFloor] = useState<string>("all");
  const [filterStatus, setFilterStatus] = useState<string>(statusFromUrl);
  const [filterRoomType, setFilterRoomType] = useState<string>("all");
  const [filterEmploymentType, setFilterEmploymentType] =
    useState<string>("all");
  const [search, setSearch] = useState<string>("");
  const [dateFrom, setDateFrom] = useState<string>("");
  const [dateTo, setDateTo] = useState<string>("");
  const [selectedRows, setSelectedRows] = useState<Set<number>>(new Set());
  const [filterCategory, setFilterCategory] = useState<string>("all");
  const [filterDepartment, setFilterDepartment] = useState<string>("all");
  const [filterGender, setFilterGender] = useState<string>("all");
  const [filterNationality, setFilterNationality] = useState<string>("all");
  const [inventoryViewMode, setInventoryViewMode] = useState<
    "summary" | "detailed"
  >("summary");
  const [inHouseViewMode, setInHouseViewMode] = useState<"grouped" | "flat">(
    "grouped",
  );
  const [waterSortMode, setWaterSortMode] = useState<"room" | "department">(
    "room",
  );

  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);

  const resetReportFilters = () => {
    setFilterProperty("all");
    setSearch("");
    setDateFrom("");
    setDateTo("");
    setFilterDepartment("all");
    setFilterGender("all");
    setFilterNationality("all");
    setFilterBuilding("all");
    setFilterFloor("all");
    setFilterStatus("all");
    setFilterRoomType("all");
    setFilterEmploymentType("all");
    setFilterCategory("all");
    setInventoryViewMode("summary");
    setWaterSortMode("room");
    setSelectedRows(new Set());
    setCurrentPage(1);
  };

  const hasActiveReportFilters = Boolean(
    filterProperty !== "all" ||
    search ||
    dateFrom ||
    dateTo ||
    filterDepartment !== "all" ||
    filterGender !== "all" ||
    filterNationality !== "all" ||
    filterBuilding !== "all" ||
    filterFloor !== "all" ||
    filterStatus !== "all" ||
    filterRoomType !== "all" ||
    filterEmploymentType !== "all" ||
    filterCategory !== "all",
  );

  const handleSetActiveTab = (tab: Tab | ((prev: Tab) => Tab)) => {
    setActiveTab(tab);
    setCurrentPage(1);
    setSelectedRows(new Set());
  };

  const createFilterSetter = <T>(
    setter: React.Dispatch<React.SetStateAction<T>>,
  ) => {
    return (val: React.SetStateAction<T>) => {
      setter(val);
      setCurrentPage(1);
    };
  };

  return {
    activeTab,
    setActiveTab: handleSetActiveTab,
    inventoryViewMode,
    setInventoryViewMode: createFilterSetter(setInventoryViewMode),
    inHouseViewMode,
    setInHouseViewMode: createFilterSetter(setInHouseViewMode),
    waterSortMode,
    setWaterSortMode: createFilterSetter(setWaterSortMode),
    filterProperty,
    setFilterProperty: createFilterSetter(setFilterProperty),
    filterBuilding,
    setFilterBuilding: createFilterSetter(setFilterBuilding),
    filterFloor,
    setFilterFloor: createFilterSetter(setFilterFloor),
    filterStatus,
    setFilterStatus: createFilterSetter(setFilterStatus),
    filterRoomType,
    setFilterRoomType: createFilterSetter(setFilterRoomType),
    filterEmploymentType,
    setFilterEmploymentType: createFilterSetter(setFilterEmploymentType),
    search,
    setSearch: createFilterSetter(setSearch),
    dateFrom,
    setDateFrom: createFilterSetter(setDateFrom),
    dateTo,
    setDateTo: createFilterSetter(setDateTo),
    selectedRows,
    setSelectedRows,
    filterCategory,
    setFilterCategory: createFilterSetter(setFilterCategory),
    filterDepartment,
    setFilterDepartment: createFilterSetter(setFilterDepartment),
    filterGender,
    setFilterGender: createFilterSetter(setFilterGender),
    filterNationality,
    setFilterNationality: createFilterSetter(setFilterNationality),
    currentPage,
    setCurrentPage,
    pageSize,
    setPageSize,
    resetReportFilters,
    hasActiveReportFilters,
  };
}
