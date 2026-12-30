/**
 * Whether this server can open an HR site by itself, without the program in
 * the hotel. It opens the sign-in page and nothing else: no account is sent.
 *
 * The address comes from a person, so it may only lead out to the internet:
 * never to an internal address (also when a public name points at one), and
 * never on to another site.
 */
import { lookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";

export type ReachOutcome =
  /** The HR sign-in page opened */
  | "SIGN_IN_PAGE"
  /** Something answered, but not with a sign-in page */
  | "OTHER_ANSWER"
  /** It sends visitors to another site, which was not opened */
  | "OTHER_SITE"
  | "NO_ANSWER"
  | "REFUSED"
  | "UNKNOWN_HOST"
  | "BAD_CERTIFICATE"
  | "INTERNAL_ADDRESS";
export interface Reach {
  outcome: ReachOutcome;
  /** The HTTP status, when there was an answer */
  status: number | null;
  ms: number;
}

const TIMEOUT_MS = 15_000;
const MAX_BYTES = 1_000_000;

const internal = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const)
  internal.addSubnet(net, bits, "ipv4");
// Of IPv6 only the public range is let through; the rest is local or special.
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
// Ways to write an IPv4 address inside a public-looking IPv6 one.
const wrappedV4 = new BlockList();
wrappedV4.addSubnet("2001::", 32, "ipv6");
wrappedV4.addSubnet("2002::", 16, "ipv6");

export function isInternalAddress(ip: string): boolean {
  if (isIP(ip) === 4) return internal.check(ip, "ipv4");
  return !publicV6.check(ip, "ipv6") || wrappedV4.check(ip, "ipv6");
}

const failure = (code: string) => Object.assign(new Error(code), { code });

type Refuse = (ip: string) => boolean;

/** Looks a name up, and refuses it when any of its addresses is refused. */
const guardedLookup =
  (refuse: Refuse): NonNullable<http.RequestOptions["lookup"]> =>
  (host, options, done) => {
    lookup(host, { ...options, all: true }, (err, found) => {
      if (err) return done(err, "", 4);
      if (!found.length || found.some((a) => refuse(a.address)))
        return done(failure("INTERNAL_ADDRESS"), "", 4);
      // The connection uses this very answer, so a second one cannot differ.
      if (options.all) return done(null, found);
      done(null, found[0]!.address, found[0]!.family);
    });
  };

interface Answer {
  status: number;
  /** Name and value in turn, as they came */
  headers: string[];
  body: Buffer;
}
/** Opens one page, without following a redirect. */
export function openOutside(
  url: URL,
  {
    refuse = isInternalAddress,
    maxBytes,
    cut = false,
    ...request
  }: {
    refuse?: Refuse;
    maxBytes: number;
    /** A longer page: only its start, instead of a failure */
    cut?: boolean;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
): Promise<Answer> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  // An address needs no looking up, so it is checked here.
  if (isIP(host) && refuse(host))
    return Promise.reject(failure("INTERNAL_ADDRESS"));
  return new Promise((resolve, reject) => {
    const { body, ...options } = request;
    const req = (url.protocol === "https:" ? https : http).request(
      url,
      { ...options, agent: false, lookup: guardedLookup(refuse) },
      (res) => {
        const parts: Buffer[] = [];
        let size = 0;
        const end = () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.rawHeaders,
            body: Buffer.concat(parts),
          });
        res.on("data", (part: Buffer) => {
          parts.push(part);
          size += part.length;
          if (size <= maxBytes) return;
          if (cut) end();
          else reject(failure("TOO_BIG"));
          res.destroy();
        });
        res.on("end", end);
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

function outcomeOf(err: { code?: string; name?: string }): ReachOutcome {
  const code = String(err.code ?? "");
  if (code === "INTERNAL_ADDRESS") return code;
  if (/^(ENOTFOUND|EAI_AGAIN)$/.test(code)) return "UNKNOWN_HOST";
  if (/CERT|SELF_SIGNED|ALTNAME|UNABLE_TO/.test(code)) return "BAD_CERTIFICATE";
  if (/^(ECONNREFUSED|ECONNRESET|EPROTO|ERR_SSL.*)$/.test(code))
    return "REFUSED";
  return "NO_ANSWER";
}

/** Opens the sign-in page of the site at `address`. */
export async function reachSignInPage(
  address: string,
  refuse: Refuse = isInternalAddress,
): Promise<Reach> {
  const started = Date.now();
  const done = (outcome: ReachOutcome, status: number | null = null) => ({
    outcome,
    status,
    ms: Date.now() - started,
  });
  try {
    let url = new URL("/Login", address);
    const { hostname } = url;
    for (let hop = 0; hop < 5; hop++) {
      const answer = await openOutside(url, {
        refuse,
        maxBytes: MAX_BYTES,
        // Its start is enough to know the page by.
        cut: true,
        headers: { Accept: "text/html" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const at = answer.headers.findIndex((h) => /^location$/i.test(h));
      const location = at < 0 ? undefined : answer.headers[at + 1];
      if (answer.status >= 300 && answer.status < 400 && location) {
        url = new URL(location, url);
        if (url.hostname !== hostname || !/^https?:$/.test(url.protocol))
          return done("OTHER_SITE", answer.status);
        continue;
      }
      const isSignIn =
        answer.status === 200 &&
        /<input\b[^>]*\btype\s*=\s*["']?password/i.test(
          answer.body.toString("utf8"),
        );
      return done(isSignIn ? "SIGN_IN_PAGE" : "OTHER_ANSWER", answer.status);
    }
    return done("OTHER_ANSWER");
  } catch (err) {
    return done(outcomeOf(err as Error));
  }
}
