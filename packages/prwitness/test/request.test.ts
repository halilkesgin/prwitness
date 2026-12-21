import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requestOnce } from "../src/measure.js";

let server: Server;
let port = 0;
const seen: Array<{ method?: string; auth?: string; body: string; connection?: string }> = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ method: req.method, auth: req.headers.authorization, body, connection: req.headers.connection });
      if (req.url === "/missing") return res.writeHead(404).end("no");
      res.writeHead(200, { "content-type": "application/json" });
      res.write("[");
      setTimeout(() => res.end("1]"), 30); // the body arrives after the headers: ready_ms covers all of it
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => server.close());

describe("requestOnce", () => {
  it("times headers and the whole body, and sends method, headers and body", async () => {
    const s = await requestOnce("/api/events", { method: "POST", headers: { authorization: "Bearer x" }, body: '{"n":1}' }, port);
    expect(s.status).toBe("ok");
    expect(s.readyMs! - s.ttfbMs!).toBeGreaterThanOrEqual(20);
    expect(seen.at(-1)).toMatchObject({ method: "POST", auth: "Bearer x", body: '{"n":1}', connection: "close" });
  });
  it("reports an HTTP error status", async () => {
    const s = await requestOnce("/missing", { method: "GET", headers: {} }, port);
    expect(s).toMatchObject({ status: "http-error", detail: "HTTP 404" });
  });
  it("reports a refused connection instead of throwing", async () => {
    const s = await requestOnce("/", { method: "GET", headers: {} }, 1);
    expect(s.status).toBe("error");
  });
});
