// Projects like Orca: each git repo, its worktrees (git worktree list) and the agents working in each.
// A project comes from an open space, from Orca's history (first start) or from the folder button.
// "+" on a project opens Herdr's worktree dialog (mods/worktree), which makes a space on the new checkout.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, panes, spaces, run, exec, home, readTextFile, pickFolder, openOverlay, notify, setAgentOrder, theme as herdrTheme, props } from "herdr";

const AGENT = ["copilot"];

const theme = () => { const p = props(); return { ...herdrTheme(), ...(p?.tint && { background: p.tint, chrome: p.tint }), ...p?.colors }; };
const ICON = "mods/idea-projects/icons";
const CHROME = "mods/workspace-chrome";

// One spelling per folder: forward slashes, Git Bash's /c/ as C:/, no trailing slash.
const norm = (p) => {
  if (!p) return null;
  let s = p.replace(/\\/g, "/").replace(/\/+$/, "");
  const m = s.match(/^\/([a-z])(\/|$)/i);
  if (m) s = `${m[1].toUpperCase()}:${s.slice(2)}`;
  return s;
};
// Windows folders ignore case (repo and Repo are the same checkout).
const same = (p) => norm(p)?.toLowerCase() ?? null;
const inside = (p, dir) => p === dir || p.startsWith(dir + "/");

const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
const PALETTE = ["#c75450", "#d9a343", "#5b8def", "#3fae6a", "#8b7cf6", "#22a99a", "#d9649a", "#e3814f"];
const badge = (name) => {
  const parts = name.split(/[-_. ]+/).filter(Boolean);
  const text = (parts.length > 1 ? parts[0][0] + parts[1][0] : name.slice(0, 2)).toUpperCase();
  let h = 0;
  for (const c of name.toLowerCase()) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return { text, color: PALETTE[h % PALETTE.length] };
};
const ago = (ms) => {
  const m = Math.floor(ms / 60000);
  return m < 1 ? "<1m" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
};
// What an agent puts before its title: a status glyph or spinner and the separator after it.
const clean = (s) => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

async function git(cwd, args) {
  try {
    const r = await exec("git", args, { cwd, timeout: 15000 });
    return { ok: r.code === 0, out: (r.stdout ?? "").trim() };
  } catch { return { ok: false, out: "" }; }
}

