// Search dialog over the shown space's files, opened by idea-stripe (Ctrl+Shift+F, Ctrl+Shift+N).
// props: { mode: "text" (Find in Files, `git grep`) | "name" (Go to File, `git ls-files`), root, on, query? }.
// Top right: a file type filter (the folder's most common extensions). Enter or double-click opens the file
// in a viewer tab at the line: shared "idea.open.req" + the idea-stripe.open-file command.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, VirtualListScrollHandle, v_virtual_list } from "gpui-base";
import { props, closeOverlay, theme, settings, exec, readTextFile, run, setShared, checking } from "herdr";

const CHROME = "mods/workspace-chrome";
const MAX = 1000;
const BADGES = {
  "pom.xml": ["m", "#e05555"], dockerfile: ["D", "#2496ed"], java: ["C", "#548af7", 7], kt: ["K", "#b877db"], groovy: ["G", "#4fa8a8"],
  gradle: ["G", "#4fa8a8"], xml: ["<>", "#e08855"], xsd: ["<>", "#e08855"], xsl: ["<>", "#e08855"], wsdl: ["<>", "#e08855"],
  html: ["<>", "#e3794b"], css: ["#", "#5c8fd6"], scss: ["#", "#c6538c"], json: ["J", "#d6ae58"], yml: ["Y", "#d36ba3"],
  yaml: ["Y", "#d36ba3"], toml: ["T", "#9aa0a6"], properties: ["P", "#9aa0a6"], conf: ["P", "#9aa0a6"], ini: ["P", "#9aa0a6"],
  sql: ["S", "#36b6c6"], md: ["M", "#8a9bb0"], adoc: ["A", "#8a9bb0"], txt: ["T", "#8a9bb0"], csv: [",", "#5fb865"],
  sh: [">", "#5fb865"], bat: [">", "#5fb865"], ps1: [">", "#5fb865"], js: ["JS", "#e8c547"], mjs: ["JS", "#e8c547"],
  ts: ["TS", "#3d7cd6"], py: ["Py", "#4b8bbe"], png: ["I", "#5cb8a8"], svg: ["I", "#5cb8a8"], pdf: ["P", "#e05555"],
};
const base = (p) => p.split("/").pop();
const dir = (p) => p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
const extOf = (p) => { const n = base(p).toLowerCase(), i = n.lastIndexOf("."); return i > 0 ? n.slice(i + 1) : ""; };
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function fileIcon(name, t) {
  const lower = name.toLowerCase();
  const b = BADGES[lower] ?? BADGES[extOf(lower)];
  if (!b) return svg(`${CHROME}/file-text.svg`).size(14).flex_none().text_color(t.muted);
  const [label, color, radius = 3] = b;
  return h_flex().size(14).flex_none().rounded(radius).bg(color).items_center().justify_center()
    .text_size(label.length > 1 ? 7 : 9).font_semibold().text_color(t.background).child(label);
}

async function git(cwd, args, on, timeout = 30000) {
  try {
    const r = await exec("git", args, { cwd, on, timeout });
    return { ok: r.code === 0, code: r.code, out: r.stdout ?? "", err: (r.stderr ?? "").trim() };
  } catch (e) { return { ok: false, code: -1, out: "", err: String(e?.message ?? e) }; }
}

// Go to File's ranking: exact name, name prefix, name substring, name initials/subsequence, then path substring.
function rank(path, q) {
  const name = base(path).toLowerCase(), p = path.toLowerCase();
  if (q.includes("/")) return p.includes(q) ? 4 : null;
  const stem = name.replace(/\.[^.]+$/, "");
  if (name === q || stem === q) return 0;
  if (name.startsWith(q)) return 1;
  if (name.includes(q)) return 2;
  let i = 0;
  for (const c of name) if (c === q[i]) i++;
  if (i === q.length) return 3;
  return p.includes(q) ? 4 : null;
}

