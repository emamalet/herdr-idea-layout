// Database tool: the dbhub.toml connections as a tree (right panel, props.view "tree"),
// an SQL console with the history of what ran (bottom dock, props.view "console"),
// and result grids in centre tabs (props.view "data": a table, or the console's last SELECT).
// Queries run read-only; a statement that writes asks for confirmation first.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, InputState, Input, Scrollbar, v_virtual_list } from "gpui-base";
import { exec, appHome, props, shared, setShared, run, theme as herdrTheme, settings, openOverlay, nextCommand, notify, checking, panes, focused } from "herdr";
// Herdr gives mods only the root's colors for now: the layout block can override some in props.colors.
const theme = () => { const p = props(); return { ...herdrTheme(), ...(p?.tint && { background: p.tint, chrome: p.tint }), ...p?.colors }; };

const icon = (name) => `mods/idea-stripe/icons/${name}.svg`;
const chevron = (open) => `mods/files/chevron-${open ? "down" : "right"}.svg`;
const KEY = "idea.db.console";
const LOG = "idea.db.log";        // what ran, newest last: {n, at, source, sql, ok, info}
const TABS = "idea.db.tabs";      // centre tab id -> what it shows ("t:<source>:<schema>.<table>" or "console")
const RESULT = "idea.db.result";  // the console's last SELECT for the "console" tab: {source, sql, n}
const LIMIT = 500;
const WRITES = /\b(insert|update|delete|merge|upsert|create|alter|drop|truncate|grant|revoke|comment|vacuum|reindex|cluster|copy|call|do|refresh|lock|security|reassign)\b/i;

async function query(req) {
  const script = `${appHome().replace(/[\\/]+$/, "")}/mods/idea-database/query.mjs`;
  const r = await exec("node", [script, JSON.stringify(req)], { timeout: 75000 });
  let out = null;
  try { out = JSON.parse(r.stdout); } catch { throw new Error((r.stderr || r.stdout || `node a échoué (${r.code})`).trim().slice(0, 500)); }
  if (!out.ok) throw new Error(out.error);
  return out.result;
}

// Strips comments and string literals so a keyword inside them doesn't count as a write.
export function writes(sql) {
  const bare = sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"|\$(\w*)\$[\s\S]*?\$\1\$/g, " ");
  return WRITES.test(bare);
}

const qid = (s) => `"${s.replace(/"/g, '""')}"`;

function openConsole(source, sql, runIt) {
  const prev = shared(KEY) ?? {};
  setShared(KEY, { source, sql: sql ?? prev.sql ?? null, run: runIt ? Date.now() : null, n: Date.now() });
  run("layout.select", { stack: "idea-bottom-body", child: "dbconsole" });
  run("layout.show", { id: "idea-bottom" });
}

function log(entry) {
  const at = new Date().toTimeString().slice(0, 8);
  setShared(LOG, [...(shared(LOG) ?? []).slice(-199), { n: `${Date.now()}-${Math.random()}`, at, ...entry }]);
}

const resultInfo = (r) => r.fields.length ? `${r.rows.length}${r.truncated ? "+" : ""} ligne(s) · ${r.ms} ms` : `${r.command ?? "OK"} · ${r.rowCount ?? 0} ligne(s) · ${r.ms} ms`;

// Shows `key` in its centre tab, opening one if needed (resolves once the new tab has the focus).
async function showData(key, name, extra, cx) {
  const tabs = {};
  for (const [id, k] of Object.entries(shared(TABS) ?? {})) if (panes().some(p => p.tab === id && p.mod === "idea-database")) tabs[id] = k;
  setShared(TABS, tabs);
  const open = Object.keys(tabs).find(id => tabs[id] === key);
  if (open) return run("tab.select", { id: open });
  const before = focused()?.tab;
  run("tab.new", { name, mod: "idea-database", props: { view: "data", key, ...extra } });
  for (let i = 0; i < 40; i++) {
    const f = focused();
    if (f?.tab && f.tab !== before && panes().some(p => p.pane === f.pane && p.mod === "idea-database"))
      return setShared(TABS, { ...(shared(TABS) ?? {}), [f.tab]: key });
    await cx.sleep(50);
  }
}

