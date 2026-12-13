// Node 24. Print just the three navigation fragments, or verify a site checkout
// with --check site/guide.html. Never replace the site's release-specific articles.
import { readFile } from "node:fs/promises";
import { taskIndex } from "../src/renderer/user-guide-tasks.ts";

const { chapters } = taskIndex;
const escape = value => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const items = chapter => chapter.tasks.map(task =>
  `            <li><a href="#${escape(task.id)}">${escape(task.title)}</a></li>`).join("\n");
const groups = chapters.map(chapter => `        <div class="docs-nav-group">
          <a class="docs-nav-group-title" href="#${escape(chapter.id)}">${escape(chapter.title)}</a>
          <ul class="docs-nav-list">
${items(chapter)}
          </ul>
        </div>`).join("\n");
const first = chapters[0];
const fragments = [
  `<span class="docs-mobile-current">${escape(first.tasks[0].title)}</span>`,
  `<nav class="docs-sidebar" aria-label="Guide chapters">
${groups}
      </nav>`,
  `<p class="docs-rail-title" id="docs-chapter-title">${escape(first.title)}</p>
          <ul class="docs-toc-list" id="docs-chapter-toc">
${items(first)}
          </ul>`,
];

const args = process.argv.slice(2);
if (!args.length) {
  console.log(fragments.join("\n\n"));
} else if (args[0] === "--check" && args.length === 2) {
  const html = (await readFile(args[1], "utf8")).replaceAll("\r\n", "\n");
  for (const fragment of fragments) {
    if (!html.includes(fragment)) throw Error(`Outdated guide navigation at ${fragment.split("\n")[0]}`);
  }
  for (const chapter of chapters) {
    for (const { id } of [chapter, ...chapter.tasks]) {
      if (html.split(` id="${id}"`).length !== 2) throw Error(`Missing or duplicate guide destination #${id}`);
    }
  }
} else {
  throw Error("Usage: node export-user-guide-navigation.mjs [--check site/guide.html]");
}
