import { beforeEach, describe, expect, it, vi } from "vitest";

const state = { lockFree: true, failConnect: false };
const queries: string[] = [];
const release = vi.fn();

vi.mock("@workspace/db", () => ({
  pool: {
    connect: async () => {
      if (state.failConnect) throw new Error("db down");
      return {
        query: async (sql: string) => {
          queries.push(sql);
          if (sql.includes("pg_try_advisory_xact_lock"))
            return { rows: [{ ok: state.lockFree }] };
          return { rows: [] };
        },
        release,
      };
    },
  },
}));

const { runExclusive } = await import("../cron-lock");

beforeEach(() => {
  state.lockFree = true;
  state.failConnect = false;
  queries.length = 0;
  release.mockClear();
});

describe("runExclusive", () => {
  it("runs the job when this instance gets the lock, then frees it", async () => {
    const job = vi.fn(async () => {});
    await runExclusive("job-a", job, { minHoldMs: 0 });
    expect(job).toHaveBeenCalledTimes(1);
    expect(queries[0]).toBe("BEGIN");
    expect(queries.at(-1)).toBe("ROLLBACK");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("skips the tick when another instance holds the lock", async () => {
    state.lockFree = false;
    const job = vi.fn(async () => {});
    await runExclusive("job-a", job, { minHoldMs: 0 });
    expect(job).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("frees the lock even when the job throws", async () => {
    await expect(
      runExclusive(
        "job-a",
        async () => {
          throw new Error("boom");
        },
        { minHoldMs: 0 },
      ),
    ).rejects.toThrow("boom");
    expect(queries.at(-1)).toBe("ROLLBACK");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("still runs the job when the database can't be asked", async () => {
    state.failConnect = true;
    const job = vi.fn(async () => {});
    await runExclusive("job-a", job, { minHoldMs: 0 });
    expect(job).toHaveBeenCalledTimes(1);
  });

  it("holds the lock for the minimum time", async () => {
    const started = Date.now();
    await runExclusive("job-a", async () => {}, { minHoldMs: 60 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(55);
  });
});
