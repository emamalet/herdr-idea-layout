// Usage: node sanitize-layout.mjs <in.json> <out.json> <tools.js>
// layout.set writes live terminal addresses into the layout file; put the shareable defaults back.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const [input, output, toolsJs] = process.argv.slice(2);
const { IDLE } = await import(pathToFileURL(toolsJs).href);
const layout = JSON.parse(readFileSync(input, "utf8"));
const active = { "panel-body": "files", "idea-bottom-body": "terminal", "idea-right-body": "maven" };

(function walk(node) {
  if (IDLE[node.id]) node.content = structuredClone(IDLE[node.id]);
  if (["panel", "idea-right", "idea-bottom"].includes(node.id)) node.hidden = true;
  if (active[node.id]) node.active = active[node.id];
  if (node.id === "idea-dockbar") node.size = { px: 30 };
  node.children?.forEach(walk);
})(layout);

// Herdr drops a block whose terminal ended: put the dock's terminal children back, in order.
(function restore(node) {
  if (node.id === "idea-bottom-body") {
    for (const id of ["terminal", "run"])
      if (!node.children.some(c => c.id === id)) node.children.push({ id, type: "block", content: structuredClone(IDLE[id]), background: "background" });
    const order = ["terminal", "run", "git", "dbconsole"], rank = (c) => (order.indexOf(c.id) + 1) || order.length + 1;
    node.children.sort((a, b) => rank(a) - rank(b));
  }
  node.children?.forEach(restore);
})(layout);

writeFileSync(output, JSON.stringify(layout, null, 2) + "\n");
