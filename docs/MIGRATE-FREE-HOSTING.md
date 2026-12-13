# نقل الباك إند وقاعدة البيانات من Railway لاستضافة مجانية

**الخطة:** السيرفر (`artifacts/api-server`) على **Render** (الخطة المجانية، فرانكفورت)،
وقاعدة البيانات على **Supabase** (الخطة المجانية، فرانكفورت). الواجهتين يفضلوا على Vercel زي ما هم.

```
Vercel (admin + portal) ──/api/*──► Render: sunrise-api (Dockerfile، مجاني)
          └──── WebSocket (VITE_WS_URL) ────┘            │
                                                         ▼
                                   Supabase Postgres (session pooler، مجاني)
cron-job.org ── كل 10 دقايق GET /api/healthz ──► Render (عشان ما ينامش)
```

حدود الخطط المجانية اتراجعت من صفحات الشركات يوم 13 ديسمبر 2026، وممكن تتغير.

## قبل ما تبدأ: الحاجات اللي هتتغير

| الموضوع                    | على Railway  | على Render المجاني                                                                                                                                     |
| -------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| النوم                      | شغال على طول | ينام بعد 15 دقيقة من غير طلبات، وبيصحى في حوالي دقيقة. **لازم منبّه** (الخطوة 4) عشان مهام نص الليل والتقارير المسائية تشتغل.                          |
| الذاكرة والمعالج           | حسب خطتك     | 512 ميجا رام و0.1 معالج: أبطأ، وأول تشغيل (الـ migrations) هياخد وقت أطول.                                                                             |
| ساعات التشغيل              | —            | 750 ساعة في الشهر لكل الحساب، وده يكفي خدمة واحدة 24 ساعة (744 ساعة). ما تعملش خدمة مجانية تانية على نفس الحساب.                                       |
| البريد (SMTP)              | أي منفذ      | المنافذ 25 و465 و587 **مقفولة**. لازم مزود بريد بيقبل منفذ **2525** (زي Brevo أو SendGrid)، وتغيّر المنفذ في إعدادات البريد في النظام وفي `SMTP_PORT`. |
| ربط واتساب                 | —            | مفيش قرص دائم: الربط بيضيع مع كل إعادة تشغيل أو نشر جديد، ولازم تعمل مسح للـ QR تاني.                                                                  |
| جسر Hotek PMS (منفذ 10006) | ممكن         | مش متاح من بره: Render بيفتح منفذ HTTP واحد بس.                                                                                                        |
| Redis                      | اختياري      | مش موجود: الطوابير مقفولة (تصدير الخلفية `POST /api/jobs/export` بيرجع 503، وسجل النشاط بيتكتب مباشرة).                                                |

| الموضوع         | Supabase المجاني                                                                                                                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| المساحة         | 500 ميجا لقاعدة البيانات (الخطوة 0 بتتأكد إن الداتا تكفي).                                                                                                                                                         |
| الذاكرة         | 500 ميجا رام، معالج مشترك.                                                                                                                                                                                         |
| الإيقاف         | المشروع بيتوقف لو مفيش أي نشاط أسبوع كامل. السيستم بيستخدم الداتابيز كل كام دقيقة، فده مش متوقع يحصل طول ما السيرفر صاحي.                                                                                          |
| النسخ الاحتياطي | مفيش نسخ تلقائي في الخطة المجانية، فالـ workflow الليلي (`db-backup.yml`) هو النسخة الوحيدة.                                                                                                                       |
| نسخة Postgres   | المشاريع الجديدة بنسخة أقدم من Railway (Railway عليه 18.3). النسخ بيشتغل من 18 لأقدم في الغالب، والخطوة 2 بتتأكد بالعدد.                                                                                           |
| طريقة الاتصال   | استخدم **Session pooler** (منفذ 5432 على عنوان `pooler.supabase.com`). الاتصال المباشر IPv6 بس وRender ما بيدعمش IPv6، و**Transaction pooler** (منفذ 6543) بيكسر `SET search_path` اللي السيستم بيستخدمه للعقارات. |

## الخطوة 0: حجم قاعدة البيانات الحالية (قراءة بس)

من Railway → خدمة Postgres → **Data → Query** (أو `psql` بالرابط):

