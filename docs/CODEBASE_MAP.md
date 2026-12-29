# Sunrise Staff Housing Management — Architecture & Codebase Map

> **Purpose:** Instant navigation directory and architectural index for developers and AI agents.
> **Fast CLI Lookup:** Run `node scripts/code-lookup.mjs <feature-or-keyword>` to immediately locate relevant files, routes, components, and schemas in under 50ms.

---

## 1. Project Architecture & Monorepo Structure

```
housing/
├── artifacts/
│   ├── housing/               # Admin web app (React 18 + Vite + TS + Tailwind)
│   ├── api-server/            # REST + WebSocket server (Node ESM + Express + Drizzle); scripts/ = one-off DB scripts
│   └── employee-portal/       # Resident PWA + Capacitor Android app
├── lib/
│   ├── db/                    # Drizzle schema, pool, withTenant; scripts/ = one-off DB scripts
│   ├── api-spec/ api-zod/ api-client-react/   # OpenAPI spec + generated validators/client
│   └── dates/ queue/          # DD/MM/YYYY formatting, BullMQ queues
├── interfaces/
│   ├── hr-sync/               # Standalone HR sync daemon
│   ├── hr-link-bridge/        # On-site reader of the HR web system (Settings > HR Employees)
│   └── hotek-bridge/          # On-site Hotek PMS lock bridge
├── scripts/
│   ├── code-lookup.mjs        # Feature → file lookup CLI
│   ├── verify-jsx-imports.mjs # Pre-build JSX import check
│   ├── windows/               # .bat/.ps1 launchers
│   ├── db/ deploy/ audit/ assets/
├── tests/                     # E2E and integration scripts
├── database/dumps/            # Full PostgreSQL dump (real data)
├── docs/                      # This map, system docs, startup guide; archive/ = past plans
├── AGENTS.md                  # Rules + feature matrix for contributors and AI agents
└── README.md                  # Layout overview
```

---

## 2. Master Feature-to-File Matrix

