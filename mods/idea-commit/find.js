// Copy of mods/idea-viewer/find.js (a mod can't import from another one): keep both identical.
// Find bar of the viewer and the Commit diff tab: Ctrl+F opens it,
// Enter / F3 go to the next match, Shift+Enter / Shift+F3 to the previous one, Escape closes it.
// The keys are GPUI bindings on the view's key context (`ctx`), and on `ctx > Input` so they win over
// the Editor's own bindings while it has the keyboard.
import { div, svg } from "gpui-kit";
import { h_flex, Input, InputState } from "gpui-base";

const ICONS = "mods/idea-viewer/icons";
export const HIT = "#5b4b1c", CURRENT = "#9c7a1c";
const MAX = 10000;
const bound = new Set();

export function bindFindKeys(cx, ctx, extra = []) {
  if (bound.has(ctx)) return;
  bound.add(ctx);
  const keys = [["ctrl-f", "find"], ["f3", "find_next"], ["shift-f3", "find_prev"], ["escape", "find_close"], ...extra];
  cx.bind_keys(keys.flatMap(([keystroke, a]) => [ctx, `${ctx} > Input`].map(context => ({ keystroke, action: `idea_${a}`, context }))));
}

// Wires the actions on the view's root element; `handlers` = { find, find_next, find_prev, find_close, ...extra }, each fn(cx).
export function findActions(el, handlers) {
  for (const [name, fn] of Object.entries(handlers)) el = el.on_action(`idea_${name}`, (_e, cx) => fn(cx));
  return el;
}

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export class Finder {
  // onChange(cx): the query or an option changed, run() again. onStep(d, cx): Enter in the field.
  constructor(onChange, onStep) {
    this.state = InputState.new({ placeholder: "Rechercher" });
    Object.assign(this, { open: false, matchCase: false, word: false, regex: false, hits: [], at: -1, error: false });
    this.state.on("change", (_e, cx) => { onChange(cx); cx.notify(); });
    this.state.on("submit", (e, cx) => onStep?.(e?.shift ? -1 : 1, cx));
  }

  query() { return this.open ? this.state.value() : ""; }

  // lines: the text as an array of lines. Matches are { line, start, end } in that line; `from` is the line
  // the current match should start at.
  run(lines, from = 0) {
    this.hits = []; this.error = false; this.at = -1;
    const q = this.query();
    if (!q) return;
    let re;
    try { re = new RegExp(this.word ? `\\b(?:${this.regex ? q : escape(q)})\\b` : this.regex ? q : escape(q), this.matchCase ? "g" : "gi"); }
    catch { this.error = true; return; }
    for (let i = 0; i < lines.length && this.hits.length < MAX; i++) {
      re.lastIndex = 0;
      for (let m; (m = re.exec(lines[i])) && this.hits.length < MAX;) {
        if (!m[0].length) { re.lastIndex++; continue; }
        this.hits.push({ line: i, start: m.index, end: m.index + m[0].length });
      }
    }
    if (this.hits.length) this.at = Math.max(0, this.hits.findIndex(h => h.line >= from));
  }

  current() { return this.hits[this.at] ?? null; }

  step(d) {
    if (!this.hits.length) return null;
    this.at = (this.at + d + this.hits.length) % this.hits.length;
    return this.current();
  }

  // Matches per line, for painting: Map line -> [{start, end, cur}].
  byLine() {
    const m = new Map();
    this.hits.forEach((h, i) => { if (!m.has(h.line)) m.set(h.line, []); m.get(h.line).push({ ...h, cur: i === this.at }); });
    return m;
  }

  show(seed) {
    this.open = true;
    if (seed && !seed.includes("\n")) this.state.set_value(seed);
    const v = this.state.value();
    this.state.set_selected_range({ start: 0, end: v.length });
    this.state.focus();
  }

  release() { this.state.release(); }
}

// The bar: field, match count, options, previous/next, close. on = { step(d, cx), close(cx), changed(cx) }.
export function findBar(f, t, font, on) {
  const btn = (id, icon, tip, fn) => div().id(id).size(22).flex_none().flex().items_center().justify_center().rounded(4)
    .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(tip)
    .on_click((_e, cx) => fn(cx)).child(svg(`${ICONS}/${icon}.svg`).size(14));
  const opt = (id, label, tip) => div().id(`find-${id}`).h(22).px(6).flex_none().flex().items_center().rounded(4).cursor_pointer().border(1)
    .font_family(font.font_family).text_size(12)
    .border_color(f[id] ? t.accent : "#00000000").text_color(f[id] ? t.foreground : t.muted)
    .when(Boolean(f[id]), el => el.bg(t.selected)).hover(s => s.bg(t.hover)).tooltip(tip)
    .on_click((_e, cx) => { f[id] = !f[id]; on.changed(cx); cx.notify(); }).child(label);
  const q = f.state.value();
  const count = !q ? "" : f.error ? "Expression invalide" : !f.hits.length ? "Aucun résultat"
    : `${f.at + 1} / ${f.hits.length >= MAX ? `${MAX}+` : f.hits.length}`;
  return h_flex().h(34).flex_none().px(8).gap(4).items_center().bg(t.chrome).border_b(1).border_color(t.border)
    .child(h_flex().w(320).flex_none().h(26).px(8).gap(6).items_center().rounded(5).border(1)
      .border_color(q && (f.error || !f.hits.length) ? t.ansi1 : t.accent).bg(t.background)
      .child(svg(`${ICONS}/search.svg`).size(13).flex_none().text_color(t.dim))
      .child(Input.new(f.state).flex_1().text_color(t.foreground).font_family(font.font_family).text_size(12.5)))
    .child(div().w(110).flex_none().pl(6).text_size(12).text_color(q && (f.error || !f.hits.length) ? t.ansi1 : t.dim).truncate().child(count))
    .child(btn("find-prev", "arrow-up", "Précédent (Maj+Entrée, Maj+F3)", cx => on.step(-1, cx)))
    .child(btn("find-next", "arrow-down", "Suivant (Entrée, F3)", cx => on.step(1, cx)))
    .child(div().w(1).h(16).mx(4).bg(t.border))
    .child(opt("matchCase", "Cc", "Respecter la casse"))
    .child(opt("word", "W", "Mots entiers"))
    .child(opt("regex", ".*", "Expression régulière"))
    .child(div().flex_1())
    .child(btn("find-close", "close", "Fermer (Échap)", cx => on.close(cx)));
}

// Splits [text, kind] spans of one line at the matches: [text, kind, 0 | 1 (match) | 2 (current match)].
export function splitHits(spans, hits) {
  if (!hits?.length) return spans.map(([s, k]) => [s, k, 0]);
  const out = [];
  let pos = 0;
  for (const [s, k] of spans) {
    for (let i = 0; i < s.length;) {
      const at = pos + i, h = hits.find(h => h.start <= at && h.end > at);
      const stop = h ? h.end : (hits.find(h => h.start > at)?.start ?? Infinity);
      const e = Math.min(s.length, stop - pos);
      out.push([s.slice(i, e), k, h ? (h.cur ? 2 : 1) : 0]);
      i = e;
    }
    pos += s.length;
  }
  return out;
}
