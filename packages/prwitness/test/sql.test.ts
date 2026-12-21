import mysql from "mysql2/promise";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { withDatabase } from "../src/prepare.js";
import { connectSql, type DatabaseKind } from "../src/sql.js";

describe("connectSql", () => {
  it("names the server and the setting when nothing listens", async () => {
    await expect(connectSql("postgres", "postgres://postgres@127.0.0.1:1/postgres")).rejects.toThrow(
      /could not connect to Postgres at 127\.0\.0\.1:1 \(database\.admin_url in \.prwitness\/config\.yaml\): .*ECONNREFUSED.*Is it running\?/,
    );
    await expect(connectSql("mysql", "mysql://root@127.0.0.1:1/")).rejects.toThrow(
      /could not connect to MySQL at 127\.0\.0\.1:1 .*ECONNREFUSED/,
    );
  });
});

// Against real servers when their URLs are set: scripts/dev-postgres.sh locally, service containers in CI.
const servers: Array<[DatabaseKind, string | undefined]> = [
  ["postgres", process.env.PRWITNESS_TEST_POSTGRES_URL],
  ["mysql", process.env.PRWITNESS_TEST_MYSQL_URL],
];

/** A client the way the app would connect: to its own database, through the URL PRWitness hands it. */
async function appClient(kind: DatabaseKind, url: string) {
  if (kind === "mysql") {
    const conn = await mysql.createConnection({ uri: url });
    return { run: (q: string, p: unknown[] = []) => conn.query(q, p).then(() => {}), end: () => conn.end() };
  }
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return { run: (q: string, p: unknown[] = []) => client.query(q, p).then(() => {}), end: () => client.end() };
}

for (const [kind, url] of servers) {
  describe.skipIf(!url)(`${kind} statement counts`, () => {
    it("counts one visit's statements in its own database, grouped by statement", async () => {
      const server = await connectSql(kind, url!);
      const db = `prwitness_test_${kind}`;
      try {
        expect(server.unavailable).toBeNull();
        expect(server.version).toMatch(new RegExp(`^${kind} \\d`));
        await server.recreateDatabase(db);
        const app = await appClient(kind, withDatabase(url!, db));
        try {
          await app.run("create table venues (id int primary key, name varchar(40))");
          await app.run("insert into venues values (1, 'a'), (2, 'b')");
          expect(await server.resetCounts(db)).toBe(true);
          const param = kind === "mysql" ? "?" : "$1";
          for (const id of [1, 2, 1]) await app.run(`select name from venues where id = ${param}`, [id]);
          await app.run("select count(*) from venues");
          const counts = await server.readCounts(db);
          expect(counts.reduce((sum, c) => sum + c.calls, 0)).toBe(4);
          expect(counts[0]?.calls).toBe(3);
          expect(counts[0]?.query.toLowerCase()).toMatch(/select .?name.? from .?venues.? where .?id.? = /);
        } finally {
          await app.end();
        }
        expect(await server.resetCounts("prwitness_no_such_db")).toBe(false);
      } finally {
        await server.close();
      }
    });
  });
}
