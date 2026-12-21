import { readFileSync } from "node:fs";
import { defineConfig } from "vitepress";

// Written by build-pages.mjs from the README's sections and docs/.
const sidebar = JSON.parse(readFileSync(new URL("../pages/sidebar.json", import.meta.url), "utf8"));

export default defineConfig({
  title: "PRWitness",
  description: "Your agent wrote the code. PRWitness shows what it actually changed.",
  srcDir: "pages",
  srcExclude: ["sidebar.json"],
  // GitHub Pages serves the site under /prwitness/; set DOCS_BASE=/ for a custom domain.
  base: process.env.DOCS_BASE ?? "/prwitness/",
  cleanUrls: true,
  lastUpdated: false,
  themeConfig: {
    nav: [
      { text: "Guide", link: "/guide/how-it-works" },
      { text: "Changelog", link: "/changelog" },
      { text: "npm", link: "https://www.npmjs.com/package/prwitness" },
    ],
    sidebar,
    search: { provider: "local" },
    socialLinks: [{ icon: "github", link: "https://github.com/halilkesgin/prwitness" }],
    footer: { message: "Released under the Apache-2.0 license." },
  },
});
