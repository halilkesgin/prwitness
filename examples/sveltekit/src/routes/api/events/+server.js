import { json } from "@sveltejs/kit";
import { getEvents } from "../../../lib/events.js";

export async function GET() {
  return json(await getEvents());
}