function toolButton(id, name, tip, onClick, t, on = false) {
  return div().id(id).size(24).flex_none().flex().items_center().justify_center().rounded(5)
    .bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
    .tooltip(tip).on_click(onClick).child(svg(icon(name)).size(14));
}

export default class Database extends View {
  init(_props, cx) {
    const p = props();
    this.view = p?.view === "console" ? "console" : p?.view === "data" ? "data" : "tree";
    this.sources = null; this.error = null;
    if (this.view === "data") return this.initData(p, cx);
    if (this.view === "tree") {
      this.cache = new Map(); this.open = new Set(); this.selected = null;
      this.filter = InputState.new({ placeholder: "Filtrer les tables" });
      this.filter.on("change", (_e, cx) => cx.notify());
    } else {
      const t = theme();
      this.editor = EditorState.new({ language: "sql", value: localStorage.getItem("sql") ?? "select 1;", line_numbers: true, folding: false,
        syntax: { keyword: t.ansi4, string: t.ansi2, comment: t.dim, function: t.ansi5, type: t.ansi3, number: t.ansi6, constant: t.ansi6, operator: t.muted } });
      this.editor.on("change", () => localStorage.setItem("sql", this.editor.value()));
      this.running = false; this.seen = shared(KEY)?.n ?? null;
    }
    if (checking()) return;
    this.loadSources(cx);
    if (this.view === "console") cx.timer.every(250, (cx) => this.sync(cx));
    if (this.view === "console") cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "execute") await this.execute(cx);
        else if (cmd === "write" && this.pending) { const p = this.pending; this.pending = null; await this.runSql(p.source, p.sql, true, cx); }
        cx.notify();
      }
    });
  }

  loadSources(cx) {
    this.error = null;
    cx.spawn(async (cx) => {
      try { this.sources = await query({ op: "sources" }); }
      catch (e) { this.sources = []; this.error = String(e?.message ?? e); }
      cx.notify();
    });
  }

  // ---- tree ----

  async fetch(key, req, cx) {
    if (this.cache.get(key)?.loading) return;
    this.cache.set(key, { loading: true });
    cx.notify();
    try { this.cache.set(key, { data: await query(req) }); }
    catch (e) { this.cache.set(key, { error: String(e?.message ?? e) }); }
    cx.notify();
  }

  toggle(key, req, cx) {
    if (this.open.has(key)) this.open.delete(key);
    else { this.open.add(key); if (req && !this.cache.get(key)?.data) cx.spawn((cx) => this.fetch(key, req, cx)); }
    cx.notify();
  }

  refresh(cx) {
    this.cache.clear();
    this.loadSources(cx);
    for (const key of this.open) if (key.startsWith("s:")) cx.spawn((cx) => this.fetch(key, { op: "tree", source: key.slice(2) }, cx));
  }

  row(id, depth, { open, iconName, iconColor, label, hint, tip, onClick }, t) {
    const selected = this.selected === id;
    return h_flex().id(id).h(24).flex_none().pl(6 + depth * 14).pr(8).gap(5).items_center().rounded(5).cursor_pointer()
      .bg(selected ? t.selected : t.chrome).hover(s => s.bg(selected ? t.selected : t.hover))
      .when(Boolean(tip), el => el.tooltip(tip))
      .on_click((e, cx) => { this.selected = id; onClick?.(e, cx); cx.notify(); })
      .child(open === undefined ? div().w(11).flex_none() : svg(chevron(open)).size(11).flex_none().text_color(t.dim))
      .child(svg(icon(iconName)).size(14).flex_none().text_color(iconColor ?? t.muted))
      .child(div().flex_none().whitespace_nowrap().text_color(t.foreground).child(label))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(hint || ""));
  }

  status(entry, depth, t) {
    if (!entry || entry.loading) return [div().pl(6 + depth * 14 + 16).h(22).flex_none().text_color(t.dim).child("Chargement…")];
    if (entry.error) return [div().pl(6 + depth * 14 + 16).py(2).flex_none().text_color(t.blocked).whitespace_normal().child(entry.error)];
    return null;
  }

  treeRows(t) {
    const q = this.filter.value().trim().toLowerCase(), out = [];
    for (const s of this.sources ?? []) {
      const sk = `s:${s.id}`, open = this.open.has(sk);
      out.push(this.row(sk, 0, { open, iconName: "database", iconColor: t.ansi4, label: s.id, hint: s.host ? `${s.database} @ ${s.host}` : s.kind,
        tip: `${s.kind}://${s.user}@${s.host}:${s.port}/${s.database} · double-clic : console`,
        onClick: (e, cx) => e.click_count >= 2 ? openConsole(s.id) : this.toggle(sk, { op: "tree", source: s.id }, cx) }, t));
      if (!open) continue;
      const entry = this.cache.get(sk), wait = this.status(entry, 1, t);
      if (wait) { out.push(...wait); continue; }
      const schemas = new Map();
      for (const r of entry.data) if (!q || r.name.toLowerCase().includes(q)) (schemas.get(r.schema) ?? schemas.set(r.schema, []).get(r.schema)).push(r);
      for (const [schema, tables] of schemas) {
        const ck = `sc:${s.id}:${schema}`, copen = this.open.has(ck) || Boolean(q);
        out.push(this.row(ck, 1, { open: copen, iconName: "schema", label: schema, hint: `${tables.length}`, onClick: (_e, cx) => this.toggle(ck, null, cx) }, t));
        if (!copen) continue;
        for (const tb of tables) {
          const tk = `t:${s.id}:${schema}.${tb.name}`, topen = this.open.has(tk), view = tb.type !== "BASE TABLE";
          out.push(this.row(tk, 2, { open: topen, iconName: "table", iconColor: view ? t.ansi5 : t.ansi3, label: tb.name, hint: view ? "vue" : "",
            tip: "double-clic : ouvrir les données dans un onglet",
            onClick: (e, cx) => e.click_count >= 2 ? cx.spawn((cx) => showData(tk, tb.name, { source: s.id, schema, table: tb.name }, cx))
              : this.toggle(tk, { op: "columns", source: s.id, schema, table: tb.name }, cx) }, t));
          if (!topen) continue;
          const centry = this.cache.get(tk), cwait = this.status(centry, 3, t);
          if (cwait) { out.push(...cwait); continue; }
          for (const c of centry.data) out.push(this.row(`c:${tk}.${c.name}`, 3, { iconName: c.pk ? "key" : "column", iconColor: c.pk ? t.ansi3 : t.dim,
            label: c.name, hint: `${c.type}${c.nullable ? "" : " not null"}` }, t));
        }
      }
    }
    return out;
  }

  renderTree(t) {
    const source = this.selected?.match(/^[a-z]+:([^:]+)/)?.[1] ?? this.sources?.[0]?.id;
    return v_flex().id("db-tree").size_full().min_h(0).bg(t.chrome).text_color(t.foreground).text_size(12.5)
      .child(h_flex().h(32).flex_none().px(10).gap(6).items_center()
        .child(div().font_semibold().child("Database"))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child("lecture seule")))
      .child(h_flex().h(30).flex_none().px(8).gap(2).items_center()
        .child(toolButton("db-refresh", "refresh", "Rafraîchir", (_e, cx) => this.refresh(cx), t))
        .child(toolButton("db-console", "console", "Ouvrir une console SQL", () => source && openConsole(source), t))
        .child(div().w(1).h(16).mx(4).bg(t.border))
        .child(Input.new(this.filter).h(24).flex_1().px(8).rounded(5).border_1().border_color(t.input).bg(t.background).text_size(12)))
      .child(this.error ? div().p(10).text_color(t.blocked).whitespace_normal().child(this.error)
        : this.sources === null ? div().p(10).text_color(t.dim).child("Chargement…")
        : this.sources.length === 0 ? div().p(10).text_color(t.dim).child("Aucune source dans ~/.dbhub/dbhub.toml")
        : v_flex().id("db-rows").flex_1().min_h(0).overflow_y_scrollbar().px(4).pb(6).children(this.treeRows(t)));
  }

  // ---- console ----

  source() {
    const req = shared(KEY);
    return req?.source ?? localStorage.getItem("source") ?? this.sources?.[0]?.id ?? null;
  }

  // Picks up what the tree asked for: a source to point at, an SQL to show, maybe to run.
  sync(cx) {
    const last = (shared(LOG) ?? []).at(-1)?.n ?? null;
    if (last !== this.logged) { this.logged = last; cx.notify(); }
    const req = shared(KEY);
    if (!req || req.n === this.seen) return;
    this.seen = req.n;
    if (req.source) localStorage.setItem("source", req.source);
    if (req.sql) { this.editor.set_value(req.sql); localStorage.setItem("sql", req.sql); }
    if (req.run) cx.spawn((cx) => this.execute(cx));
  }

  async execute(cx) {
    const range = this.editor.selected_range(), all = this.editor.value();
    const sql = (range && range.end > range.start ? all.slice(range.start, range.end) : all).trim();
    const source = this.source();
    if (!sql || !source || this.running) return;
    if (writes(sql)) {
      this.pending = { source, sql };
      openOverlay({ mod: "confirm", kind: "dialog", width: 460, height: 200,
        props: { title: `Écrire sur ${source} ?`, detail: `Cette requête modifie la base (${sql.replace(/\s+/g, " ").slice(0, 140)}${sql.length > 140 ? "…" : ""}). Elle sera validée (commit).`, command: { name: "idea-database.write" } } });
      return;
    }
    setShared(RESULT, { source, sql, n: Date.now() });
    await showData("console", "Résultat", { source, sql }, cx);
    this.editor.focus();
  }

  // Only writes run here (after confirmation): what they did goes to the history.
  async runSql(source, sql, write, cx) {
    this.running = true;
    cx.notify();
    try {
      const r = await query({ op: "query", source, sql, write });
      log({ source, sql, ok: true, info: resultInfo(r) });
      if (write) notify({ title: "Database", body: `${r.command ?? "OK"} · ${r.rowCount ?? 0} ligne(s)`, level: "success", timeout: 3000 });
    } catch (e) { log({ source, sql, ok: false, info: String(e?.message ?? e) }); }
    finally { this.running = false; cx.notify(); }
  }

  history(t, mono) {
    const all = [...(shared(LOG) ?? [])].reverse();
    return v_flex().flex_1().min_w(0).h_full()
      .child(h_flex().h(26).flex_none().px(8).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().text_size(11).font_semibold().text_color(t.muted).child("Historique"))
        .child(toolButton("db-clear", "close", "Vider l'historique", () => setShared(LOG, []), t)))
      .child(all.length === 0
        ? div().p(12).text_color(t.dim).whitespace_normal().child("Ctrl+Entrée ou ▶ pour exécuter (la sélection, sinon tout). Les résultats s'ouvrent dans un onglet au centre.")
        : v_flex().id("db-log").flex_1().min_h(0).overflow_y_scrollbar().children(all.map(e =>
          v_flex().id(`log-${e.n}`).flex_none().px(8).py(4).gap(1).border_b(1).border_color(t.border).cursor_pointer().hover(s => s.bg(t.hover))
            .tooltip(`${e.info}\n\nClic : remettre la requête dans l'éditeur`)
            .on_click(() => { this.editor.set_value(e.sql); localStorage.setItem("sql", e.sql); this.editor.focus(); })
            .child(h_flex().gap(6).items_center().text_size(11)
              .child(div().flex_none().font_family(mono).text_color(t.dim).child(e.at))
              .child(div().size(7).flex_none().rounded(4).bg(e.ok ? t.ansi2 : t.ansi1))
              .child(div().flex_none().text_color(t.muted).child(e.source ?? ""))
              .child(div().flex_1().min_w(0).truncate().text_color(e.ok ? t.dim : t.ansi1).child(e.info ?? "")))
            .child(div().min_w(0).truncate().font_family(mono).text_size(12).text_color(t.foreground).child(e.sql.replace(/\s+/g, " "))))));
  }

  renderConsole(t) {
    const mono = settings().font_family, current = this.source();
    return v_flex().id("db-console").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(12.5)
      .child(h_flex().h(32).flex_none().px(8).gap(4).items_center().border_b(1).border_color(t.border)
        .child(toolButton("db-run", "execute", "Exécuter (Ctrl+Entrée)", (_e, cx) => cx.spawn((cx) => this.execute(cx)), t))
        .child(div().w(1).h(16).mx(4).bg(t.border))
        .children((this.sources ?? []).map(s => div().id(`src-${s.id}`).h(22).px(8).flex().items_center().rounded(5).cursor_pointer()
          .bg(s.id === current ? t.selected : t.background).text_color(s.id === current ? t.foreground : t.muted).hover(st => st.bg(t.hover))
          .tooltip(`${s.database} @ ${s.host}:${s.port}`)
          .on_click(() => { localStorage.setItem("source", s.id); setShared(KEY, { ...(shared(KEY) ?? {}), source: s.id, run: null, n: Date.now() }); })
          .child(s.id)))
        .child(div().flex_1())
        .child(div().text_size(11).text_color(t.dim).child(this.running ? "Exécution…" : ""))
        .child(lockBadge(t)))
      .child(this.error ? div().p(10).text_color(t.blocked).child(this.error) : h_flex().flex_1().min_h(0)
        .child(div().w("55%").flex_none().h_full().border_r(1).border_color(t.border)
          .on_key_down((e, cx) => { if (/^(cmd|ctrl)-enter$/.test(e.keystroke)) { cx.stop_propagation(); cx.spawn((cx) => this.execute(cx)); } })
          .child(Editor.new(this.editor).font_family(mono).text_size(12.5).size_full()))
        .child(this.history(t, mono)));
  }

  // ---- data (centre tab) ----

  initData(p, cx) {
    this.key = p.key; this.src = p.source; this.schema = p.schema; this.table = p.table;
    this.sql = p.sql ?? null; this.result = null; this.running = false;
    this.where = InputState.new({ placeholder: "WHERE …  (Entrée pour filtrer)" });
    this.where.on("submit", (_e, cx) => cx.spawn((cx) => this.load(cx)));
    this.seen = shared(RESULT)?.n ?? null;
    if (checking()) return;
    cx.spawn((cx) => this.load(cx));
    // The console's tab shows each new SELECT the console sends.
    if (this.key === "console") cx.timer.every(250, (cx) => {
      const r = shared(RESULT);
      if (!r || r.n === this.seen) return;
      this.seen = r.n; this.src = r.source; this.sql = r.sql;
      cx.spawn((cx) => this.load(cx));
    });
  }

  dataSql() {
    if (!this.table) return this.sql;
    const w = this.where.value().trim().replace(/;+\s*$/, "").replace(/^where\s+/i, "");
    return `select * from ${qid(this.schema)}.${qid(this.table)}${w ? ` where ${w}` : ""} limit ${LIMIT + 1}`;
  }

  async load(cx) {
    if (this.running) { this.again = true; return; }
    const sql = this.dataSql();
    if (!sql || !this.src) return;
    this.running = true;
    cx.notify();
    try {
      const r = await query({ op: "query", source: this.src, sql, write: false });
      this.result = { ...r, widths: widths(r) };
      log({ source: this.src, sql, ok: true, info: resultInfo(r) });
    } catch (e) {
      this.result = { error: String(e?.message ?? e) };
      log({ source: this.src, sql, ok: false, info: this.result.error });
    } finally { this.running = false; cx.notify(); }
    if (this.again) { this.again = false; await this.load(cx); }
  }

  renderData(t) {
    const mono = settings().font_family, r = this.result;
    const info = this.running ? "Exécution…" : r && !r.error ? resultInfo(r) : "";
    return v_flex().id("db-data").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(12.5)
      .child(h_flex().h(34).flex_none().px(8).gap(6).items_center().border_b(1).border_color(t.border)
        .child(toolButton("db-reload", "refresh", "Recharger", (_e, cx) => cx.spawn((cx) => this.load(cx)), t))
        .child(svg(icon(this.table ? "table" : "console")).size(14).flex_none().text_color(this.table ? t.ansi3 : t.muted))
        .child(div().flex_none().font_semibold().child(this.table ? `${this.schema}.${this.table}` : "Console"))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(this.src ?? ""))
        .child(this.table
          ? Input.new(this.where).h(24).flex_1().min_w(120).px(8).rounded(5).border_1().border_color(t.input).bg(t.background).text_size(12)
          : div().flex_1().min_w(0).truncate().font_family(mono).text_size(11).text_color(t.dim).child((this.sql ?? "").replace(/\s+/g, " ")))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(info))
        .child(lockBadge(t)))
      .child(grid(r, this.running, t, mono));
  }

  render() {
    const t = theme();
    return this.view === "console" ? this.renderConsole(t) : this.view === "data" ? this.renderData(t) : this.renderTree(t);
  }
}

