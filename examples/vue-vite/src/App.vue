<script setup>
import { onMounted, ref } from "vue";

const onEvents = location.pathname === "/events";
const events = ref(null);
onMounted(async () => {
  if (onEvents) events.value = await (await fetch("/api/events")).json();
});
</script>

<!-- aria-busy marks the loading state, so PRWitness waits for the real list (data-prwitness-ready="true"). -->
<template>
  <main v-if="!onEvents">
    <h1>Events demo</h1>
    <a href="/events">Events</a>
  </main>
  <p v-else-if="!events" aria-busy="true">Loading…</p>
  <p v-else-if="!events.length" data-prwitness-ready="empty">No events yet</p>
  <main v-else>
    <h1>Events</h1>
    <ul data-prwitness-ready="true">
      <li v-for="e in events" :key="e.id">{{ e.title }} · {{ e.venue_name }}, {{ e.city }}</li>
    </ul>
  </main>
</template>
