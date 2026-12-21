import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { gunzipSync } from "node:zlib";

/** The parts of a span PRWitness reads. */
export type Span = { name: string; attributes: Record<string, string> };

/** Database client spans: old (`db.system`) and current (`db.system.name`) semantic conventions. */
export const isDbSpan = (s: Span) => s.attributes["db.system"] !== undefined || s.attributes["db.system.name"] !== undefined;

/** The query a database span ran, or its name when the instrumentation leaves the text out. */
export const dbQuery = (s: Span) => (s.attributes["db.query.text"] ?? s.attributes["db.statement"] ?? s.name).replace(/\s+/g, " ").trim();

/**
 * A local OTLP/HTTP trace receiver, one per server. The app's own OpenTelemetry SDK exports to it through the
 * standard OTEL_* variables, so any language works. Accepts JSON and protobuf, gzipped or not.
 */
export class OtelReceiver {
  private spans: Span[] = [];
  private lastArrival = 0;
  private received = false;
  private constructor(
    private server: Server,
    readonly port: number,
  ) {}

  static async start(): Promise<OtelReceiver> {
    let receiver!: OtelReceiver;
    const server = createServer(async (req, res) => {
      const json = (req.headers["content-type"] ?? "").includes("json");
      try {
        if (req.method === "POST" && req.url?.startsWith("/v1/traces")) receiver.add(decodeTraces(await readBody(req), json));
        // An empty ExportTraceServiceResponse: `{}` in JSON, zero bytes in protobuf. Metrics and logs are dropped.
        res.writeHead(200, { "content-type": json ? "application/json" : "application/x-protobuf" }).end(json ? "{}" : "");
      } catch {
        res.writeHead(400).end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    receiver = new OtelReceiver(server, (server.address() as AddressInfo).port);
    return receiver;
  }

  /** Point the app's exporter here. Short batch delay so a visit's spans arrive while we wait for them. */
  env(service: string): NodeJS.ProcessEnv {
    const endpoint = `http://127.0.0.1:${this.port}`;
    return {
      OTEL_SERVICE_NAME: service,
      OTEL_TRACES_EXPORTER: "otlp",
      OTEL_METRICS_EXPORTER: "none",
      OTEL_LOGS_EXPORTER: "none",
      OTEL_TRACES_SAMPLER: "always_on",
      // The spec's default, but Python's SDK picks gRPC without it. JSON (http/json) is accepted as well.
      OTEL_EXPORTER_OTLP_PROTOCOL: "http/protobuf",
      OTEL_EXPORTER_OTLP_TRACES_PROTOCOL: "http/protobuf",
      OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
      OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `${endpoint}/v1/traces`,
      OTEL_BSP_SCHEDULE_DELAY: "20",
    };
  }

  /** Whether the app has sent anything at all since it started: without it, zero spans means "not instrumented". */
  get instrumented(): boolean {
    return this.received;
  }

  /** Drop what earlier work exported, so the next visit starts from nothing. */
  async reset(): Promise<void> {
    await this.quiet();
    this.spans = [];
  }

  /** The spans a visit produced, once the exporter has gone quiet. */
  async take(): Promise<Span[]> {
    await this.quiet();
    const spans = this.spans;
    this.spans = [];
    return spans;
  }

  close(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }

  private add(spans: Span[]): void {
    this.received = true;
    this.lastArrival = performance.now();
    this.spans.push(...spans);
  }

  /** Batches leave the app every 20 ms; 150 ms without one means the visit's spans are in. */
  private async quiet(quietMs = 150, maxMs = 3_000): Promise<void> {
    const start = performance.now();
    await sleep(quietMs);
    while (performance.now() - this.lastArrival < quietMs && performance.now() - start < maxMs) await sleep(25);
  }
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      resolve(req.headers["content-encoding"] === "gzip" ? gunzipSync(body) : body);
    });
    req.on("error", reject);
  });
}

