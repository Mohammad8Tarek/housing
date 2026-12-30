/**
 * Reading HR from this server, without the program in the hotel: for sources
 * set to it (hr_link_sources.direct). The reading itself is the program's own
 * code (interfaces/hr-link-bridge), so there is one of it.
 */
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, hrLinkRequestsTable, type HrLinkAccount } from "@workspace/db";
import bridge from "../../../../../interfaces/hr-link-bridge/hr-link-bridge.cjs";
import { logger } from "../logger.js";
import { openOutside } from "./reach.js";
import { forgetOldAnswers, openAccount, readResult } from "./result.js";

/**
 * From the hotel the account stays inside its network. From here it would
 * cross the internet, so it is only sent encrypted.
 */
export const mayReadDirectly = (url: string): boolean =>
  new URL(url).protocol === "https:";

const MAX_BYTES = 30_000_000;

/** `fetch` for the HR site: internal addresses are refused. */
async function fetchOutside(url: URL, init: RequestInit): Promise<Response> {
  if (!mayReadDirectly(url.href)) throw new Error("not encrypted");
  try {
    const answer = await openOutside(url, {
      method: init.method,
      headers: init.headers as Record<string, string>,
      body: init.body as string | undefined,
      signal: init.signal ?? undefined,
      maxBytes: MAX_BYTES,
    });
    const headers = new Headers();
    for (let i = 0; i < answer.headers.length; i += 2)
      headers.append(answer.headers[i]!, answer.headers[i + 1]!);
    return new Response(
      [204, 205, 304].includes(answer.status)
        ? null
        : new Uint8Array(answer.body),
      { status: answer.status, headers },
    );
  } catch (cause) {
    throw new Error("cannot open the page", { cause });
  }
}

/** Accounts HR refused, so that a wrong password is not sent again and again. */
const refusedAccounts = new Set<string>();

/** Reads what a request asks for and keeps the answer with it. */
export async function readDirectly(
  request: {
    id: number;
    kind: string;
    employeeCode: string | null;
    account: HrLinkAccount;
  },
  fetchPage = fetchOutside,
): Promise<void> {
  try {
    await forgetOldAnswers();
    const account = openAccount(request.account);
    let answer: bridge.Answer;
    if (!account) answer = { errorCode: "HR_PASSWORD" };
    else {
      const id = createHash("sha256")
        .update(JSON.stringify(account))
        .digest("hex");
      const hr = new bridge.HrClient(account, fetchPage);
      // A test is a new try with the account, as in the program.
      hr.refused = request.kind !== "TEST" && refusedAccounts.has(id);
      answer = await bridge.answerRequest(request, () => hr);
      if (hr.refused) refusedAccounts.add(id);
      else refusedAccounts.delete(id);
    }
    const { outcome, refused } = readResult({
      requestId: request.id,
      ...answer,
    });
    if (refused) logger.warn({ refused }, "[hr-link] HR's answer was refused");
    await db
      .update(hrLinkRequestsTable)
      .set(outcome)
      .where(
        and(
          eq(hrLinkRequestsTable.id, request.id),
          eq(hrLinkRequestsTable.status, "RUNNING"),
        ),
      );
  } catch (err) {
    // The request then runs out of time on the screen.
    logger.error({ err }, "[hr-link] reading HR directly failed");
  }
}