```sql
SELECT pg_size_pretty(pg_database_size(current_database()));
```

- **أقل من 400 ميجا:** كمّل.
- **أكبر من كده:** Supabase المجاني مش هيكفي. البديل Neon (1 جيجا)، لكن خطته المجانية فيها 100 ساعة تشغيل في الشهر والسيرفر ده بيصحّيه طول اليوم، فهيخلص قبل آخر الشهر. اسألني قبلها.

## الخطوة 1: مشروع Supabase

1. افتح حساب على supabase.com و**New project**:
   - Region: **Central EU (Frankfurt)**.
   - Database password: باسورد قوي، واحفظه عندك (مش في الريبو).
2. **Connect** → **Session pooler** → انسخ الرابط. شكله:
   `postgresql://postgres.<project-ref>:<password>@aws-0-eu-central-1.pooler.supabase.com:5432/postgres`
3. **Database → Settings** → شوف **Pool size**. خلّي `DB_POOL_MAX` في Render أقل منه (القيمة الجاهزة 10).

## الخطوة 2: نسخة تجريبية من الداتا (من غير ما توقف حاجة)

**قبل** تشغيل Render (عشان السيرفر الجديد ما يعملش جداول فاضية قبل الداتا):

1. GitHub → الريبو → **Settings → Secrets and variables → Actions → New repository secret**:
   - `OLD_DATABASE_URL` = رابط Railway Postgres **العام** (Variables → `DATABASE_PUBLIC_URL`).
   - `NEW_DATABASE_URL` = رابط Supabase session pooler من الخطوة 1.
2. **Actions → DB Migrate (copy to new host) → Run workflow**، اكتب `COPY` وسيب clean مش متعلم.
3. الخطوة الأخيرة لازم تقول `OK: N tables, every row count matches`.
   رسايل زي `must be owner of schema public` عادية. لو ظهر `DIFF` أو جدول ناقص، ابعتلي اللوج.

الـ workflow ده بيقرا بس من Railway، وما بيرفعش أي ملف، واللوج فيه أسماء جداول وأعداد بس.

لو عندك أدوات PostgreSQL 18 على جهازك، نفس الكلام يدويًا:

```bash
pg_dump "$OLD_DATABASE_URL" --format=custom --no-owner --no-privileges --file=housing.dump
pg_restore --dbname "$NEW_DATABASE_URL" --no-owner --no-privileges housing.dump
scripts/db/compare-counts.sh --from "$OLD_DATABASE_URL" --to "$NEW_DATABASE_URL"
```

ملف `housing.dump` فيه بيانات السكان الحقيقية: امسحه بعد ما تخلص، وما ترفعوش على git (`*.dump` متجاهل في `.gitignore`).

## الخطوة 2 (بديل): من نسخة 9 نوفمبر اللي في الريبو

لو داتابيز Railway مش متاحة (الفترة التجريبية خلصت)، فيه نسخة كاملة في
`database/dumps/staff-housing.sql` من يوم 9 نوفمبر 2026 (حوالي 61 ميجا بعد
الاسترجاع، 202 جدول). أي حاجة اتسجلت بعدها مش موجودة فيها.

1. سر واحد بس في GitHub: `NEW_DATABASE_URL` = رابط Supabase session pooler.
2. **Actions → DB Migrate (copy to new host) → Run workflow**: اختار source
   `repo-dump-2026-11-09` واكتب `COPY`.
3. بيرفض لو مشروع Supabase فيه جداول السيستم بالفعل، عشان ما يخلطش الداتا.
   الخطوة الأخيرة لازم تقول `OK: 202 tables, every row count matches`.

بعدها كمّل من الخطوة 3، ومن الخطوة 5 كمّل من رقم 3 (مفيش Railway توقفه
ومفيش نسخة نهائية).

## الخطوة 3: السيرفر على Render

1. افتح حساب على render.com واربطه بـ GitHub.
2. **New → Blueprint** → اختار الريبو. هيقرا `render.yaml` ويعمل خدمة `sunrise-api`
   (Docker، Free، Frankfurt، فحص صحة على `/api/healthz`).
