import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getEvents } from "@/lib/events";

export const dynamic = "force-dynamic";

export default async function AccountPage() {
  if ((await cookies()).get("session")?.value !== "demo") redirect("/login");
  const events = await getEvents(10);
  return (
    <main>
      <h1>Your upcoming events</h1>
      <ul data-prwitness-ready={events.length > 0 ? "true" : "empty"}>
        {events.map((e) => (
          <li key={e.id}>
            {e.title}: {e.venue_name}, {e.city}
          </li>
        ))}
      </ul>
    </main>
  );
}
