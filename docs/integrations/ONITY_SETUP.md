# Onity Door Locks — Setup Guide / دليل إعداد أقفال Onity

This system supports two door-lock vendors **per property**, selected in
**Settings → Door Locks (الأقفال)**:

| Provider            | `protocol` | Transport                                                                                                                  |
| ------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------- |
| **Hotek** (default) | `fidelio`  | Fidelio FIAS over the built-in TCP bridge (api-server listens on port 10006; the Hotek PMS Server connects in). Unchanged. |
| **Onity**           | `onity`    | Config-driven: either an outbound **FIAS** TCP connection, or an **HTTP/REST** API (OnPortal / DirectKey style).           |

Onity is built to be **ready before the hardware arrives** — bringing a real
encoder online is a configuration change in the UI, not a code change or a
redeploy. Hotek properties are completely unaffected by anything below.

النظام بيدعم مزوّدين للأقفال **لكل فندق على حدة**، بتختارهم من
**الإعدادات ← الأقفال**. مزوّد Hotek شغّال زي ما هو، وOnIty مجهّز بالكامل
ومربوط بالإعدادات بحيث لما يوصل الجهاز يبقى التفعيل مجرد ملء حقول — من غير أي
تعديل في الكود.

---

## 1. Choosing the provider / اختيار المزوّد

1. Open **Settings → Door Locks** and pick the property.
2. In the **Provider / المزوّد** dropdown choose **Onity**.
3. Fill **Host** and **Port** (the Onity PMS / encoder endpoint, or the host
   serving the REST API).
4. Pick the **Connection Mode / طريقة الاتصال**:
   - **FIAS (TCP connect)** — we dial `host:port` and speak Fidelio FIAS.
   - **HTTP / REST** — we POST to the Onity REST endpoints you provide.
5. **Save**. Then press **Check / فحص** to test reachability.

The access-control permission is `smart_locks`. A user needs
`smart_locks: view` to see the tab and `smart_locks: edit` to save/test.
`super_admin` / `system_admin` always have it.

---

## 2. FIAS-connect mode fields / حقول وضع FIAS

| Field                   | Config key         | Meaning                                | Default                                  |
| ----------------------- | ------------------ | -------------------------------------- | ---------------------------------------- |
| Timeout (ms)            | `timeoutMs`        | Wait for the `KA` acknowledgement      | `30000` (issue), `15000` (checkout)      |
| Encoder                 | `encoder`          | FIAS key-cutter / encoder code (`KC…`) | derived from Workstation (`WS1` → `KC1`) |
| Key Type — New (KTN)    | `keyTypeNew`       | Key type for a fresh check-in key      | `KTN`                                    |
| Key Type — Dup (KTD)    | `keyTypeDuplicate` | Key type for a duplicate key           | `KTD`                                    |
| Key Type — Delete (KTS) | `keyTypeDelete`    | Key type used on checkout              | `KTS`                                    |

> Leave a field blank to use the default shown. The defaults match Onity's
> OPERA/FIAS interface, so for a standard install you usually only need
> **Host**, **Port** and **Workstation**.

---

## 3. HTTP / REST mode fields / حقول وضع HTTP

| Field           | Config key     | Meaning                                             |
| --------------- | -------------- | --------------------------------------------------- |
| Issue URL       | `issueUrl`     | `POST` endpoint that cuts/issues a key              |
| Checkout URL    | `checkoutUrl`  | `POST` endpoint that cancels a room's keys          |
| Status URL      | `statusUrl`    | `GET` endpoint used by **Check** / status badge     |
| API Key Header  | `apiKeyHeader` | Header the key is sent in (default `Authorization`) |
| API Key Prefix  | `apiKeyPrefix` | Word before the key, e.g. `Bearer` (default none)   |
| API Key Env Var | `apiKeyEnv`    | **Name** of the server env var holding the key      |

### Request / response contract

`issue` POST body:

```json
{
  "action": "issue",
  "roomNumber": "101",
  "guestName": "Ahmed Ali",
  "checkOut": "2026-12-31",
  "duplicate": false,
  "jobNumber": "E-1234",
  "workstation": "WS1"
}
```

`checkout` POST body:

```json
{ "action": "checkout", "roomNumber": "101", "guestId": "1" }
```

A response is treated as success unless it is a non-2xx status or the JSON
body has `"success": false`. A card identifier is read from any of
`cardNumber` / `cardUid` / `card` when present.

---

## 4. The API key is never stored in the database / المفتاح لا يُخزَّن في قاعدة البيانات

For HTTP mode, the **value** of the Onity API key is **never** written to the
database or to the lock config. Only the _name_ of an environment variable is
stored (`apiKeyEnv`). At call time the server reads
`process.env[apiKeyEnv]`.

مفتاح الـ API نفسه **لا يُحفظ** في قاعدة البيانات إطلاقًا؛ بنخزّن **اسم**
متغيّر البيئة بس، والسيرفر بيقرأ القيمة من البيئة وقت الطلب.

To provision the key on the server:

1. In the UI set **API Key Env Var** to e.g. `ONITY_API_KEY`. Only names
   starting with `ONITY_`, `HOTEK_` or `LOCK_` (capital letters, digits and
   `_`) are accepted, so the config cannot point at another server secret.
   Changing this name or any of the URLs needs the `settings.edit` permission.
2. On the api-server host, set that environment variable to the real key
   (via your deployment's secret manager / environment configuration — not in
   source control), then restart api-server.
3. Press **Check** to confirm the status endpoint authenticates.

> If `statusUrl` / the key is missing, **Check** reports the endpoint as not
> reachable rather than erroring.

---

## 5. How it maps internally / الربط الداخلي

- Per-property row: `public.property_hotek_servers` (`protocol`, `host`,
  `port`, `workstation`, `config JSONB`).
- Dispatch: `artifacts/api-server/src/lib/lock-provider.ts`
  (`issueCardForProperty`, `checkoutForProperty`, `getLockStatus`,
  `getLockProtocol`).
- `fidelio` → existing `pms-server.ts` functions (Hotek, unchanged).
- `onity` → the Onity driver in `lock-provider.ts`.
- The raw FIAS **listener** (`startAllPmsServers`) only starts for
  `protocol = 'fidelio'` properties; Onity never opens an inbound socket.
- Routes: `hotek-config.ts` (config CRUD + `/test`), `smart-lock.ts`
  (issue/checkout/status).

---

## 6. Checklist for go-live / قائمة التفعيل عند وصول الجهاز

- [ ] Confirm the Onity interface type (FIAS vs REST) with the vendor.
- [ ] Set **Provider = Onity**, Host, Port, and Connection Mode.
- [ ] FIAS: set Workstation (and Encoder/key-types only if non-default).
- [ ] HTTP: set Issue/Checkout/Status URLs + API Key header/prefix/env name,
      and provision the env var on the server.
- [ ] Press **Check** → status shows connected.
- [ ] Issue one test key on a test room, then check it out.
