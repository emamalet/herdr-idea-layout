// New worktree dialog, like Orca's: pick the project and the branch to start from, then type a branch.
// The field suggests: a new branch, an existing local branch, a remote one to track, or a checkout already there.
// props: { folder (the project's main checkout), projects: [{ main, name }], branch (optional, typed in the field), base (optional, the branch to start from) }
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { run, props, closeOverlay, theme, spaces, exec, home, appHome, readTextFile } from "herdr";
import { initRemove, renderRemove } from "./remove.js";

const CHROME = "mods/workspace-chrome", STRIPE = "mods/idea-stripe/icons";
const AGENTS = [
  { id: "copilot", title: "GitHub Copilot (CLI)", argv: ["copilot"], icon: `${STRIPE}/agents.svg` },
  { id: "shell", title: "Terminal", argv: undefined, icon: `${CHROME}/terminal.svg` },
];
const PALETTE = ["#c75450", "#d9a343", "#5b8def", "#3fae6a", "#8b7cf6", "#22a99a", "#d9649a", "#e3814f"];
const badge = (name) => {
  const parts = name.split(/[-_. ]+/).filter(Boolean);
  const text = (parts.length > 1 ? parts[0][0] + parts[1][0] : name.slice(0, 2)).toUpperCase();
  let h = 0;
  for (const c of name.toLowerCase()) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return { text, color: PALETTE[h % PALETTE.length] };
};
const norm = (p) => (p ?? "").replace(/\\/g, "/").replace(/^\/([a-z])\//i, (_m, d) => `${d.toUpperCase()}:/`).replace(/\/+$/, "");
const same = (a, b) => norm(a).toLowerCase() === norm(b).toLowerCase();
const base = (p) => norm(p).split("/").pop();
const slug = (branch) => branch.normalize("NFC").replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "") || "branche";
const ago = (s) => {
  const d = Date.now() / 1000 - s;
  return !s ? "" : d < 3600 ? `${Math.max(1, Math.round(d / 60))}m` : d < 86400 ? `${Math.round(d / 3600)}h` : d < 86400 * 60 ? `${Math.round(d / 86400)}d` : `${Math.round(d / 86400 / 30)}mo`;
};
const tilde = (p) => {
  const h = norm(home());
  return norm(p).toLowerCase().startsWith(h.toLowerCase()) ? `~${norm(p).slice(h.length)}` : norm(p);
};
// What was typed, made a branch name: a Jira key or URL gives the key, spaces become dashes.
const smart = (raw) => {
  const s = raw.trim(), jira = s.match(/(?:^|\/browse\/|[?&]selectedIssue=)([a-z][a-z0-9]+-\d+)\b/i);
  if (jira && (/^[a-z][a-z0-9]+-\d+$/i.test(s) || /^https?:/i.test(s))) return jira[1].toUpperCase();
  return s.replace(/\s+/g, "-");
};

async function git(cwd, args, timeout = 15000) {
  try {
    const r = await exec("git", args, { cwd, timeout });
    return { ok: r.code === 0, out: (r.stdout ?? "").trim(), err: (r.stderr || r.stdout || "").trim() };
  } catch (e) { return { ok: false, out: "", err: String(e?.message ?? e) }; }
}

async function worktreeRoot() {
  const raw = await readTextFile(`${appHome()}/settings.json`);
  let dir = (raw ? JSON.parse(raw) : {})?.worktrees?.directory ?? "~/.herdr/worktrees";
  dir = dir.replace(/\\/g, "/");
  if (dir === "~" || dir.startsWith("~/")) dir = norm(home()) + dir.slice(1);
  return dir.replace(/\/+$/, "");
}