3. هيطلب قيم المتغيرات اللي `sync: false`. انسخها من Railway → خدمة الـ API → **Variables**،
   **ما عدا** `DATABASE_URL`:

   | المتغير                                                | القيمة                                                  |
   | ------------------------------------------------------ | ------------------------------------------------------- |
   | `DATABASE_URL`                                         | رابط Supabase session pooler                            |
   | `SESSION_SECRET`                                       | **نفس** قيمة Railway (عشان المستخدمين ما يتعملهمش خروج) |
   | `ALLOWED_ORIGINS`, `PORTAL_URL`, `GATE_SECRET`         | نفس Railway                                             |
   | `FIREBASE_SERVICE_ACCOUNT_JSON`                        | نفس Railway (إشعارات أندرويد)                           |
   | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_EMAIL` | نفس Railway                                             |
   | `SMTP_*`                                               | مزود بيقبل منفذ 2525، و`SMTP_PORT=2525`                 |

   لو في Railway متغيرات تانية مش في الجدول (غير `PORT` و`REDIS_URL`)، ضيفها في Render من **Environment**.
   `NODE_ENV`, `COOKIE_SECURE`, `NODE_OPTIONS`, `DB_POOL_MAX`, `DB_POOL_MIN` جاهزين في `render.yaml`.

4. استنى النشر. أول تشغيل بيعمل migrations على Supabase (آمنة على الداتا) وممكن ياخد كام دقيقة.
5. افتح `https://<render-domain>/api/healthz` (مثلاً `https://sunrise-api.onrender.com/api/healthz`)
   لازم يرجع `{"status":"ok"}`. لو رجع `"status":"error"` يبقى الاتصال بـ Supabase فيه مشكلة.

## الخطوة 4: منبّه عشان السيرفر ما ينامش

على **cron-job.org** (مجاني): **Create cronjob**

- URL: `https://<render-domain>/api/healthz`
- كل **10 دقايق**.

من غيره السيرفر هينام بعد 15 دقيقة، وتعليم الغرف للتنظيف نص الليل والتقارير المسائية والرجوع من الإجازة مش هيشتغلوا.

## الخطوة 5: التحويل النهائي (بالليل، والسيستم مش مستخدم)

1. **أوقف خدمة الـ API على Railway** (سيب Postgres شغال)، عشان ما يتكتبش حاجة جديدة في الداتابيز القديمة.
2. **Actions → DB Migrate → Run workflow**، اكتب `COPY` و**علّم clean**: بيمسح النسخة التجريبية وينسخ آخر داتا.
   لازم يخلص بـ `OK`.
3. Render → `sunrise-api` → **Manual Deploy → Restart service**، وافتح `/api/healthz`.
4. **Vercel:** غيّر عنوان Railway لعنوان Render في:
   - `artifacts/housing/vercel.json`، `artifacts/employee-portal/vercel.json`، و`vercel.json` في أول الريبو
     (`/api/:path*` و`/ws`). (هعملها في PR صغير أول ما يبقى معاك عنوان Render.)
   - المتغير `VITE_WS_URL = wss://<render-domain>` في مشروعي Vercel الاتنين، وبعدين **Redeploy**.
5. جرّب: دخول الأدمن والبورتال، ورسالة `[WS] connected` في الـ console، وإشعار تجريبي.
6. **واتساب:** اعمل ربط جديد بالـ QR.
7. **البريد:** من الإعدادات في النظام، غيّر منفذ SMTP لـ 2525 واعمل رسالة اختبار.
8. **النسخ الليلي:** غيّر سر `BACKUP_DATABASE_URL` لرابط Supabase.
   ⚠️ الـ workflow ده بيرفع ملف النسخة كـ artifact، والريبو **عام**، فأي حد عنده حساب GitHub يقدر ينزّله.
   ما تحطش السر ده غير لما الريبو يبقى خاص.
9. احذف سرّي `OLD_DATABASE_URL` و`NEW_DATABASE_URL` من GitHub.
10. سيب Railway Postgres أسبوع كاحتياطي، وبعدين امسح مشروع Railway.

**الرجوع لو حصلت مشكلة:** رجّع عنوان Railway في ملفات `vercel.json` و`VITE_WS_URL`، وشغّل خدمة الـ API على Railway تاني. أي حاجة اتكتبت على Supabase بعد التحويل مش هترجع لوحدها.
