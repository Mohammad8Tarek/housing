#!/usr/bin/env node
/**
 * Sunrise Housing - HR Link bridge
 *
 * Runs on a computer in the hotel that can open the HR web system. Every few
 * seconds it asks Housing whether someone wants an employee read; if so it
 * signs in to HR with the account in its config file, reads the employees page
 * the way the browser does, and sends back the few fields Housing needs. It
 * only reads from HR, and the HR account never leaves this computer except to
 * sign in to HR itself.
 *
 *   node hr-link-bridge.cjs               run (leave it running)
 *   node hr-link-bridge.cjs --test 1234   try HR only; nothing goes to Housing
 *
 * Needs Node.js 20 or newer and nothing else. Setup: README.md.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const VERSION = "1.0.0";
const CONFIG_FILE = path.join(__dirname, "hr-link-bridge.config.json");
const EMPLOYEES_PAGE = "/Personal/Employee/Index";
const EMPLOYEES_READ = "/Personal/Employee/Employee_Read";
const PAGE_SIZE = 100;
const MAX_PAGES = 200;
const POLL_MS = 5_000;
const MAX_WAIT_MS = 60_000;
const TIMEOUT_MS = 30_000;

// Everything HR returns beyond these fields is dropped on this computer.
const FIELDS = [
  "EmployeeCode",
  "Name",
  "Arabic_Name",
  "LocationName",
  "DepartmentName",
  "PositionName",
  "LevelCode",
  "LevelName",
  "HiringDate",
  "HiringDateString",
  "Sex",
  "Gender",
  "Active",
];

/** A failure with a code Housing can explain to the person waiting. */
class HrError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
/** HR answered as it does to someone who is not signed in. */
class SignedOut extends Error {}

// ── Reading a login page ────────────────────────────────────────────────────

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

const isTextBox = (i) => ["text", "email", "tel", "number"].includes(i.type);
const isBranchName = (name) => /branch|location|company/i.test(name);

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
  const chosen = all.find((o) => "selected" in o) ?? all[0];
  return {
    name: attributes(attributesSource).name,
    value: chosen?.value ?? "",
    unanswered: !chosen || isPrompt(chosen),
    options: all.filter((o) => !isPrompt(o)),
  };
}

