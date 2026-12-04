// Git tool window: branches, the log with its graph, and a commit's files and diffs.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, InputState, Input } from "gpui-base";
import { spaces, panes, focused, layout, exec, theme as herdrTheme, settings, window, openOverlay, nextCommand, notify, checking, props } from "herdr";
// Herdr gives mods only the root's colors for now: the layout block can override some in props.colors.
const theme = () => { const p = props(); return { ...herdrTheme(), ...(p?.tint && { background: p.tint, chrome: p.tint }), ...p?.colors }; };

const GIT = ["-c", "core.quotepath=false", "-c", "i18n.logOutputEncoding=UTF-8", "--no-optional-locks"];
const LIMIT = 400;
const icon = (name) => `mods/idea-stripe/icons/${name}.svg`;
const chevron = (open) => `mods/files/chevron-${open ? "down" : "right"}.svg`;
const STATUS = { A: "ajouté", M: "modifié", D: "supprimé", R: "renommé", C: "copié", T: "type" };

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  return { cwd: pane?.cwd || space?.folder || null, on: space?.machine ?? null };
}

export default class Git extends View {
  init(_props, cx) {
    this.filter = InputState.new({ placeholder: "Filtrer (message, auteur, hash)" });
    this.filter.on("change", (_e, cx) => cx.notify());
    this.branches = []; this.log = []; this.open = { local: true, remote: false };
    this.ref = null; this.selected = null; this.detail = null; this.diff = null;
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "checkout" && this.pendingCheckout) await this.checkout(this.pendingCheckout, cx);
        cx.notify();
      }
    });
    cx.timer.every(4000, (cx) => this.poll(cx));
  }

  shown() {
    const root = layout();
    return !find(root, "idea-bottom")?.hidden && find(root, "idea-bottom-body")?.active === "git" && window()?.active !== false;
  }

  git(args, timeout = 20000) {
    return exec("git", [...GIT, ...args], { cwd: this.root, on: this.on, timeout });
  }

  // Reloads when the shown folder changes; otherwise only when refs or HEAD moved.
  async poll(cx) {
    if (!this.shown() || this.loading) return;
    const loc = location();
    if (loc.cwd !== this.cwd || loc.on !== this.on) return this.reload(cx);
    if (!this.root) return;
    const r = await this.git(["for-each-ref", "--format=%(objectname)", "refs/heads", "refs/remotes", "refs/tags"]).catch(() => null);
    const head = await this.git(["rev-parse", "HEAD"]).catch(() => null);
    const sig = `${r?.stdout}|${head?.stdout}`;
    if (sig !== this.sig) { this.sig = sig; this.reload(cx, true); }
  }

  reload(cx, keep = false) {
    const { cwd, on } = location();
    if (!keep) { this.selected = null; this.detail = null; this.closeDiff(); }
    this.cwd = cwd; this.on = on; this.loading = true; this.error = null;
    cx.spawn(async (cx) => {
      try {
        if (!cwd) { this.root = null; this.error = "Aucun dossier"; return; }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (top?.code !== 0) { this.root = null; this.error = "Pas un dépôt Git"; this.branches = []; this.log = []; return; }
        this.root = top.stdout.trim();
        await Promise.all([this.loadBranches(), this.loadLog()]);
      } catch (e) { this.error = String(e?.message ?? e); }
      finally { this.loading = false; cx.notify(); }
    });
  }

  async loadBranches() {
    const r = await this.git(["for-each-ref", "--sort=-committerdate", "--format=%(refname)%09%(HEAD)%09%(upstream:short)%09%(upstream:track)", "refs/heads", "refs/remotes"]);
    this.branches = r.stdout.split("\n").filter(Boolean).map(line => {
      const [ref, head, upstream, track] = line.split("\t");
      const remote = ref.startsWith("refs/remotes/");
      return { ref, name: ref.replace(/^refs\/(heads|remotes)\//, ""), remote, current: head === "*", upstream, track };
    }).filter(b => !b.name.endsWith("/HEAD"));
  }

  async loadLog() {
    const target = this.ref ? [this.ref] : ["--all"];
    const r = await this.git(["log", "--graph", "--date-order", `-n${LIMIT}`, "--date=format:%d/%m/%Y %H:%M",
      "--format=%x1f%h%x1f%H%x1f%d%x1f%s%x1f%an%x1f%ad", ...target, "--"]);
    if (r.code !== 0) throw new Error(r.stderr.trim());
    this.log = r.stdout.split("\n").filter(Boolean).map(line => {
      const parts = line.split("\x1f");
      if (parts.length < 7) return { graph: line.replace(/\s+$/, "") };
      const [graph, short, hash, refs, subject, author, date] = parts;
      const decorations = refs.trim().replace(/^\(|\)$/g, "").split(", ").filter(Boolean);
      return { graph: graph.replace(/\s+$/, ""), short, hash, decorations, subject, author, date };
    });
  }

  select(entry, cx) {
    if (!entry.hash) return;
    this.selected = entry.hash; this.detail = null; this.closeDiff();
    cx.spawn(async (cx) => {
      const r = await this.git(["show", "--no-color", "--name-status", "--date=format:%d/%m/%Y %H:%M", "--format=%H%x1f%an <%ae>%x1f%ad%x1f%B%x1e", entry.hash]).catch(e => ({ code: 1, stderr: String(e) }));
      if (this.selected !== entry.hash) return;
      if (r.code !== 0) { this.detail = { error: r.stderr }; cx.notify(); return; }
      const [head, files = ""] = r.stdout.split("\x1e");
      const [hash, author, date, body] = head.split("\x1f");
      this.detail = {
        hash, author, date, body: body.trim(),
        files: files.split("\n").filter(Boolean).map(l => { const [st, ...p] = l.split("\t"); return { status: st[0], path: p[p.length - 1], from: p.length > 1 ? p[0] : null }; }),
      };
      cx.notify();
    });
  }

  showDiff(file, cx) {
    const hash = this.detail?.hash;
    this.closeDiff(); this.diffFile = file.path;
    cx.spawn(async (cx) => {
      const r = await this.git(["show", "--no-color", "--format=", hash, "--", ...(file.from ? [file.from] : []), file.path]).catch(e => ({ code: 1, stdout: String(e) }));
      if (this.diffFile !== file.path || this.detail?.hash !== hash) return;
      const t = theme(), text = r.stdout || "(pas de différence textuelle)";
      this.diff = EditorState.new({ language: "diff", readonly: true, line_numbers: false, folding: false,
        value: text.length > 400000 ? text.slice(0, 400000) + "\n… (tronqué)" : text,
        syntax: { keyword: t.ansi4, string: t.ansi2, comment: t.dim, function: t.ansi5, type: t.ansi3, number: t.ansi1, constant: t.ansi6, operator: t.ansi1 } });
      cx.notify();
    });
  }

  closeDiff() { this.diff?.release(); this.diff = null; this.diffFile = null; }

  askCheckout(branch) {
    if (branch.current) return;
    const local = branch.remote ? branch.name.replace(/^[^/]+\//, "") : branch.name;
    this.pendingCheckout = branch;
    openOverlay({ mod: "confirm", kind: "dialog", width: 420, height: 180,
      props: { title: `Checkout ${local} ?`, detail: branch.remote ? `Crée la branche locale ${local} qui suit ${branch.name}.` : `Bascule le dépôt sur ${local}. Les modifications non commitées sont conservées si possible.`, command: { name: "idea-git.checkout" } } });
  }

  async checkout(branch, cx) {
    this.pendingCheckout = null;
    const args = branch.remote ? ["switch", "--track", branch.name] : ["switch", branch.name];
    const r = await this.git(args, 60000).catch(e => ({ code: 1, stderr: String(e) }));
    if (r.code !== 0) notify({ title: "Checkout impossible", body: (r.stderr || r.stdout).trim().slice(0, 400), level: "error" });
    else notify({ title: "Git", body: `Sur ${branch.name}`, level: "success", timeout: 3000 });
    this.reload(cx);
  }

  setRef(ref, cx) {
    this.ref = this.ref === ref ? null : ref;
    this.selected = null; this.detail = null; this.closeDiff();
    this.loading = true;
    cx.spawn(async (cx) => {
      try { await this.loadLog(); } catch (e) { this.error = String(e?.message ?? e); }
      finally { this.loading = false; cx.notify(); }
    });
  }

  // ---- rendering ----

  toolButton(id, name, tip, onClick, t, on = false) {
    return div().id(id).size(24).flex_none().flex().items_center().justify_center().rounded(5)
      .bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tip).on_click(onClick).child(svg(icon(name)).size(14));
  }

  branchTree(t) {
    const group = (key, title, list) => {
      const open = this.open[key];
      return [h_flex().id(`grp-${key}`).h(24).flex_none().px(6).gap(5).items_center().rounded(5).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { this.open[key] = !open; cx.notify(); })
        .child(svg(chevron(open)).size(11).text_color(t.dim)).child(div().text_color(t.muted).child(`${title} (${list.length})`)),
      ...(open ? list.map(b => {
        const on = this.ref === b.ref;
        return h_flex().id(`br-${b.ref}`).h(24).flex_none().pl(22).pr(6).gap(6).items_center().rounded(5).cursor_pointer()
          .bg(on ? t.selected : t.chrome).hover(s => s.bg(on ? t.selected : t.hover))
          .tooltip(b.current ? `${b.name} (branche courante)` : `${b.name} · double-clic : checkout`)
          .on_click((e, cx) => { if (e.click_count >= 2) this.askCheckout(b); else this.setRef(b.ref, cx); })
          .child(svg(b.current ? icon("tag") : icon("branch")).size(12).flex_none().text_color(b.current ? t.blocked : t.dim))
          .child(div().flex_1().min_w(0).truncate().text_color(b.current ? t.foreground : t.muted).when(b.current, el => el.font_semibold()).child(b.name))
          .when(Boolean(b.track), el => el.child(div().text_size(10.5).text_color(t.dim).child(b.track.replace(/[[\]]/g, "").replace("ahead ", "↑").replace("behind ", "↓"))));
      }) : [])];
    };
    return [
      h_flex().id("br-all").h(24).flex_none().px(6).gap(6).items_center().rounded(5).cursor_pointer()
        .bg(this.ref ? t.chrome : t.selected).hover(s => s.bg(this.ref ? t.hover : t.selected))
        .on_click((_e, cx) => this.setRef(null, cx)).child(div().pl(16).text_color(t.foreground).child("Toutes les branches")),
      ...group("local", "Local", this.branches.filter(b => !b.remote)),
      ...group("remote", "Remote", this.branches.filter(b => b.remote)),
    ];
  }

  graph(text, t, mono) {
    const lanes = [t.ansi4, t.ansi2, t.ansi3, t.ansi5, t.ansi6, t.ansi1];
    const out = [];
    for (let i = 0; i < text.length; i += 2) {
      const chunk = text.slice(i, i + 2);
      out.push(div().text_color(chunk.includes("*") ? t.foreground : lanes[(i / 2) % lanes.length]).child(chunk.replace(/ /g, "\u00a0")));
    }
    return h_flex().flex_none().font_family(mono).children(out);
  }

  chip(label, t) {
    const head = label.startsWith("HEAD"), tag = label.startsWith("tag: "), remote = /^[^/ ]+\//.test(label) && !head && !tag;
    const color = head ? t.blocked : tag ? t.ansi3 : remote ? t.ansi5 : t.ansi2;
    return div().flex_none().px(5).rounded(4).border_1().border_color(color).text_color(color).text_size(10.5).child(label.replace("HEAD -> ", "HEAD → ").replace("tag: ", "🏷 "));
  }

  logRows(t, mono) {
    const q = this.filter.value().trim().toLowerCase();
    const rows = q ? this.log.filter(e => e.hash && `${e.subject} ${e.author} ${e.hash}`.toLowerCase().includes(q)) : this.log;
    return rows.map((e, i) => {
      if (!e.hash) return h_flex().id(`lg-${i}`).h(14).flex_none().px(8).items_center().overflow_hidden().text_size(12).child(this.graph(e.graph, t, mono));
      const on = this.selected === e.hash;
      return h_flex().id(`lg-${i}`).h(24).flex_none().px(8).gap(6).items_center().cursor_pointer()
        .bg(on ? t.selected : t.background).hover(s => s.bg(on ? t.selected : t.hover))
        .on_click((_e, cx) => this.select(e, cx))
        .when(!q, el => el.child(this.graph(e.graph, t, mono)))
        .children(e.decorations.map(d => this.chip(d, t)))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(e.subject))
        .child(div().w(150).flex_none().truncate().text_color(t.muted).child(e.author))
        .child(div().w(112).flex_none().text_color(t.dim).child(e.date))
        .child(div().w(80).flex_none().whitespace_nowrap().overflow_hidden().font_family(mono).text_size(11.5).text_color(t.dim).child(e.short));
    });
  }

  detailView(t, mono) {
    const d = this.detail;
    if (!this.selected) return div().p(12).text_color(t.dim).child("Sélectionnez un commit");
    if (!d) return div().p(12).text_color(t.dim).child("Chargement…");
    if (d.error) return div().p(12).text_color(t.blocked).child(d.error);
    if (this.diffFile) return v_flex().size_full().min_h(0)
      .child(h_flex().h(28).flex_none().px(8).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().id("diff-back").cursor_pointer().text_color(t.muted).hover(s => s.text_color(t.foreground)).on_click((_e, cx) => { this.closeDiff(); cx.notify(); }).child("←"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(this.diffFile)))
      .child(this.diff ? Editor.new(this.diff).font_family(mono).text_size(12).flex_1().min_h(0) : div().p(12).text_color(t.dim).child("Chargement…"));
    const color = { A: t.ansi2, M: t.ansi4, D: t.ansi1, R: t.ansi5 };
    return v_flex().id("detail-scroll").size_full().min_h(0).overflow_y_scrollbar().p(10).gap(8)
      .child(v_flex().gap(4).children(d.files.map((f, i) => h_flex().id(`f-${i}`).h(22).flex_none().px(4).gap(6).items_center().rounded(4).cursor_pointer()
        .hover(s => s.bg(t.hover)).tooltip(`${STATUS[f.status] ?? f.status}${f.from ? ` depuis ${f.from}` : ""} · clic : diff`)
        .on_click((_e, cx) => this.showDiff(f, cx))
        .child(div().w(12).flex_none().font_family(mono).text_color(color[f.status] ?? t.muted).child(f.status))
        .child(div().flex_1().min_w(0).truncate().text_color(color[f.status] ?? t.foreground).child(f.path)))))
      .child(div().h(1).flex_none().bg(t.border))
      .child(div().text_color(t.foreground).whitespace_normal().child(d.body))
      .child(div().text_size(11.5).text_color(t.muted).child(`${d.hash.slice(0, 10)} · ${d.author}`))
      .child(div().text_size(11.5).text_color(t.dim).child(d.date));
  }

  render(cx) {
    if (this.cwd === undefined || (this.shown() && !this.loading && (location().cwd !== this.cwd))) this.reload(cx);
    const t = theme(), mono = settings().font_family;
    const current = this.branches.find(b => b.current);
    return h_flex().id("git").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(12.5)
      .child(v_flex().w(230).flex_none().h_full().bg(t.chrome).border_r(1).border_color(t.border)
        .child(h_flex().h(32).flex_none().px(8).gap(4).items_center()
          .child(div().flex_1().min_w(0).truncate().font_semibold().child(current ? current.name : this.root ? "HEAD détachée" : ""))
          .child(this.toolButton("git-refresh", "refresh", "Rafraîchir", (_e, cx) => this.reload(cx, true), t)))
        .child(v_flex().id("branches").flex_1().min_h(0).overflow_y_scrollbar().px(4).pb(6).children(this.root ? this.branchTree(t) : [])))
      .child(v_flex().flex_1().min_w(0).h_full()
        .child(h_flex().h(32).flex_none().px(8).gap(8).items_center().border_b(1).border_color(t.border)
          .child(Input.new(this.filter).h(24).flex_1().px(8).rounded(5).border_1().border_color(t.input).bg(t.background).text_size(12))
          .child(div().text_size(11).text_color(t.dim).child(this.loading ? "Chargement…" : this.ref ? this.ref.replace(/^refs\/(heads|remotes)\//, "") : "toutes")))
        .child(this.error
          ? div().p(12).text_color(t.dim).child(this.error)
          : v_flex().id("log").flex_1().min_h(0).overflow_y_scrollbar().children(this.logRows(t, mono))))
      .child(v_flex().w(400).flex_none().h_full().min_h(0).border_l(1).border_color(t.border).child(this.detailView(t, mono)));
  }
}
