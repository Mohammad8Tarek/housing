/** Who receives live updates, over real sockets on this machine. */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";

vi.mock("@workspace/db", () => ({
  pool: { query: vi.fn() },
  withTenant: vi.fn(),
  profilePortalAccountsTable: {},
}));
vi.mock("../pms-server.js", () => ({ registerHotekBridge: vi.fn() }));

process.env["SESSION_SECRET"] = "test-secret";

let server: Server;
let ws: typeof import("../websocket.js");
let token: typeof import("../ws-auth-token.js");

/** An open screen of `userId` on `propertyId`, collecting what it is sent. */
async function screen(userId: number, propertyId: number) {
  const t = token.createWsAuthToken({
    userId,
    propertyId,
    username: `u${userId}`,
    isSystemAdmin: false,
  });
  const { port } = server.address() as AddressInfo;
  const socket = new WebSocket(
    `ws://127.0.0.1:${port}/ws?propertyId=${propertyId}&token=${t}`,
  );
  const got: any[] = [];
  let closed = false;
  socket.on("close", () => (closed = true));
  await new Promise<void>((resolve, reject) => {
    socket.on("error", reject);
    socket.on("message", (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.type === "connected") resolve();
      else got.push(msg);
    });
  });
  return { got, socket, isClosed: () => closed };
}
const settle = () => new Promise((r) => setTimeout(r, 100));

beforeAll(async () => {
  ws = await import("../websocket.js");
  token = await import("../ws-auth-token.js");
  server = createServer();
  ws.initWebSocket(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
});
afterAll(() => {
  ws.closeWebSocket();
  server.close();
});

it("keeps every tab of a user connected and updates all of them", async () => {
  const first = await screen(7, 1);
  const second = await screen(7, 1);
  await settle();
  expect(first.isClosed()).toBe(false);

  ws.broadcastToProperty(1, { module: "accommodation", action: "updated" });
  ws.sendToUsers(1, [7], { module: "chat", action: "new_message" });
  await settle();
  for (const s of [first, second])
    expect(s.got.map((m) => m.module)).toEqual(["accommodation", "chat"]);

  // Closing one tab leaves the other one listening.
  first.socket.close();
  await settle();
  ws.broadcastToProperty(1, { module: "accommodation", action: "updated" });
  await settle();
  expect(second.got).toHaveLength(3);
  second.socket.close();
});

it("sends a personal notice to the user's screens in any hotel, and nobody else", async () => {
  const signerElsewhere = await screen(20, 2);
  const colleague = await screen(21, 2);
  await settle();
  const sent = ws.notifyUsers([20], {
    type: "notification",
    module: "notifications",
    action: "created",
    data: { title: "Pending your signature" },
  });
  await settle();
  expect(sent).toBe(1);
  expect(signerElsewhere.got).toHaveLength(1);
  expect(signerElsewhere.got[0].data).toEqual({
    title: "Pending your signature",
    targetUserId: 20,
  });
  expect(colleague.got).toEqual([]);
  signerElsewhere.socket.close();
  colleague.socket.close();
});