/** The form with a password box: where it goes and what it already holds. */
function findLoginForm(html) {
  for (const m of html.matchAll(
    /<form\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/form>/gi,
  )) {
    const inputs = inputsOf(m[2]);
    const password = inputs.find((i) => i.type === "password" && i.name);
    if (!password) continue;
    const boxes = inputs.filter(
      (i) => isTextBox(i) && i.name && !isBranchName(i.name),
    );
    const user =
      boxes.find((i) => /user|login|email|account/i.test(i.name)) ??
      boxes.find((i) => /name|code/i.test(i.name)) ??
      boxes[0];
    if (!user) continue;

    const fields = new Map();
    for (const i of inputs) {
      if (!i.name || fields.has(i.name)) continue;
      const ticks = i.type === "checkbox" || i.type === "radio";
      if (i.type === "hidden" || (ticks && "checked" in i))
        fields.set(i.name, i.value ?? (ticks ? "on" : ""));
    }
    const lists = [
      ...m[2].matchAll(
        /<select\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/select>/gi,
      ),
    ]
      .map((x) => readList(x[1], x[2]))
      .filter((l) => l.name);
    for (const l of lists) fields.set(l.name, l.value);
    return {
      action: attributes(m[1]).action || "",
      userField: user.name,
      passwordField: password.name,
      fields,
      lists,
      // A branch box that a script turns into a list, still empty.
      emptyBranchBox: inputs.find(
        (i) =>
          i.name &&
          isBranchName(i.name) &&
          (isTextBox(i) || i.type === "hidden") &&
          !i.value,
      )?.name,
      boxes: boxNames(m[2]),
    };
  }
  return null;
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
 * The boxes to add for the branch in the config file. Throws, before any
 * password is sent, when HR asks for a branch and the answer is not clear.
 */
function branchFields(form, branch, loginFields = {}) {
  const lists = form.lists.filter((l) => !(l.name in loginFields));
  const show = (options) =>
    options.map((o) => `\n  - ${o.text} (code: ${o.value})`).join("");
  const stop = (text) => {
    throw new HrError("HR_BRANCH", text);
  };

  if (String(branch ?? "").trim()) {
    const wanted = plain(branch);
    const found = lists.flatMap((l) =>
      l.options
        .filter((o) => plain(o.text) === wanted || plain(o.value) === wanted)
        .map((o) => ({ ...o, list: l.name })),
    );
    if (found.length === 1) return { [found[0].list]: found[0].value };
    if (found.length)
      stop(
        `more than one branch in HR fits "${branch}". Put the code in hr.branch:${show(found)}`,
      );
    const options = lists.flatMap((l) => l.options);
    if (options.length)
      stop(
        `HR has no branch called "${branch}". Put one of these in hr.branch, the name or the code:${show(options)}`,
      );
  }

  const open = lists.find((l) => l.unanswered);
  if (open?.options.length)
    stop(
      `HR asks for a branch. Put one of these in hr.branch, the name or the code:${show(open.options)}`,
    );
  const box =
    open?.name ??
    (form.emptyBranchBox in loginFields ? undefined : form.emptyBranchBox);
  if (box || (String(branch ?? "").trim() && !Object.keys(loginFields).length))
    stop(
      `the sign-in page does not carry its list of branches, so this program cannot pick one. Put the branch code in hr.loginFields${box ? `, under "${box}"` : ""}. Boxes in the form: ${form.boxes}`,
    );
  return {};
}

const hasPasswordBox = (html) =>
  inputsOf(html).some((i) => i.type === "password");
const pageToken = (html) =>
  inputsOf(html).find((i) => i.name === "__RequestVerificationToken")?.value;

// ── HR ──────────────────────────────────────────────────────────────────────

class HrClient {
  /**
   * @param {{url: string, username: string, password: string,
   *          branch?: string, loginFields?: Record<string, string>}} hr
   */
  constructor(hr) {
    this.hr = hr;
    this.base = new URL(hr.url);
    this.cookies = new Map();
    this.token = null;
    this.refused = false;
  }

  /** One page, following redirects but never to another computer. */
  async open(url, form, headers = {}) {
    let target = new URL(url, this.base);
    let body = form ? new URLSearchParams(form).toString() : undefined;
    for (let hop = 0; hop < 10; hop++) {
      if (target.hostname !== this.base.hostname)
        throw new HrError(
          "HR_UNEXPECTED",
          `HR sent us to another site (${target.hostname}); stopped`,
        );
      let res;
      try {
        res = await fetch(target, {
          method: body === undefined ? "GET" : "POST",
          redirect: "manual",
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: {
            ...headers,
            ...(this.cookies.size && {
              Cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
            }),
            ...(body !== undefined && {
              "Content-Type":
                "application/x-www-form-urlencoded; charset=UTF-8",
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
        const text = await res.text().catch(() => "");
        return { status: res.status, url: target, text };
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
        "HR refused this account. Correct the config file and start again",
      );
    this.token = null;
    this.cookies.clear();
    const first = await this.open(EMPLOYEES_PAGE);
    if (first.status >= 500)
      throw new HrError("HR_UNREACHABLE", `HR answered ${first.status}`);
    const form = findLoginForm(first.text);
    if (!form)
      throw new HrError(
        "HR_LOGIN_PAGE",
        `did not find a sign-in form this program can read. Boxes on the page: ${boxNames(first.text)}`,
      );
    const branch = branchFields(form, this.hr.branch, this.hr.loginFields);
    const fields = Object.fromEntries(form.fields);
    Object.assign(fields, branch, this.hr.loginFields, {
      [form.userField]: this.hr.username,
      [form.passwordField]: this.hr.password,
    });
    await this.open(new URL(form.action || first.url, first.url), fields);

    const page = await this.open(EMPLOYEES_PAGE);
    if (hasPasswordBox(page.text)) {
      this.refused = true;
      throw new HrError(
        "HR_LOGIN_FAILED",
        "HR refused this account. Check the username, the password and that the account belongs to this branch",
      );
    }
    this.token = pageToken(page.text) ?? null;
    if (page.status !== 200 || !this.token)
      throw new HrError(
        "HR_UNEXPECTED",
        `signed in, but the employees page did not open (${page.status})`,
      );
  }

  async readPage(page, code) {
    const res = await this.open(
      EMPLOYEES_READ,
      {
        page: String(page),
        pageSize: String(PAGE_SIZE),
        sort: "",
        group: "",
        filter: "",
        SrchDepartmentCode: "",
        srchQuickSearch: code ?? "",
        // Without this flag HR ignores the number and returns everyone.
        ...(code && { isQuickSearch: "true" }),
        __RequestVerificationToken: this.token,
      },
      { "X-Requested-With": "XMLHttpRequest" },
    );
    if (res.status >= 500)
      throw new HrError("HR_UNEXPECTED", `HR answered ${res.status}`);
    let data;
    try {
      data = JSON.parse(res.text);
    } catch {
      throw new SignedOut();
    }
    if (!Array.isArray(data?.Data) || !Number.isInteger(data.Total))
      throw new HrError("HR_UNEXPECTED", "HR's answer has changed its shape");
    return { total: data.Total, rows: data.Data.map(pick) };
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

  /** One employee (or none) by number, or everyone the account can see. */
  async employees(code) {
    if (!this.token) await this.signIn();
    try {
      return await this.readAll(code);
    } catch (err) {
      if (!(err instanceof SignedOut)) throw err;
    }
    await this.signIn();
    try {
      return await this.readAll(code);
    } catch (err) {
      if (err instanceof SignedOut)
        throw new HrError("HR_UNEXPECTED", "HR does not accept the request");
      throw err;
    }
  }
}

function pick(row) {
  const out = {};
  for (const k of FIELDS) if (row[k] != null) out[k] = row[k];
  out.EmployeeCode = String(row.EmployeeCode ?? "").trim();
  return out;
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
  if (!res.ok) throw new Error(`Housing answered ${res.status}`);
  return res.json();
}

const log = (...text) => console.log(new Date().toISOString(), ...text);

/** Handles one waiting request; false when there was none. */
async function runOnce(housing, hr) {
  const { request } = await callHousing(housing, "GET", "next");
  if (!request) return false;
  const answer = { requestId: request.id, propertyId: request.propertyId };
  try {
    answer.employees = await hr.employees(
      request.kind === "ONE" ? String(request.employeeCode) : undefined,
    );
    log(`request ${request.id}: ${answer.employees.length} employee(s)`);
  } catch (err) {
    answer.errorCode = err.code?.startsWith?.("HR_")
      ? err.code
      : "HR_UNEXPECTED";
    log(`request ${request.id} failed: ${err.message}`);
  }
  await callHousing(housing, "POST", "result", answer);
  return true;
}

// ── Start ───────────────────────────────────────────────────────────────────

function loadConfig(file = CONFIG_FILE) {
  let config;
  try {
    // Notepad may save the file with a byte order mark.
    config = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (err) {
    throw new Error(`Cannot read ${path.basename(file)}: ${err.message}`);
  }
  const { housing, hr } = config;
  for (const [name, value] of Object.entries({
    "housing.url": housing?.url,
    "housing.key": housing?.key,
    "hr.url": hr?.url,
    "hr.username": hr?.username,
    "hr.password": hr?.password,
  }))
    if (typeof value !== "string" || !value.trim())
      throw new Error(`${path.basename(file)}: "${name}" is empty`);
  const url = new URL(housing.url);
  if (
    url.protocol !== "https:" &&
    !["localhost", "127.0.0.1"].includes(url.hostname)
  )
    throw new Error("housing.url must start with https://");
  return config;
}

async function main() {
  const config = loadConfig();
  const hr = new HrClient(config.hr);

  const test = process.argv.indexOf("--test");
  if (test !== -1) {
    const code = process.argv[test + 1];
    if (!code) throw new Error("Usage: --test <employee number>");
    const [found] = await hr.employees(code);
    console.log(
      found
        ? `HR works. Employee ${code} was found${found.LocationName ? ` in "${found.LocationName}"` : ""}; fields with a value: ${FIELDS.filter((k) => found[k] !== undefined && found[k] !== "").join(", ")}`
        : `HR works, but it has no employee ${code} for this account.`,
    );
    return;
  }

  log(`HR Link bridge ${VERSION} is running. Leave this window open.`);
  let wait = POLL_MS;
  for (;;) {
    try {
      while (await runOnce(config.housing, hr));
      wait = POLL_MS;
    } catch (err) {
      wait = Math.min(wait * 2, MAX_WAIT_MS);
      log(`${err.message}. Trying again in ${wait / 1000} s`);
    }
    await new Promise((r) => setTimeout(r, wait));
  }
}

if (require.main === module)
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });

module.exports = { HrClient, findLoginForm, loadConfig, runOnce };
