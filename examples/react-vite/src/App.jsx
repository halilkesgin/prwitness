import { useEffect, useState } from "react";

export function App() {
  if (location.pathname === "/events") return <Events />;
  return (
    <main>
      <h1>Events demo</h1>
      <a href="/events">Events</a>
    </main>
  );
}

// aria-busy marks the loading state, so PRWitness waits for the real list (data-prwitness-ready="true").
function Events() {
  const [events, setEvents] = useState(null);
  useEffect(() => {
    fetch("/api/events")
      .then((r) => r.json())
      .then(setEvents);
  }, []);
  if (!events) return <p aria-busy="true">Loading…</p>;
  if (!events.length) return <p data-prwitness-ready="empty">No events yet</p>;
  return (
    <main>
      <h1>Events</h1>
      <ul data-prwitness-ready="true">
        {events.map((e) => (
          <li key={e.id}>
            {e.title} · {e.venue_name}, {e.city}
          </li>
        ))}
      </ul>
    </main>
  );
}
