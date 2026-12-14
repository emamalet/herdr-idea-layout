// The Commit window's diff tab (props.view "diff"): one file's changes, old lines on red, new lines on green,
// with the old and new line numbers. Staged files compare the index to HEAD, others the working tree to the index; props.commit shows that commit's change.
// Ctrl+F finds in it (the viewer's find bar); a double click on a line opens the file there, "Modifier" in its Editor.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { exec, panes, focused, shared, setShared, run, settings, window } from "herdr";
import { Finder, bindFindKeys, findActions, findBar, splitHits, HIT, CURRENT } from "./find.js";

const TABS = "idea.commit.diffs";   // centre tab id -> diff key
const GIT = ["-c", "core.quotepath=false", "--no-optional-locks"];
const icon = (name) => name.includes("/") ? name : `mods/idea-stripe/icons/${name}.svg`;
const ADDED = "#2a4a33", REMOVED = "#5a2d30", ADDED_MARK = "#3d6e48", REMOVED_MARK = "#8a3d42";
const CTX = "IdeaDiff";

const keyOf = (p) => `${p.commit ? "c" + p.commit : p.staged ? "s" : "u"}|${p.on ?? ""}|${p.root}|${p.path}`;

// Shows the file's diff in its centre tab, reusing the one already open for it.
export async function openDiff(p, cx) {
  const tabs = {};
  for (const [id, k] of Object.entries(shared(TABS) ?? {})) if (panes().some(x => x.tab === id && x.mod === "idea-commit")) tabs[id] = k;
  setShared(TABS, tabs);
  const key = keyOf(p), open = Object.keys(tabs).find(id => tabs[id] === key);
  if (open) return run("tab.select", { id: open });
  const before = focused()?.tab, name = p.path.replace(/\/$/, "").split("/").pop();
  run("tab.new", { name: `${name} (diff)`, mod: "idea-commit", props: { view: "diff", ...p } });
  for (let i = 0; i < 40; i++) {
    const f = focused();
    if (f?.tab && f.tab !== before && panes().some(x => x.pane === f.pane && x.mod === "idea-commit"))
      return setShared(TABS, { ...(shared(TABS) ?? {}), [f.tab]: key });
    await cx.sleep(50);
  }
}

// Closes the diff tabs of a repository: once pushed they have nothing left to show.
export function closeDiffs(root, on) {
  const prefix = (staged) => `${staged}|${on ?? ""}|${root}|`;
  for (const [id, k] of Object.entries(shared(TABS) ?? {})) {
    if ((k.startsWith(prefix("s")) || k.startsWith(prefix("u"))) && panes().some(x => x.tab === id && x.mod === "idea-commit")) run("tab.close", { id, confirmed: true });
  }
}
// Unified diff -> rows {kind: hunk|ctx|add|del|note, old, new, text}.
export function parseDiff(out) {
  const rows = [];
  let o = 0, n = 0, inHunk = false;
  for (const line of out.replace(/\r/g, "").split("\n")) {
    const h = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
    if (h) { o = +h[1]; n = +h[2]; inHunk = true; rows.push({ kind: "hunk", text: line }); continue; }
    if (!inHunk) { if (/^Binary files/.test(line)) rows.push({ kind: "note", text: "Fichier binaire modifié" }); continue; }
    const text = line.slice(1).replace(/\t/g, "    ");
    if (line[0] === "+") rows.push({ kind: "add", new: n++, text });
    else if (line[0] === "-") rows.push({ kind: "del", old: o++, text });
    else if (line[0] === " ") rows.push({ kind: "ctx", old: o++, new: n++, text });
    else if (line[0] === "\\") rows.push({ kind: "note", text: line.slice(2) });
    else if (line.startsWith("diff --git")) inHunk = false;
  }
  return rows;
}

export function initDiff(view, p, cx) {
  Object.assign(view, { diff: p, rows: null, full: false, diffScroll: VirtualListScrollHandle.new(), diffFocus: cx.focus_handle() });
  view.finder = new Finder((cx) => findIn(view, 0, cx), (d, cx) => findIn(view, d, cx));
  bindFindKeys(cx, CTX);
  view.loadDiff = (cx) => loadDiff(view, cx);
  view.loadDiff(cx);
  cx.timer.every(3000, (cx) => { if (window()?.active !== false && !view.diffLoading) loadDiff(view, cx, true); });
}

