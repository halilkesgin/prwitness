import { getEvents } from "../../lib/events.js";

export async function load() {
  return { events: await getEvents() };
}