function lockBadge(t) {
  return h_flex().flex_none().gap(4).items_center().px(6).text_size(11).text_color(t.ansi2).tooltip("Lecture seule : une requête qui écrit demande confirmation")
    .child(svg(icon("lock")).size(12)).child("lecture seule");
}

function widths(r) {
  return r.fields.map((f, i) => {
    let n = f.length;
    for (const row of r.rows.slice(0, 200)) n = Math.max(n, (row[i] ?? "<null>").length);
    return Math.min(360, Math.max(60, Math.round(n * 7.4) + 18));
  });
}

function grid(r, running, t, mono) {
  if (running && !r) return div().p(12).text_color(t.dim).child("Exécution…");
  if (!r) return div().p(12).text_color(t.dim).child("Aucun résultat");
  if (r.error) return div().p(12).text_color(t.blocked).whitespace_normal().font_family(mono).child(r.error);
  if (!r.fields.length) return div().p(12).text_color(t.muted).child(`${r.command ?? "OK"} · ${r.rowCount ?? 0} ligne(s)`);
  const cell = (v, w, head) => div().w(w).flex_none().h_full().px(6).flex().items_center().border_r(1).border_color(t.raised)
    .child(div().min_w(0).truncate().text_color(head ? t.foreground : v === null ? t.dim : t.foreground).when(head, el => el.font_semibold()).child(v === null ? "<null>" : v));
  const num = (n, head) => div().w(44).flex_none().h_full().px(6).flex().items_center().justify_end().border_r(1).border_color(t.raised).text_color(t.dim).child(head ? "" : String(n));
  const total = 44 + r.widths.reduce((a, b) => a + b, 0);
  return div().flex_1().min_h(0).relative().font_family(mono).text_size(12).when(running, el => el.opacity(0.5))
    .child(div().id("db-grid-x").size_full().overflow_x_scrollbar()
      .child(v_flex().w_full().min_w(total).h_full()
        .child(h_flex().h(24).flex_none().bg(t.chrome).border_b(1).border_color(t.raised).child(num(0, true)).children(r.fields.map((f, i) => cell(f, r.widths[i], true))))
        .child(v_virtual_list("db-grid", r.rows.length, 22, (i) => String(i),
          (range) => r.rows.slice(range.start, range.end).map((row, k) => h_flex().h(22).border_b(1).border_color(t.chrome)
            .child(num(range.start + k + 1)).children(row.map((v, i) => cell(v, r.widths[i]))))).flex_1().min_h(0))))
    .child(Scrollbar.vertical("db-grid").viewport_from_layout().absolute().inset_0());
}