async function loadDiff(view, cx, quiet = false) {
  const p = view.diff, ctx = view.full ? "-U100000" : "-U3";
  view.diffLoading = true;
  if (!quiet) cx.notify();
  try {
    let args;
    if (p.commit) args = ["show", "--no-color", "--format=", "-M", ctx, p.commit, "--", ...(p.from ? [p.from] : []), p.path];
    else if (p.status === "?") args = ["diff", "--no-index", "--no-color", ctx, "--", "/dev/null", p.path];
    else if (p.staged) args = ["diff", "--cached", "--no-color", "-M", ctx, "--", ...(p.from ? [p.from] : []), p.path];
    else args = ["diff", "--no-color", ctx, "--", p.path];
    const r = await exec("git", [...GIT, ...args], { cwd: p.root, on: p.on ?? null, timeout: 30000 });
    if (r.code > 1) { view.diffError = r.stderr.trim() || "git diff a échoué"; return; }
    if (r.stdout === view.diffOut) return;
    view.diffOut = r.stdout; view.diffError = null;
    view.rows = parseDiff(r.stdout);
    view.added = view.rows.filter(x => x.kind === "add").length;
    view.removed = view.rows.filter(x => x.kind === "del").length;
    view.width = Math.max(0, ...view.rows.map(x => x.text.length));
    if (view.finder.open) view.finder.run(view.rows.map(x => x.text), view.finder.current()?.line ?? 0);
  } catch (e) { view.diffError = String(e?.message ?? e); }
  finally { view.diffLoading = false; cx.notify(); }
}

// d = 0: the query changed, look again from the current match; 1 / -1: next / previous match.
function findIn(view, d, cx) {
  const f = view.finder;
  if (!f.open) return openFind(view, cx);
  if (d) f.step(d); else f.run((view.rows ?? []).map(x => x.text), f.current()?.line ?? 0);
  const h = f.current();
  if (h) view.diffScroll.scroll_to_item(h.line, "center");
  cx.notify();
}

function openFind(view, cx) {
  view.finder.show();
  findIn(view, 0, cx);
}

function closeFind(view, cx) {
  if (!view.finder.open) return;
  Object.assign(view.finder, { open: false, hits: [], at: -1 });
  view.diffFocus.focus();
  cx.notify();
}

// The file at a diff row: its line in the working tree (a removed line goes to where it was, the next kept line).
function openAt(view, i, edit, cx) {
  const p = view.diff, rows = view.rows ?? [];
  if (p.path.endsWith("/") || p.commit) return;
  let line = null;
  for (let j = i; j < rows.length && line === null; j++) if (rows[j].new !== undefined) line = rows[j].new;
  setShared("idea.open.req", { file: `${p.root}/${p.path}`, on: p.on ?? null, line: line ?? 1, root: p.root, edit, n: Date.now() });
  run("idea-stripe.open-file");
}

// A list reports which row was clicked but not the click count, so a second click on the same row soon after is the double click.
function rowClicked(view, i, cx) {
  view.diffFocus.focus();
  const now = Date.now(), twice = view.lastClick?.i === i && now - view.lastClick.at < 500;
  view.lastClick = twice ? null : { i, at: now };
  if (twice) openAt(view, i, false, cx);
}

