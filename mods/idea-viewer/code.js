// Editable code view for XML and YAML, like IntelliJ's editor: the native Editor can't color their tags and keys
// apart nor fold them. Lines are colored spans in a virtual list with a gutter (numbers, fold chevrons), a caret,
// a selection, undo/redo and the usual keys. A position is { l, c }: line index and UTF-16 offset in that line.
// Mouse events land on the container (rows of a virtual list take no handlers): row = y / row height,
// column = x / the width of one character, measured from a hidden run of 100 zeros.
import { div, svg } from "gpui-kit";
import { v_virtual_list, VirtualListScrollHandle, Scrollbar } from "gpui-base";
import { settings } from "herdr";
import { HIT, CURRENT, splitHits } from "./find.js";
import * as xml from "./xml.js";
import * as yaml from "./yaml.js";
import { xmlFolds, indentFolds } from "./fold.js";

const ICONS = "mods/idea-viewer/icons";
const TAB = 4, PAD = 8, CTX = "IdeaCode";
const isWord = ch => /[\p{L}\p{N}_]/u.test(ch ?? "");
const cmp = (a, b) => a.l - b.l || a.c - b.c;

export const LANGS = {
  xml: {
    tokenize: xml.tokenize, folds: xmlFolds, unit: null, bold: new Set(),
    colors: c => ({ tag0: c["xml.tag0"], tag1: c["xml.tag1"], tag2: c["xml.tag2"], attr: c["xml.attr"], ns: c["xml.ns"],
      value: c["xml.value"], comment: c["xml.comment"], entity: c["xml.entity"], default: c["xml.text"] }),
    // Enter after an opening tag indents one more level.
    opens: before => /<[^\/!?<>][^<>]*[^\/<>]>\s*$|<[^\/!?<>\s]>\s*$/.test(before),
  },
  yaml: {
    tokenize: yaml.tokenize, folds: indentFolds, unit: "  ", bold: new Set(["top", "key"]),
    colors: c => ({ top: c["yaml.top"], key: c["yaml.key"], value: c["yaml.value"], string: c["yaml.string"],
      comment: c["yaml.comment"], anchor: c["yaml.anchor"], default: c["yaml.plain"] }),
    opens: before => /:\s*(#.*)?$/.test(before) || /^\s*-\s*$/.test(before),
  },
};

const ACTIONS = { indent: "tab", outdent: "shift-tab", all: "ctrl-a", copy: "ctrl-c", cut: "ctrl-x", paste: "ctrl-v", undo: "ctrl-z",
  redo: ["ctrl-y", "ctrl-shift-z"], dup: "ctrl-d", fold: "ctrl--", unfold: ["ctrl-=", "ctrl-+"], fold_all: "ctrl-shift--", unfold_all: ["ctrl-shift-=", "ctrl-shift-+"] };
let bound = false;
function bindKeys(cx) {
  if (bound) return;
  bound = true;
  cx.bind_keys(Object.entries(ACTIONS).flatMap(([a, keys]) => [keys].flat().map(keystroke => ({ keystroke, action: `code_${a}`, context: CTX }))));
}

const expand = (s, col) => {
  if (!s.includes("\t")) return s;
  let out = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\t") { const n = TAB - ((col + out.length) % TAB); out += " ".repeat(n); } else out += s[i];
  }
  return out;
};

export class Code {
  // lang: a LANGS entry. opts: { id (unique in the view), readonly, onChange(cx) }.
  constructor(cx, lang, text, { id = "code", readonly = false, onChange = null } = {}) {
    bindKeys(cx);
    Object.assign(this, { id, lang, readonly, onChange, colors: {}, folded: new Set(), undos: [], redos: [], hx: 0, charW: 0, viewW: 0, goal: null });
    this.focus = cx.focus_handle();
    this.scroll = VirtualListScrollHandle.new();
    this.set(text);
  }

  release() { this.scroll.release(); }

  set(text) {
    this.lines = text.split("\n");
    this.caret = { l: Math.min(this.caret?.l ?? 0, this.lines.length - 1), c: 0 };
    this.anchor = null;
    this.unit = this.lang.unit ?? this.detectUnit();
    this.stale = true;
  }

