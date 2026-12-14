// The Commit window's conflict tab (props.view "merge"), like IntelliJ's three-way merge: the current branch (HEAD) on the left,
// the result in the middle, the incoming change on the right. Per conflict, » takes the left side, « the right one (both can be
// taken, in the order clicked), × goes back to the common ancestor. Apply writes the result and runs `git add`.
// The conflicts come from the markers git left in the working file (diff3 style also gives the common ancestor).
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { exec, panes, focused, shared, setShared, run, settings, readTextFile, writeTextFile } from "herdr";

const TABS = "idea.commit.diffs";   // centre tab id -> key (shared with the diff tabs)
const GIT = ["-c", "core.quotepath=false", "--no-optional-locks"];
const ROW = 20, GUTTER = 44;
const OPEN = /^<{7}(?: (.*))?$/, BASE = /^\|{7}(?: .*)?$/, MID = /^={7}$/, CLOSE = /^>{7}(?: (.*))?$/;

const keyOf = (p) => `m|${p.on ?? ""}|${p.root}|${p.path}`;

// Shows the file's merge in its centre tab, reusing the one already open for it.
export async function openMerge(p, cx) {
  const tabs = {};
  for (const [id, k] of Object.entries(shared(TABS) ?? {})) if (panes().some(x => x.tab === id && x.mod === "idea-commit")) tabs[id] = k;
  setShared(TABS, tabs);
  const key = keyOf(p), open = Object.keys(tabs).find(id => tabs[id] === key);
  if (open) return run("tab.select", { id: open });
  const before = focused()?.tab;
  run("tab.new", { name: `${p.path.split("/").pop()} (fusion)`, mod: "idea-commit", props: { view: "merge", root: p.root, on: p.on ?? null, path: p.path } });
  for (let i = 0; i < 40; i++) {
    const f = focused();
    if (f?.tab && f.tab !== before && panes().some(x => x.pane === f.pane && x.mod === "idea-commit"))
      return setShared(TABS, { ...(shared(TABS) ?? {}), [f.tab]: key });
    await cx.sleep(50);
  }
}

// Text with conflict markers -> [{common: lines} | {ours, base, theirs, oursLabel, theirsLabel}], null when there is no conflict.
export function parseConflicts(text) {
  const segs = [];
  let common = [], c = null, part = null;
  for (const line of text.split("\n")) {
    if (!c && OPEN.test(line)) {
      if (common.length) segs.push({ common }); common = [];
      c = { ours: [], base: [], theirs: [], oursLabel: line.match(OPEN)[1] ?? "HEAD", theirsLabel: "" }; part = "ours";
    } else if (c && part === "ours" && BASE.test(line)) part = "base";
    else if (c && part !== "theirs" && MID.test(line)) part = "theirs";
    else if (c && part === "theirs" && CLOSE.test(line)) { c.theirsLabel = line.match(CLOSE)[1] ?? ""; segs.push(c); c = null; part = null; }
    else if (c) c[part].push(line);
    else common.push(line);
  }
  if (c) return null; // unterminated markers: leave the file to the editor
  if (common.length) segs.push({ common });
  return segs.some(s => !s.common) ? segs : null;
}

// What the result shows for a conflict: the sides taken in the order clicked, else the ancestor.
const resultOf = (c) => c.taken.length ? c.taken.flatMap(s => c[s]) : c.base;
const settled = (c) => c.taken.length > 0 || c.ignored;

function build(segs) {
  const list = [];
  for (const s of segs) if (!s.common) { s.taken = []; s.ignored = false; s.id = list.length; list.push(s); }
  return { list };
}

// The file as rows aligned over the three columns; a conflict spans as many rows as its longest side.
function layoutRows(segs) {
  const out = [];
  for (const c of segs) {
    if (c.common) { for (const text of c.common) out.push({ l: text, m: text, r: text }); continue; }
    const res = resultOf(c), n = Math.max(c.ours.length, res.length, c.theirs.length, 1);
    for (let i = 0; i < n; i++) out.push({ c, first: i === 0, l: c.ours[i], m: res[i], r: c.theirs[i] });
  }
  return out;
}

export function initMerge(view, p, cx) {
  Object.assign(view, { merge: p, segs: null, list: [], rows: [], mergeScroll: VirtualListScrollHandle.new(), mergeError: null, applying: false, current: -1 });
  view.loadMerge = (cx) => loadMerge(view, cx);
  view.loadMerge(cx);
}

