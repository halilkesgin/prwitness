import { fileURLToPath } from "node:url";
import express from "express";
import { getEvents } from "./lib/events.js";

// Serves the built single-page app and the JSON API it reads. Every page route gets index.html.
const app = express();
const dist = fileURLToPath(new URL("./dist", import.meta.url));
app.get("/api/events", async (_req, res) => res.json(await getEvents()));
app.use(express.static(dist));
app.get("/{*path}", (_req, res) => res.sendFile("index.html", { root: dist }));
app.listen(Number(process.env.PORT ?? 3000));