  value() { return this.lines.join("\n"); }

  detectUnit() {
    for (const line of this.lines.slice(0, 500)) {
      if (line[0] === "\t") return "\t";
      const n = line.match(/^ +(?=\S)/)?.[0].length;
      if (n && n <= 8) return " ".repeat(n);
    }
    return "    ";
  }

  refresh() {
    if (!this.stale) return;
    this.stale = false;
    const text = this.value();
    this.tokens = this.lang.tokenize(text);
    this.ranges = this.lang.folds(this.lines);
    for (const s of this.folded) if (!this.ranges.has(s)) this.folded.delete(s);
    this.layout();
  }

  layout() {
    const rows = [];
    for (let i = 0; i < this.lines.length; i++) { rows.push(i); if (this.folded.has(i)) i = this.ranges.get(i); }
    this.rows = rows;
    this.widest = this.lines.reduce((m, l) => Math.max(m, l.length), 0);
  }

  rowOf(l) {
    const r = this.rows;
    let lo = 0, hi = r.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (r[mid] <= l) lo = mid; else hi = mid - 1; }
    return lo;
  }

  // Columns on screen (tabs to the next stop) of offset c in line l, and back.
  vcol(l, c) {
    const s = this.lines[l] ?? "";
    let v = 0;
    for (let i = 0; i < c && i < s.length; i++) v += s[i] === "\t" ? TAB - (v % TAB) : 1;
    return v;
  }

  colAt(l, v) {
    const s = this.lines[l] ?? "";
    let x = 0;
    for (let i = 0; i < s.length; i++) {
      const w = s[i] === "\t" ? TAB - (x % TAB) : 1;
      if (x + w / 2 > v) return i;
      x += w;
    }
    return s.length;
  }

  // Folding.
  unfoldTo(l) {
    let changed = false;
    for (const s of [...this.folded]) if (s < l && this.ranges.get(s) >= l) { this.folded.delete(s); changed = true; }
    if (changed) this.layout();
  }

  toggleFold(l) {
    this.refresh();
    if (this.folded.has(l)) this.folded.delete(l);
    else if (this.ranges.has(l)) { this.folded.add(l); if (this.caret.l > l && this.caret.l <= this.ranges.get(l)) this.setCaret({ l, c: this.lines[l].length }); }
    this.layout();
  }

  // Folds the innermost open block around the caret, or unfolds the one on its line.
  foldAt(on) {
    this.refresh();
    const l = this.caret.l;
    if (!on) { if (this.folded.has(l)) this.toggleFold(l); return; }
    let best = null;
    for (const [s, e] of this.ranges) if (s <= l && e >= l && !this.folded.has(s) && (best === null || s > best)) best = s;
    if (best !== null) this.toggleFold(best);
  }
  // Every block but the outermost ones, like IntelliJ's Collapse All.
  foldAll(on) {
    this.refresh();
    this.folded = new Set();
    if (on) {
      let end = -1;
      for (const [s, e] of [...this.ranges].sort((a, b) => a[0] - b[0])) { if (s <= end) this.folded.add(s); end = Math.max(end, e); }
      this.unfoldTo(this.caret.l);
    }
    this.layout();
  }

  // Caret and selection.
  sel() {
    if (!this.anchor || !cmp(this.anchor, this.caret)) return null;
    return cmp(this.anchor, this.caret) < 0 ? [this.anchor, this.caret] : [this.caret, this.anchor];
  }

  text(a, b) {
    if (a.l === b.l) return this.lines[a.l].slice(a.c, b.c);
    return [this.lines[a.l].slice(a.c), ...this.lines.slice(a.l + 1, b.l), this.lines[b.l].slice(0, b.c)].join("\n");
  }

  setCaret(p, extend = false, keepGoal = false) {
    if (extend) this.anchor ??= { ...this.caret }; else this.anchor = null;
    const l = Math.max(0, Math.min(this.lines.length - 1, p.l));
    this.caret = { l, c: Math.max(0, Math.min(this.lines[l].length, p.c)) };
    if (!keepGoal) this.goal = null;
    this.unfoldTo(l);
  }

  // Selects len characters from column c of line l (a find match, a goto line).
  select(l, c = 0, len = 0) {
    this.refresh();
    this.setCaret({ l, c });
    if (len) { this.anchor = { ...this.caret }; this.caret = { l, c: Math.min(this.lines[l].length, c + len) }; }
    this.reveal(true);
  }

  caretOffset() {
    let at = this.caret.c;
    for (let i = 0; i < this.caret.l; i++) at += this.lines[i].length + 1;
    return at;
  }

  // Edits.
  snapshot(kind) {
    const now = Date.now(), last = this.undos.at(-1);
    this.redos = [];
    if (kind && last?.kind === kind && now - last.at < 1000 && last.l === this.caret.l) { last.at = now; return; }
    this.undos.push({ lines: this.lines, caret: { ...this.caret }, anchor: this.anchor && { ...this.anchor }, kind, at: now, l: this.caret.l });
    if (this.undos.length > 300) this.undos.shift();
  }

  replace(a, b, text, kind, cx) {
    if (this.readonly) return;
    this.snapshot(kind);
    const parts = text.split("\n"), before = this.lines[a.l].slice(0, a.c), after = this.lines[b.l].slice(b.c);
    const ins = parts.length === 1 ? [before + parts[0] + after] : [before + parts[0], ...parts.slice(1, -1), parts.at(-1) + after];
    this.lines = this.lines.slice(0, a.l).concat(ins, this.lines.slice(b.l + 1));
    const delta = parts.length - 1 - (b.l - a.l);
    if (delta) this.folded = new Set([...this.folded].flatMap(s => s <= a.l ? [s] : s <= b.l ? [] : [s + delta]));
    this.anchor = null;
    this.caret = { l: a.l + parts.length - 1, c: (parts.length === 1 ? before.length : 0) + parts.at(-1).length };
    this.goal = null;
    this.changed(cx);
  }

  changed(cx) {
    this.stale = true;
    this.refresh();
    this.unfoldTo(this.caret.l);
    this.onChange?.(cx);
  }

  insert(text, kind, cx) {
    const s = this.sel();
    this.replace(s ? s[0] : this.caret, s ? s[1] : this.caret, text, kind, cx);
  }

  history(from, to, cx) {
    const h = from.pop();
    if (!h) return;
    to.push({ lines: this.lines, caret: { ...this.caret }, anchor: this.anchor && { ...this.anchor }, at: 0 });
    Object.assign(this, { lines: h.lines, caret: h.caret, anchor: h.anchor });
    this.changed(cx);
  }

  // Lines touched by the selection (or the caret line).
  touched() {
    const s = this.sel();
    if (!s) return [this.caret.l, this.caret.l];
    return [s[0].l, s[1].c === 0 && s[1].l > s[0].l ? s[1].l - 1 : s[1].l];
  }

  shift(out, cx) {
    const [a, b] = this.touched(), anchor = this.anchor, caret = this.caret;
    this.snapshot(null);
    const lines = this.lines.slice(), moved = {};
    for (let l = a; l <= b; l++) {
      const s = lines[l];
      if (out) { const n = s.startsWith("\t") ? 1 : Math.min(s.match(/^ */)[0].length, this.unit === "\t" ? TAB : this.unit.length); lines[l] = s.slice(n); moved[l] = -n; }
      else if (s.trim() || a === b) { lines[l] = this.unit + s; moved[l] = this.unit.length; }
    }
    this.lines = lines;
    const fix = p => p && { l: p.l, c: Math.max(0, p.c + (moved[p.l] ?? 0)) };
    this.anchor = fix(anchor); this.caret = fix(caret);
    this.changed(cx);
  }

  enter(cx) {
    const s = this.sel(), at = s ? s[0] : this.caret, end = s ? s[1] : this.caret;
    const line = this.lines[at.l], before = line.slice(0, at.c), after = this.lines[end.l].slice(end.c);
    const ind = before.match(/^[ \t]*/)[0];
    if (this.lang.opens(before)) {
      if (/^\s*<\//.test(after)) {
        this.replace(at, end, `\n${ind}${this.unit}\n${ind}`, null, cx);
        this.caret = { l: this.caret.l - 1, c: ind.length + this.unit.length };
        return;
      }
      return this.replace(at, end, `\n${ind}${this.unit}`, null, cx);
    }
    this.replace(at, end, `\n${ind}`, null, cx);
  }

  backspace(word, cx) {
    const s = this.sel();
    if (s) return this.replace(s[0], s[1], "", "del", cx);
    const { l, c } = this.caret, before = this.lines[l].slice(0, c);
    if (c === 0) return l > 0 && this.replace({ l: l - 1, c: this.lines[l - 1].length }, this.caret, "", "del", cx);
    let from = c - 1;
    if (word) from = this.wordLeft(this.caret).c;
    else if (/^ +$/.test(before) && this.unit !== "\t") from = Math.max(0, c - (((c - 1) % this.unit.length) + 1));
    this.replace({ l, c: from }, this.caret, "", "del", cx);
  }

  del(word, cx) {
    const s = this.sel();
    if (s) return this.replace(s[0], s[1], "", "del", cx);
    const { l, c } = this.caret;
    if (c >= this.lines[l].length) return l + 1 < this.lines.length && this.replace(this.caret, { l: l + 1, c: 0 }, "", "del", cx);
    this.replace(this.caret, word ? this.wordRight(this.caret) : { l, c: c + 1 }, "", "del", cx);
  }

  wordLeft({ l, c }) {
    if (c === 0) return l > 0 ? { l: l - 1, c: this.lines[l - 1].length } : { l, c };
    const s = this.lines[l];
    let i = c;
    while (i > 0 && /\s/.test(s[i - 1])) i--;
    if (i > 0 && isWord(s[i - 1])) while (i > 0 && isWord(s[i - 1])) i--;
    else while (i > 0 && !isWord(s[i - 1]) && !/\s/.test(s[i - 1])) i--;
    return { l, c: i };
  }

  wordRight({ l, c }) {
    const s = this.lines[l];
    if (c >= s.length) return l + 1 < this.lines.length ? { l: l + 1, c: 0 } : { l, c };
    let i = c;
    if (isWord(s[i])) while (i < s.length && isWord(s[i])) i++;
    else if (!/\s/.test(s[i])) while (i < s.length && !isWord(s[i]) && !/\s/.test(s[i])) i++;
    while (i < s.length && /\s/.test(s[i])) i++;
    return { l, c: i };
  }

  vertical(n, extend) {
    this.refresh();
    const goal = this.goal ?? this.vcol(this.caret.l, this.caret.c);
    const r = Math.max(0, Math.min(this.rows.length - 1, this.rowOf(this.caret.l) + n)), l = this.rows[r];
    this.setCaret({ l, c: this.colAt(l, goal) }, extend, true);
    this.goal = goal;
  }

  pageRows() { return Math.max(1, Math.floor((this.scroll.viewport_size().height || 400) / this.rowH) - 1); }

  // Keys without a binding: moves, typing, Enter, Backspace, Delete.
  key(e, cx) {
    const m = e.modifiers, ctrl = m.control && !m.alt, shift = m.shift, { l, c } = this.caret, line = this.lines[l];
    const s = this.sel();
    switch (e.key) {
      case "left": this.setCaret(!shift && s ? s[0] : ctrl ? this.wordLeft(this.caret) : c > 0 ? { l, c: c - 1 } : l > 0 ? { l: this.rows[this.rowOf(l) - 1] ?? l - 1, c: Infinity } : this.caret, shift); break;
      case "right": {
        const next = this.rows[this.rowOf(l) + 1];
        this.setCaret(!shift && s ? s[1] : ctrl ? this.wordRight(this.caret) : c < line.length ? { l, c: c + 1 } : next === undefined ? this.caret : { l: next, c: 0 }, shift);
        break;
      }
      case "up": this.vertical(-1, shift); break;
      case "down": this.vertical(1, shift); break;
      case "pageup": this.vertical(-this.pageRows(), shift); break;
      case "pagedown": this.vertical(this.pageRows(), shift); break;
      case "home": {
        const first = line.match(/^[ \t]*/)[0].length;
        this.setCaret(ctrl ? { l: 0, c: 0 } : { l, c: c === first ? 0 : first }, shift);
        break;
      }
      case "end": this.setCaret(ctrl ? { l: this.lines.length - 1, c: Infinity } : { l, c: Infinity }, shift); break;
      case "enter": if (this.readonly) return; this.enter(cx); break;
      case "backspace": if (this.readonly) return; this.backspace(ctrl, cx); break;
      case "delete": if (this.readonly) return; this.del(ctrl, cx); break;
      default: {
        // AltGr is ctrl+alt on Windows: it types (@, #, [, {...).
        const ch = e.key_char;
        if (!ch || (m.control && !m.alt) || m.platform || this.readonly || ch === "\r" || ch === "\n" || ch === "\t") return;
        this.insert(ch, /\s/.test(ch) ? "space" : "type", cx);
      }
    }
    cx.stop_propagation();
    this.reveal();
    cx.notify();
  }

  action(a, cx) {
    const s = this.sel();
    switch (a) {
      case "indent": if (this.readonly) return; if (s && s[0].l !== s[1].l) this.shift(false, cx); else this.insert(this.unit, "type", cx); break;
      case "outdent": if (this.readonly) return; this.shift(true, cx); break;
      case "all": this.anchor = { l: 0, c: 0 }; this.caret = { l: this.lines.length - 1, c: this.lines.at(-1).length }; break;
      case "copy": case "cut": {
        // Without a selection, the whole line, as IntelliJ does.
        const whole = !s, a0 = s ? s[0] : { l: this.caret.l, c: 0 }, b0 = s ? s[1] : this.caret.l + 1 < this.lines.length ? { l: this.caret.l + 1, c: 0 } : { l: this.caret.l, c: this.lines[this.caret.l].length };
        cx.write_to_clipboard(whole ? `${this.lines[this.caret.l]}\n` : this.text(a0, b0));
        if (a === "cut" && !this.readonly) this.replace(a0, b0, "", null, cx);
        break;
      }
      case "paste": {
        if (this.readonly) return;
        const clip = cx.read_from_clipboard();
        if (clip) this.insert(clip.replace(/\r\n?/g, "\n"), null, cx);
        break;
      }
      case "undo": this.history(this.undos, this.redos, cx); break;
      case "redo": this.history(this.redos, this.undos, cx); break;
      case "dup": {
        if (this.readonly) return;
        if (s) { const t = this.text(s[0], s[1]); this.replace(s[1], s[1], t, null, cx); break; }
        const { l, c } = this.caret;
        this.replace({ l, c: this.lines[l].length }, { l, c: this.lines[l].length }, `\n${this.lines[l]}`, null, cx);
        this.caret = { l: l + 1, c };
        break;
      }
      case "fold": this.foldAt(true); break;
      case "unfold": this.foldAt(false); break;
      case "fold_all": this.foldAll(true); break;
      case "unfold_all": this.foldAll(false); break;
    }
    this.reveal();
    cx.notify();
  }

  // Mouse.
  at(e) {
    const z = Number(settings().zoom) || 1, p = e.local_position;
    if (!p || !this.rows?.length) return null;
    const x = p.x / z, y = p.y / z + this.scroll.offset().y;
    const r = Math.max(0, Math.min(this.rows.length - 1, Math.floor(y / this.rowH))), l = this.rows[r];
    if (x < this.gutterW) return { l, c: 0, gutter: true };
    return { l, c: this.colAt(l, (x - this.gutterW - PAD + this.hx) / this.cw()) };
  }

  down(e, cx) {
    this.focus.focus();
    const p = this.at(e);
    if (!p) return;
    if (p.gutter) {
      if (this.ranges.has(p.l)) this.toggleFold(p.l);
      else { this.setCaret({ l: p.l, c: 0 }); this.setCaret(p.l + 1 < this.lines.length ? { l: p.l + 1, c: 0 } : { l: p.l, c: Infinity }, true); }
      return cx.notify();
    }
    if (this.folded.has(p.l) && p.c >= this.lines[p.l].length && e.click_count === 1) { this.toggleFold(p.l); return cx.notify(); }
    if (e.click_count === 2) {
      const s = this.lines[p.l];
      let a = p.c, b = p.c;
      while (a > 0 && isWord(s[a - 1])) a--;
      while (b < s.length && isWord(s[b])) b++;
      this.setCaret({ l: p.l, c: a }); this.setCaret({ l: p.l, c: b }, true);
    } else if (e.click_count >= 3) {
      this.setCaret({ l: p.l, c: 0 }); this.setCaret(p.l + 1 < this.lines.length ? { l: p.l + 1, c: 0 } : { l: p.l, c: Infinity }, true);
    } else {
      this.setCaret(p, e.modifiers.shift);
      this.dragging = true;
    }
    cx.notify();
  }

  drag(e, cx) {
    if (!this.dragging || e.pressed_button !== "left") { this.dragging = false; return; }
    const p = this.at(e);
    if (!p || p.gutter) return;
    if (cmp(p, this.caret)) { this.setCaret(p, true); this.reveal(); cx.notify(); }
  }

  wheel(e, cx) {
    const dx = e.delta?.x ?? 0, dy = e.delta?.y ?? 0, d = e.modifiers?.shift ? dy || dx : dx;
    if (!d || Math.abs(dx) < Math.abs(dy) && !e.modifiers?.shift) return;
    const max = Math.max(0, this.widest * this.cw() + 80 - (this.viewW - this.gutterW));
    this.hx = Math.max(0, Math.min(max, this.hx - d));
    cx.notify();
  }

  cw() { return this.charW || (Number(settings().font_size) || 13) * 0.6; }

  // Brings the caret into view, vertically (whole rows) and sideways.
  reveal(center = false) {
    this.refresh();
    const r = this.rowOf(this.caret.l), top = this.scroll.offset().y, h = this.scroll.viewport_size().height, rh = this.rowH ?? 20;
    if (center && (r * rh < top || (r + 1) * rh > top + h)) this.scroll.scroll_to_item(r, "center");
    else if (r * rh < top) this.scroll.scroll_to_item(r, "top");
    else if (h && (r + 1) * rh > top + h) this.scroll.scroll_to_item(Math.max(0, r - Math.floor(h / rh) + 1), "top");
    const x = this.vcol(this.caret.l, this.caret.c) * this.cw(), w = this.viewW - this.gutterW - PAD * 2;
    if (x < this.hx) this.hx = Math.max(0, x - 40);
    else if (w > 0 && x > this.hx + w - 10) this.hx = x - w + 60;
  }

  // Drawing.
  row(l, t, ctx) {
    const rh = this.rowH, cw = this.cw(), text = this.lines[l] ?? "", c = this.colors;
    const spans = this.tokens[l]?.length || !text ? this.tokens[l] ?? [] : [[text, "default"]];
    const pieces = [];
    let col = 0, cur = null;
    for (const [s, kind, h] of splitHits(spans, ctx.hits?.get(l))) {
      const shown = expand(s, col);
      col += shown.length;
      const color = c[kind] ?? c.default ?? t.foreground, bold = this.lang.bold.has(kind);
      if (cur && cur.color === color && cur.bold === bold && cur.h === h) cur.s += shown;
      else pieces.push(cur = { s: shown, color, bold, h });
    }
    const caretRow = l === this.caret.l && (ctx.focused || !this.readonly), folded = this.folded.has(l), sel = ctx.sel;
    let area = div().flex_1().h(rh).relative().overflow_hidden();
    if (sel && l >= sel[0].l && l <= sel[1].l) {
      const a = l === sel[0].l ? this.vcol(l, sel[0].c) : 0, b = l === sel[1].l ? this.vcol(l, sel[1].c) : col + 1;
      if (b > a) area = area.child(div().absolute().top(0).h(rh).left(PAD + a * cw - this.hx).w((b - a) * cw).bg(ctx.selection));
    }
    area = area.child(div().absolute().top(0).h(rh).left(PAD - this.hx).flex().items_center().whitespace_nowrap()
      .children(pieces.map(p => div().flex_none().text_color(p.color).when(p.bold, el => el.font_bold())
        .when(Boolean(p.h), el => el.bg(p.h === 2 ? CURRENT : HIT)).child(p.s))));
    if (folded) {
      const end = this.lines[this.ranges.get(l)]?.trim() ?? "", tail = end.startsWith("</") ? end : "";
      area = area.child(div().absolute().top(2).h(rh - 4).left(PAD + col * cw - this.hx + 6).px(4).flex().items_center().rounded(3)
        .bg(t.raised ?? "#393b40").text_color(t.dim).text_size(Math.max(10, (Number(settings().font_size) || 13) - 1)).whitespace_nowrap().child(`…${tail}`));
    }
    if (caretRow && ctx.focused) area = area.child(div().absolute().top(2).h(rh - 4).w(2).left(PAD + this.vcol(l, this.caret.c) * cw - this.hx - 1).bg(ctx.caret));
    const chevron = this.ranges.has(l) ? svg(`${ICONS}/${folded ? "chevron-right" : "chevron-down"}.svg`).size(11).text_color(folded ? t.foreground : t.dim) : null;
    return div().id(`${this.id}-${l}`).h(rh).w_full().flex().items_center().when(caretRow, el => el.bg(ctx.line))
      .child(div().w(this.gutterW - 16).h(rh).flex_none().cursor_default().flex().items_center().justify_end().text_color(caretRow ? t.muted : t.dim).child(String(l + 1)))
      .child(div().w(16).h(rh).flex_none().flex().items_center().justify_center().cursor_default().when(Boolean(chevron), el => el.cursor_pointer().child(chevron)))
      .child(area);
  }

  // colors: the merged user colors (xml.*, yaml.*, editor.*). hits: Finder.byLine() or null.
  render(t, font, colors, hits) {
    this.refresh();
    const z = Number(settings().zoom) || 1;
    this.colors = this.lang.colors(colors);
    this.rowH = Math.round((Number(font.font_size) || 13) * 1.6);
    this.gutterW = String(this.lines.length).length * this.cw() + 34;
    const ctx = { sel: this.sel(), hits, focused: this.focus.is_focused(), selection: colors["editor.selection"] ?? "#214283",
      line: colors["editor.caretRow"] ?? "#26282e", caret: colors["editor.caret"] ?? t.foreground };
    const rows = this.rows;
    const id = this.id;
    let el = div().id(id).key_context(CTX).track_focus(this.focus).flex_1().min_h(0).relative().cursor_text()
      .font_family(font.font_family).text_size(font.font_size)
      .on_size_change((s, cx) => { const w = s.width / z; if (Math.abs(w - this.viewW) > 1) { this.viewW = w; cx.notify(); } })
      .on_key_down((e, cx) => this.key(e, cx))
      .on_mouse_down("left", (e, cx) => this.down(e, cx))
      .on_window_mouse_move((e, cx) => this.drag(e, cx))
      .on_window_mouse_up("left", () => { this.dragging = false; })
      .on_scroll_wheel((e, cx) => this.wheel(e, cx))
      .child(div().id(`${id}-measure`).absolute().top(0).left(0).flex().whitespace_nowrap().text_color("#00000000")
        .on_size_change((s, cx) => { const w = s.width / z / 100; if (w > 0 && Math.abs(w - this.charW) > 0.001) { this.charW = w; cx.notify(); } })
        .child("0".repeat(100)))
      .child(v_virtual_list(`${id}-rows`, rows.length, this.rowH, i => String(rows[i]), range => rows.slice(range.start, range.end).map(l => this.row(l, t, ctx)))
        .track_scroll(this.scroll).size_full())
      .child(div().absolute().top(0).bottom(0).right(0).w(14).child(Scrollbar.vertical(`${id}-rows`).size_full()));
    for (const a of Object.keys(ACTIONS)) el = el.on_action(`code_${a}`, (_e, cx) => this.action(a, cx));
    return el;
  }
}
