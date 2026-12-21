<script>
let { data } = $props();
</script>

{#if !data.events.length}
  <p data-prwitness-ready="empty">No events yet</p>
{:else}
  <main>
    <h1>Events</h1>
    <ul data-prwitness-ready="true">
      {#each data.events as e (e.id)}
        <li>{e.title} · {e.venue_name}, {e.city}</li>
      {/each}
    </ul>
  </main>
{/if}
