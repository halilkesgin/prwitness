import express from "express";
import { getEvents } from "./lib/events.js";

const app = express();
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const page = (body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Events</title></head><body>${body}</body></html>`;

app.get("/", (_req, res) => res.send(page(`<h1>Events demo</h1><a href="/events">Events</a>`)));

// data-prwitness-ready marks real content; "empty" marks the empty state, so an empty list is never timed as fast content.
app.get("/events", async (_req, res) => {
  const events = await getEvents();
  const items = events.map((e) => `<li>${esc(e.title)} · ${esc(e.venue_name)}, ${esc(e.city)}</li>`).join("");
  res.send(
    page(
      events.length ? `<h1>Events</h1><ul data-prwitness-ready="true">${items}</ul>` : `<p data-prwitness-ready="empty">No events yet</p>`,
    ),
  );
});

app.get("/api/events", async (_req, res) => res.json(await getEvents()));

app.listen(Number(process.env.PORT ?? 3000));