async function loadMerge(view, cx) {
  const p = view.merge;
  try {
    const raw = await readTextFile(`${p.root}/${p.path}`, { on: p.on ?? null });
    if (raw === null || raw === undefined) throw new Error("Fichier introuvable");
    const segs = parseConflicts(raw.replace(/\r\n/g, "\n"));
    if (!segs) { view.mergeError = "Aucun conflit à fusionner dans ce fichier (marqueurs absents ou incomplets). Ouvrez-le dans l'éditeur, puis marquez-le résolu."; return; }
    const { list } = build(segs);
    Object.assign(view, { disk: raw, eol: raw.includes("\r\n") ? "\r\n" : "\n", segs, list, mergeError: null, current: 0 });
    view.rows = layoutRows(segs);
    view.width = Math.max(0, ...view.rows.flatMap(x => [x.l, x.m, x.r]).map(s => (s ?? "").length));
  } catch (e) { view.mergeError = String(e?.message ?? e); }
  finally { cx.notify(); }
}

const relayout = (view) => { view.rows = layoutRows(view.segs); };
const unresolved = (view) => view.list.filter(c => !settled(c)).length;

function take(view, c, side, cx) {
  c.ignored = false;
  c.taken = c.taken.includes(side) ? c.taken.filter(s => s !== side) : [...c.taken, side];
  relayout(view); cx.notify();
}
function ignore(view, c, cx) { c.taken = []; c.ignored = true; relayout(view); cx.notify(); }
function takeAll(view, side, cx) {
  for (const c of view.list) { c.taken = [side]; c.ignored = false; }
  relayout(view); cx.notify();
}

function jump(view, d, cx) {
  const open = view.list.filter(c => !settled(c));
  const pool = open.length ? open : view.list;
  if (!pool.length) return;
  const from = view.current, next = d > 0 ? pool.find(c => c.id > from) ?? pool[0] : [...pool].reverse().find(c => c.id < from) ?? pool.at(-1);
  view.current = next.id;
  const at = view.rows.findIndex(r => r.c === next);
  if (at >= 0) view.mergeScroll.scroll_to_item(at, "center");
  cx.notify();
}

async function apply(view, cx) {
  const p = view.merge;
  if (view.applying || unresolved(view)) return;
  view.applying = true; view.mergeError = null; cx.notify();
  try {
    const lines = view.segs.flatMap(s => s.common ?? resultOf(s));
    const out = view.eol === "\n" ? lines.join("\n") : lines.join("\r\n");
    await writeTextFile(`${p.root}/${p.path}`, out, view.disk);
    const r = await exec("git", [...GIT, "add", "--", p.path], { cwd: p.root, on: p.on ?? null, timeout: 30000 });
    if (r.code !== 0) throw new Error(r.stderr.trim() || "git add a échoué");
    const tab = focused()?.tab;
    if (tab) run("tab.close", { id: tab, confirmed: true });
  } catch (e) { view.mergeError = String(e?.message ?? e); }
  finally { view.applying = false; cx.notify(); }
}

