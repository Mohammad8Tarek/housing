export { CHECKOUT_REASONS } from "@workspace/report-rows/value-translators";

export const IH_COLS = [
  {
    key: "profile",
    label: "Resident",
    labelAr: "الموظف",
    defaultVisible: true,
    fixed: true,
  },
  {
    key: "building",
    label: "Building & Floor",
    labelAr: "المبنى والدور",
    defaultVisible: true,
  },
  {
    key: "room",
    label: "Room & Bed",
    labelAr: "الغرفة والسرير",
    defaultVisible: true,
    fixed: true,
  },
  {
    key: "checkin",
    label: "Check-in",
    labelAr: "تاريخ الدخول",
    defaultVisible: true,
  },
  {
    key: "expected",
    label: "Expected Out",
    labelAr: "المغادرة المتوقعة",
    defaultVisible: true,
  },
  {
    key: "personStatus",
    label: "Status",
    labelAr: "الحالة",
    defaultVisible: true,
  },
  {
    key: "actions",
    label: "Actions",
    labelAr: "إجراءات",
    defaultVisible: true,
    fixed: true,
  },
];
