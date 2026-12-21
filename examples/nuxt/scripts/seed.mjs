// Deterministic seed: 50 venues, 1,000 events. Usage: DATABASE_URL=... node scripts/seed.mjs
import pg from "pg";

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
await client.query(`
  drop table if exists events; drop table if exists venues;
  create table venues (id int primary key, name text not null, city text not null);
  create table events (id int primary key, title text not null, starts_at timestamptz not null,
                       venue_id int not null references venues(id));
  insert into venues select i, 'Venue ' || i, (array['Istanbul','Ankara','Izmir','Berlin','Lisbon'])[1 + i % 5]
    from generate_series(1, 50) i;
  insert into events select i, 'Event #' || i, timestamptz '2027-01-01' + (i || ' hours')::interval, 1 + (i * 7) % 50
    from generate_series(1, 1000) i;
`);
await client.end();
console.log("seeded 50 venues, 1000 events");