export function decodeTraces(body: Buffer, json: boolean): Span[] {
  return json ? decodeJson(body) : decodeProtobuf(body);
}

// ---------- OTLP JSON ----------

type JsonValue = { stringValue?: string; intValue?: string | number; doubleValue?: number; boolValue?: boolean };
type JsonSpan = { name?: string; attributes?: Array<{ key: string; value?: JsonValue }> };
type JsonTraces = { resourceSpans?: Array<{ scopeSpans?: Array<{ spans?: JsonSpan[] }> }> };

function decodeJson(body: Buffer): Span[] {
  const data = JSON.parse(body.toString("utf8")) as JsonTraces;
  return (data.resourceSpans ?? []).flatMap((r) =>
    (r.scopeSpans ?? []).flatMap((s) =>
      (s.spans ?? []).map((span) => ({
        name: span.name ?? "",
        attributes: Object.fromEntries(
          (span.attributes ?? []).flatMap(({ key, value }) => {
            const v = value?.stringValue ?? value?.intValue ?? value?.doubleValue ?? value?.boolValue;
            return v === undefined ? [] : [[key, String(v)]];
          }),
        ),
      })),
    ),
  );
}

// ---------- OTLP protobuf (only the fields above; everything else is skipped) ----------

type Field = { num: number; wire: number; varint: bigint; bytes: Buffer };

function* fields(buf: Buffer): Generator<Field> {
  let pos = 0;
  const varint = (): bigint => {
    let result = 0n;
    for (let shift = 0n; ; shift += 7n) {
      if (pos >= buf.length) throw new Error("truncated varint");
      const b = buf[pos++]!;
      result |= BigInt(b & 0x7f) << shift;
      if (b < 0x80) return result;
    }
  };
  while (pos < buf.length) {
    const key = Number(varint());
    const field: Field = { num: key >>> 3, wire: key & 7, varint: 0n, bytes: Buffer.alloc(0) };
    if (field.wire === 0) field.varint = varint();
    else if (field.wire === 1) pos += 8;
    else if (field.wire === 5) pos += 4;
    else if (field.wire === 2) {
      const len = Number(varint());
      field.bytes = buf.subarray(pos, pos + len);
      pos += len;
    } else throw new Error(`unsupported wire type ${field.wire}`);
    if (pos > buf.length) throw new Error("truncated message");
    yield field;
  }
}

const children = (buf: Buffer, num: number) => [...fields(buf)].filter((f) => f.num === num && f.wire === 2).map((f) => f.bytes);

function decodeProtobuf(body: Buffer): Span[] {
  // ExportTraceServiceRequest.resource_spans(1) → ResourceSpans.scope_spans(2) → ScopeSpans.spans(2)
  return children(body, 1).flatMap((rs) => children(rs, 2).flatMap((ss) => children(ss, 2).map(decodeSpan)));
}

function decodeSpan(buf: Buffer): Span {
  const span: Span = { name: "", attributes: {} };
  for (const f of fields(buf)) {
    if (f.num === 5 && f.wire === 2) span.name = f.bytes.toString("utf8");
    if (f.num === 9 && f.wire === 2) {
      let key = "";
      let value: string | undefined;
      for (const kv of fields(f.bytes)) {
        if (kv.num === 1) key = kv.bytes.toString("utf8");
        if (kv.num === 2) value = anyValue(kv.bytes);
      }
      if (key && value !== undefined) span.attributes[key] = value;
    }
  }
  return span;
}

/** AnyValue: string(1), bool(2), int(3), double(4). Arrays, maps and bytes are not needed. */
function anyValue(buf: Buffer): string | undefined {
  for (const f of fields(buf)) {
    if (f.num === 1 && f.wire === 2) return f.bytes.toString("utf8");
    if (f.num === 2 && f.wire === 0) return String(f.varint !== 0n);
    if (f.num === 3 && f.wire === 0) return String(BigInt.asIntN(64, f.varint));
  }
  return undefined;
}