| #      | Feature / Module                          | UI URL & Entry Point                                                      | Frontend Component(s)                                                                                                                                                                                                                                                                                   | Backend Route(s)                                                                                                                                      | Database Tables                                                             |
| ------ | ----------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| **1**  | **Reservations & Direct Check-in Wizard** | `/:property/accommodation/reservations`                                   | `artifacts/housing/src/pages/accommodation/reservations/ReservationsPage.tsx`                                                                                                                                                                                                                           | `routes/reservations.ts`<br>`routes/assignments/create.ts` (cross-property check-in)<br>`lib/cross-property-service.ts`                               | `reservations`<br>`assignments`<br>`profiles`                               |
| **2**  | **In-House Occupants & Bed Transfers**    | `/:property/accommodation/in-house`                                       | `artifacts/housing/src/pages/accommodation/in-house.tsx`<br>_(Checkout Dialog, Transfer Bed Modal, Key Dialog)_                                                                                                                                                                                         | `routes/assignments/*`<br>`routes/rooms.ts`                                                                                                           | `assignments`<br>`rooms`                                                    |
| **3**  | **Smart Room Assignment Recommender**     | `/:property/accommodation/room-assignment`                                | `artifacts/housing/src/pages/accommodation/room-assignment.tsx`<br>_(Recommender Engine, Cross-Property Modal)_                                                                                                                                                                                         | `routes/assignments/*`<br>`routes/rooms.ts`                                                                                                           | `assignments`<br>`rooms`                                                    |
| **4**  | **Accommodation History & Archives**      | `/:property/accommodation/history`                                        | `artifacts/housing/src/pages/accommodation/history.tsx`<br>_(Stay Logs, Checkout Reasons, Excel/PDF)_                                                                                                                                                                                                   | `routes/assignments/*` (`GET /history`)                                                                                                               | `assignments`                                                               |
| **5**  | **Guest Hosting & Family Visits**         | `/:property/accommodation/guest-hosting`<br>`/:property/hosting-requests` | `artifacts/housing/src/pages/accommodation/guest-hosting/GuestHostingPage.tsx`<br>`src/pages/hosting-requests/*`                                                                                                                                                                                        | `routes/hostings.ts`<br>`routes/hosting-requests/*`                                                                                                   | `hostings`<br>`hosting_companions`<br>`family_visit`                        |
| **6**  | **Housing: Buildings, Floors & Rooms**    | `/:property/housing`<br>`/:property/room-space-view`                      | `pages/housing/HousingPage.tsx`<br>`components/buildings/*`<br>`components/floors/*`<br>`components/rooms/*`<br>`RoomSpaceViewTab.tsx`                                                                                                                                                                  | `routes/buildings.ts`<br>`routes/floors.ts`<br>`routes/rooms.ts`<br>`routes/room-import.ts`                                                           | `buildings`<br>`floors`<br>`rooms`                                          |
| **7**  | **Room Amenities & Equipment Inventory**  | `Housing -> Room Details`<br>`/:property/reports (Amenities Tab)`         | `pages/housing/components/RoomDetailsDialog.tsx`<br>`lib/report-rows/src/processors/services.ts` + `pages/reports/components/report-table/services.tsx`                                                                                                                                                 | `routes/room-inventory.ts`                                                                                                                            | `room_inventory`                                                            |
| **8**  | **Housekeeping & Cleanliness Lifecycle**  | `/:property/housekeeping`<br>`Housing -> Housekeeping Tab`                | `pages/housekeeping/index.tsx`<br>`pages/housing/components/HousekeepingTab.tsx`<br>`pages/housekeeping/CleaningPlanTab.tsx`                                                                                                                                                                            | `routes/rooms.ts` (`PATCH /rooms/:id/status`)<br>`routes/housekeeping-plan.ts`<br>`routes/portal-data/cleaning.ts`                                    | `rooms` (`status`)<br>`cleaning_tasks`                                      |
| **9**  | **Profiles & Employee Directory**         | `/:property/profiles`<br>`/:property/profiles/:id`                        | `pages/profiles/ProfilesPage.tsx`<br>`pages/profiles/detail.tsx`<br>`ProfileDialog.tsx`<br>`EditProfileDialog.tsx`<br>`ExcelImportDialog.tsx`                                                                                                                                                           | `routes/profiles/*`<br>`routes/hr-sync.ts`                                                                                                            | `profiles`<br>`documents`<br>`profile_portal`                               |
| **10** | **Maintenance & Work Order Tickets**      | `/:property/maintenance`<br>`/:property/maintenance/:id`                  | `pages/maintenance.tsx`<br>`pages/maintenance-details.tsx`                                                                                                                                                                                                                                              | `routes/maintenance.ts`                                                                                                                               | `maintenance_tickets`                                                       |
| **11** | **Users & Permission Matrix (RBAC)**      | `/:property/users`<br>`/:property/users/:id`                              | `pages/users/index.tsx`<br>`pages/users/detail.tsx`<br>`PermissionMatrixCenter.tsx`<br>`CreateUserDialog.tsx`<br>`DeleteUserDialog.tsx`                                                                                                                                                                 | `routes/users.ts`<br>`routes/auth.ts`<br>`middlewares/permissions.js`<br>`routes/user-signature.ts`                                                   | `users`<br>`user_signatures`<br>`password_history`                          |
| **12** | **System Settings & Integrations**        | `/:property/settings`                                                     | `pages/settings/index.tsx`<br>`LookupSection.tsx`<br>`DoorLocksSection.tsx`<br>`HrSyncSection.tsx`<br>`SecuritySettings.tsx`<br>`JobTitlesImportDialog.tsx`                                                                                                                                             | `routes/settings.ts`<br>`routes/lookup_values.ts`<br>`routes/hotek-config.ts`<br>`routes/smart-lock.ts`<br>`routes/hr-sync.ts`<br>`lib/pms-server.ts` | `settings`<br>`lookup_values`<br>`hotek_encoders`<br>`hotek_settings`       |
| **13** | **Multi-Property & Schema Isolation**     | `/:property/*` & `/properties`                                            | `context/PropertyContext.tsx`<br>`lib/property-slug.ts`<br>`pages/properties.tsx`                                                                                                                                                                                                                       | `routes/properties.ts`<br>`lib/db/src/index.ts` (`withTenant`)<br>`lib/migrations/index.ts`                                                           | `public.properties`<br>Tenant schemas (`taal_housing`, etc.)                |
| **14** | **Dashboard & Operational Hub**           | `/:property/dashboard`                                                    | `pages/dashboard.tsx`<br>`DailyOperationsHub.tsx`<br>`BuildingCapacityMatrix.tsx`<br>`HousekeepingPriorityQueue.tsx`<br>`DashboardAnalyticsDonut.tsx`                                                                                                                                                   | `routes/dashboard/*`                                                                                                                                  | Aggregates from `rooms`, `assignments`, `maintenance`                       |
| **15** | **Activity Log & Audit Trail**            | `/:property/activity-log`                                                 | `pages/activity-log.tsx`                                                                                                                                                                                                                                                                                | `routes/activity_logs.ts`                                                                                                                             | `activity_logs`                                                             |
| **16** | **Employee Portal (Resident Mobile App)** | `http://localhost:10000`<br>`artifacts/employee-portal`                   | `src/pages/dashboard.tsx`<br>`src/pages/login.tsx`<br>`src/pages/forgot-password.tsx`<br>`src/pages/request-details.tsx`<br>`TabOverview.tsx`<br>`TabRequests.tsx`<br>`TabDocuments.tsx`<br>`chat/TabChat.tsx`<br>`TabActivities.tsx`<br>`TabFood.tsx`<br>`TabTransport.tsx`<br>`TabPortalSettings.tsx` | `routes/portal-auth/*`<br>`routes/portal-data/*`<br>`routes/portal-chat.ts`<br>`routes/activities.ts`<br>`routes/push-notifications.ts`               | `profile_portal`<br>`portal_chat`<br>`portal_notifications`<br>`activities` |

