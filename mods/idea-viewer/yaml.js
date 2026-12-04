// YAML colors: the Editor's tree-sitter colors give keys and values the same "string" color.
// Text is split into [text, kind] spans per line; kinds map to syntax.js "yaml.*" colors.
import { spanView } from "./spans.js";

const KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#'"?:,\[\]{}&*!|>%@`-][^#]*?)(\s*:)(?=\s|$)/;
const PLAIN = /^(true|false|null|~|yes|no|on|off)$/i;

function value(rest, spans, onBlock) {
  let flow = 0;
  while (rest) {
    let m = rest.match(/^\s+/);
    if (m) { spans.push([m[0], "plain"]); rest = rest.slice(m[0].length); continue; }
    if (rest[0] === "#") { spans.push([rest, "comment"]); return; }
    if ((m = rest.match(/^[&*!][^\s,\[\]{}]*/))) spans.push([m[0], "anchor"]);
    else if (!flow && (m = rest.match(/^[|>][-+0-9]*(?=\s|$)/))) { spans.push([m[0], "plain"]); onBlock(); }
    else if ((m = rest.match(/^"(?:[^"\\]|\\.)*"?|^'(?:[^']|'')*'?/))) spans.push([m[0], "string"]);
    else if ((m = rest.match(/^[\[{]/))) { flow++; spans.push([m[0], "plain"]); }
    else if (flow && (m = rest.match(/^[\]},:]/))) { if (m[0] === "]" || m[0] === "}") flow--; spans.push([m[0], "plain"]); }
    else {
      m = rest.match(flow ? /^[^,\[\]{}]+?(?=\s*[,\[\]{}:]|\s+#|$)/ : /^.+?(?=\s+#|$)/);
      spans.push([m[0], PLAIN.test(m[0]) ? "plain" : "value"]);
    }
    rest = rest.slice(m[0].length);
  }
}

export function tokenize(text) {
  const out = [];
  let block = -1;
  for (const line of text.split(/\r?\n/)) {
    const indent = line.match(/^ */)[0].length, spans = [];
    let rest = line.slice(indent);
    out.push(spans);
    if (indent) spans.push([line.slice(0, indent), "plain"]);
    if (block >= 0) {
      if (!rest || indent > block) { if (rest) spans.push([rest, "string"]); continue; }
      block = -1;
    }
    if (rest.startsWith("#") || /^(---|\.\.\.)(\s|$)/.test(rest)) { spans.push([rest, "comment"]); continue; }
    let col = indent;
    for (let m; (m = rest.match(/^-( +|$)/)) && m[0];) { spans.push([m[0], "plain"]); rest = rest.slice(m[0].length); col += m[0].length; }
    const k = rest.match(KEY);
    if (k) { spans.push([k[1], col === 0 ? "top" : "key"], [k[2], "plain"]); rest = rest.slice(k[0].length); }
    value(rest, spans, () => { block = indent; });
  }
  return out;
}

export const yamlView = (lines, t, font, syntax, at) => spanView("yaml", lines, t, font, {
  ...at,
  color: { top: syntax["yaml.top"], key: syntax["yaml.key"], value: syntax["yaml.value"], string: syntax["yaml.string"],
    comment: syntax["yaml.comment"], anchor: syntax["yaml.anchor"], default: syntax["yaml.plain"] },
  bold: new Set(["top", "key"]),
  wrap: new Set(["value", "string", "comment"]),
});