export default class NewWorktree extends View {
  init(_props, cx) {
    const p = props() ?? {};
    if ((this.removing = p.action === "remove")) return initRemove.call(this, cx);
    this.projects = (p.projects ?? []).map((x) => ({ main: norm(x.main), name: x.name ?? base(x.main) }));
    this.main = norm(p.folder ?? this.projects[0]?.main);
    if (this.main && !this.projects.some((x) => same(x.main, this.main))) this.projects.unshift({ main: this.main, name: base(this.main) });
    this.agent = localStorage.getItem("agent") ?? "copilot";
    this.more = false;
    this.mode = null; // "project" | "base": that list opens in place of the suggestions
    this.text = p.branch ?? "";
    this.base = p.base ?? null;
    this.at = 0;
    this.busy = false;
    this.error = "";
    this.input = InputState.new({ value: this.text, placeholder: "Nom de branche, XTS-1234, branche existante, URL Jira..." });
    this.input.on("change", (_e, cx) => { this.text = this.input.value(); this.at = 0; this.error = ""; cx.notify(); });
    this.input.on("submit", (_e, cx) => this.create(this.items()[this.at], cx));
    this.filter = InputState.new({ placeholder: "Filtrer" });
    this.filter.on("change", (_e, cx) => { this.at = 0; cx.notify(); });
    this.filter.on("submit", (_e, cx) => this.choose(this.choices()[this.at], cx));
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.spawn(async (cx) => {
      this.root = await worktreeRoot();
      await this.load(cx, true);
      this.handle.focus();
      cx.timer.after(100, () => this.input.focus());
    });
  }

