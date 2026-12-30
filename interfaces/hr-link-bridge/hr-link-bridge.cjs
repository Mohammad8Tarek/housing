#!/usr/bin/env node
/**
 * Sunrise Housing - HR Link bridge
 *
 * Runs on a computer in the hotel that can open the HR web system. Every few
 * seconds it asks Housing whether someone wants an employee read; if so it
 * signs in to HR with the account Housing gives it for that one request, reads
 * the employee pages the way the browser does, and sends back the few fields
 * Housing needs. It only reads from HR, and writes no password anywhere.
 *
 *   node hr-link-bridge.cjs               run (leave it running)
 *   node hr-link-bridge.cjs --test 1234   try HR only; nothing goes to Housing
 *
 * Needs Node.js 20 or newer and nothing else. Setup: README.md.
 *
 * The browser add-on (interfaces/hr-link-addon) reads HR with this same code,
 * so what HrClient uses has to exist in a browser too.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const VERSION = "1.4.0";
/** One file per hotel: "hr-link-bridge.config.json", "….config.3.json"... */
const CONFIG_FILE = /^hr-link-bridge\.config.*\.json$/;
const LOGIN = "/Login";
const EMPLOYEES_PAGE = "/Personal/Employee/Index";
const EMPLOYEES_READ = "/Personal/Employee/Employee_Read";
const DIRECTORY = "/Common/GetEmployeesByUserPrivilege";
const INFO = "/WorkFlow/ChangeEmployeeDataRequest/GetEmployeeInfo";
const PROFILE = "/MyEmployee/MyProfile";
const CONTRACTS = "/MyEmployee/EmployeesSubContractsView_Read";
const CARD = "/Personal/Employee/Details";
/** Pages that may list what HR's marital status numbers mean. */
const REQUEST_PAGES = [
  "/WorkFlow/ChangeEmployeeDataRequest",
  "/WorkFlow/ChangeEmployeeDataRequest/Index",
];
const PAGE_SIZE = 100;
const MAX_PAGES = 200;
const POLL_MS = 5_000;
const MAX_WAIT_MS = 60_000;
const TIMEOUT_MS = 30_000;
const ALIVE_MS = 20_000;
/** Employees whose own pages are read at the same time. */
const AT_ONCE = 3;
const MAX_PHOTO_BYTES = 1_500_000;

// Everything HR returns beyond these fields is dropped on this computer.
const FIELDS = [
  "EmployeeCode",
  "Name",
  "Arabic_Name",
  "LocationName",
  "DepartmentName",
  "SectionName",
  "PositionName",
  "LevelCode",
  "LevelName",
  "HiringDate",
  "HiringDateString",
  "Active",
  "ContractExpireDate",
  "ContractDate",
  "ContractType",
  "BirthDate",
  "IdNumber",
  "Nationality",
  "Gender",
  "MaritalStatus",
  "Mobile",
  "Email",
  "Address",
  "Photo",
];

/** The ones the employees list itself carries. */
const LISTED = FIELDS.slice(0, FIELDS.indexOf("ContractExpireDate"));

/** A failure with a code Housing can explain to the person waiting. */
class HrError extends Error {
  /** @param {{name: string, number: string}[]} [branches] */
  constructor(code, message, branches) {
    super(message);
    this.code = code;
    this.branches = branches;
  }
}
/** HR sent no data, as it does to someone who is not signed in. */
class SignedOut extends Error {}

// ── Reading a page ──────────────────────────────────────────────────────────

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decodeHtml = (s) =>
  s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, dec, hex, name) => {
    if (dec) return String.fromCodePoint(Number(dec));
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    return ENTITIES[name.toLowerCase()] ?? all;
  });

const tagPattern = (name) =>
  new RegExp(`<${name}\\b((?:[^>"']|"[^"]*"|'[^']*')*)>`, "gi");

