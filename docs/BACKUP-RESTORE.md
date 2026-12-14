# Database backup & restore / النسخ الاحتياطي والاستعادة

Last updated: 14/12/2026

## What runs / ماذا يعمل

`.github/workflows/db-backup.yml` runs **on demand only** (Actions tab -> DB Backup ->
Run workflow). The nightly 03:00 Cairo schedule is switched off (14/12/2026) because
the `BACKUP_DATABASE_URL` secret was never set and every scheduled run failed, so
**no backup runs automatically**. To turn it back on, set the secret and restore the
`schedule:` trigger in the workflow. Each run:

1. Dumps the production Railway Postgres with `pg_dump` (custom format, compressed).
2. **Verifies the dump by restoring it** into a scratch Postgres 18 container in the
   same job and counting restored tables. A backup that cannot restore fails the run,
   and GitHub shows the failed run in the Actions tab.
3. Uploads the dump as a workflow artifact kept for **14 days**
   (Actions -> DB Backup -> pick a run -> Artifacts).

المهمة الليلية متوقفة حالياً، ولا تُعمل أي نسخة احتياطية تلقائياً. التشغيل اليدوي فقط:
تفريغ كامل لقاعدة البيانات، ثم التحقق من النسخة باستعادتها فعلياً داخل قاعدة مؤقتة،
ثم حفظها كأرتيفاكت لمدة 14 يوماً.

## Required secret / السر المطلوب

The workflow needs one repository secret (Settings -> Secrets and variables -> Actions):

| Name                  | Value                                                                          |
| --------------------- | ------------------------------------------------------------------------------ |
| `BACKUP_DATABASE_URL` | Railway Postgres connection string (`postgresql://user:pass@host:port/dbname`) |

Without it the dump step fails fast. Rotate this secret whenever the DB password
changes (planned under security item #1).

## Manual backup / النسخ اليدوي

### From GitHub (recommended) / من GitHub (مفضل)

Actions -> DB Backup -> Run workflow:

- Leave **Property ID** empty for a full backup (all schemas).
- Enter a **Property ID** (e.g. `3`) to back up only that property.
  The schema name is resolved from `public.properties.schema_name` (fallback
  naming `prop_<id>`), so the ID is the property's numeric ID in the app.

The dump lands in that run's artifacts within a few minutes.

### From your machine / من جهازك

```bash
# Full backup:
scripts/db/backup.sh --url "$DATABASE_URL" --out staff-housing.dump

# One property only:
scripts/db/backup.sh --url "$DATABASE_URL" --property 3 --out property-3.dump
```

Needs `pg_dump`/`psql` 18 installed locally and a DB connection string.

## Manual restore / الاستعادة اليدوية

`restore.sh` refuses to run unless `--confirm` equals the exact target database
name, so a paste mistake cannot overwrite the wrong database.

```bash
# Full dump into a NEW scratch database (safe test):
createdb housing_restore
scripts/db/restore.sh --dump staff-housing.dump \
  --target-url "postgresql://user:pass@host:5432/housing_restore" --confirm housing_restore

# One property, restored in place over its existing schema:
scripts/db/restore.sh --dump property-3.dump \
  --target-url "$DATABASE_URL" --confirm <target_db_name>
```

- A full dump covers every schema (public + all tenant schemas) in one file.
- A property dump contains only that property's tenant schema. Restoring it
  **in place** drops and recreates that schema's objects; shared `public`
  structure (buildings, floors, the properties row) is not touched and comes
  from a full dump if ever needed.
- Tenant tables reference `public.*`, so a property dump cannot be
  live-restored into an empty database; its workflow run verifies archive
  integrity instead, and a full run live-tests restore of everything.
- For one property, prefer `pnpm property-backup` (next section): it also
  covers the property's rows in shared `public` tables.
- `restore.sh` runs in a single transaction: if any object fails, nothing is
  dropped or changed.

استعادة عقار واحد تحذف وتعيد إنشاء عناصر schema الخاصة به فقط دون المساس
بالبيانات المشتركة في public. لا يمكن استعادة نسخة عقار واحد في قاعدة فارغة
لأن جداوله تعتمد على جداول public المشتركة.

## One property: backup to your machine and restore / عقار واحد: نسخة على جهازك واستعادتها

Use this to keep a copy of **one property** on your own computer and put it back
later. Unlike the `pg_dump --schema` mode of `backup.sh`, the file holds
**everything that belongs to the property**:

- every table of the property's tenant schema (rooms, profiles, assignments,
  history, settings, ...),
- its rows in shared `public` tables (every table with a `property_id` column),
- its own row in `public.properties`,
- its user accounts in `public.users` (users linked to this property, with their
  stored password **hashes**, roles, permissions and status), plus their 2FA
  setup, password history and signatures.

Left out on purpose:

- sign-in sessions and one-time reset codes/OTPs (restoring them would revive
  revoked sign-ins),
- the WhatsApp outbox (restoring it would resend old messages),
- global tables shared by all properties (`role_templates`, `app_config`),
- super admin / system admin accounts (they belong to the whole system).

الملف يحتوي كل بيانات العقار: جداول الـ schema الخاصة به، وصفوفه في جداول public
المشتركة، وصف العقار نفسه، ومستخدميه بكلمات المرور المشفرة (hash فقط) وإعدادات
التحقق الثنائي. لا تُنسخ الجلسات ولا رموز إعادة التعيين ولا حسابات السوبر أدمن.