export function renderMerge(view, t) {
  const p = view.merge, mono = settings().font_family;
  const REST = "#5a2d30", REST_MARK = "#8a3d42", SIDE = "#2f3b52", DONE = "#2a4a33", DONE_MARK = "#3d6e48", FADED = "#2a2d33";
  const btn = (id, label, tip, onClick, o = {}) => div().id(id).h(24).px(8).flex_none().flex().items_center().rounded(5).text_size(11.5)
    .bg(o.primary && !o.disabled ? t.accent : t.raised).text_color(o.disabled ? t.dim : o.primary ? t.accent_foreground : t.muted).tooltip(tip)
    .when(!o.disabled, el => el.cursor_pointer().hover(s => s.text_color(o.primary ? t.accent_foreground : t.foreground)).on_click(onClick)).child(label);
  const arrow = (id, label, tip, onClick, on) => div().id(id).size(18).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer()
    .bg(on ? t.accent : t.chrome).text_color(on ? t.accent_foreground : t.foreground).hover(s => s.bg(t.hover)).tooltip(tip).on_click(onClick).child(label);
  const cell = (text, bg, mark) => h_flex().flex_1().min_w(0).h_full().overflow_hidden().when(Boolean(bg), el => el.bg(bg))
    .child(div().w(3).h_full().flex_none().when(Boolean(mark), el => el.bg(mark)))
    .child(div().flex_1().min_w(0).px(6).whitespace_nowrap().overflow_hidden().child((text ?? "").replace(/\t/g, "    ") || " "));
  const row = (x) => {
    if (!x.c) return h_flex().h(ROW).w_full().child(cell(x.l)).child(div().w(GUTTER).flex_none()).child(cell(x.m)).child(div().w(GUTTER).flex_none()).child(cell(x.r));
    const c = x.c, done = settled(c), here = view.current === c.id;
    const side = (text, taken) => text === undefined ? cell(null, here ? "#1f2430" : null, null) : cell(text, done && !taken ? FADED : SIDE, done && taken ? DONE_MARK : REST_MARK);
    const mid = x.m === undefined ? cell(null, done ? null : REST, null) : cell(x.m, done ? DONE : REST, done ? DONE_MARK : REST_MARK);
    const gutter = (kids) => div().w(GUTTER).flex_none().h_full().flex().items_center().justify_center().gap(2).children(x.first ? kids : []);
    return h_flex().h(ROW).w_full()
      .child(side(x.l, c.taken.includes("ours")))
      .child(gutter([arrow(`m-o-${c.id}`, "»", "Prendre la version de gauche (HEAD)", (_e, cx) => take(view, c, "ours", cx), c.taken.includes("ours")),
        arrow(`m-x-${c.id}`, "×", "Ignorer : revenir à l'ancêtre commun", (_e, cx) => ignore(view, c, cx), c.ignored)]))
      .child(mid)
      .child(gutter([arrow(`m-t-${c.id}`, "«", "Prendre la version de droite (entrant)", (_e, cx) => take(view, c, "theirs", cx), c.taken.includes("theirs"))]))
      .child(side(x.r, c.taken.includes("theirs")));
  };
  const left = view.list[0]?.oursLabel || "HEAD", right = view.list[0]?.theirsLabel || "Entrant";
  const head = (label, sub) => h_flex().flex_1().min_w(0).h_full().px(8).gap(6).items_center().child(div().flex_none().font_semibold().child(label))
    .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(sub));
  const left_n = unresolved(view), n = view.list.length;
  const body = view.mergeError && !view.segs
    ? div().p(12).text_color(t.blocked ?? t.ansi1).whitespace_normal().child(view.mergeError)
    : !view.segs ? div().p(12).text_color(t.dim).child("Chargement…")
    : div().flex_1().min_h(0).relative().font_family(mono).text_size(12.5)
      .child(v_virtual_list("merge-rows", view.rows.length, ROW, (i) => String(i), (range) => view.rows.slice(range.start, range.end).map(row))
        .track_scroll(view.mergeScroll).size_full())
      .child(Scrollbar.vertical("merge-rows").viewport_from_layout().absolute().inset_0());
  return v_flex().id("idea-merge").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(12.5)
    .child(h_flex().h(34).flex_none().px(8).gap(6).items_center().bg(t.chrome).border_b(1).border_color(t.raised)
      .child(div().flex_none().font_semibold().child(p.path.split("/").pop()))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(p.path.split("/").slice(0, -1).join("/")))
      .when(Boolean(view.segs), el => el
        .child(div().flex_none().text_size(12).text_color(left_n ? (t.blocked ?? t.ansi1) : t.ansi2).child(left_n ? `${left_n} conflit${left_n > 1 ? "s" : ""} sur ${n}` : `${n} résolu${n > 1 ? "s" : ""}`))
        .child(btn("mg-prev", "↑", "Conflit précédent", (_e, cx) => jump(view, -1, cx)))
        .child(btn("mg-next", "↓", "Conflit suivant", (_e, cx) => jump(view, 1, cx)))
        .child(btn("mg-all-l", "Tout à gauche", "Prendre HEAD pour tous les conflits", (_e, cx) => takeAll(view, "ours", cx)))
        .child(btn("mg-all-r", "Tout à droite", "Prendre l'entrant pour tous les conflits", (_e, cx) => takeAll(view, "theirs", cx)))
        .child(btn("mg-apply", view.applying ? "Application…" : "Appliquer", left_n ? "Résolvez d'abord tous les conflits" : "Écrit le fichier et le stage (git add)",
          (_e, cx) => apply(view, cx), { primary: true, disabled: left_n > 0 || view.applying }))))
    .when(Boolean(view.segs && view.mergeError), el => el.child(div().px(10).py(4).text_color(t.blocked ?? t.ansi1).whitespace_normal().child(view.mergeError)))
    .when(Boolean(view.segs), el => el.child(h_flex().h(26).flex_none().bg(t.chrome).border_b(1).border_color(t.raised).text_size(11.5)
      .child(head("Gauche · HEAD", left)).child(div().w(GUTTER).flex_none()).child(head("Résultat", "")).child(div().w(GUTTER).flex_none()).child(head("Droite · entrant", right))))
    .child(body);
}
