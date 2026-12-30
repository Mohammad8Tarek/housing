// The HR Link browser add-on (interfaces/hr-link-addon), from the page's side:
// putting its files together for the download, noticing that it is here, and
// asking it to read. It reads HR from this browser, which can open HR where the
// server cannot.
import { useEffect, useState } from "react";

/** Raise it with every change to the add-on or to the program's reading. */
export const ADDON_VERSION = "1.1.0";

export interface HrRequest {
  id: number;
  kind: "ONE" | "ALL" | "TEST";
  employeeCode: string | null;
  /** Only the address: read with the person's own sign-in to HR. */
  source: {
    url: string;
    username?: string;
    password?: string;
    branch?: string;
  };
}
/** What the server takes as an answer (api-server lib/hr-link/result.ts). */
export type HrAnswer = Record<string, unknown>;

/** The add-on's files: it may work on `housing` and read `sites` only. */
export async function addonFiles(
  housing: string,
  sites: string[],
): Promise<Record<string, string>> {
  const [background, content, program] = (
    await Promise.all([
      import("../../../../interfaces/hr-link-addon/background.js?raw"),
      import("../../../../interfaces/hr-link-addon/content.js?raw"),
      import("../../../../interfaces/hr-link-bridge/hr-link-bridge.cjs?raw"),
    ])
  ).map((file) => file.default) as [string, string, string];
  const manifest = {
    manifest_version: 3,
    name: "SUNRISE HR Link",
    description:
      "يجيب بيانات الموظف من سيستم الـ HR للهاوسنج / Reads an employee from HR for Housing",
    version: ADDON_VERSION,
    minimum_chrome_version: "116",
    permissions: ["cookies"],
    // Any port and both http and https: Chrome asks for that before it shows
    // the site's cookies.
    host_permissions: sites.map((site) => `*://${site}/*`),
    background: { service_worker: "background.js" },
    content_scripts: [
      {
        matches: [`${housing}/*`],
        js: ["content.js"],
        run_at: "document_start",
      },
    ],
  };
  // The program is written for Node.js; what it needs from there is only used
  // when it runs by itself.
  const reader = `const program = (() => {
const module = { exports: {} };
const require = Object.assign(() => ({}), { main: undefined });
${program.replace(/^#!.*/, "")}
return module.exports;
})();
`;
  return {
    "manifest.json": JSON.stringify(manifest, null, 2),
    "background.js": reader + background,
    "content.js": content,
  };
}

function crc32(bytes: Uint8Array): number {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

/** A zip of small text files, not compressed. */
export function zip(files: Record<string, string>): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array[] = [];
  const list: Uint8Array[] = [];
  let at = 0;
  const numbers = (...fields: [value: number, bytes: 2 | 4][]) =>
    Uint8Array.from(
      fields.flatMap(([value, bytes]) =>
        Array.from({ length: bytes }, (_, i) => (value >>> (8 * i)) & 255),
      ),
    );
  const text = new TextEncoder();
  for (const [name, body] of Object.entries(files)) {
    const [title, data] = [text.encode(name), text.encode(body)];
    // Version 2.0, UTF-8 names, stored, midnight on 1 January 2026.
    const about = numbers(
      [20, 2],
      [0x800, 2],
      [0, 2],
      [0, 2],
      [0x5c21, 2],
      [crc32(data), 4],
      [data.length, 4],
      [data.length, 4],
      [title.length, 2],
      [0, 2],
    );
    list.push(
      numbers([0x02014b50, 4], [20, 2]),
      about,
      numbers([0, 2], [0, 2], [0, 2], [0, 4], [at, 4]),
      title,
    );
    const entry = [numbers([0x04034b50, 4]), about, title, data];
    parts.push(...entry);
    at += entry.reduce((sum, p) => sum + p.length, 0);
  }
  const count = Object.keys(files).length;
  const listSize = list.reduce((sum, p) => sum + p.length, 0);
  const all = [
    ...parts,
    ...list,
    numbers(
      [0x06054b50, 4],
      [0, 2],
      [0, 2],
      [count, 2],
      [count, 2],
      [listSize, 4],
      [at, 4],
      [0, 2],
    ),
  ];
  const out = new Uint8Array(all.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const part of all) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export interface HrAddon {
  version: string;
  /** The HR sites it may read, like "hr.example.com" */
  sites: string[];
}

const tell = (message: object) =>
  window.postMessage({ to: "hr-link-addon", ...message }, location.origin);

function onMessage(handle: (data: any) => void) {
  const listener = ({ source, data }: MessageEvent) => {
    if (source === window && data?.from === "hr-link-addon") handle(data);
  };
  window.addEventListener("message", listener);
  return () => window.removeEventListener("message", listener);
}

/** The site of an address; null while it is not a whole one. */
export function siteOf(address: string): string | null {
  try {
    return new URL(address).hostname || null;
  } catch {
    return null;
  }
}

/** Whether the add-on may read this address. */
export const addonReads = (addon: HrAddon | null, address: string): boolean =>
  !!addon?.sites.includes(siteOf(address) ?? "");

/** Version 1.0.0 would try to sign in without an account. */
const usesOwnSignIn = (addon: HrAddon | null): boolean =>
  !!addon && addon.version !== "1.0.0";

/** How an address is read here; null when nothing here can. */
export type Way = "ADDON" | "PROGRAM" | "OWN_SIGN_IN";
export function wayToRead(
  address: string,
  addon: HrAddon | null,
  link: { mayUseAccount: boolean; online: boolean },
): Way | null {
  const reads = addonReads(addon, address);
  if (reads && link.mayUseAccount) return "ADDON";
  if (link.online) return "PROGRAM";
  return reads && usesOwnSignIn(addon) ? "OWN_SIGN_IN" : null;
}

/** The add-on in this browser, or null. */
export function useHrAddon(): HrAddon | null {
  const [addon, setAddon] = useState<HrAddon | null>(null);
  useEffect(() => {
    const stop = onMessage((data) => data.hello && setAddon(data.hello));
    tell({ hello: true });
    return stop;
  }, []);
  return addon;
}

/** Has the add-on read HR; the answer may also say why it could not. */
export const readWithAddon = (request: HrRequest) =>
  new Promise<HrAnswer>((resolve) => {
    const stop = onMessage((data) => {
      if (data.id !== request.id || !data.answer) return;
      stop();
      resolve(data.answer);
    });
    tell({ id: request.id, request });
  });
