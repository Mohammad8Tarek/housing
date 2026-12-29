/** What both sides of the HR Link API agree on (routes/hr-link*.ts). */
import { createHash } from "node:crypto";

/** The bridge asks every few seconds; quiet for longer means it is off. */
export const ONLINE_MS = 60_000;
/** A request nobody answered in this time has failed. */
export const READ_TIMEOUT_MS = 5 * 60_000;
/** Answers hold employee data, so they are deleted after a day. */
export const KEEP_ANSWERS_MS = 24 * 60 * 60_000;

/** Only the hash of a bridge key is stored. */
export const hashHrLinkKey = (key: string): string =>
  createHash("sha256").update(key).digest("hex");