// The main checkout of the repo holding `folder`, or null outside git.
async function mainOf(folder) {
  const common = await git(folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (!common.ok || !common.out) return null;
  const c = norm(common.out);
  return c.endsWith("/.git") ? c.slice(0, -5) : c.replace(/\/\.bare$/, "");
}

// Its checkouts, main first: { path, branch, main, at (ms of the branch's last commit) }.
async function worktrees(main) {
  const [list, refs] = await Promise.all([
    git(main, ["worktree", "list", "--porcelain"]),
    git(main, ["for-each-ref", "--format=%(refname:short)%09%(committerdate:unix)", "refs/heads"]),
  ]);
  if (!list.ok) return null;
  const when = new Map(refs.out.split("\n").map((l) => l.split("\t")).map(([b, at]) => [b, Number(at) * 1000 || 0]));
  const out = [];
  for (const block of list.out.split(/\n\n+/)) {
    const lines = block.split("\n");
    const path = lines.find((l) => l.startsWith("worktree "))?.slice(9);
    if (!path || lines.some((l) => l === "bare" || l.startsWith("prunable"))) continue;
    const branch = lines.find((l) => l.startsWith("branch "))?.slice(7).replace(/^refs\/heads\//, "") ?? null;
    out.push({ path: norm(path), branch, main: out.length === 0, at: branch ? (when.get(branch) ?? 0) : 0 });
  }
  return out;
}

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s, ps) {
  const tabs = new Set(s.tabs.map((t) => t.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder || null;
}

export default class Projects extends View {
  init(_props, cx) {
    const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k) ?? "null") ?? d; } catch { return d; } };
    this.projects = load("projects", null); // [{ main, name }], in the panel's order
    this.removed = new Set(load("removed", []));
    this.folded = new Set(load("folded", []));
    this.repos = {}; // same(main) -> worktrees
    this.mains = {}; // same(folder) -> main | null
    this.hovered = null;
    this.busy = false;
    cx.spawn(async (cx) => {
      if (!this.projects) {
        this.projects = [];
        await this.importOrca();
      }
      await this.refresh(cx, true);
    });
    cx.timer.every(3000, (cx) => { if (!this.busy) cx.spawn(async (cx) => this.refresh(cx, false)); });
    cx.timer.every(30000, (cx) => { if (!this.busy) cx.spawn(async (cx) => this.refresh(cx, true)); });
  }

  save() {
    localStorage.setItem("projects", JSON.stringify(this.projects));
    localStorage.setItem("removed", JSON.stringify([...this.removed]));
    localStorage.setItem("folded", JSON.stringify([...this.folded]));
  }

  // First start: Orca's projects (its history lists each repo's main checkout without a branch).
  async importOrca() {
    const raw = await readTextFile(`${home()}/AppData/Roaming/orca/orca-usage-worktree-history.json`).catch(() => null);
    let list = [];
    try { list = JSON.parse(raw ?? "{}").worktrees ?? []; } catch {}
    for (const [id, branch] of list) {
      const path = id.split("::").slice(1).join("::");
      if (!branch && path) await this.add(path, false);
    }
    this.save();
  }

  // Adds the repo holding `folder`; `chosen`: the person picked it (it comes back if it was removed).
  async add(folder, chosen) {
    const k = same(folder);
    if (!(k in this.mains)) this.mains[k] = await mainOf(folder);
    const main = this.mains[k];
    if (!main) return false;
    if (chosen) this.removed.delete(same(main));
    if (this.removed.has(same(main)) || this.projects.some((p) => same(p.main) === same(main))) return true;
    this.projects.push({ main, name: main.split("/").pop() });
    return true;
  }

  // New folders (spaces, agents' terminals) join their repo's project; `all` rereads every repo's worktrees.
  async refresh(cx, all) {
    this.busy = true;
    try {
      const ps = panes();
      const folders = new Set([...spaces().map((s) => place(s, ps)), ...agents().map((a) => ps.find((p) => p.pane === a.pane)?.cwd)].filter(Boolean));
      let changed = false;
      const stale = new Set();
      for (const f of folders) {
        if (same(f) in this.mains) continue;
        // A new folder may be a worktree made since the last read: reread its repo.
        if (await this.add(f, false)) stale.add(same(this.mains[same(f)]));
        changed = true;
      }
      const due = this.projects.filter((p) => all || !(same(p.main) in this.repos) || stale.has(same(p.main)));
      for (const p of due) {
        this.repos[same(p.main)] = await worktrees(p.main);
        changed = true;
      }
      if (changed) { this.save(); cx.notify(); }
    } finally { this.busy = false; }
  }

  async pick(cx) {
    const folder = await pickFolder({ prompt: "Ajouter un projet" });
    if (!folder) return;
    if (!(await this.add(folder, true))) return notify({ title: "Pas un depot git", body: folder, level: "warning" });
    this.save();
    await this.refresh(cx, false);
  }

  newWorktree(main) {
    openOverlay({ mod: "idea-worktree", kind: "dialog", width: 620, height: 640, props: { folder: main, projects: this.projects } });
  }

  // The checkout a folder is in: the deepest one of any project.
  checkoutOf(folder, all) {
    const f = same(folder);
    if (!f) return null;
    let best = null;
    for (const w of all) if (inside(f, w.key) && (!best || w.key.length > best.key.length)) best = w;
    return best;
  }

  status(t, s) {
    if (s === "working") return svg(`${CHROME}/spinner.svg`).size(12).flex_none().text_color(t.working).spin(900);
    if (s === "blocked") return div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
    if (s === "done") return svg(`${CHROME}/circle-check.svg`).size(12).flex_none().text_color(t.done ?? t.ansi2);
    return div().size(7).mx(2).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
  }

  button(t, id, icon, tip, click) {
    return div().id(id).flex_none().p(3).rounded(4).text_color(t.dim).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip)
      .on_click((_e, cx) => { cx.stop_propagation(); click(cx); })
      .child(svg(icon).size(13));
  }

  hover(id) {
    return (on, cx) => {
      if (on) this.hovered = id;
      else if (this.hovered === id) this.hovered = null;
      cx.notify();
    };
  }

  agentRow(t, a, tabs, now) {
    const pic = a.program?.icon ? (a.program.tint ? svg(a.program.icon).size(13).flex_none().text_color(t.muted) : image(a.program.icon).w(13).h(13).flex_none()) : null;
    const tab = tabs.get(a.tab);
    const when = tab?.working_since ?? tab?.changed_at;
    const name = a.pane_name || clean(a.title) || (a.tab_name && !/^\d+$/.test(a.tab_name) ? a.tab_name : a.program?.name) || a.address;
    return h_flex().id(`ag-${a.address}`).h(24).pl(30).pr(8).gap(7).flex_none().items_center().rounded(6).text_size(12)
      .when(a.focused, (el) => el.bg(t.selected))
      .cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click(() => run("pane.focus", { pane: a.pane }))
      .child(this.status(t, a.status))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_1().min_w(0).truncate().text_color(a.status === "idle" && !a.focused ? t.muted : t.foreground).child(name))
      .when(Boolean(when), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(ago(now - when))));
  }

  worktreeRow(t, w, open, now) {
    const id = `wt-${w.key}`;
    const live = Boolean(open);
    const hovered = this.hovered === id;
    return h_flex().id(id).h(28).pl(8).pr(8).gap(7).flex_none().items_center().rounded(7).text_size(12.5)
      .cursor_pointer().hover((s) => s.bg(t.hover)).on_hover(this.hover(id))
      .on_click(() => open ? run("space.select", { id: open.id }) : run("space.new", { folder: w.path, argv: AGENT }))
      .child(svg(live ? `${CHROME}/git-branch.svg` : `${ICON}/moon.svg`).size(13).flex_none().text_color(live ? t.ansi2 ?? t.accent : t.dim))
      .child(div().min_w(0).truncate().text_color(live ? t.foreground : t.muted).when(live, (el) => el.font_medium()).child(w.branch ?? "détaché"))
      .when(w.main, (el) => el.child(svg(`${ICON}/home.svg`).size(12).flex_none().text_color(t.dim)))
      .child(div().flex_1())
      .when(hovered && !w.main, (el) => el.child(this.button(t, `rm-${w.key}`, `${ICON}/trash.svg`, "Supprimer le worktree",
        () => openOverlay({ mod: "idea-worktree", kind: "dialog", width: 480, height: 330, props: { space: open?.id, folder: w.path, action: "remove" } }))))
      .when(!hovered && w.at > 0, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(ago(now - w.at))));
  }

  projectRow(t, p, n, top) {
    const id = `pr-${same(p.main)}`;
    const b = badge(p.name);
    const folded = this.folded.has(same(p.main));
    const hovered = this.hovered === id;
    return h_flex().id(id).h(30).px(6).mt(4).gap(8).flex_none().items_center().rounded(7)
      .cursor_pointer().hover((s) => s.bg(t.hover)).on_hover(this.hover(id))
      .on_click((_e, cx) => { folded ? this.folded.delete(same(p.main)) : this.folded.add(same(p.main)); this.save(); cx.notify(); })
      .child(div().size(18).flex_none().rounded(4).bg(b.color + "33").text_color(b.color).text_size(9.5).font_bold().flex().items_center().justify_center().child(b.text))
      .child(div().min_w(0).truncate().font_semibold().text_size(13).text_color(t.foreground).child(p.name))
      .child(div().flex_1())
      .when(hovered, (el) => el
        .child(this.button(t, `x-${id}`, `${CHROME}/x.svg`, "Retirer de la liste", (cx) => {
          this.projects = this.projects.filter((q) => q !== p);
          this.removed.add(same(p.main));
          this.save(); cx.notify();
        }))
        .child(this.button(t, `nw-${id}`, `${CHROME}/plus.svg`, "Nouveau worktree", () => this.newWorktree(p.main))))
      .when(!hovered && folded && n > 0, (el) => el.child(div().text_size(11).text_color(t.dim).child(String(n))).when(top && top !== "idle", (el) => el.child(this.status(t, top))))
      .when(!hovered, (el) => el.child(svg(`${CHROME}/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none().text_color(t.dim)));
  }

  render(cx) {
    const t = theme(), now = Date.now();
    const ps = panes(), sp = spaces(), list = agents();
    const cwd = new Map(ps.map((p) => [p.pane, p.cwd]));
    const tabs = new Map(sp.flatMap((s) => s.tabs).map((tab) => [tab.id, tab]));
    const all = this.projects?.flatMap((p) => (this.repos[same(p.main)] ?? []).map((w) => ({ ...w, key: same(w.path), project: p }))) ?? [];
    // Each space and agent goes to its checkout; the others stay with their space.
    const openAt = new Map(), byCheckout = new Map(), loose = new Map();
    for (const s of sp) {
      const w = this.checkoutOf(place(s, ps), all);
      if (w && (!openAt.has(w.key) || s.active)) openAt.set(w.key, s);
    }
    for (const a of list) {
      const w = this.checkoutOf(cwd.get(a.pane), all) ?? this.checkoutOf(place(sp.find((s) => s.id === a.space) ?? { tabs: [] }, ps), all);
      const k = w?.key ?? `space:${a.space}`;
      (w ? byCheckout : loose).set(k, [...((w ? byCheckout : loose).get(k) ?? []), a]);
    }
    const order = [];
    const rows = [];
    for (const p of this.projects ?? []) {
      const ws = all.filter((w) => w.project === p)
        .sort((x, y) => y.main - x.main || (byCheckout.has(y.key) || openAt.has(y.key)) - (byCheckout.has(x.key) || openAt.has(x.key)) || y.at - x.at);
      const mine = ws.flatMap((w) => byCheckout.get(w.key) ?? []);
      const top = mine.reduce((m, a) => ((RANK[a.status] ?? 0) > (RANK[m] ?? 0) ? a.status : m), null);
      rows.push(this.projectRow(t, p, mine.length, top));
      if (this.folded.has(same(p.main))) continue;
      if (!this.repos[same(p.main)]) rows.push(div().pl(34).h(22).text_size(11.5).text_color(t.dim).child(same(p.main) in this.repos ? "Depot introuvable" : "…"));
      for (const w of ws) {
        const open = openAt.get(w.key), ags = byCheckout.get(w.key) ?? [];
        order.push(...ags);
        const card = v_flex().flex_none().rounded(8).py(1)
          .when(Boolean(open?.active), (el) => el.bg(t.raised ?? t.selected).border(1).border_color(t.border))
          .child(this.worktreeRow(t, w, open, now))
          .children(ags.map((a) => this.agentRow(t, a, tabs, now)));
        rows.push(card);
      }
    }
    if (loose.size) {
      rows.push(h_flex().h(30).px(6).mt(4).items_center().text_size(11.5).font_medium().text_color(t.dim).child("Hors projet"));
      for (const [k, ags] of loose) {
        const s = sp.find((x) => `space:${x.id}` === k);
        order.push(...ags);
        rows.push(v_flex().flex_none().rounded(8).py(1).when(Boolean(s?.active), (el) => el.bg(t.raised ?? t.selected).border(1).border_color(t.border))
          .child(h_flex().id(k).h(28).pl(8).gap(7).items_center().rounded(7).text_size(12.5).cursor_pointer().hover((x) => x.bg(t.hover))
            .on_click(() => s && run("space.select", { id: s.id }))
            .child(svg(`${CHROME}/folder.svg`).size(13).flex_none().text_color(t.dim))
            .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(s?.name ?? "?")))
          .children(ags.map((a) => this.agentRow(t, a, tabs, now))));
      }
    }
    setAgentOrder(order.map((a) => a.address));
    const active = sp.find((s) => s.active), here = active && this.checkoutOf(place(active, ps), all);

    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13)
      .child(h_flex().px(12).h(36).flex_none().gap(2).items_center()
        .child(div().flex_1().text_size(11.5).font_medium().text_color(t.dim).child("Projets"))
        .child(this.button(t, "add-project", `${ICON}/folder-plus.svg`, "Ajouter un projet", (cx) => cx.spawn(async (cx) => this.pick(cx))))
        .when(Boolean(here), (el) => el.child(this.button(t, "add-worktree", `${CHROME}/plus.svg`, `Nouveau worktree de ${here?.project.name}`, () => this.newWorktree(here.project.main)))))
      .when(this.projects?.length === 0 && !loose.size, (el) => el.child(div().px(14).text_size(12).text_color(t.dim).child("Aucun projet. Ajoutez un depot git avec le bouton dossier.")))
      .child(v_flex().id("projects").flex_1().min_h(0).px(6).pb(8).overflow_y_scrollbar().children(rows));
  }
}
