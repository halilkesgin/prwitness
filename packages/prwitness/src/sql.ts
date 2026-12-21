import pg from "pg";
import { CONFIG_FILE, UserError } from "./config.js";
import { errorText } from "./proc.js";

export type DatabaseKind = "postgres" | "mysql";
export type QueryCount = { calls: number; query: string };

/**
 * The database server the app's versions run on: PRWitness creates one database per version on it and reads how
 * many statements each visit ran. Statement counts come from the server's own statistics, so the app needs no change.
 */
export interface SqlServer {
  readonly kind: DatabaseKind;
  /** "postgres 17.2", "mysql 8.4.3" */
  readonly version: string;
  /** Why statements can't be counted on this server, or null. */
  readonly unavailable: string | null;
  /** Where the counts come from, for the run record. */
  readonly source: "pg_stat_statements" | "performance_schema";
  recreateDatabase(db: string): Promise<void>;
  /** Start counting for `db`. False when the database doesn't exist or counting is unavailable. */
  resetCounts(db: string): Promise<boolean>;
  readCounts(db: string): Promise<QueryCount[]>;
  close(): Promise<void>;
}

/** Connect to database.admin_url. A refused connection names the server and the setting, not a bare error code. */
export async function connectSql(kind: DatabaseKind, adminUrl: string): Promise<SqlServer> {
  try {
    return kind === "mysql" ? await MysqlServer.connect(adminUrl) : await PostgresServer.connect(adminUrl);
  } catch (e) {
    if (e instanceof UserError) throw e;
    const u = new URL(adminUrl);
    const name = kind === "mysql" ? "MySQL" : "Postgres";
    const port = u.port || (kind === "mysql" ? 3306 : 5432);
    throw new UserError(
      `could not connect to ${name} at ${u.hostname}:${port} (database.admin_url in ${CONFIG_FILE}): ${errorText(e)}. Is it running?`,
    );
  }
}

/** Collapse whitespace and cut long statements, the same way for every database. */
const tidy = (query: string) => query.replace(/\s+/g, " ").trim().slice(0, 160);

class PostgresServer implements SqlServer {
  readonly kind = "postgres";
  readonly source = "pg_stat_statements";
  private oids = new Map<string, number>();
  private constructor(
    private client: pg.Client,
    readonly version: string,
    readonly unavailable: string | null,
  ) {}

  static async connect(url: string): Promise<PostgresServer> {
    const client = new pg.Client({ connectionString: url });
    try {
      await client.connect();
    } catch (e) {
      await client.end().catch(() => {});
      throw e;
    }
    const { rows } = await client.query<{ server_version: string }>("show server_version");
    let unavailable: string | null = null;
    try {
      await client.query("create extension if not exists pg_stat_statements");
      await client.query("select 1 from pg_stat_statements limit 1");
    } catch {
      unavailable = "pg_stat_statements is not loaded (add shared_preload_libraries = 'pg_stat_statements')";
    }
    return new PostgresServer(client, `postgres ${rows[0]?.server_version ?? "?"}`, unavailable);
  }

  async recreateDatabase(db: string): Promise<void> {
    await this.client.query(`drop database if exists "${db}" with (force)`);
    await this.client.query(`create database "${db}"`);
    this.oids.delete(db);
  }

  async resetCounts(db: string): Promise<boolean> {
    const oid = await this.oid(db);
    if (oid === null) return false;
    await this.client.query("select pg_stat_statements_reset(0, $1, 0)", [oid]);
    return true;
  }

  async readCounts(db: string): Promise<QueryCount[]> {
    const { rows } = await this.client.query<{ query: string; calls: string }>(
      `select query, calls from pg_stat_statements
        where dbid = $1 and query not ilike '%pg_stat_statements%'
        order by calls desc`,
      [await this.oid(db)],
    );
    return rows.map((r) => ({ calls: Number(r.calls), query: tidy(r.query) }));
  }

  close(): Promise<void> {
    return this.client.end();
  }

  private async oid(db: string): Promise<number | null> {
    if (this.unavailable) return null;
    const cached = this.oids.get(db);
    if (cached !== undefined) return cached;
    const { rows } = await this.client.query<{ oid: number }>("select oid from pg_database where datname = $1", [db]);
    if (!rows[0]) return null;
    this.oids.set(db, rows[0].oid);
    return rows[0].oid;
  }
}

type MysqlConnection = import("mysql2/promise").Connection;

/**
 * MySQL 8+ (and MariaDB with performance_schema on) count statements per normalized statement and schema in
 * events_statements_summary_by_digest. Truncating it resets all schemas; visits run one at a time, so that's fine.
 */
class MysqlServer implements SqlServer {
  readonly kind = "mysql";
  readonly source = "performance_schema";
  private constructor(
    private conn: MysqlConnection,
    readonly version: string,
    readonly unavailable: string | null,
  ) {}

  static async connect(url: string): Promise<MysqlServer> {
    // Loaded only for MySQL users: most runs never need the driver.
    const mysql = await import("mysql2/promise");
    const conn = await mysql.createConnection({ uri: url, multipleStatements: false });
    const [[info]] = (await conn.query("select version() as version, @@performance_schema as ps")) as unknown as [
      Array<{ version: string; ps: number }>,
    ];
    let unavailable: string | null = null;
    if (!Number(info?.ps)) unavailable = "performance_schema is off (start MySQL with performance_schema=ON)";
    else {
      const [[consumer]] = (await conn.query(
        "select enabled from performance_schema.setup_consumers where name = 'statements_digest'",
      )) as unknown as [Array<{ enabled: string }>];
      if (consumer?.enabled !== "YES")
        unavailable =
          "the statements_digest consumer is off (update performance_schema.setup_consumers set enabled = 'YES' where name = 'statements_digest')";
    }
    return new MysqlServer(conn, `mysql ${info?.version ?? "?"}`, unavailable);
  }

  async recreateDatabase(db: string): Promise<void> {
    await this.conn.query(`drop database if exists \`${db}\``);
    await this.conn.query(`create database \`${db}\``);
  }

  async resetCounts(db: string): Promise<boolean> {
    if (this.unavailable) return false;
    const [rows] = (await this.conn.query("select 1 from information_schema.schemata where schema_name = ?", [db])) as unknown as [
      unknown[],
    ];
    if (!rows.length) return false;
    await this.conn.query("truncate table performance_schema.events_statements_summary_by_digest");
    return true;
  }

  async readCounts(db: string): Promise<QueryCount[]> {
    const [rows] = (await this.conn.query(
      `select digest_text as query, count_star as calls from performance_schema.events_statements_summary_by_digest
        where schema_name = ? and digest_text is not null order by count_star desc`,
      [db],
    )) as unknown as [Array<{ query: string; calls: number | string }>];
    return rows.map((r) => ({ calls: Number(r.calls), query: tidy(r.query) }));
  }

  close(): Promise<void> {
    return this.conn.end();
  }
}