export function renderDiff(view, t) {
  const p = view.diff, mono = settings().font_family, rows = view.rows ?? [], hits = view.finder.open ? view.finder.byLine() : null;
  const tool = (id, name, tip, on, onClick) => div().id(id).size(24).flex_none().flex().items_center().justify_center().rounded(5)
    .bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
    .tooltip(tip).on_click(onClick).child(svg(icon(name)).size(14));
  const num = (v) => div().w(46).flex_none().h_full().pr(8).flex().items_center().justify_end().text_color(t.dim).child(v === undefined ? "" : String(v));
  const text = (x, i) => {
    const color = x.kind === "hunk" ? t.ansi4 : x.kind === "note" ? t.dim : t.foreground;
    const parts = splitHits([[x.text || " ", "t"]], hits?.get(i));
    return h_flex().flex_none().pr(12).text_color(color).when(x.kind === "note", el => el.italic())
      .children(parts.map(([s, , hit]) => div().flex_none().whitespace_nowrap().when(hit > 0, el => el.bg(hit === 2 ? CURRENT : HIT).rounded(2)).child(s)));
  };
  const line = (x, i) => {
    const bg = x.kind === "add" ? ADDED : x.kind === "del" ? REMOVED : x.kind === "hunk" ? t.chrome : null;
    const mark = x.kind === "add" ? ADDED_MARK : x.kind === "del" ? REMOVED_MARK : null;
    return h_flex().h(20).w_full().when(Boolean(bg), el => el.bg(bg))
      .child(div().w(3).h_full().flex_none().when(Boolean(mark), el => el.bg(mark)))
      .child(num(x.old)).child(num(x.new))
      .child(div().w(16).flex_none().text_color(x.kind === "add" ? t.ansi2 : x.kind === "del" ? t.ansi1 : t.dim).child(x.kind === "add" ? "+" : x.kind === "del" ? "−" : ""))
      .child(text(x, i));
  };
  const body = view.diffError
    ? div().p(12).text_color(t.blocked ?? t.ansi1).whitespace_normal().font_family(mono).child(view.diffError)
    : !view.rows ? div().p(12).text_color(t.dim).child("Chargement…")
    : !rows.length ? div().p(12).text_color(t.dim).child(p.path.endsWith("/") ? "Dossier non suivi : ajoutez-le pour voir ses fichiers" : "Aucune différence")
    : div().flex_1().min_h(0).relative().font_family(mono).text_size(12.5)
      .child(div().id("diff-x").size_full().overflow_x_scrollbar()
        .child(v_flex().w_full().min_w(3 + 46 * 2 + 16 + 12 + Math.ceil(view.width * 7.6)).h_full()
          .child(v_virtual_list("diff-rows", rows.length, 20, (i) => String(i), (range) => rows.slice(range.start, range.end).map((x, k) => line(x, range.start + k)))
            .track_scroll(view.diffScroll).flex_1().min_h(0).on_item_click((key, cx) => rowClicked(view, +key, cx)))))
      .child(Scrollbar.vertical("diff-rows").viewport_from_layout().absolute().inset_0());
  const root = v_flex().id("idea-diff").key_context(CTX).track_focus(view.diffFocus).size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(12.5)
    .child(h_flex().h(34).flex_none().px(8).gap(6).items_center().bg(t.chrome).border_b(1).border_color(t.raised)
      .child(tool("diff-reload", "refresh", "Recharger", false, (_e, cx) => view.loadDiff(cx)))
      .child(div().id("diff-full").h(24).px(8).flex_none().flex().items_center().rounded(5).text_size(11.5).cursor_pointer()
        .bg(view.full ? t.selected : t.raised).text_color(view.full ? t.foreground : t.muted).hover(s => s.text_color(t.foreground))
        .tooltip(view.full ? "Afficher seulement les changements" : "Afficher tout le fichier")
        .on_click((_e, cx) => { view.full = !view.full; view.diffOut = null; view.loadDiff(cx); }).child("Fichier complet"))
      .child(div().w(1).h(16).mx(2).bg(t.raised))
      .child(div().flex_none().font_semibold().child(p.path.replace(/\/$/, "").split("/").pop()))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(p.from ? `${p.from} → ${p.path}` : p.path.replace(/\/$/, "").split("/").slice(0, -1).join("/")))
      .child(div().flex_none().px(6).py(1).rounded(4).bg(t.raised).text_size(11).text_color(t.muted)
        .child(p.commit ? `Commit ${p.commit.slice(0, 8)}` : p.status === "?" ? "Nouveau fichier" : p.staged ? "Stagé · index ↔ HEAD" : "Non stagé · copie de travail ↔ index"))
      .when(Boolean(view.rows), el => el
        .child(div().flex_none().text_size(12).text_color(t.ansi2).child(`+${view.added}`))
        .child(div().flex_none().text_size(12).text_color(t.ansi1).child(`−${view.removed}`)))
      .child(div().w(1).h(16).mx(2).bg(t.raised))
      .child(tool("diff-find", "mods/idea-viewer/icons/search.svg", "Rechercher (Ctrl+F)", view.finder.open, (_e, cx) => view.finder.open ? closeFind(view, cx) : openFind(view, cx)))
      .when(!p.path.endsWith("/") && !p.on && !p.commit, el => el.child(div().id("diff-edit").h(24).px(8).gap(5).flex_none().flex().items_center().rounded(5).text_size(11.5).cursor_pointer()
        .bg(t.raised).text_color(t.muted).hover(s => s.text_color(t.foreground)).tooltip("Ouvrir le fichier dans l'éditeur, au premier changement (ou double-clic sur une ligne)")
        .on_click((_e, cx) => openAt(view, Math.max(0, rows.findIndex(x => x.kind === "add" || x.kind === "del")), true, cx))
        .child(svg("mods/idea-viewer/icons/pencil.svg").size(13)).child("Modifier"))))
    .when(view.finder.open, el => el.child(findBar(view.finder, t, settings(), {
      step: (d, cx) => findIn(view, d, cx), close: (cx) => closeFind(view, cx), changed: (cx) => findIn(view, 0, cx) })))
    .child(body);
  return findActions(root, {
    find: (cx) => openFind(view, cx), find_next: (cx) => findIn(view, 1, cx), find_prev: (cx) => findIn(view, -1, cx), find_close: (cx) => closeFind(view, cx),
  });
}
