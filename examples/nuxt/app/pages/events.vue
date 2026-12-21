<script setup>
// Fetched on the server during rendering, so the list is in the first HTML.
const { data: events } = await useFetch("/api/events");
</script>

<template>
  <p v-if="!events?.length" data-prwitness-ready="empty">No events yet</p>
  <main v-else>
    <h1>Events</h1>
    <ul data-prwitness-ready="true">
      <li v-for="e in events" :key="e.id">{{ e.title }} · {{ e.venue_name }}, {{ e.city }}</li>
    </ul>
  </main>
</template>
