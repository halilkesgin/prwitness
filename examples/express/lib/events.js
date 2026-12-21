import pg from "pg";

// One pool per server process, also across hot reloads in development.
globalThis.__eventsPool ??= new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
const pool = globalThis.__eventsPool;

export async function getEvents(limit = 50) {
  const { rows } = await pool.query(
    `select e.id, e.title, v.name as venue_name, v.city
       from events e join venues v on v.id = e.venue_id
      order by e.starts_at, e.id
      limit $1`,
    [limit],
  );
  return rows;
}
