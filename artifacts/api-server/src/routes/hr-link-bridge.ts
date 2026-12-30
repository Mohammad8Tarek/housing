/**
 * /api/hr-link/bridge — the calls the on-site bridge makes
 * (interfaces/hr-link-bridge): "is there something to read?" and "here is what
 * HR answered". It signs in with its property's key, and can neither read
 * profiles nor change them: a person reviews and saves its answers
 * (routes/hr-link.ts).
 */
import { Router } from "express";
import { and, asc, eq, gt, sql } from "drizzle-orm";
import { db, hrLinkRequestsTable, hrLinkTable } from "@workspace/db";
import { READ_TIMEOUT_MS, hashHrLinkKey } from "../lib/hr-link/bridge.js";
import {
  RequestId,
  forgetOldAnswers,
  openAccount,
  readResult,
} from "../lib/hr-link/result.js";
import { logger } from "../lib/logger.js";

const router: Router = Router();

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
  await forgetOldAnswers();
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

// POST /result — what HR answered to a request handed out above
router.post("/result", async (req, res): Promise<void> => {
  const id = RequestId.safeParse(req.body?.requestId);
  if (!id.success) {
    res.status(400).json({ error: "requestId is required" });
    return;
  }
  const { outcome, refused } = readResult(req.body);
  const [saved] = await db
    .update(hrLinkRequestsTable)
    .set(outcome)
    .where(
      and(
        eq(hrLinkRequestsTable.id, id.data),
        eq(hrLinkRequestsTable.propertyId, res.locals["propertyId"]),
        eq(hrLinkRequestsTable.status, "RUNNING"),
      ),
    )
    .returning({ id: hrLinkRequestsTable.id });
  if (!saved) {
    res.status(409).json({ error: "This request is not waiting any more" });
    return;
  }
  if (refused) {
    logger.warn({ refused }, "[hr-link] the bridge's answer was refused");
    res.status(400).json({ error: "Fields not accepted", refused });
    return;
  }
  res.json({ success: true });
});

export default router;
