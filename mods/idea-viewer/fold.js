// Fold ranges for the code view: Map start line -> last hidden line (0-based).
// XML: elements and comments spanning lines (the closing tag line folds with them). YAML: blocks by indentation.
export function xmlFolds(lines) {
  const text = lines.join("\n"), starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  const lineOf = at => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= at) lo = mid; else hi = mid - 1; } return lo; };
  const ranges = new Map(), add = (s, e) => { if (e > s && !(ranges.get(s) >= e)) ranges.set(s, e); };
  const stack = [];
  const re = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<\?[\s\S]*?(?:\?>|$)|<!(?:[^>"']|"[^"]*"|'[^']*')*>?|<\/([^\s>]+)\s*>?|<([^\s<>\/!?]+)(?:[^<>"']|"[^"]*"|'[^']*')*?(\/?)>/g;
  for (let m; (m = re.exec(text));) {
    if (m[1]) {
      let i = stack.length - 1;
      while (i >= 0 && stack[i].name !== m[1]) i--;
      if (i >= 0) { add(stack[i].line, lineOf(m.index)); stack.length = i; }
    } else if (m[2]) { if (!m[3]) stack.push({ name: m[2], line: lineOf(m.index) }); }
    else add(lineOf(m.index), lineOf(m.index + m[0].length - 1));
  }
  return ranges;
}

export function indentFolds(lines) {
  const ranges = new Map(), stack = [];
  let last = -1;
  const close = ind => { while (stack.length && stack.at(-1).ind >= ind) { const o = stack.pop(); if (last > o.line) ranges.set(o.line, last); } };
  lines.forEach((line, i) => {
    const body = line.trimStart();
    if (!body || body.startsWith("#")) return;
    const ind = line.length - body.length;
    close(ind);
    stack.push({ line: i, ind });
    last = i;
  });
  close(-1);
  return ranges;
}