  // The project's branches and checkouts; with `fetch`, then once more after `git fetch` brought the remotes up to date.
  async load(cx, fetch) {
    const main = this.main, token = (this.token = {});
    this.loaded = false;
    const read = async () => {
      const [refs, list, head, cur] = await Promise.all([
        git(main, ["for-each-ref", "--format=%(refname)%09%(committerdate:unix)", "refs/heads", "refs/remotes"]),
        git(main, ["worktree", "list", "--porcelain"]),
        git(main, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]),
        git(main, ["branch", "--show-current"]),
      ]);
      if (token !== this.token) return;
      if (!refs.ok) { this.error = `${tilde(main)} n'est pas un dépôt git.`; this.local = []; this.remote = []; return cx.notify(); }
      const at = new Map();
      for (const block of list.out.split(/\n\n+/)) {
        const lines = block.split("\n"), path = lines.find((l) => l.startsWith("worktree "))?.slice(9);
        const b = lines.find((l) => l.startsWith("branch refs/heads/"))?.slice(18);
        if (path && b) at.set(b, norm(path));
      }
      this.local = [], this.remote = [];
      for (const line of refs.out.split("\n").filter(Boolean)) {
        const [ref, when] = line.split("\t");
        if (ref.startsWith("refs/heads/")) { const name = ref.slice(11); this.local.push({ name, at: Number(when) || 0, path: at.get(name) }); }
        else if (!ref.endsWith("/HEAD")) { const name = ref.slice(13); this.remote.push({ name, short: name.slice(name.indexOf("/") + 1), at: Number(when) || 0 }); }
      }
      this.local.sort((a, b) => b.at - a.at);
      this.remote.sort((a, b) => b.at - a.at);
      if (!this.base || !this.bases().some((b) => b.name === this.base)) {
        const known = (n) => n && this.bases().some((b) => b.name === n) ? n : null;
        this.base = known(localStorage.getItem(`base:${main.toLowerCase()}`)) ?? known("origin/main") ?? known("origin/master")
          ?? (head.ok && head.out ? head.out : cur.out || this.local[0]?.name || "HEAD");
      }
      this.loaded = true;
      cx.notify();
    };
    await read();
    if (!fetch || token !== this.token) return;
    this.fetching = true;
    cx.notify();
    await git(main, ["fetch", "--prune", "--quiet"], 120000);
    if (token !== this.token) return;
    this.fetching = false;
    await read();
  }

  bases() {
    return [...(this.remote ?? []), ...(this.local ?? [])];
  }

  // The suggestions for what's typed, the best first.
  items() {
    if (!this.loaded) return [];
    const name = smart(this.text), q = name.toLowerCase();
    const hit = (s) => !q || s.toLowerCase().includes(q), exact = (s) => s.toLowerCase() === q;
    const local = this.local.filter((b) => hit(b.name)).map((b) => ({ kind: b.path ? "open" : "local", name: b.name, at: b.at, path: b.path }));
    const remote = this.remote.filter((b) => hit(b.name) && !this.local.some((l) => l.name === b.short))
      .map((b) => ({ kind: "remote", name: b.short, ref: b.name, at: b.at }));
    const found = [...local, ...remote].sort((a, b) => exact(b.name) - exact(a.name)).slice(0, 40);
    return name && !found.some((i) => exact(i.name)) ? [{ kind: "new", name }, ...found] : found;
  }

  choices() {
    const q = this.filter.value().trim().toLowerCase();
    const all = this.mode === "project" ? this.projects.map((p) => ({ id: p.main, label: p.name, sub: tilde(p.main) }))
      : this.bases().map((b) => ({ id: b.name, label: b.name, sub: ago(b.at) }));
    return all.filter((c) => !q || c.label.toLowerCase().includes(q));
  }

  toggle(mode, cx) {
    this.mode = this.mode === mode ? null : mode;
    this.at = 0;
    this.filter.set_value("");
    cx.notify();
    cx.timer.after(50, () => (this.mode ? this.filter : this.input).focus());
  }

  choose(c, cx) {
    if (!c) return;
    if (this.mode === "project" && !same(c.id, this.main)) {
      this.main = c.id;
      this.base = null;
      this.load(cx, true);
    } else if (this.mode === "base") {
      this.base = c.id;
      localStorage.setItem(`base:${this.main.toLowerCase()}`, c.id);
    }
    this.mode = null;
    this.at = 0;
    cx.notify();
    cx.timer.after(50, () => this.input.focus());
  }

  path(name) {
    return `${this.root}/${base(this.main)}/${slug(name)}`;
  }

  open(folder) {
    const argv = AGENTS.find((a) => a.id === this.agent)?.argv;
    const s = spaces().find((x) => same(x.folder, folder));
    if (s) run("space.select", { id: s.id });
    else run("space.new", { folder, ...(argv && { argv }) });
  }

  create(item, cx) {
    if (!item || this.busy || !this.root) return;
    if (item.kind === "open") return this.done(this.open(item.path), cx);
    this.busy = true;
    this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      const path = this.path(item.name);
      let r;
      if (item.kind === "new") {
        r = await git(this.main, ["check-ref-format", "--branch", item.name]);
        if (r.ok) r = await git(this.main, ["worktree", "add", "--no-track", "-b", item.name, path, this.base], 600000);
        else r.err = `Nom de branche invalide : ${item.name}`;
      } else if (item.kind === "remote") r = await git(this.main, ["worktree", "add", "--track", "-b", item.name, path, item.ref], 600000);
      else r = await git(this.main, ["worktree", "add", path, item.name], 600000);
      this.busy = false;
      if (!r.ok) { this.error = r.err || "git worktree add a échoué."; return cx.notify(); }
      this.open(path);
      this.done(null, cx);
    });
  }

  done(_x, cx) {
    if (!this.more) return closeOverlay(props().overlay);
    this.input.set_value("");
    this.text = "";
    this.at = 0;
    this.load(cx, false);
    cx.timer.after(50, () => this.input.focus());
  }

  key(e, cx) {
    if (e.key === "escape") {
      if (this.mode) { this.mode = null; cx.timer.after(50, () => this.input.focus()); return cx.notify(); }
      return closeOverlay(props().overlay);
    }
    const list = this.mode ? this.choices() : this.items(), n = list.length;
    if ((e.key === "down" || e.key === "up") && n) this.at = (this.at + (e.key === "down" ? 1 : n - 1)) % n;
    else if (e.key === "enter" && (e.modifiers?.control || e.modifiers?.platform)) this.mode ? this.choose(list[this.at], cx) : this.create(list[this.at], cx);
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  render() {
    if (this.removing) return renderRemove.call(this);
    const t = theme(), proj = this.projects.find((p) => same(p.main, this.main)), b = badge(proj?.name ?? "?");
    const label = (text) => div().text_size(12).text_color(t.muted).child(text);
    const field = (id, child, on) => h_flex().id(id).h(36).px(10).gap(8).items_center().rounded(8).border(1)
      .border_color(on ? t.accent : t.input).bg(t.background).cursor_pointer().hover((s) => s.bg(t.hover)).child(child);
    const chevron = () => svg(`${CHROME}/chevron-down.svg`).size(12).flex_none().text_color(t.dim);

    const projectPick = field("pick-project", h_flex().flex_1().min_w(0).gap(8).items_center()
      .child(div().flex_none().px(4).h(18).rounded(4).bg(b.color).text_size(10).font_semibold().text_color("#ffffff").flex().items_center().child(b.text))
      .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground).child(proj?.name ?? "Choisir un projet"))
      .child(chevron()), this.mode === "project").on_click((_e, cx) => this.toggle("project", cx));
    const basePick = field("pick-base", h_flex().flex_1().min_w(0).gap(8).items_center()
      .child(svg(`${CHROME}/git-branch.svg`).size(13).flex_none().text_color(t.ansi2 ?? t.accent))
      .child(div().flex_1().min_w(0).truncate().font_family("monospace").text_color(t.foreground).child(this.base ?? "..."))
      .when(Boolean(this.fetching), (el) => el.child(svg(`${CHROME}/spinner.svg`).size(12).flex_none().text_color(t.dim).spin(900)))
      .child(chevron()), this.mode === "base").on_click((_e, cx) => this.toggle("base", cx));

    const box = (state) => h_flex().h(36).px(10).gap(8).items_center().rounded(8).border(1).border_color(t.accent).bg(t.background)
      .child(svg(`${CHROME}/search.svg`).size(14).flex_none().text_color(t.dim))
      .child(Input.new(state).flex_1().text_color(t.foreground));
    const list = (rows, empty) => div().relative().flex_1().min_h(0)
      .child(v_flex().id("wt-list").size_full().overflow_y_scroll().gap(2).children(rows)
        .when(rows.length === 0, (el) => el.child(div().p(10).text_color(t.dim).child(empty))))
      .child(Scrollbar.vertical("wt-list").absolute().inset_0());
    const row = (i, onClick, icon, text, tag, tagColor, right) => h_flex().id(`row-${i}`).h(32).px(10).gap(8).flex_none().items_center().rounded(6).cursor_pointer()
      .when(i === this.at, (el) => el.bg(t.selected)).when(i !== this.at, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => onClick(cx))
      .child(icon)
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(text))
      .when(Boolean(tag), (el) => el.child(div().flex_none().text_size(11).text_color(tagColor ?? t.dim).child(tag)))
      .when(Boolean(right), (el) => el.child(div().flex_none().w(34).text_size(11).text_color(t.dim).child(right)));

    let body;
    if (this.mode) {
      const rows = this.choices().map((c, i) => row(i, (cx) => this.choose(c, cx),
        this.mode === "project"
          ? div().flex_none().px(4).h(16).rounded(4).bg(badge(c.label).color).text_size(9).font_semibold().text_color("#ffffff").flex().items_center().child(badge(c.label).text)
          : svg(`${CHROME}/git-branch.svg`).size(13).flex_none().text_color(c.label.includes("/") && this.remote?.some((r) => r.name === c.label) ? t.ansi4 ?? t.accent : t.ansi2 ?? t.accent),
        c.label, this.mode === "project" ? c.sub : null, null, this.mode === "base" ? c.sub : null));
      body = v_flex().flex_1().min_h(0).gap(8)
        .child(label(this.mode === "project" ? "Choisir le projet" : "Choisir la branche de départ"))
        .child(box(this.filter))
        .child(list(rows, "Aucun résultat."));
    } else {
      const items = this.items(), cur = items[this.at];
      const KIND = {
        new: ["Nouvelle branche", t.ansi2 ?? t.accent, `${CHROME}/plus.svg`],
        local: ["Branche locale", t.muted, `${CHROME}/git-branch.svg`],
        remote: ["Suivre la distante", t.ansi4 ?? t.accent, `${CHROME}/git-branch.svg`],
        open: ["Worktree existant", t.accent, `${CHROME}/folder.svg`],
      };
      const rows = items.map((it, i) => {
        const [tag, color, icon] = KIND[it.kind];
        return row(i, (cx) => { this.at = i; this.create(it, cx); }, svg(icon).size(13).flex_none().text_color(color), it.name,
          it.kind === "new" ? `${tag} depuis ${this.base}` : it.kind === "remote" ? `${tag} ${it.ref}` : tag, color, ago(it.at));
      });
      const hint = !cur ? "" : cur.kind === "open" ? `Ouvre ${tilde(cur.path)}`
        : cur.kind === "new" ? `git worktree add -b ${cur.name} ${tilde(this.path(cur.name))} ${this.base}`
        : `git worktree add ${tilde(this.path(cur.name))} (${cur.kind === "remote" ? cur.ref : cur.name})`;
      body = v_flex().flex_1().min_h(0).gap(8)
        .child(h_flex().items_center().child(label("Branche")).child(div().flex_1())
          .child(div().text_size(11).text_color(t.dim).child(this.loaded ? `${this.local.length} locales · ${this.remote.length} distantes` : "lecture…")))
        .child(box(this.input))
        .child(div().h(16).truncate().text_size(11).text_color(t.dim).child(hint))
        .child(list(rows, this.loaded ? "Tapez un nom pour créer une branche." : "..."));
    }

    const agent = (a) => h_flex().id(`agent-${a.id}`).flex_1().h(34).px(10).gap(8).items_center().rounded(8).border(1).cursor_pointer()
      .border_color(this.agent === a.id ? t.accent : t.input).bg(this.agent === a.id ? t.selected : t.background).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.agent = a.id; localStorage.setItem("agent", a.id); cx.notify(); })
      .child(svg(a.icon).size(14).flex_none().text_color(t.foreground))
      .child(div().truncate().text_color(t.foreground).child(a.title));
    const knob = h_flex().w(32).h(18).p(2).rounded_full().bg(this.more ? t.accent : t.input).when(this.more, (el) => el.justify_end())
      .child(div().size(14).rounded_full().bg("#ffffff"));
    const ready = !this.mode && this.items().length > 0 && !this.busy;

    return v_flex().id("idea-worktree").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().p(20).gap(14).bg(t.popover).text_size(13)
      .child(h_flex().items_center()
        .child(div().flex_1().text_size(16).font_semibold().text_color(t.foreground).child("Créer un worktree"))
        .child(h_flex().id("close").size(24).items_center().justify_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click(() => closeOverlay(props().overlay)).child(svg(`${CHROME}/x.svg`).size(14).text_color(t.muted))))
      .child(h_flex().gap(12)
        .child(v_flex().flex_1().min_w(0).gap(6).child(label("Projet")).child(projectPick))
        .child(v_flex().flex_1().min_w(0).gap(6).child(label("Créer à partir de")).child(basePick)))
      .child(body)
      .child(v_flex().gap(6).child(label("Agent (facultatif)")).child(h_flex().gap(8).children(AGENTS.map(agent))))
      .when(Boolean(this.error), (el) => el.child(div().text_color(t.blocked).child(this.error)))
      .child(h_flex().items_center().gap(8)
        .child(h_flex().id("more").gap(8).items_center().cursor_pointer().on_click((_e, cx) => { this.more = !this.more; cx.notify(); })
          .child(knob).child(div().text_color(t.muted).child("Créer plus")))
        .child(div().flex_1())
        .when(this.busy, (el) => el.child(svg(`${CHROME}/spinner.svg`).size(14).text_color(t.dim).spin(900)))
        .child(h_flex().id("create").h(34).px(14).gap(10).items_center().rounded(8).cursor_pointer()
          .bg(ready ? "#e8e8e8" : t.input).text_color(ready ? "#1e1f22" : t.dim)
          .on_click((_e, cx) => this.create(this.items()[this.at], cx))
          .child(div().font_semibold().child(this.items()[this.at]?.kind === "open" ? "Ouvrir" : "Créer"))
          .child(div().text_size(11).opacity(0.6).child("Ctrl ↵"))));
  }
}
