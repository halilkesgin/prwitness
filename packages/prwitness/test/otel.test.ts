import { gzipSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import type { Sample } from "../src/measure.js";
import { countDbSpans } from "../src/measure.js";
import { dbQuery, decodeTraces, isDbSpan, OtelReceiver } from "../src/otel.js";

// A minimal protobuf encoder, enough to build ExportTraceServiceRequest messages the way OTLP exporters do.
const varint = (n: number) => {
  const out: number[] = [];
  while (n > 0x7f) {
    out.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  out.push(n);
  return Buffer.from(out);
};
const bytes = (num: number, b: Buffer) => Buffer.concat([varint((num << 3) | 2), varint(b.length), b]);
const str = (num: number, s: string) => bytes(num, Buffer.from(s));
const fixed64 = (num: number) => Buffer.concat([varint((num << 3) | 1), Buffer.alloc(8)]);
const int = (num: number, n: number) => Buffer.concat([varint(num << 3), varint(n)]);
const kv = (key: string, value: Buffer) => bytes(9, Buffer.concat([str(1, key), bytes(2, value)]));
function protoSpan(name: string, attrs: Record<string, string>): Buffer {
  return Buffer.concat([
    bytes(1, Buffer.alloc(16)), // trace_id
    str(5, name),
    int(6, 3), // kind: client
    fixed64(7),
    fixed64(8),
    ...Object.entries(attrs).map(([k, v]) => kv(k, str(1, v))),
    kv("db.response.returned_rows", int(3, 50)),
  ]);
}
const protoRequest = (...spans: Buffer[]) =>
  bytes(
    1,
    Buffer.concat([bytes(1, str(1, "resource")), bytes(2, Buffer.concat([bytes(1, str(1, "scope")), ...spans.map((s) => bytes(2, s))]))]),
  );

const jsonRequest = (...spans: Array<{ name: string; attributes: Array<{ key: string; value: Record<string, unknown> }> }>) =>
  Buffer.from(JSON.stringify({ resourceSpans: [{ resource: {}, scopeSpans: [{ scope: { name: "x" }, spans }] }] }));

describe("decodeTraces", () => {
  it("reads protobuf spans with their attributes", () => {
    const spans = decodeTraces(
      protoRequest(
        protoSpan("SELECT venues", { "db.system.name": "mysql", "db.query.text": "select name from venues where id = ?" }),
        protoSpan("GET /events", {}),
      ),
      false,
    );
    expect(spans).toEqual([
      {
        name: "SELECT venues",
        attributes: {
          "db.system.name": "mysql",
          "db.query.text": "select name from venues where id = ?",
          "db.response.returned_rows": "50",
        },
      },
      { name: "GET /events", attributes: { "db.response.returned_rows": "50" } },
    ]);
  });
  it("reads JSON spans", () => {
    const spans = decodeTraces(
      jsonRequest({
        name: "sqlite.query",
        attributes: [
          { key: "db.system", value: { stringValue: "sqlite" } },
          { key: "n", value: { intValue: "3" } },
        ],
      }),
      true,
    );
    expect(spans).toEqual([{ name: "sqlite.query", attributes: { "db.system": "sqlite", n: "3" } }]);
  });
  it("rejects a truncated message", () => {
    expect(() => decodeTraces(protoRequest(protoSpan("x", {})).subarray(0, 12), false)).toThrow();
  });
});

describe("database spans", () => {
  it("are recognized by either semantic convention and named by their query", () => {
    expect(isDbSpan({ name: "x", attributes: { "db.system": "sqlite" } })).toBe(true);
    expect(isDbSpan({ name: "x", attributes: { "db.system.name": "mysql" } })).toBe(true);
    expect(isDbSpan({ name: "GET /", attributes: { "http.route": "/" } })).toBe(false);
    expect(dbQuery({ name: "SELECT", attributes: { "db.statement": "select  1\n from t" } })).toBe("select 1 from t");
    expect(dbQuery({ name: "SELECT events", attributes: {} })).toBe("SELECT events");
  });
  it("count as queries, grouped by text, and stay unknown when the app never sent a trace", () => {
    const sample = (): Sample => ({
      status: "ok",
      readyMs: 1,
      interactiveMs: null,
      ttfbMs: 1,
      sqlQueries: null,
      sqlTop: [],
      requests: [],
      errors: [],
    });
    const db = (q: string) => ({ name: "q", attributes: { "db.system": "sqlite", "db.statement": q } });
    const s = sample();
    countDbSpans(s, [db("select a"), db("select b"), db("select b"), { name: "GET /", attributes: {} }], true);
    expect(s).toMatchObject({
      sqlQueries: 3,
      sqlTop: [
        { calls: 2, query: "select b" },
        { calls: 1, query: "select a" },
      ],
    });
    const none = sample();
    countDbSpans(none, [], true);
    expect(none.sqlQueries).toBe(0);
    const unknown = sample();
    countDbSpans(unknown, [], false);
    expect(unknown.sqlQueries).toBeNull();
  });
});

describe("OtelReceiver", () => {
  const started: OtelReceiver[] = [];
  afterAll(() => Promise.all(started.map((r) => r.close())));

  it("receives protobuf and gzipped JSON over HTTP and hands each visit its own spans", async () => {
    const r = await OtelReceiver.start();
    started.push(r);
    const env = r.env("prwitness-head");
    expect(env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT).toBe(`http://127.0.0.1:${r.port}/v1/traces`);
    expect(r.instrumented).toBe(false);

    const send = (body: Buffer, headers: Record<string, string>) =>
      fetch(env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT!, { method: "POST", body, headers });
    const before = await send(protoRequest(protoSpan("startup", { "db.system": "sqlite" })), { "content-type": "application/x-protobuf" });
    expect(before.status).toBe(200);
    await r.reset(); // startup queries are not part of the visit

    const res = await send(gzipSync(jsonRequest({ name: "q", attributes: [{ key: "db.system", value: { stringValue: "sqlite" } }] })), {
      "content-type": "application/json",
      "content-encoding": "gzip",
    });
    expect(await res.text()).toBe("{}");
    const spans = await r.take();
    expect(spans.map((s) => s.name)).toEqual(["q"]);
    expect(r.instrumented).toBe(true);
    expect(await r.take()).toEqual([]);
    expect((await send(Buffer.from("{"), { "content-type": "application/json" })).status).toBe(400);
  });
});
