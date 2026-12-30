/** An HR account handed out for one read, and what the read came back with. */
import { z } from "zod";
import { lt } from "drizzle-orm";
import { db, hrLinkRequestsTable, type HrLinkAccount } from "@workspace/db";
import { logger } from "../logger.js";
import { decryptSecret } from "../mfa.js";
import { KEEP_ANSWERS_MS } from "./bridge.js";
import { HrRowSchema } from "./employees.js";

let lastCleanup = 0;
/** Deletes answers older than a day; looks at most once an hour. */
export async function forgetOldAnswers(): Promise<void> {
  if (Date.now() - lastCleanup < 60 * 60 * 1000) return;
  lastCleanup = Date.now();
  await db
    .delete(hrLinkRequestsTable)
    .where(
      lt(hrLinkRequestsTable.createdAt, new Date(Date.now() - KEEP_ANSWERS_MS)),
    );
}

/** The account with its password readable; null when it cannot be read. */
export function openAccount(account: HrLinkAccount | null) {
  if (!account) return null;
  try {
    const { passwordEnc, ...rest } = account;
    return { ...rest, password: decryptSecret(passwordEnc) };
  } catch {
    // The server's key changed since the password was saved.
    logger.warn("[hr-link] a saved HR password cannot be read any more");
    return null;
  }
}

export const RequestId = z.number().int().positive();
const EmployeesBody = z.object({
  requestId: RequestId,
  employees: z.array(HrRowSchema).max(10000),
});
const TestBody = z.object({
  requestId: RequestId,
  test: z.object({
    total: z.number().int().nonnegative(),
    locations: z.array(z.string().max(200)).max(100),
  }),
});
const FailureBody = z.object({
  requestId: RequestId,
  branches: z
    .array(z.object({ name: z.string().max(200), number: z.string().max(20) }))
    .max(200)
    .optional(),
  errorCode: z.enum([
    "HR_UNREACHABLE",
    "HR_LOGIN_FAILED",
    "HR_LOGIN_PAGE",
    "HR_BRANCH",
    "HR_PASSWORD",
    "HR_UNEXPECTED",
    "HR_INCOMPLETE",
    "HR_SIGN_IN_FIRST",
  ]),
});

type Outcome = Partial<typeof hrLinkRequestsTable.$inferInsert>;

/** What HR answered, as it is kept with its request. */
export function readResult(body: unknown): {
  outcome: Outcome;
  /** Names of what was not accepted; the person waiting is told them too. */
  refused: string[] | null;
} {
  const has = (name: string) =>
    typeof body === "object" && body !== null && name in body;
  const check = <T extends z.ZodType>(
    schema: T,
    keep: (value: z.output<T>) => Outcome,
  ) => {
    const r = schema.safeParse(body);
    if (r.success) return { outcome: keep(r.data), refused: null };
    // "employees.Address": which field, not whose and not what was in it.
    const names = r.error.issues.map(
      (i) => i.path.filter((p) => typeof p === "string").join(".") || "answer",
    );
    const refused = [...new Set(names)].slice(0, 30);
    return {
      outcome: {
        status: "FAILED",
        errorCode: "HR_REFUSED",
        info: { refused },
      },
      refused,
    };
  };
  if (has("employees"))
    return check(EmployeesBody, ({ employees }) => ({
      status: "DONE",
      employees,
    }));
  if (has("test"))
    return check(TestBody, ({ test }) => ({ status: "DONE", info: { test } }));
  return check(FailureBody, ({ errorCode, branches }) => ({
    status: "FAILED",
    errorCode,
    info: { branches },
  }));
}
