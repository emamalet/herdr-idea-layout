// XML colors: tags take a rainbow color by depth (syntax.js "xml.tag0..2"), attributes,
// namespace prefixes, values, comments and entities their own "xml.*" color.
import { spanView } from "./spans.js";

const OUTSIDE = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<!(?:[^>"']|"[^"]*"|'[^']*')*>?|<[?\/]?[^\s<>\/?]*|&[#\w.:-]+;|[^<&]+|&/y;
const INSIDE = /\s+|([\w.-]+)(?:(:)([\w.-]+))?|=|"[^"]*"?|'[^']*'?|[\/?]?>|[\s\S]/y;

export function tokenize(text) {
  const spans = [], push = (s, kind) => s && spans.push([s, kind]), tag = d => `tag${((d % 3) + 3) % 3}`;
  let depth = 0, i = 0, m;
  while (i < text.length) {
    OUTSIDE.lastIndex = i; m = OUTSIDE.exec(text); i = OUTSIDE.lastIndex;
    const s = m[0];
    if (s.startsWith("<!--")) { push(s, "comment"); continue; }
    if (s.startsWith("<![CDATA[") || s[0] !== "<") { push(s, s[0] === "&" && s.length > 1 ? "entity" : "text"); continue; }
    if (s.startsWith("<!")) { push(s, tag(depth)); continue; }
    const close = s[1] === "/", pi = s[1] === "?";
    if (close) depth--;
    const kind = tag(depth);
    push(s, kind);
    while (i < text.length) {
      INSIDE.lastIndex = i; m = INSIDE.exec(text); i = INSIDE.lastIndex;
      const a = m[0];
      if (m[1]) {
        // xmlns:x declares prefix x; x:attr uses prefix x.
        const decl = m[1] === "xmlns";
        if (m[2]) { push(m[1], decl ? "attr" : "ns"); push(":", "attr"); push(m[3], decl ? "ns" : "attr"); }
        else push(a, "attr");
      } else if (/^\s+$/.test(a)) push(a, "text");
      else if (a === "=" || a[0] === '"' || a[0] === "'") push(a, "value");
      else if (a.endsWith(">")) { push(a, kind); if (!close && !pi && a === ">") depth++; break; }
      else push(a, kind);
    }
  }
  const lines = [[]];
  for (const [s, kind] of spans)
    s.split(/\r?\n/).forEach((part, j) => { if (j) lines.push([]); if (part) lines.at(-1).push([part, kind]); });
  return lines;
}

export const xmlView = (lines, t, font, syntax, at) => spanView("xml", lines, t, font, {
  ...at,
  color: { tag0: syntax["xml.tag0"], tag1: syntax["xml.tag1"], tag2: syntax["xml.tag2"], attr: syntax["xml.attr"],
    ns: syntax["xml.ns"], value: syntax["xml.value"],     comment: syntax["xml.comment"], entity: syntax["xml.entity"], default: syntax["xml.text"] },
  wrap: new Set(["text", "value", "comment"]),
});
