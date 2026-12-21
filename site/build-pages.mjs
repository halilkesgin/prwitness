// Generates the site's pages from the repository's own markdown, so the docs have one source:
//   README.md            → index (intro) + one guide page per "## " section
//   docs/*.md            → background pages
//   CHANGELOG.md         → changelog
// Links are rewritten for the site: README anchors point at their page, repo files at GitHub.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "site", "pages");
const REPO = "https://github.com/halilkesgin/prwitness";
const read = (path) => readFileSync(join(ROOT, path), "utf8");

// README sections that the site's navigation and footer replace.
const SKIP = new Set(["contents", "documentation", "license"]);
// docs/ pages for maintainers only.
const INTERNAL = new Set(["maintainers"]);
const BACKGROUND_ORDER = ["design", "detection-limit", "agent-trials", "mcp-cost", "spike-2026-12", "roadmap"];
// Sidebar labels where a doc's own title doesn't say what it is.
const LABELS = { design: "Design" };

/** GitHub's heading anchors, which the README's own links use. */
const slug = (heading) =>
  heading
    .toLowerCase()
    .replace(/[`*_]/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s/g, "-");

const titleOf = (md) => /^# (.+)$/m.exec(md)?.[1].trim() ?? "";

// ---------- split the README ----------

const readme = read("README.md");
const parts = readme.split(/^## /m);
const intro = parts[0];
const guide = parts
  .slice(1)
  .map((part) => {
    const [heading, ...body] = part.split("\n");
    return { title: heading.trim(), slug: slug(heading), body: body.join("\n").trim() };
  })
  .filter((p) => !SKIP.has(p.slug));

const docs = readdirSync(join(ROOT, "docs"))
  .filter((f) => f.endsWith(".md") && !INTERNAL.has(basename(f, ".md")))
  .map((f) => ({ slug: basename(f, ".md"), md: read(join("docs", f)) }))
  .sort((a, b) => BACKGROUND_ORDER.indexOf(a.slug) - BACKGROUND_ORDER.indexOf(b.slug));

// Which page every README anchor ended up on: the section itself or a heading inside it.
const anchorPage = new Map();
for (const p of guide) {
  anchorPage.set(p.slug, `/guide/${p.slug}`);
  for (const [, h] of p.body.matchAll(/^#{3,6} (.+)$/gm)) anchorPage.set(slug(h), `/guide/${p.slug}#${slug(h)}`);
}

/** Rewrite one link target for the site. `from` is the repo folder the markdown lives in. */
function target(href, from) {
  if (/^[a-z]+:|^\/\//i.test(href)) return href;
  if (href.startsWith("#")) return from === "" ? (anchorPage.get(href.slice(1)) ?? href) : href;
  const [path, hash] = href.split("#");
  const repoPath = join(from, path).replace(/\\/g, "/");
  if (repoPath === "README.md") return hash ? (anchorPage.get(hash) ?? "/") : "/";
  const doc = /^docs\/([\w-]+)\.md$/.exec(repoPath);
  if (doc && !INTERNAL.has(doc[1])) return `/background/${doc[1]}${hash ? `#${hash}` : ""}`;
  return `${REPO}/blob/main/${repoPath}${hash ? `#${hash}` : ""}`;
}

/** Links outside code blocks and code spans. */
function rewrite(md, from) {
  return md
    .split(/(^```[\s\S]*?^```)/m)
    .map((chunk, i) =>
      i % 2
        ? chunk
        : chunk
            .split(/(`[^`\n]*`)/)
            .map((s, j) => (j % 2 ? s : s.replace(/\]\(([^)\s]+)\)/g, (_, href) => `](${target(href, from)})`)))
            .join(""),
    )
    .join("");
}

// ---------- write ----------

rmSync(OUT, { recursive: true, force: true });
const write = (path, md) => {
  mkdirSync(dirname(join(OUT, path)), { recursive: true });
  writeFileSync(join(OUT, path), md);
};

// The home page: the README's title, pitch and example output, then the guide's first page.
write(
  "index.md",
  `${rewrite(intro, "").replace(/^\[!\[CI\].*\n|^!\[Status.*\n|^\[!\[License.*\n/gm, "")}\n[Get started →](/guide/${guide[0].slug})\n`,
);
for (const p of guide) write(`guide/${p.slug}.md`, `# ${p.title}\n\n${rewrite(p.body, "")}\n`);
for (const d of docs) write(`background/${d.slug}.md`, rewrite(d.md, "docs"));
write("changelog.md", rewrite(read("packages/prwitness/CHANGELOG.md"), "packages/prwitness"));

writeFileSync(
  join(OUT, "sidebar.json"),
  JSON.stringify(
    [
      { text: "Guide", items: guide.map((p) => ({ text: p.title, link: `/guide/${p.slug}` })) },
      {
        text: "Background",
        items: docs.map((d) => ({ text: LABELS[d.slug] ?? (titleOf(d.md) || d.slug), link: `/background/${d.slug}` })),
      },
      { text: "Project", items: [{ text: "Changelog", link: "/changelog" }] },
    ],
    null,
    2,
  ),
);
console.log(`site pages: ${guide.length} guide, ${docs.length} background, changelog`);