---

## 3. Core Business & Architecture Invariants

### A. Cross-Property Transfers & Profile Fate Choices

- When moving an employee from Hotel A to Hotel B (via Reservations, Room Assignment, or In-House Transfer):
  1. Frontend flags `isCrossProperty` if `sourcePropertyId !== currentProperty.id`.
  2. Frontend displays explicit Confirmation Modal asking the user:
     - **Option 1 (Archive):** Move to new property and archive/hide from old property (`archiveSourceProfile: true`).
     - **Option 2 (Keep Active):** Keep active in old property as well (`archiveSourceProfile: false`).
  3. API endpoint `POST /api/assignments` (in `assignments.ts` lines 418-472) copies the profile via `cross-property-service.ts`, terminates prior assignments (`checkoutPreviousAssignment: true`), and archives source profile if selected.

### B. Room Status Lifecycle

- `available` (clean & has beds)
- `occupied` (beds assigned)
- Check-out Action: Transitions room immediately to `dirty`, releases bed, decrements `current_occupancy`.
- Cleaning Action: Transitions room from `dirty` -> `available` (or `occupied_dirty` -> `occupied`).
- Maintenance: `out_of_service` or `out_of_order`.

### C. Multi-Tenant Search Path

- Every tenant database operation uses `withTenant(req)`.
- Database query runs under `SET search_path TO <tenant_schema>, public`.
- Global tables live in `public` (`properties`, `users`).
- Local hotel tables live in tenant schemas (`taal_housing`, `el_waha_new`, `elwaha_old`).

### D. Dual-Layer RBAC

- Frontend: Every action button, tab, or dialog trigger must be wrapped in `<PermissionGate module="..." action="...">`.
- Backend: Every API endpoint must have `requirePermission(module, action)` middleware.

---

## 4. Instant CLI Quick-Reference

Whenever you need to inspect or modify a feature without reading through files:

```bash
# General search
node scripts/code-lookup.mjs <term>

# Examples:
node scripts/code-lookup.mjs reservations       # Wizard, room selection, cross-property
node scripts/code-lookup.mjs in-house           # Occupants, check-out, transfers
node scripts/code-lookup.mjs profiles           # Directory, edit modal, excel import
node scripts/code-lookup.mjs maintenance        # Tickets, work orders, technicians
node scripts/code-lookup.mjs users              # Users, matrix, permissions
node scripts/code-lookup.mjs hotek              # Door locks, PMS encoder, socket server
node scripts/code-lookup.mjs portal             # Resident mobile app, chat, requests
node scripts/code-lookup.mjs inventory          # Amenities & room equipment inventory
node scripts/code-lookup.mjs --list             # List all 16 indexed modules
```
