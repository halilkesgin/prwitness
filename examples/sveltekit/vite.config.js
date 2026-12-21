import adapter from "@sveltejs/adapter-node";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [sveltekit({ adapter: adapter() })],
  // SvelteKit 3.5's verbose build log uses a colour name Node 25 rejects; "warn" skips that log.
  logLevel: "warn",
});
