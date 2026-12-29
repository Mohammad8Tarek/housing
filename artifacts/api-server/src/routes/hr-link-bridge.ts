/**
 * /api/hr-link/bridge — the calls the on-site bridge makes
 * (interfaces/hr-link-bridge): "is there something to read?" and "here is what
 * HR answered". It signs in with its property's key, and can neither read
 * profiles nor change them: a person reviews and saves its answers
 * (routes/hr-link.ts).
 */
import { Router } from "express";
import { and, asc, eq, gt, lt, sql } from "drizzle-orm";
import { z } from "zod";
import {
  db,
  hrLinkRequestsTable,
  hrLinkTable,
  type HrLinkAccount,
} from "@workspace/db";
import {
  KEEP_ANSWERS_MS,
  READ_TIMEOUT_MS,
  hashHrLinkKey,
} from "../lib/hr-link/bridge.js";
import { HrRowSchema } from "../lib/hr-link/employees.js";
import { logger } from "../lib/logger.js";
import { decryptSecret } from "../lib/mfa.js";
import { validate } from "../middlewares/validate.js";

const router: Router = Router();

/** The account as the bridge needs it; null when it cannot be read. */
function openAccount(account: HrLinkAccount | null) {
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

let lastCleanup = 0;

router.use(async (req, res, next) => {
  const key = String(req.headers["x-hr-link-key"] ?? "").trim();
  // The key is 256 random bits, so looking its hash up is enough.
  const [link] = key
    ? await db
        .update(hrLinkTable)
        .set({
          lastSeenAt: new Date(),
          bridgeVersion: String(req.headers["x-hr-link-version"] ?? "").slice(
            0,
            20,
          ),
        })
        .where(eq(hrLinkTable.keyHash, hashHrLinkKey(key)))
        .returning({ propertyId: hrLinkTable.propertyId })
    : [];
  if (!link) {
    res.status(401).json({ error: "Unknown bridge key" });
    return;
  }
  res.locals["propertyId"] = link.propertyId;
  next();
});

// GET /next — the oldest waiting request, handed out once
router.get("/next", async (_req, res): Promise<void> => {
  const propertyId: number = res.locals["propertyId"];
  if (Date.now() - lastCleanup > 60 * 60 * 1000) {
    lastCleanup = Date.now();
    await db
      .delete(hrLinkRequestsTable)
      .where(
        lt(
          hrLinkRequestsTable.createdAt,
          new Date(Date.now() - KEEP_ANSWERS_MS),
        ),
      );
  }
  const waiting = db
    .select({ id: hrLinkRequestsTable.id })
    .from(hrLinkRequestsTable)
    .where(
      and(
        eq(hrLinkRequestsTable.propertyId, propertyId),
        eq(hrLinkRequestsTable.status, "PENDING"),
        gt(
          hrLinkRequestsTable.createdAt,
          new Date(Date.now() - READ_TIMEOUT_MS),
        ),
      ),
    )
    .orderBy(asc(hrLinkRequestsTable.id))
    .limit(1)
    .for("update", { skipLocked: true });
  const [request] = await db
    .update(hrLinkRequestsTable)
    .set({ status: "RUNNING" })
    .where(sql`${hrLinkRequestsTable.id} = (${waiting})`)
    .returning({
      id: hrLinkRequestsTable.id,
      kind: hrLinkRequestsTable.kind,
      employeeCode: hrLinkRequestsTable.employeeCode,
      account: hrLinkRequestsTable.account,
    });
  res.setHeader("Cache-Control", "no-store");
  if (!request) {
    res.json({ request: null });
    return;
  }
  const { account, ...rest } = request;
  const source = openAccount(account);
  // The account leaves the database with the hand-out.
  await db
    .update(hrLinkRequestsTable)
    .set({
      account: null,
      ...(!source && { status: "FAILED", errorCode: "HR_PASSWORD" }),
    })
    .where(eq(hrLinkRequestsTable.id, request.id));
  // propertyId goes back with the answer so that only this hotel's open
  // screens are told to refresh; the key alone decides whose answer it is.
  res.json({ request: source ? { ...rest, propertyId, source } : null });
});

// GET /alive — sent during a long read, when /next is not asked. The key check
// above has already noted it.
router.get("/alive", (_req, res) => {
  res.json({ success: true });
});

const ResultBody = z.union([
  z.object({
    requestId: z.number().int().positive(),
    employees: z.array(HrRowSchema).max(10000),
  }),
  z.object({
    requestId: z.number().int().positive(),
    test: z.object({
      total: z.number().int().nonnegative(),
      locations: z.array(z.string().max(200)).max(100),
    }),
  }),
  z.object({
    requestId: z.number().int().positive(),
    branches: z
      .array(
        z.object({ name: z.string().max(200), number: z.string().max(20) }),
      )
      .max(200)
      .optional(),
    errorCode: z.enum([
      "HR_UNREACHABLE",
      "HR_LOGIN_FAILED",
      "HR_LOGIN_PAGE",
      "HR_BRANCH",
      "HR_UNEXPECTED",
      "HR_INCOMPLETE",
    ]),
  }),
]);

// POST /result — what HR answered to a request handed out above
router.post(
  "/result",
  validate({ body: ResultBody }),
  async (req, res): Promise<void> => {
    const answer = req.body as z.output<typeof ResultBody>;
    const [saved] = await db
      .update(hrLinkRequestsTable)
      .set(
        "employees" in answer
          ? { status: "DONE", employees: answer.employees }
          : "test" in answer
            ? { status: "DONE", info: { test: answer.test } }
            : {
                status: "FAILED",
                errorCode: answer.errorCode,
                info: { branches: answer.branches },
              },
      )
      .where(
        and(
          eq(hrLinkRequestsTable.id, answer.requestId),
          eq(hrLinkRequestsTable.propertyId, res.locals["propertyId"]),
          eq(hrLinkRequestsTable.status, "RUNNING"),
        ),
      )
      .returning({ id: hrLinkRequestsTable.id });
    if (!saved) {
      res.status(409).json({ error: "This request is not waiting any more" });
      return;
    }
    res.json({ success: true });
  },
);

export default router;
