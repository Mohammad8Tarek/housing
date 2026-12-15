import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import {
  hideInternalErrorDetails,
  redactInternalErrorBody,
} from "../hide-internal-errors";

describe("redactInternalErrorBody", () => {
  it("replaces detail text and drops stacks, keeping the reply's shape", () => {
    const { body, hidden } = redactInternalErrorBody(
      {
        success: false,
        error: 'relation "prop_3.rooms" does not exist',
        stack: "Error: at /app/dist/index.mjs:1:2",
        code: "X",
      },
      false,
    );
    expect(body).toEqual({
      success: false,
      error: "Internal server error",
      code: "X",
    });
    expect(hidden).toMatchObject({ error: expect.any(String) });
  });
  it("uses Arabic for Arabic clients and fills message when present", () => {
    const { body } = redactInternalErrorBody(
      { message: "Failed query: select 1", details: "x" },
      true,
    );
    expect(body).toEqual({ message: "حدث خطأ في السيرفر" });
  });
  it("leaves already generic and non-object bodies alone", () => {
    const generic = { success: false, message: "Internal server error" };
    expect(redactInternalErrorBody(generic, false)).toEqual({
      body: generic,
      hidden: null,
    });
    expect(redactInternalErrorBody("x", false).hidden).toBeNull();
  });
});

describe("hideInternalErrorDetails middleware", () => {
  let server: Server;
  let base: string;
  beforeAll(async () => {
    const app = express();
    app.use(hideInternalErrorDetails);
    app.get("/boom", (_req, res) => {
      res.status(500).json({ error: "duplicate key value violates x" });
    });
    app.get("/bad", (_req, res) => {
      res.status(400).json({ error: "Name is required" });
    });
    app.get("/gw", (_req, res) => {
      res.status(503).json({ error: "Queue unavailable" });
    });
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());

  it("hides the text of a 500 reply", async () => {
    const r = await fetch(`${base}/boom`);
    expect(r.status).toBe(500);
    expect(await r.json()).toEqual({ error: "Internal server error" });
  });
  it("keeps 4xx and 503 messages", async () => {
    expect(await (await fetch(`${base}/bad`)).json()).toEqual({
      error: "Name is required",
    });
    expect(await (await fetch(`${base}/gw`)).json()).toEqual({
      error: "Queue unavailable",
    });
  });
});