### From the app / من داخل السيستم

Properties page (العقارات) → the green database icon in a property's row.
Only **super admins** see it, and the API refuses everyone else.

- **Backup tab:** enter a passphrase twice (at least 10 characters), press
  Create. The file downloads as `property-<id>_<date>.backup.enc`. It is
  encrypted; **without the passphrase nobody can open it, including you**.
- **Restore tab:** pick a backup file, enter its passphrase, press Check. You
  see what is in it (tables, rows, users) and a warning if the property name
  differs. Type the property's current name to confirm, then Restore.
  - The server first saves a safety backup of the current data (encrypted with
    the same passphrase) and your browser downloads it automatically. Keep it:
    it is how you undo the restore. Server copies are temporary (24 hours, and
    gone if the server restarts).
  - Users of this property are signed out after a restore (not you).

من صفحة العقارات، أيقونة قاعدة البيانات الخضراء في صف العقار (للسوبر أدمن فقط).
النسخة مشفرة بكلمة سر لا تقل عن 10 حروف، ولو ضاعت كلمة السر لا يمكن فتح الملف.
قبل أي استعادة يتم تنزيل نسخة أمان من البيانات الحالية تلقائياً.

### From the command line / من سطر الأوامر

Needs Node + `pnpm install` in this repo and the database URL. No `pg_dump`
needed. Run from the repo root:

```bash
# Backup property 3 (saved to backups/, which git ignores):
pnpm property-backup backup --property 3 --url "$DATABASE_URL"
# -> backups/property-3_12-12-2026_1405.backup.gz

# Encrypted backup (passphrase comes from the environment, never the command line):
PROPERTY_BACKUP_PASSPHRASE='...' pnpm property-backup backup --property 3 --url "$DATABASE_URL" --encrypt
# -> backups/property-3_12-12-2026_1405.backup.enc

# Check a backup file without touching any database
# (set PROPERTY_BACKUP_PASSPHRASE for .enc files):
pnpm property-backup verify --file backups/property-3_12-12-2026_1405.backup.gz

# Restore, step 1: dry run (does the whole restore, checks it, then undoes it):
pnpm property-backup restore --property 3 --file backups/property-3_12-12-2026_1405.backup.gz \
  --url "$DATABASE_URL" --dry-run

# Restore, step 2: for real. --confirm must equal the database name:
pnpm property-backup restore --property 3 --file backups/property-3_12-12-2026_1405.backup.gz \
  --url "$DATABASE_URL" --confirm <database name>
```

How restore protects your data / كيف تحمي الاستعادة البيانات:

- The file has a format version and a SHA-256 checksum per table. Encrypted
  files use AES-256-GCM with a scrypt-derived key, so a wrong passphrase or any
  changed byte is refused. A newer, edited, damaged or cut-off file is refused
  before the database is touched. Older (format 1) files still restore; they
  hold no users, so accounts are left as they are.
- The backup must be for the same property id, and the same property name
  (`--allow-name-mismatch` overrides the name check only; the app asks you to
  type the current name instead).
- Every table and column in the backup must exist in the database. A backup
  from a newer version of the app is refused instead of losing columns; run
  the app (its startup migrations) first so the schema is up to date.
- Everything runs in **one transaction**. If anything fails, nothing changes.
- Before a real restore it saves a safety copy of the property's current data
  (`..._before-restore.backup.gz`, or `.backup.enc` when the source was
  encrypted), unless you pass `--no-safety-backup`.
- Only this property's data is replaced. Other properties are not touched, and
  shared id counters only ever move forward.
- While it runs, writes to the restored tables (and briefly the users table)
  wait; reads still work. Do it outside working hours. The app clears its
  caches itself; after a command-line restore, restart the API server.

How user accounts are restored / كيف تتم استعادة المستخدمين:

- Accounts in the backup get back their password hash, roles, permissions and
  status from the backup. Their links to **other** properties are kept.
- Accounts in the backup that no longer exist are recreated with their old id.
- Accounts linked to this property now but **not** in the backup lose access to
  this property only. If that leaves them with no property, they are set to
  inactive. Nobody is deleted.
- Super admin / system admin accounts, and the admin running the restore, are
  never changed.
- If a username in the backup now belongs to a different account, the whole
  restore is refused, so two people never end up sharing one login.
- Users whose password, status or roles changed are signed out.

الاستعادة تتم في معاملة واحدة: لو حصل أي خطأ لا يتغير شيء. جرّب دائماً `--dry-run` أولاً.
المستخدمون الموجودون الآن وليسوا في النسخة يفقدون صلاحية هذا العقار فقط ولا يُحذفون.

Restore works into a property that exists in the database (same id). Bringing
back a property that was deleted entirely still needs a full dump.

## Notes / ملاحظات

- Dumps contain real employee PII. Artifacts inherit the repo's private access; never
  commit dumps to git (see `database/dumps/` incident, Nov 2025 - 25/11/2026 cleanup pending).
- Cost: ~5 CI minutes/night (well inside the free 2,000 private-repo minutes/month).
  Artifact storage: dump is ~15-30 MB compressed; 14 days of artifacts stays near the
  free 500 MB. Drop `retention-days` to 7 if GitHub warns about storage.
- For a second copy outside GitHub, add an upload step to S3/R2/Backblaze later; that
  needs a storage account and is intentionally not included here.