function attributes(source) {
  const out = {};
  const re = /([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  for (const m of source.matchAll(re))
    out[m[1].toLowerCase()] = decodeHtml(m[2] ?? m[3] ?? m[4] ?? "");
  return out;
}

const inputsOf = (html) =>
  [...html.matchAll(tagPattern("input"))].map((m) => {
    const a = attributes(m[1]);
    return { ...a, type: (a.type || "text").toLowerCase() };
  });

/** The boxes of a page by name and type, for a message; never what they hold. */
const boxNames = (html) =>
  [
    ...inputsOf(html).filter((i) => !["submit", "button"].includes(i.type)),
    ...[...html.matchAll(tagPattern("select"))].map((m) => ({
      ...attributes(m[1]),
      type: "list",
    })),
  ]
    .map((i) => `${i.name || i.id || "no name"} (${i.type})`)
    .join(", ") || "none";

/** A drop-down list with the choices a person could pick. */
function readList(attributesSource, inner) {
  const all = [
    ...inner.matchAll(/<option\b((?:[^>"']|"[^"]*"|'[^']*')*)>([^<]*)/gi),
  ].map((m) => {
    const a = attributes(m[1]);
    const text = decodeHtml(m[2]).replace(/\s+/g, " ").trim();
    return { ...a, text, value: a.value ?? text };
  });
  // "Choose a branch" is a prompt, not a choice.
  const isPrompt = (o) =>
    !o.value.trim() ||
    /^(\W*(select|choose)\b|[\s-]*(اختر|اختار))/i.test(o.text);
  return {
    name: `${attributes(attributesSource).name ?? ""} ${attributes(attributesSource).id ?? ""}`,
    options: all.filter((o) => !isPrompt(o)),
  };
}

/** Names as people type them: spaces, case and Arabic letter forms aside. */
const plain = (s) =>
  String(s)
    .normalize("NFKC")
    .replace(/[\u0640\u064B-\u0652\u200E\u200F]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/**
 * The number HR wants for the branch the account belongs to. Throws, before any
 * password is sent, when the answer is not clear.
 */
function branchNumber(html, branch) {
  const lists = [
    ...html.matchAll(
      /<select\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/select>/gi,
    ),
  ].map((m) => readList(m[1], m[2]));
  const list =
    lists.find((l) => /branch/i.test(l.name)) ??
    (lists.length === 1 ? lists[0] : undefined);
  const options = (list?.options ?? []).filter((o) => /^\d+$/.test(o.value));
  const wanted = plain(branch ?? "");
  const stop = (text, some = []) => {
    throw new HrError(
      "HR_BRANCH",
      text + some.map((o) => `\n  - ${o.text} (number: ${o.value})`).join(""),
      some.map((o) => ({ name: o.text, number: o.value })),
    );
  };

  const found = options.filter(
    (o) => plain(o.text) === wanted || o.value === wanted,
  );
  if (found.length === 1) return Number(found[0].value);
  if (found.length)
    stop(
      `more than one branch in HR is called "${branch}". Use its number:`,
      found,
    );
  if (options.length)
    stop(
      `${wanted ? `HR has no branch called "${branch}"` : "HR asks for a branch"}. Use one of these, the name or the number:`,
      options,
    );
  if (/^\d+$/.test(wanted)) return Number(wanted);
  return stop(
    `the sign-in page does not carry its list of branches. Use the branch's number, not its name. Boxes on the page: ${boxNames(html)}`,
  );
}

/** What a person sees on a page, in order: texts and the values in boxes. */
function visibleTexts(html) {
  const clean = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, "")
    // Of a list, only the chosen line is shown.
    .replace(
      /<option\b((?:[^>"']|"[^"]*"|'[^']*')*)>([^<]*)(?:<\/option>)?/gi,
      (_all, a, text) => ("selected" in attributes(a) ? ` ${text} ` : ""),
    );
  const out = [];
  const add = (text) => {
    const t = decodeHtml(text)
      .replace(/[\u0660-\u0669]/g, (d) => d.charCodeAt(0) - 0x0660)
      .replace(/[\s\u00a0]+/g, " ")
      .trim();
    if (t) out.push(t);
  };
  // Inline marks ("<b>*</b>") count as separate texts, as any other tag does.
  for (const m of clean.matchAll(
    /<(\/?[a-z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)/gi,
  )) {
    if (m[3]) add(m[3]);
    else if (m[1].toLowerCase() === "input") {
      const a = attributes(m[2]);
      if (/^(text|email|tel|number|date|)$/i.test(a.type ?? ""))
        add(a.value ?? "");
    }
  }
  return out;
}

/** The value next to a label, when it looks like what the label promises. */
function valueOf(texts, labels, looksRight) {
  const wanted = labels.map(plain);
  const bare = (t) => plain(t).replace(/[\s:*]+$/, "");
  for (let i = 0; i < texts.length; i++) {
    const [label, ...rest] = texts[i].split(":");
    const inline = rest.join(":").trim();
    if (inline && wanted.includes(bare(label)) && looksRight.test(inline))
      return inline;
    if (!wanted.includes(bare(texts[i]))) continue;
    // A lone ":" or "*" may stand between the two.
    const next = texts.slice(i + 1).find((t) => !/^[:*\s]+$/.test(t));
    if (next && looksRight.test(next)) return next;
  }
  return undefined;
}

const MARITAL =
  /^(single|unmarried|bachelor|married|divorced|widow|[أا]عزب|عزباء|[آا]نس[ةه]|متزوج|مطلق|[أا]رمل)/i;

const PROFILE_LABELS = {
  IdNumber: [
    ["Id Number", "National ID", "National Id Number", "الرقم القومي"],
    /^(\d{14}|(?=.*\d)(?=.*[A-Za-z])[A-Za-z0-9]{6,15})$/,
  ],
  BirthDate: [
    ["Birth Date", "Date of Birth", "تاريخ الميلاد"],
    /^\d{4}\/\d{1,2}\/\d{1,2}$/,
  ],
  Nationality: [["Nationality", "الجنسية"], /^[^\d]{2,40}$/],
  Gender: [
    ["Gender", "Sex", "النوع", "الجنس"],
    /^(male|female|ذكر|[أا]نث[ىي])$/i,
  ],
  MaritalStatus: [
    ["Marital Status", "Marital State", "Social Status", "الحالة الاجتماعية"],
    MARITAL,
  ],
  Mobile: [
    ["Mobile Number", "Mobile", "رقم الموبايل", "الموبايل", "رقم المحمول"],
    /\d{7}/,
  ],
};

const EMAIL_LABELS = [
  "EMail",
  "Email",
  "E-Mail",
  "البريد الإلكتروني",
  "الإيميل",
];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const unpadded = (code) =>
  String(code ?? "")
    .trim()
    .replace(/^0+(?=.)/, "");

/** Whether two records carry the same person's name. */
const sameName = (a, b) =>
  ["Name", "Arabic_Name"].some(
    (k) => a[k] && b[k] && plain(a[k]) === plain(b[k]),
  );

/** What a value looks like, without what it says: "9999-99-99". */
const shape = (v) =>
  String(v).slice(0, 40).replace(/\d/g, "9").replace(/\p{L}/gu, "a");

/** A contract's day, or nothing: HR's blank date is in the year 1 or 1900. */
const contractDay = (v) => {
  const day = dayOf(v);
  return day > "1950" ? day : undefined;
};

/** The contracts in HR's rows, and in words why none has an end. */
function readRows(rows) {
  const endOf = (row) =>
    Object.entries(row ?? {}).filter(([k]) =>
      /^contract.*(expir|end)/i.test(k),
    );
  const contracts = rows.map((row) => ({
    start: contractDay(row?.ContractDate),
    end: endOf(row)
      .map(([, v]) => contractDay(v))
      .find(Boolean),
    type: [row?.Contract_NameEN, row?.Contract_NameAR, row?.ContractName].find(
      (v) => v != null && String(v).trim(),
    ),
  }));
  const cells = rows.flatMap(endOf);
  const filled = cells.map(([, v]) => v).filter((v) => v != null && v !== "");
  const why = !rows.length
    ? "no rows"
    : contracts.some((c) => c.end)
      ? "only the end of an older contract"
      : !cells.length
        ? `no such column. Its columns: ${Object.keys(rows[0]).slice(0, 40).join(", ")}`
        : !filled.length
          ? "nothing recorded"
          : `a date this program cannot read (${shape(filled[0])})`;
  return { contracts, why };
}

/** The newest contract: by its start, or by its end where a start is missing. */
const newest = (contracts) =>
  contracts.reduce((best, c) => {
    if (!best) return c;
    const by =
      best.start && c.start && best.start !== c.start ? "start" : "end";
    return (c[by] ?? "") > (best[by] ?? "") ? c : best;
  }, undefined);

/**
 * What HR's numbers for the marital status mean, from a drop-down list of a
 * page: a plain one, or one a script fills from data in the page.
 */
function maritalNames(html) {
  const names = new Map();
  const add = (code, name) => {
    if (MARITAL.test(String(name).trim()))
      names.set(String(code).trim(), String(name).trim());
  };
  for (const m of html.matchAll(
    /<select\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/select>/gi,
  )) {
    const list = readList(m[1], m[2]);
    if (/marital|social/i.test(list.name))
      for (const o of list.options) add(o.value, o.text);
  }
  // {"Text":"Married","Value":"2"}, whatever the two are called.
  for (const [item] of html.matchAll(/\{[^{}]{1,300}\}/g)) {
    const values = [...item.matchAll(/:\s*(?:"((?:[^"\\]|\\.)*)"|(\d+))/g)].map(
      (m) => (m[1] === undefined ? m[2] : unescaped(m[1])),
    );
    const name = values.find((v) => MARITAL.test(v));
    const code = values.find((v) => /^\d{1,3}$/.test(v));
    if (name && code) add(code, name);
  }
  return names;
}

const unescaped = (text) => {
  try {
    return JSON.parse(`"${text}"`);
  } catch {
    return text;
  }
};

const hasPasswordBox = (html) =>
  inputsOf(html).some((i) => i.type === "password");
const pageToken = (html) =>
  inputsOf(html).find((i) => i.name === "__RequestVerificationToken")?.value;

// ── HR ──────────────────────────────────────────────────────────────────────

class HrClient {
  /**
   * @param {{url: string, branch?: string | number, username: string,
   *          password: string}} hr
   * @param {typeof fetch} [fetchPage] how pages are opened
   */
  constructor(hr, fetchPage = fetch) {
    this.hr = hr;
    this.fetchPage = fetchPage;
    this.base = new URL(hr.url);
    this.cookies = new Map();
    this.token = null;
    this.refused = false;
    /** What could not be read, by source: for --test and the log. */
    this.problems = new Map();
    /** Why a field of the last employee is empty, for --test. */
    this.why = {};
  }

  /** One page, following redirects but never to another computer. */
  async open(url, { form, json, headers = {}, binary = false } = {}) {
    let target = new URL(url, this.base);
    let body = json
      ? JSON.stringify(json)
      : form && new URLSearchParams(form).toString();
    for (let hop = 0; hop < 10; hop++) {
      if (target.hostname !== this.base.hostname)
        throw new HrError(
          "HR_UNEXPECTED",
          `HR sent us to another site (${target.hostname}); stopped`,
        );
      let res;
      try {
        res = await this.fetchPage(target, {
          method: body === undefined ? "GET" : "POST",
          redirect: "manual",
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: {
            ...headers,
            ...(this.cookies.size && {
              Cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
            }),
            ...(body !== undefined && {
              "Content-Type": json
                ? "application/json; charset=utf-8"
                : "application/x-www-form-urlencoded; charset=UTF-8",
            }),
          },
          body,
        });
      } catch (err) {
        throw new HrError(
          "HR_UNREACHABLE",
          `cannot open ${target.origin}: ${err.cause?.code ?? err.name}`,
        );
      }
      for (const line of res.headers.getSetCookie()) {
        const [pair, ...rest] = line.split(";");
        const eq = pair.indexOf("=");
        if (eq < 1) continue;
        const expired = rest.some((a) => {
          const [k, v = ""] = a.trim().split("=");
          return (
            (/^max-age$/i.test(k) && Number(v) <= 0) ||
            (/^expires$/i.test(k) && Date.parse(v) < Date.now())
          );
        });
        const name = pair.slice(0, eq).trim();
        if (expired) this.cookies.delete(name);
        else this.cookies.set(name, pair.slice(eq + 1).trim());
      }
      const location = res.headers.get("location");
      if (res.status < 300 || res.status > 399 || !location) {
        return binary
          ? {
              status: res.status,
              bytes: new Uint8Array(await res.arrayBuffer()),
            }
          : { status: res.status, text: await res.text().catch(() => "") };
      }
      await res.arrayBuffer().catch(() => {});
      target = new URL(location, target);
      if (res.status !== 307 && res.status !== 308) body = undefined;
    }
    throw new HrError("HR_UNEXPECTED", "HR keeps redirecting");
  }

  async signIn() {
    // A wrong password is sent once only: repeating it could lock the account.
    if (this.refused)
      throw new HrError(
        "HR_LOGIN_FAILED",
        "HR refused this account before. Correct it, or test it again",
      );
    this.token = null;
    this.cookies.clear();
    const first = await this.open(LOGIN);
    if (first.status >= 500)
      throw new HrError("HR_UNREACHABLE", `HR answered ${first.status}`);
    const token = pageToken(first.text);
    if (!hasPasswordBox(first.text) || !token)
      throw new HrError(
        "HR_LOGIN_PAGE",
        `the sign-in page is not the one this program knows. Boxes on the page: ${boxNames(first.text)}`,
      );
    const branch = branchNumber(first.text, this.hr.branch);
    const res = await this.open(LOGIN, {
      json: {
        SelectedBranchId: branch,
        UserName: this.hr.username,
        Password: this.hr.password,
        RedirectURL:
          inputsOf(first.text).find((i) => i.name === "RedirectURL")?.value ??
          "",
        __RequestVerificationToken: token,
      },
      headers: {
        "X-Requested-With": "XMLHttpRequest",
        // The page sends its token in a header too; these are its usual names.
        RequestVerificationToken: token,
        __RequestVerificationToken: token,
      },
    });
    if (res.status >= 500)
      throw new HrError("HR_UNREACHABLE", `HR answered ${res.status}`);
    let answer;
    try {
      answer = JSON.parse(res.text);
    } catch {
      this.refused = true;
      throw new HrError(
        "HR_LOGIN_PAGE",
        `HR did not understand the sign-in (${res.status})`,
      );
    }
    // The answer's Url is never opened or shown: for a first sign-in it can
    // carry the password.
    if (answer?.IsFirstLogin) {
      this.refused = true;
      throw new HrError(
        "HR_LOGIN_FAILED",
        "HR wants this account to change its password first. Sign in with it once in the browser first",
      );
    }
    if (answer?.Success !== true) {
      this.refused = true;
      throw new HrError(
        "HR_LOGIN_FAILED",
        `HR refused this account${answer?.Message ? ` ("${String(answer.Message).slice(0, 200)}")` : ""}. Check the username, the password and the branch`,
      );
    }

    await this.openEmployees(
      "HR_UNEXPECTED",
      "HR accepted the account but still shows the sign-in page",
    );
  }

  /** Opens the employees page, which the data requests take a token from. */
  async openEmployees(signedOutCode, signedOutMessage) {
    this.token = null;
    const page = await this.open(EMPLOYEES_PAGE);
    if (hasPasswordBox(page.text))
      throw new HrError(signedOutCode, signedOutMessage);
    this.token = pageToken(page.text) ?? null;
    if (page.status !== 200 || !this.token)
      throw new HrError(
        "HR_UNEXPECTED",
        `signed in, but the employees page did not open (${page.status})`,
      );
  }

  /** The answer to one of HR's data requests. */
  async data(url, form) {
    const res = await this.open(url, {
      ...(form && {
        form: { ...form, __RequestVerificationToken: this.token },
      }),
      headers: { "X-Requested-With": "XMLHttpRequest" },
    });
    if (res.status >= 500)
      throw new HrError("HR_UNEXPECTED", `HR answered ${res.status}`);
    try {
      return JSON.parse(res.text);
    } catch {
      throw Object.assign(
        new SignedOut(`HR answered ${res.status} without data`),
        { loginPage: hasPasswordBox(res.text) },
      );
    }
  }

  /** The list's row as HR sends it: only for the names of its columns. */
  async rawRow(code) {
    const data = await this.listPage(1, code);
    return data.Data.find((row) => String(row.EmployeeCode).trim() === code);
  }

  async readPage(page, code) {
    const data = await this.listPage(page, code);
    return { total: data.Total, rows: data.Data.map(listed) };
  }

  async listPage(page, code) {
    const data = await this.data(EMPLOYEES_READ, {
      page: String(page),
      pageSize: String(PAGE_SIZE),
      sort: "",
      group: "",
      filter: "",
      SrchDepartmentCode: "",
      srchQuickSearch: code ?? "",
      // Without this flag HR ignores the number and returns everyone.
      ...(code && { isQuickSearch: "true" }),
    });
    if (!Array.isArray(data?.Data) || !Number.isInteger(data.Total))
      throw new HrError("HR_UNEXPECTED", "HR's answer has changed its shape");
    return data;
  }

  async readAll(code) {
    const first = await this.readPage(1, code);
    if (code) {
      const found = first.rows.filter((r) => r.EmployeeCode === code);
      if (!found.length && first.total > first.rows.length)
        throw new HrError("HR_UNEXPECTED", "HR ignored the employee number");
      return found;
    }
    const byCode = new Map(first.rows.map((r) => [r.EmployeeCode, r]));
    const pages = Math.min(Math.ceil(first.total / PAGE_SIZE), MAX_PAGES);
    for (let page = 2; page <= pages; page++)
      for (const r of (await this.readPage(page)).rows)
        byCode.set(r.EmployeeCode, r);
    // Half a list must not look like a whole one.
    if (byCode.size !== first.total)
      throw new HrError(
        "HR_INCOMPLETE",
        `HR says ${first.total} employees but sent ${byCode.size}`,
      );
    return [...byCode.values()];
  }

  /**
   * Runs one of the extra reads. What it cannot read is left out and noted;
   * the employee still arrives with the rest.
   */
  async extra(source, employee, read) {
    const seen = (this.sources[source] ??= { worked: false, failedInRow: 0 });
    try {
      // Not allowed, or HR is struggling: do not ask hundreds of times more.
      if (seen.failedInRow >= 5) throw new Error(this.problems.get(source));
      const found = await read();
      Object.assign(seen, { worked: true, failedInRow: 0 });
      return found;
    } catch (err) {
      // It worked before, so the session has ended: sign in and start over.
      if (err instanceof SignedOut && err.loginPage && seen.worked) throw err;
      seen.failedInRow++;
      this.problems.set(source, err.message);
      if (employee) employee.Incomplete = true;
      return undefined;
    }
  }

  /** Mobile, email, contract end and photo address, for everyone at once. */
  async readDirectory() {
    const data = await this.data(DIRECTORY, { filter: "" });
    const rows = Array.isArray(data) ? data : data?.Data;
    if (!Array.isArray(rows)) throw new Error("not a list of employees");
    if (!rows.length) throw new Error("the list came back empty");
    return rows;
  }

  /** This employee's row of the directory. */
  findInDirectory(directory, employee) {
    const code = unpadded(employee.EmployeeCode);
    const names = [employee.Name, employee.Arabic_Name]
      .filter(Boolean)
      .map(plain);
    const hasCode = (row) =>
      Object.values(row).some((v) =>
        String(v ?? "")
          .split(/\D+/)
          .some((digits) => unpadded(digits) === code),
      );
    const hasName = (row) =>
      Object.values(row).some(
        (v) => typeof v === "string" && names.some((n) => plain(v).includes(n)),
      );
    // A department can have the same number, so the name has to agree too. It
    // may stand under another title, or together with the number.
    const withCode = directory.filter(hasCode);
    const row = withCode.find(hasName);
    if (row) return row;
    // Titles only, never what is in them.
    throw new Error(
      `this employee was not found in it (${directory.length} rows, ${withCode.length} with the number, ${directory.filter(hasName).length} with the name). Its columns: ${Object.keys(directory[0]).slice(0, 40).join(", ")}`,
    );
  }

  /** The employee's contracts, as the contracts tab in HR lists them. */
  async readContracts(code) {
    const data = await this.data(CONTRACTS, {
      sort: "",
      group: "",
      filter: "",
      employeeCode: code,
    });
    if (data?.Errors) throw new Error("HR answered with an error");
    const rows = Array.isArray(data) ? data : data?.Data;
    if (!Array.isArray(rows)) throw new Error("not a list of contracts");
    return rows;
  }

  /** The newest contract: when it starts and ends, and its type. */
  async readContract(employee, row) {
    const listed = readRows(row ? [row] : []);
    const rows = await this.extra("contracts", employee, () =>
      this.readContracts(employee.EmployeeCode),
    );
    // The tab first: of the same contract, it also has the type.
    const tab = readRows(rows ?? []);
    const contract = newest([...tab.contracts, ...listed.contracts]) ?? {};
    this.why.ContractExpireDate = `directory: ${row ? listed.why : "not read, see below"}; contracts tab: ${rows ? tab.why : "not read, see below"}`;
    return contract;
  }

  /**
   * The marital status in words. HR's data only has a number, so its meaning
   * comes from the profile page or from a list of choices elsewhere in HR.
   */
  async readMaritalStatus(employee, code, onProfile) {
    if (onProfile) return onProfile;
    if (code == null || !String(code).trim()) return undefined;
    this.marital ??= (async () => {
      const seen = [];
      for (const url of REQUEST_PAGES) {
        const page = await this.open(url).catch(() => null);
        const names = page?.status === 200 && maritalNames(page.text);
        if (names?.size) return names;
        seen.push(`${url}: ${page?.status ?? "no answer"}`);
      }
      this.problems.set(
        "marital status",
        `HR has it as a number, and no list of what the numbers mean (${seen.join(", ")})`,
      );
      return new Map();
    })();
    return (await this.marital).get(String(code).trim());
  }

  /** Email and photo address as the employee's card shows them. */
  async readCard(employee) {
    const page = await this.open(
      `${CARD}?id=${encodeURIComponent(employee.EmployeeCode)}`,
    );
    if (page.status !== 200) throw new Error(`HR answered ${page.status}`);
    const texts = visibleTexts(page.text);
    const names = [employee.Name, employee.Arabic_Name]
      .filter(Boolean)
      .map(plain);
    if (!texts.some((t) => names.some((n) => plain(t).includes(n))))
      throw new Error("the page does not show this employee's name");
    return {
      Email: valueOf(texts, EMAIL_LABELS, EMAIL),
      ImagePath: [...page.text.matchAll(tagPattern("img"))]
        .map((m) => attributes(m[1]).src ?? "")
        .find((src) => src.split("/").includes(employee.EmployeeCode)),
    };
  }

  /** Birth date and address. */
  async readInfo(employee) {
    const data = await this.data(
      `${INFO}?employeeCode=${encodeURIComponent(employee.EmployeeCode)}`,
    );
    const inner = data?.Data ?? data;
    const info = Array.isArray(inner) ? inner[0] : inner;
    if (!info || typeof info !== "object") throw new Error("no details in it");
    if ((info.Name || info.Arabic_Name) && !sameName(info, employee))
      throw new Error("it is about another employee");
    return info;
  }

  /** National ID, nationality and gender: HR only shows them on a page. */
  async readProfile(employee, birthDate) {
    const page = await this.open(
      `${PROFILE}?empCode=${encodeURIComponent(employee.EmployeeCode)}`,
    );
    if (page.status !== 200) throw new Error(`HR answered ${page.status}`);
    const texts = visibleTexts(page.text);
    const found = {};
    for (const [field, [labels, looksRight]] of Object.entries(PROFILE_LABELS))
      found[field] = valueOf(texts, labels, looksRight);
    // HR may show the account's own profile instead of the one asked for:
    // nobody may get another person's national ID.
    const names = [employee.Name, employee.Arabic_Name]
      .filter(Boolean)
      .map(plain);
    if (!texts.some((t) => names.some((n) => plain(t).includes(n))))
      throw new Error("the page does not show this employee's name");
    const day = dayOf(birthDate);
    if (day && found.BirthDate && day !== dayOf(found.BirthDate))
      throw new Error("the page shows another birth date than HR's data");
    if (!found.IdNumber)
      this.problems.set(
        "national ID",
        `not found on the profile page of at least one employee. Boxes on the page: ${boxNames(page.text)}`,
      );
    return found;
  }

  async readPhoto(employee, address) {
    // HR gives the address as seen from its own server; only the path counts.
    const { pathname } = new URL(String(address), this.base);
    // Anyone without a photo gets a shared picture from elsewhere.
    if (!pathname.split("/").includes(employee.EmployeeCode)) {
      this.why.Photo = "HR shows its shared picture, not one of their own";
      return undefined;
    }
    const { status, bytes } = await this.open(pathname, { binary: true });
    if (status === 404) {
      this.why.Photo = "HR has no file for it";
      return undefined;
    }
    if (status !== 200) throw new Error(`HR answered ${status}`);
    const type = imageType(bytes);
    if (!type) throw new Error("not a PNG, JPEG or WebP picture");
    if (bytes.length > MAX_PHOTO_BYTES) throw new Error("the file is too big");
    let text = "";
    for (const byte of bytes) text += String.fromCharCode(byte);
    return `data:image/${type};base64,${btoa(text)}`;
  }

  /** Adds what the employees list does not carry. Photos only for one. */
  async addDetails(employees, withPhoto) {
    if (!employees.length) return;
    this.sources = {};
    this.problems.clear();
    this.why = {};
    this.marital = null;
    const directory = await this.extra("directory", null, () =>
      this.readDirectory(),
    );
    const add = async (e) => {
      const row =
        directory &&
        (await this.extra("directory", e, async () =>
          this.findInDirectory(directory, e),
        ));
      if (!row) e.Incomplete = true;
      const info = await this.extra("details", e, () => this.readInfo(e));
      const profile = await this.extra("profile page", e, () =>
        this.readProfile(e, info?.BirthDate),
      );
      const set = (field, ...values) => {
        const value = values.find((v) => v != null && String(v).trim());
        if (value != null) e[field] = value;
      };
      const contract = await this.readContract(e, row);
      set("ContractExpireDate", contract.end);
      set("ContractDate", contract.start);
      set("ContractType", contract.type);
      set("Email", row?.Email);
      set("Mobile", row?.Mobile, info?.Mobile, profile?.Mobile);
      set("BirthDate", info?.BirthDate, dayOf(profile?.BirthDate));
      set("Address", info?.ArabicFullAddress, info?.EngFullAddress);
      set("IdNumber", profile?.IdNumber);
      set("Nationality", profile?.Nationality);
      set("Gender", profile?.Gender);
      set(
        "MaritalStatus",
        await this.readMaritalStatus(
          e,
          info?.MaritalCode,
          profile?.MaritalStatus,
        ),
      );
      if (!withPhoto) return;
      let image = row?.ImagePath;
      if (!e.Email || !image) {
        const card = await this.extra("card", e, () => this.readCard(e));
        set("Email", card?.Email);
        image ||= card?.ImagePath;
      }
      if (image)
        set(
          "Photo",
          await this.extra("photo", e, () => this.readPhoto(e, image)),
        );
      else this.why.Photo = "HR gives no address for one";
    };
    const waiting = [...employees];
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        for (let e; (e = waiting.shift()); ) await add(e);
      }),
    );
  }

  async read(code) {
    const employees = await this.readAll(code);
    await this.addDetails(employees, code !== undefined);
    return employees;
  }

  /** Signs in and looks at the first page: how many people, and where. */
  async test() {
    await this.signIn();
    const { total, rows } = await this.readPage(1);
    return {
      total,
      locations: [...new Set(rows.map((r) => r.LocationName).filter(Boolean))],
    };
  }

  /** One employee (or none) by number, or everyone the account can see. */
  async employees(code) {
    if (!this.token) await this.signIn();
    try {
      return await this.read(code);
    } catch (err) {
      if (!(err instanceof SignedOut)) throw err;
    }
    await this.signIn();
    try {
      return await this.read(code);
    } catch (err) {
      if (err instanceof SignedOut)
        throw new HrError("HR_UNEXPECTED", "HR does not accept the request");
      throw err;
    }
  }
}

/** A row of the employees list, without everything Housing does not need. */
function listed(row) {
  const out = {};
  for (const k of LISTED) if (row[k] != null) out[k] = row[k];
  out.EmployeeCode = String(row.EmployeeCode ?? "").trim();
  return out;
}

/**
 * "/Date(ms)/" (midnight in Egypt), "2001/2/3", "03/02/2001" (day first, as HR
 * writes it) or an ISO date, with or without a time, as YYYY-MM-DD.
 */
function dayOf(value) {
  const text = String(value ?? "").trim();
  const ms = /^\/Date\((-?\d+)/.exec(text)?.[1];
  // Midnight in Egypt is 21:00 or 22:00 UTC the day before.
  if (ms)
    return new Date(Number(ms) + 3 * 3_600_000).toISOString().slice(0, 10);
  const [, y, m, d] =
    /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?!\d)/.exec(text) ?? [];
  const [, d2, m2, y2] =
    /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?!\d)/.exec(text) ?? [];
  const day = [y ?? y2, m ?? m2, d ?? d2]
    .map((part) => part?.padStart(2, "0"))
    .join("-");
  return Number.isNaN(Date.parse(day)) ? undefined : day;
}

const today = () => new Date().toISOString().slice(0, 10);

/** By content: HR may call a JPEG "0.png". */
function imageType(bytes) {
  const start = String.fromCharCode(...bytes.subarray(0, 12));
  if (start.startsWith("\x89PNG")) return "png";
  if (start.startsWith("\xff\xd8\xff")) return "jpeg";
  if (start.startsWith("RIFF") && start.endsWith("WEBP")) return "webp";
  return null;
}

// ── Housing ─────────────────────────────────────────────────────────────────

async function callHousing(housing, method, name, body) {
  const res = await fetch(new URL(`/api/hr-link/bridge/${name}`, housing.url), {
    method,
    // The key must not follow a redirect to another site.
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      "x-hr-link-key": housing.key,
      "x-hr-link-version": VERSION,
      ...(body && { "Content-Type": "application/json" }),
    },
    body: body && JSON.stringify(body),
  });
  if (res.status === 401)
    throw new Error("Housing refused the key. Make a new one in Settings");
  if (!res.ok) {
    // Names of fields only; Housing never sends back what was in them.
    const { refused } = await res.json().catch(() => ({}));
    throw new Error(
      `Housing answered ${res.status}${Array.isArray(refused) ? `. It did not accept: ${refused.join(", ")}` : ""}`,
    );
  }
  return res.json();
}

const log = (...text) => console.log(new Date().toISOString(), ...text);

/** One signed-in client per account, so that not every read signs in. */
const clients = new Map();
function clientFor(source, fresh) {
  const id = JSON.stringify(source);
  // A test is a new attempt with the account; other reads never repeat one
  // that HR refused.
  if (fresh || !clients.has(id)) {
    if (clients.size > 20) clients.clear();
    clients.set(id, new HrClient(source));
  }
  return clients.get(id);
}

/** What HR answers to a request, or the code of what went wrong. */
async function answerRequest(request, openClient, note = () => {}) {
  try {
    const hr = openClient();
    if (request.kind === "TEST") {
      const test = await hr.test();
      note(`request ${request.id}: the HR account works`);
      return { test };
    }
    const employees = await hr.employees(
      request.kind === "ONE" ? String(request.employeeCode) : undefined,
    );
    note(`request ${request.id}: ${employees.length} employee(s)`);
    for (const [source, problem] of hr.problems)
      note(`  not everything was read (${source}): ${problem}`);
    return { employees };
  } catch (err) {
    note(`request ${request.id} failed: ${err.message}`);
    return {
      errorCode: err.code?.startsWith?.("HR_") ? err.code : "HR_UNEXPECTED",
      ...(err.branches?.length && { branches: err.branches }),
    };
  }
}

/** Handles one waiting request; false when there was none. */
async function runOnce(housing) {
  const { request } = await callHousing(housing, "GET", "next");
  if (!request) return false;
  // Reading everyone takes minutes; Housing must not think we stopped.
  const alive = setInterval(
    () => callHousing(housing, "GET", "alive").catch(() => {}),
    ALIVE_MS,
  );
  const answer = request.source
    ? await answerRequest(
        request,
        () => clientFor(request.source, request.kind === "TEST"),
        log,
      )
    : { errorCode: "HR_UNEXPECTED" };
  clearInterval(alive);
  await callHousing(housing, "POST", "result", {
    requestId: request.id,
    propertyId: request.propertyId,
    ...answer,
  });
  return true;
}

// ── Start ───────────────────────────────────────────────────────────────────

/** The config files next to this program, each checked. */
function loadConfigs(folder = __dirname) {
  const files = fs.readdirSync(folder).filter((f) => CONFIG_FILE.test(f));
  if (!files.length)
    throw new Error(
      "No hr-link-bridge.config.json here. Download it from Housing > Settings > HR Employees and put it next to this program",
    );
  return files.map((file) => {
    let config;
    try {
      const text = fs.readFileSync(path.join(folder, file), "utf8");
      // Notepad may save the file with a byte order mark.
      config = JSON.parse(text.replace(/^\uFEFF/, ""));
    } catch (err) {
      throw new Error(`Cannot read ${file}: ${err.message}`);
    }
    return { file, ...config };
  });
}

/** Stops when one of these is missing from the config. */
function need(config, part, names) {
  for (const name of names)
    if (!String(config[part]?.[name] ?? "").trim())
      throw new Error(`${config.file}: "${part}.${name}" is empty`);
}

/** What was read about one employee, without showing it. */
function describe(e, { problems, why }) {
  const what = (field) => {
    const v = String(e[field] ?? "").trim();
    if (!v) return `empty${why[field] ? ` (${why[field]})` : ""}`;
    if (field === "ContractExpireDate")
      return v >= today()
        ? "read, and it is still ahead"
        : "read, but it has passed: Housing shows it and does not save it";
    if (field === "Photo") return `picture, ${Math.round(v.length / 1365)} KB`;
    if (field === "IdNumber" || field === "Mobile")
      return `${v.replace(/\D/g, "").length} digits`;
    return "read";
  };
  return [
    `HR works. Employee ${e.EmployeeCode} was found${e.LocationName ? ` in "${e.LocationName}"` : ""}.`,
    ...FIELDS.slice(1).map((f) => `  ${f.padEnd(20)} ${what(f)}`),
    ...[...problems].map(([s, p]) => `Could not read the ${s}: ${p}`),
    ...(problems.size
      ? []
      : ["Every source answered: what is empty here is empty in HR."]),
  ].join("\n");
}

/**
 * The names of everything HR has about an employee, with no values: for
 * choosing what else to bring.
 */
async function fieldNames(hr, code) {
  if (!hr.token) await hr.signIn();
  const list = await hr.rawRow(code);
  const e = listed(list);
  const names = (row) =>
    Object.entries(row ?? {})
      .map(([k, v]) =>
        v == null || typeof v === "object" || String(v).trim() === ""
          ? `${k} (empty)`
          : k,
      )
      .join(", ");
  // On a page only the titles next to the data, never the data.
  const titles = (html) =>
    [
      ...new Set(
        [...html.matchAll(/<(label|th|dt)\b[^>]*>([\s\S]*?)<\/\1>/gi)]
          .map((m) => visibleTexts(m[2]).join(" "))
          .filter((t) => t && t.length < 60 && !/\d{3}/.test(t)),
      ),
    ].join(", ");
  const id = encodeURIComponent(code);
  const page = async (url) => {
    const res = await hr.open(url);
    if (res.status !== 200) throw new Error(`HR answered ${res.status}`);
    return `titles: ${titles(res.text)}\n  boxes: ${boxNames(res.text)}`;
  };
  const sources = {
    "Employees list": async () => names(list),
    Directory: async () =>
      names(hr.findInDirectory(await hr.readDirectory(), e)),
    Details: async () => names(await hr.readInfo(e)),
    Contracts: async () => {
      const rows = await hr.readContracts(code);
      return `${rows.length} rows. ${names(rows[0])}`;
    },
    "Profile page": () => page(`${PROFILE}?empCode=${id}`),
    "Employee card": () => page(`${CARD}?id=${id}`),
  };
  const out = [];
  for (const [source, read] of Object.entries(sources))
    out.push(
      `${source}:\n  ${await read().catch((err) => `not read: ${err.message}`)}`,
    );
  return out.join("\n\n");
}

async function tryHr(configs, code) {
  if (!code) throw new Error("Usage: --test <employee number>");
  // Only for a try before Housing holds the account.
  const config = configs.find((c) => c.hr);
  if (!config) throw new Error('No config file here has an "hr" part to test');
  need(config, "hr", ["url", "username", "password"]);
  const hr = new HrClient(config.hr);
  const [found] = await hr.employees(code);
  if (!found)
    return console.log(
      `HR works, but it has no employee ${code} for this account.`,
    );
  console.log(`HR Link bridge ${VERSION}\n${describe(found, hr)}`);
  console.log(
    `\nThe names of everything HR has about them, without the data itself:\n\n${await fieldNames(hr, code)}`,
  );
}

async function serve({ file, housing }) {
  let wait = POLL_MS;
  for (;;) {
    try {
      while (await runOnce(housing));
      wait = POLL_MS;
    } catch (err) {
      wait = Math.min(wait * 2, MAX_WAIT_MS);
      log(`${file}: ${err.message}. Trying again in ${wait / 1000} s`);
    }
    await new Promise((r) => setTimeout(r, wait));
  }
}

async function main() {
  const configs = loadConfigs();
  const [mode, code] = process.argv.slice(2);
  if (mode === "--test") return tryHr(configs, code);

  for (const config of configs) {
    need(config, "housing", ["url", "key"]);
    const { protocol, hostname } = new URL(config.housing.url);
    if (protocol !== "https:" && !["localhost", "127.0.0.1"].includes(hostname))
      throw new Error(`${config.file}: housing.url must start with https://`);
  }
  log(`HR Link bridge ${VERSION} is running. Leave this window open.`);
  await Promise.all(configs.map(serve));
}

if (require.main === module)
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });

module.exports = {
  HrClient,
  answerRequest,
  describe,
  fieldNames,
  loadConfigs,
  runOnce,
};