export default class Search extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.mode = p.mode === "name" ? "name" : "text";
    this.root = (p.root ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
    this.on = p.on ?? null;
    this.files = null;
    this.results = [];
    this.at = 0;
    this.busy = false;
    this.error = "";
    this.menu = false;
    this.cache = new Map();
    this.opts = JSON.parse(localStorage.getItem("opts") ?? "{}");
    this.scroll = VirtualListScrollHandle.new();
    this.input = InputState.new({ value: p.query ?? localStorage.getItem(`q:${this.mode}`) ?? "", placeholder: this.placeholder() });
    this.input.on("change", (_e, cx) => this.changed(cx));
    this.input.on("submit", (_e, cx) => this.open(this.results[this.at]));
    this.handle = cx.focus_handle();
    if (checking()) return;
    cx.spawn(async (cx) => {
      const top = await git(this.root, ["rev-parse", "--show-toplevel"], this.on);
      this.git = top.ok;
      if (top.ok && top.out.trim()) this.root = top.out.trim().replace(/\\/g, "/");
      const ls = this.git ? await git(this.root, ["ls-files", "-z", "-co", "--exclude-standard"], this.on, 60000) : null;
      this.files = ls?.ok ? ls.out.split("\0").filter(Boolean) : [];
      if (!this.git) this.fatal = `${this.root} n'est pas un dépôt git : ouvrez un terminal ou Project dans un projet.`;
      this.search(cx);
      cx.timer.after(60, () => this.input.focus());
    });
  }

  placeholder() {
    return this.mode === "text" ? "Texte à chercher dans les fichiers" : "Nom de fichier (Foo, pom.xml, src/main, Foo:42)";
  }

  mask() {
    return localStorage.getItem(`mask:${this.mode}`) ?? "";
  }

  setMask(ext, cx) {
    localStorage.setItem(`mask:${this.mode}`, ext);
    this.menu = false;
    this.search(cx);
    cx.timer.after(30, () => this.input.focus());
  }

  // The folder's extensions, most files first.
  extensions() {
    const n = new Map();
    for (const f of this.files ?? []) { const e = extOf(f); if (e) n.set(e, (n.get(e) ?? 0) + 1); }
    const list = [...n].sort((a, b) => b[1] - a[1]).slice(0, 18);
    const m = this.mask();
    if (m && !list.some(([e]) => e === m)) list.push([m, 0]);
    return list;
  }

  switchMode(mode, cx) {
    if (mode === this.mode) return;
    localStorage.setItem(`q:${this.mode}`, this.input.value());
    this.mode = mode;
    this.menu = false;
    this.input.set_value(localStorage.getItem(`q:${mode}`) ?? this.input.value());
    this.search(cx);
    cx.timer.after(30, () => this.input.focus());
  }

  toggle(opt, cx) {
    this.opts[opt] = !this.opts[opt];
    localStorage.setItem("opts", JSON.stringify(this.opts));
    this.search(cx);
  }

  changed(cx) {
    localStorage.setItem(`q:${this.mode}`, this.input.value());
    if (this.mode === "name") return this.search(cx);
    const token = (this.token = {});
    cx.timer.after(220, (cx) => { if (token === this.token) this.search(cx); });
  }

  // The match finder for highlighting, from the same options as the git grep.
  pattern() {
    const q = this.input.value();
    if (!q) return null;
    try {
      const src = this.opts.regex ? q : escape(q);
      return new RegExp(this.opts.word ? `\\b(?:${src})\\b` : src, this.opts.case ? "g" : "gi");
    } catch { return null; }
  }

  search(cx) {
    this.at = 0;
    this.error = "";
    if (this.files === null || this.fatal) { this.error = this.fatal ?? ""; return cx.notify(); }
    if (this.mode === "name") return this.searchNames(cx);
    const q = this.input.value(), seq = (this.seq = (this.seq ?? 0) + 1);
    if (q.trim().length < 2) { this.results = []; this.busy = false; return cx.notify(); }
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      const m = this.mask();
      const args = ["-c", "core.quotepath=off", "grep", "-z", "-n", "-I", "--max-count=200",
        "--untracked",
        ...(this.opts.case ? [] : ["-i"]), ...(this.opts.word ? ["-w"] : []), this.opts.regex ? "-E" : "-F",
        "-e", q, "--", ...(m ? [`*.${m}`] : [])];
      const r = await git(this.root, args, this.on, 60000);
      if (seq !== this.seq) return;
      this.busy = false;
      if (!r.ok && r.code !== 1) { this.results = []; this.error = r.err.split("\n")[0] || "La recherche a échoué."; return cx.notify(); }
      const out = [];
      for (const line of r.out.split("\n")) {
        if (!line) continue;
        const [path, n, ...rest] = line.split("\0");
        if (!rest.length) continue;
        out.push({ path, line: Number(n), text: rest.join("\0").replace(/\r$/, "") });
        if (out.length > MAX) break;
      }
      this.results = out;
      this.load(out[0]?.path, cx);
      cx.notify();
    });
  }

  searchNames(cx) {
    let q = this.input.value().trim().replace(/\\/g, "/").toLowerCase(), line = null;
    const at = q.match(/^(.*?):(\d+)$/);
    if (at) { q = at[1]; line = Number(at[2]); }
    const m = this.mask();
    const found = [];
    for (const path of this.files) {
      if (m && extOf(path) !== m) continue;
      const score = q ? rank(path, q) : 5;
      if (score !== null) found.push({ path, score, line });
    }
    found.sort((a, b) => a.score - b.score || base(a.path).length - base(b.path).length || a.path.localeCompare(b.path));
    this.results = found.slice(0, 300);
    this.total = found.length;
    cx.notify();
  }

  // The preview reads the selected file once.
  load(path, cx) {
    if (!path || this.cache.has(path)) return;
    this.cache.set(path, null);
    cx.spawn(async (cx) => {
      const text = await readTextFile(`${this.root}/${path}`, { on: this.on }).catch(() => null);
      this.cache.set(path, text === null ? [] : text.replace(/\t/g, "    ").split(/\r?\n/));
      if (this.cache.size > 60) this.cache.delete(this.cache.keys().next().value);
      cx.notify();
    });
  }

  select(i, cx) {
    this.at = i;
    this.scroll.scroll_to_item(i);
    if (this.mode === "text") this.load(this.results[i]?.path, cx);
    cx.notify();
  }

  open(item) {
    if (!item) return;
    setShared("idea.open.req", { file: `${this.root}/${item.path}`, on: this.on, line: item.line ?? null, root: this.root, n: Date.now() });
    run("idea-stripe.open-file");
    closeOverlay(props().overlay);
  }

  key(e, cx) {
    if (e.key === "escape" && this.menu) { this.menu = false; cx.stop_propagation(); return cx.notify(); }
    const n = this.results.length;
    if ((e.key === "down" || e.key === "up") && n) this.select((this.at + (e.key === "down" ? 1 : n - 1)) % n, cx);
    else if ((e.key === "pagedown" || e.key === "pageup") && n) this.select(Math.max(0, Math.min(n - 1, this.at + (e.key === "pagedown" ? 12 : -12))), cx);
    else if (e.key === "tab") this.switchMode(this.mode === "text" ? "name" : "text", cx);
    else return;
    cx.stop_propagation();
  }

  // A line with every match on the accent.
  marked(text, re, t, fg) {
    const parts = [];
    let last = 0;
    if (re) {
      re.lastIndex = 0;
      for (let m; (m = re.exec(text)) && parts.length < 40;) {
        if (!m[0]) { re.lastIndex++; continue; }
        if (m.index > last) parts.push([text.slice(last, m.index), false]);
        parts.push([m[0], true]);
        last = m.index + m[0].length;
      }
    }
    if (last < text.length) parts.push([text.slice(last), false]);
    return h_flex().flex_1().min_w(0).overflow_hidden().whitespace_nowrap().children(parts.map(([s, hit]) => hit
      ? div().flex_none().rounded(2).bg(t.selection ?? t.accent).text_color(t.foreground).font_semibold().child(s)
      : div().flex_none().text_color(fg).child(s)));
  }

  // The line around the first match, so a long one still shows it.
  excerpt(text, re) {
    let s = text.replace(/^\s+/, "");
    re && (re.lastIndex = 0);
    const at = re ? (re.exec(s)?.index ?? 0) : 0;
    if (at > 60) s = "…" + s.slice(at - 40);
    return s.length > 220 ? s.slice(0, 220) + "…" : s;
  }

  // Rows of a virtual list cannot own handlers: the list reports the clicked key.
  clicked(i, cx) {
    const now = Date.now(), again = this.lastClick?.i === i && now - this.lastClick.at < 450;
    this.lastClick = again ? null : { i, at: now };
    if (again && this.results[i]) this.open(this.results[i]);
    else this.select(i, cx);
  }

  row(item, i, re, nameRe, t, font) {
    const sel = i === this.at;
    const el = h_flex().h(26).px(10).gap(8).flex_none().items_center().cursor_pointer()
      .when(sel, (el) => el.bg(t.selected)).when(!sel, (el) => el.hover((s) => s.bg(t.hover)));
    if (this.mode === "text") {
      return el.child(div().flex_1().min_w(0).font_family(font.font_family).text_size(12).child(this.marked(this.excerpt(item.text, re), re, t, t.foreground)))
        .child(h_flex().flex_none().max_w(320).gap(6).items_center()
          .child(fileIcon(base(item.path), t))
          .child(div().truncate().text_size(12).text_color(t.muted).child(base(item.path)))
          .child(div().flex_none().text_size(12).text_color(t.dim).child(String(item.line))));
    }
    const name = base(item.path);
    return el.child(fileIcon(name, t))
      .child(h_flex().flex_none().max_w(360).child(this.marked(name, nameRe, t, t.foreground)))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(dir(item.path)));
  }

  preview(t, font, re) {
    const item = this.results[this.at];
    const lines = item ? this.cache.get(item.path) : null;
    const head = h_flex().h(26).flex_none().px(10).gap(6).items_center().border_b(1).border_color(t.border)
      .child(item ? fileIcon(base(item.path), t) : div())
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(item ? `${item.path}:${item.line}` : ""));
    let body = v_flex().flex_1().min_h(0).overflow_hidden().py(4).font_family(font.font_family).text_size(12);
    if (lines?.length) {
      const from = Math.max(0, item.line - 7), to = Math.min(lines.length, item.line + 8);
      const gutter = String(to).length * 8 + 16;
      for (let i = from; i < to; i++) {
        const hit = i + 1 === item.line;
        body = body.child(h_flex().h(18).flex_none().items_center().when(hit, (el) => el.bg(t.hover))
          .child(div().w(gutter).flex_none().pr(10).text_right().text_color(t.dim).child(String(i + 1)))
          .child(hit ? this.marked(lines[i], re, t, t.foreground) : div().flex_1().min_w(0).overflow_hidden().whitespace_nowrap().text_color(t.muted).child(lines[i] || " ")));
      }
    }
    return v_flex().h(250).flex_none().border_t(1).border_color(t.border).bg(t.background).child(head).child(body);
  }

  render() {
    const t = theme(), font = settings(), re = this.mode === "text" ? this.pattern() : null, m = this.mask();
    const tab = (id, label) => div().id(`mode-${id}`).px(10).py(4).rounded(6).cursor_pointer()
      .text_color(this.mode === id ? t.foreground : t.muted).when(this.mode === id, (el) => el.bg(t.selected))
      .when(this.mode !== id, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => this.switchMode(id, cx)).child(label);
    const opt = (id, label, tip) => div().id(`opt-${id}`).px(6).h(22).flex().items_center().rounded(4).cursor_pointer().border(1)
      .text_size(12).font_family(font.font_family)
      .border_color(this.opts[id] ? t.accent : "#00000000").text_color(this.opts[id] ? t.foreground : t.muted)
      .when(Boolean(this.opts[id]), (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
      .tooltip(tip).on_click((_e, cx) => this.toggle(id, cx)).child(label);
    const maskBtn = h_flex().id("mask").h(26).px(8).gap(6).items_center().rounded(6).border(1).cursor_pointer()
      .border_color(m ? t.accent : t.input).bg(t.background).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.menu = !this.menu; cx.notify(); })
      .child(svg(`${CHROME}/files.svg`).size(13).text_color(m ? t.accent : t.muted))
      .child(div().text_size(12).text_color(t.foreground).child(m ? `*.${m}` : "Tous les types"))
      .child(svg(`${CHROME}/chevron-down.svg`).size(11).text_color(t.dim));

    const count = this.files === null ? "lecture des fichiers…"
      : this.mode === "name" ? `${this.total ?? 0} fichier${this.total > 1 ? "s" : ""}`
      : this.busy ? "recherche…"
      : this.input.value().trim().length < 2 ? `${this.files.length} fichiers`
      : `${this.results.length > MAX ? `${MAX}+` : this.results.length} résultat${this.results.length > 1 ? "s" : ""} dans ${new Set(this.results.map((r) => r.path)).size} fichier(s)`;

    const header = h_flex().h(30).flex_none().gap(6).items_center()
      .child(tab("text", "Dans les fichiers")).child(tab("name", "Fichiers"))
      .child(div().flex_1().min_w(0).truncate().pl(8).text_size(12).text_color(t.dim).child(count))
      .when(this.busy, (el) => el.child(svg(`${CHROME}/spinner.svg`).size(13).text_color(t.dim).spin(900)))
      .when(this.mode === "text", (el) => el.child(opt("case", "Cc", "Respecter la casse")).child(opt("word", "W", "Mots entiers")).child(opt("regex", ".*", "Expression régulière")))
      .child(maskBtn);

    const box = h_flex().h(34).flex_none().px(10).gap(8).items_center().rounded(8).border(1).border_color(t.accent).bg(t.background)
      .child(svg(`${CHROME}/search.svg`).size(14).flex_none().text_color(t.dim))
      .child(Input.new(this.input).flex_1().text_color(t.foreground).when(this.mode === "text", (el) => el.font_family(font.font_family)));

    const q = this.input.value().trim().replace(/:\d+$/, ""), nameRe = this.mode === "name" && q && !q.includes("/") ? new RegExp(escape(q), "gi") : null;
    const n = Math.min(this.results.length, MAX);
    // The virtual list needs a definite height: the dialog's, less the header, the field, the preview and the footer.
    const listH = Math.max(120, (this.height ?? 660) - 24 - 30 - 34 - 18 - 8 * 3 - (this.mode === "text" && n ? 250 + 8 : 0));
    const empty = this.error || (this.files === null ? "" : this.mode === "text" && this.input.value().trim().length < 2 ? "Tapez au moins 2 caractères." : "Aucun résultat.");
    const list = v_flex().relative().h(listH).flex_none().rounded(6).border(1).border_color(t.border).bg(t.surface ?? t.background)
      .when(n === 0, (el) => el.child(div().p(10).text_color(this.error ? t.blocked : t.dim).child(empty)))
      .when(n > 0, (el) => el
        .child(v_virtual_list("results", n, 26, (i) => String(i),
          (range) => this.results.slice(range.start, range.end).map((r, k) => this.row(r, range.start + k, re, nameRe, t, font)))
          .on_item_click((key, cx) => this.clicked(Number(key), cx))
          .track_scroll(this.scroll))
        .child(Scrollbar.vertical("results").absolute().inset_0()));

    const menu = v_flex().id("mask-menu").absolute().top(46).right(12).w(200).p(4).gap(1)
      .rounded(8).border(1).border_color(t.input).bg(t.popover).shadow_lg()
      .children([["", this.files?.length ?? 0], ...this.extensions()].map(([e, n]) => h_flex().id(`ext-${e || "all"}`).h(26).px(8).gap(8).items_center().rounded(5)
        .cursor_pointer().when(e === m, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.setMask(e, cx))
        .child(e ? fileIcon(`x.${e}`, t) : svg(`${CHROME}/files.svg`).size(14).text_color(t.muted))
        .child(div().flex_1().text_color(t.foreground).child(e ? `*.${e}` : "Tous les types"))
        .child(div().text_size(11).text_color(t.dim).child(n ? String(n) : ""))));

    const foot = h_flex().h(18).flex_none().gap(14).text_size(11).text_color(t.dim)
      .child(div().flex_1().min_w(0).truncate().child(this.root))
      .child(div().child("↑↓ naviguer · Entrée ouvrir · Tab changer de recherche"));

    return v_flex().id("idea-search").track_focus(this.handle)
      .on_size_change((size, cx) => { const h = size.height / (settings().zoom ?? 1); if (h !== this.height) { this.height = h; cx.notify(); } }).on_key_down((e, cx) => this.key(e, cx))
      .relative().size_full().p(12).gap(8).bg(t.popover).text_size(13)
      .child(header)
      .child(box)
      .child(list)
      .when(this.mode === "text" && this.results.length > 0, (el) => el.child(this.preview(t, font, re)))
      .child(foot)
      .when(this.menu, (el) => el.child(menu));
  }
}
