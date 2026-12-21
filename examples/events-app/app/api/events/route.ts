import { getEvents } from "@/lib/events";

// A JSON endpoint, measured by the `events-api` flow without a browser (visit: api).
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(await getEvents());
}
