import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { props, closeOverlay, openOverlay, theme, exec, settings } from "herdr";

// Branch popup opened from the branch chip of the top bar, like IntelliJ's: a filter, "Recent", "Local" and
// "Remote" collapsible lists, and for the hovered branch a flyout with the actions on its right (checkout, new branch, new worktree,
// update, push, merge, rebase, rename, delete).
// props: { folder (a directory of the repository), machine (optional) }
const GIT = ["-c", "core.quotepath=false", "--no-optional-locks"];
const ICONS = "mods/idea-branches/icons", STRIPE = "mods/idea-stripe/icons", CHROME = "mods/workspace-chrome", VIEWER = "mods/idea-viewer/icons";
const RECENT = 5, CARD = 360, FLY = 330, HEIGHT = 440;

export default class Branches extends View {
  init(_props, cx) {
    const p = props() ?? {};
    Object.assign(this, { folder: p.folder, machine: p.machine ?? null, root: null, current: null, branches: [], sel: null,
      mode: null, busy: null, error: null, loaded: false, force: null, flyTop: 0, open: { rc: true, lc: false, rm: false } });
    this.handle = cx.focus_handle();
    this.filter = InputState.new({ placeholder: "Rechercher une branche" });
    this.filter.on("change", (_e, cx) => cx.notify());
    this.name = InputState.new({ placeholder: "Nom de la branche" });
    this.name.on("submit", (_e, cx) => this.submitName(cx));
    cx.timer.after(80, () => this.filter.focus());
    this.load(cx);
  }

  git(args, timeout = 30000) {
    return exec("git", [...GIT, ...args], { cwd: this.root ?? this.folder, on: this.machine, timeout });
  }

  async load(cx) {
    try {
      const top = await exec("git", [...GIT, "rev-parse", "--show-toplevel"], { cwd: this.folder, on: this.machine, timeout: 15000 });
      if (top.code !== 0) { this.error = "Pas un dépôt git"; this.loaded = true; return cx.notify(); }
      this.root = top.stdout.trim();
      const r = await this.git(["for-each-ref", "--sort=-committerdate", "--format=%(refname)\t%(committerdate:unix)\t%(upstream:short)\t%(HEAD)", "refs/heads", "refs/remotes"]);
      this.branches = [];
      for (const line of r.stdout.split("\n")) {
        const [ref, when, upstream, head] = line.split("\t");
        if (!ref || ref.endsWith("/HEAD")) continue;
        const local = ref.startsWith("refs/heads/"), name = ref.slice(local ? 11 : 13);
        this.branches.push({ name, local, at: Number(when) || 0, upstream: upstream || null, current: head === "*" });
      }
      this.current = this.branches.find(b => b.current)?.name ?? null;
    } catch (e) { this.error = String(e?.message ?? e); }
    this.loaded = true;
    cx.notify();
  }

  locals() { return this.branches.filter(b => b.local); }
  remotes() { return this.branches.filter(b => !b.local); }
  hasLocal(name) { return this.branches.some(b => b.local && b.name === name); }
  // "origin/XTS-1" -> the name once a local branch is made from it.
  short(b) { return b.local ? b.name : b.name.slice(b.name.indexOf("/") + 1); }

  select(b, cx, key = null) {
    this.sel = b; this.selKey = key; this.mode = null; this.error = null; this.force = null;
    cx.notify();
  }

  // The flyout follows the hovered row, unless an action is being typed or confirmed.
  hover(b, e, cx, key) {
    if (this.mode || this.busy) return;
    const top = Math.max(0, (e.position.y - e.local_position.y - 38) / (settings().zoom || 1));
    if (this.selKey === key && Math.abs(this.flyTop - top) < 1) return;
    this.sel = b; this.selKey = key; this.flyTop = top; this.error = null; this.force = null;
    cx.notify();
  }

  // Runs git steps, then closes the popup (the top bar follows the branch by itself); an error stays shown.
  act(label, steps, cx, after) {
    if (this.busy) return;
    this.busy = label; this.error = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        for (const args of steps) {
          const r = await this.git(args, 300000);
          if (r.code !== 0) {
            const lines = (r.stderr || r.stdout).split("\n").map(l => l.trim()).filter(Boolean);
            const e = new Error(lines.find(l => /^(error|fatal)\b|\[rejected\]|\[remote rejected\]/i.test(l)) ?? lines.at(-1) ?? `git ${args[0]} failed`);
            e.args = args;
            throw e;
          }
        }
        if (after) await after(cx);
        closeOverlay(props().overlay);
      } catch (e) {
        this.error = `${label} failed: ${e?.message ?? e}`;
        if (e?.args?.[0] === "branch" && /not fully merged/i.test(String(e?.message))) this.force = this.sel;
        await this.load(cx);
      } finally { this.busy = null; cx.notify(); }
    });
  }

  checkout(b, cx) {
    const name = this.short(b);
    if (b.local) return this.act("Checkout", [["checkout", name]], cx);
    this.act("Checkout", [this.hasLocal(name) ? ["checkout", name] : ["checkout", "--track", b.name]], cx);
  }

  update(b, cx) {
    if (b.current) return this.act("Update", [["pull", "--ff-only"]], cx);
    if (!b.upstream) { this.error = "Cette branche ne suit aucune branche distante"; return cx.notify(); }
    const i = b.upstream.indexOf("/");
    this.act("Update", [["fetch", b.upstream.slice(0, i), `${b.upstream.slice(i + 1)}:${b.name}`]], cx);
  }

  push(b, cx) {
    if (b.upstream) {
      const i = b.upstream.indexOf("/");
      return this.act("Push", [b.current ? ["push"] : ["push", b.upstream.slice(0, i), `${b.name}:${b.upstream.slice(i + 1)}`]], cx);
    }
    this.act("Push", [["push", "-u", "origin", b.current ? "HEAD" : b.name]], cx);
  }

  worktree(b) {
    closeOverlay(props().overlay);
    openOverlay({ mod: "idea-worktree", kind: "dialog", width: 560, height: 480, props: { folder: this.root, base: b.name } });
  }

  startName(mode, value, cx) {
    this.mode = mode; this.error = null;
    this.name.set_value(value);
    cx.notify();
    cx.timer.after(60, () => this.name.focus());
  }

  submitName(cx) {
    const name = this.name.value().trim().replace(/\s+/g, "-"), b = this.sel ?? this.branches.find(x => x.current);
    if (!name || !b) return;
    if (this.mode === "new") this.act("New branch", [["checkout", "-b", name, "--no-track", b.name]], cx);
    else if (this.mode === "rename") this.act("Rename", [["branch", "-m", b.name, name]], cx);
  }

  remove(b, force, cx) {
    if (b.local) return this.act("Delete", [["branch", force ? "-D" : "-d", b.name]], cx);
    const i = b.name.indexOf("/");
    this.act("Delete", [["push", b.name.slice(0, i), "--delete", b.name.slice(i + 1)]], cx);
  }

  key(e, cx) {
    if (e.key !== "escape") return;
    if (this.mode) { this.mode = null; cx.timer.after(60, () => this.filter.focus()); }
    else closeOverlay(props().overlay);
    cx.stop_propagation();
    cx.notify();
  }

  actions(b) {
    const cur = this.current, list = [];
    const add = (id, icon, label, fn, danger = false) => list.push({ id, icon, label, fn, danger });
    if (!b.current) add("checkout", `${STRIPE}/branch.svg`, "Checkout", cx => this.checkout(b, cx));
    add("new", `${STRIPE}/plus.svg`, `New branch from '${b.name}'…`, cx => this.startName("new", "", cx));
    add("worktree", `${ICONS}/worktree.svg`, `New worktree from '${b.name}'…`, () => this.worktree(b));
    if (b.local) {
      add("update", `${STRIPE}/refresh.svg`, "Update", cx => this.update(b, cx));
      add("push", `${VIEWER}/arrow-up.svg`, "Push…", cx => this.push(b, cx));
      if (!b.current && cur) {
        add("merge", `${ICONS}/merge.svg`, `Merge '${b.name}' into '${cur}'`, cx => this.act("Merge", [["merge", b.name]], cx));
        add("rebase", `${ICONS}/rebase.svg`, `Rebase '${cur}' onto '${b.name}'`, cx => this.act("Rebase", [["rebase", b.name]], cx));
      }
      add("rename", `${VIEWER}/pencil.svg`, "Rename…", cx => this.startName("rename", b.name, cx));
      if (!b.current) add("delete", `${ICONS}/trash.svg`, "Delete", cx => this.remove(b, false, cx), true);
    } else {
      add("delete", `${ICONS}/trash.svg`, "Delete remote branch…", cx => { this.mode = "confirm"; cx.notify(); }, true);
    }
    return list;
  }

  panel(t) {
    const b = this.sel;
    const head = div().h(30).px(10).flex().items_center().text_color(t.foreground).font_semibold().truncate().child(b.name);
    if (this.mode === "new" || this.mode === "rename") {
      return v_flex().w_full().p(8).gap(8).child(head)
        .child(div().text_size(12).text_color(t.muted).child(this.mode === "new" ? `New branch from '${b.name}'` : "New name"))
        .child(h_flex().h(34).px(10).items_center().rounded(8).border(1).border_color(t.accent).bg(t.background).child(Input.new(this.name).flex_1().text_color(t.foreground)))
        .child(this.button(t, "ok", this.mode === "new" ? "Create and checkout" : "Rename", cx => this.submitName(cx), true));
    }
    if (this.mode === "confirm") {
      return v_flex().w_full().p(8).gap(8).child(head)
        .child(div().text_color(t.ansi3 ?? t.muted).child(`Delete '${b.name}' on the remote?`))
        .child(this.button(t, "yes", "Delete", cx => this.remove(b, true, cx), true))
        .child(this.button(t, "no", "Cancel", cx => { this.mode = null; cx.notify(); }, false));
    }
    return v_flex().w_full().p(4).gap(1).child(head)
      .children(this.actions(b).map(a => h_flex().id(`act-${a.id}`).h(30).px(10).gap(8).items_center().flex_none().rounded(6).cursor_pointer()
        .text_color(a.danger ? t.blocked : t.foreground).hover(s => s.bg(t.hover)).on_click((_e, cx) => a.fn(cx))
        .child(svg(a.icon).size(14).flex_none().text_color(a.danger ? t.blocked : t.muted))
        .child(div().flex_1().min_w(0).truncate().child(a.label))))
      .when(Boolean(this.force), el => el.child(this.button(t, "force", "Force delete (-D)", cx => this.remove(this.force, true, cx), true)));
  }

  button(t, id, label, fn, primary) {
    return h_flex().id(`btn-${id}`).h(32).px(12).items_center().justify_center().rounded(8).cursor_pointer()
      .bg(primary ? "#e8e8e8" : t.input).text_color(primary ? "#1e1f22" : t.foreground).hover(s => s.opacity(0.85))
      .on_click((_e, cx) => fn(cx)).child(div().font_semibold().child(label));
  }

  render() {
    const t = theme(), q = this.filter.value().trim().toLowerCase();
    const match = b => !q || b.name.toLowerCase().includes(q);
    const isOpen = k => q ? true : this.open[k];
    const section = (k, title, n, depth = 0) => h_flex().id(`sec-${k}`).h(26).pl(10 + depth * 14).pr(10).gap(6).items_center().flex_none().cursor_pointer()
      .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover)).on_click((_e, cx) => { this.open[k] = !this.open[k]; cx.notify(); })
      .child(svg(`${VIEWER}/${isOpen(k) ? "chevron-down" : "chevron-right"}.svg`).size(11).flex_none())
      .child(div().flex_1().child(title)).child(div().child(String(n)));
    const row = (sec, b, depth = 0) => {
      const id = `${sec}-${b.local ? "l" : "r"}-${b.name}`, on = this.selKey === id;
      return h_flex().id(id).h(28).pl(10 + depth * 14).pr(10).gap(8).flex_none().items_center().rounded(6).cursor_pointer()
        .bg(on ? t.selected : "#00000000")
        .on_mouse_move((e, cx) => this.hover(b, e, cx, id))
        .on_click((_e, cx) => this.select(b, cx, id))
        .child(b.current
          ? svg(`${ICONS}/star.svg`).size(14).flex_none().text_color(t.ansi3 ?? t.accent)
          : svg(`${STRIPE}/branch.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(depth ? b.name.slice(b.name.indexOf("/") + 1) : b.name))
        .when(Boolean(b.upstream) && !depth, el => el.child(div().flex_none().max_w(120).truncate().text_size(12).text_color(t.dim).child(b.upstream)))
        .child(svg(`${VIEWER}/chevron-right.svg`).size(11).flex_none().text_color(t.dim));
    };
    const recent = this.locals().slice(0, RECENT).filter(match), local = this.locals().filter(match), remote = this.remotes().filter(match);
    const rows = [];
    if (recent.length) { rows.push(section("rc", "Recent", recent.length)); if (isOpen("rc")) rows.push(...recent.map(b => row("rc", b))); }
    if (local.length) { rows.push(section("lc", "Local", local.length)); if (isOpen("lc")) rows.push(...local.map(b => row("lc", b))); }
    if (remote.length) {
      rows.push(section("rm", "Remote", remote.length));
      if (isOpen("rm")) {
        const groups = new Map();
        for (const b of remote) { const r = b.name.slice(0, b.name.indexOf("/")); (groups.get(r) ?? groups.set(r, []).get(r)).push(b); }
        for (const [r, list] of groups) {
          const k = `rm-${r}`;
          if (this.open[k] === undefined) this.open[k] = false;
          rows.push(section(k, r, list.length, 1));
          if (isOpen(k)) rows.push(...list.map(b => row("rm", b, 2)));
        }
      }
    }
    const quick = (id, label, fn) => h_flex().id(id).h(28).px(10).gap(8).items_center().flex_none().rounded(6).cursor_pointer()
      .text_color(t.foreground).hover(s => s.bg(t.hover)).on_click((_e, cx) => fn(cx))
      .child(svg(`${STRIPE}/plus.svg`).size(14).flex_none().text_color(t.muted)).child(label);
    const cardH = Math.min(HEIGHT, 90 + rows.length * 29 + (this.busy ? 22 : 0) + (this.error ? 30 : 0));
    const card = v_flex().w(CARD).h(cardH).p(6).gap(2).rounded(10).border(1).border_color(t.border).bg(t.popover).shadow_lg()
      .child(h_flex().h(34).px(10).gap(8).items_center().flex_none().rounded(8).border(1).border_color(t.input).bg(t.background)
        .child(svg(`${CHROME}/search.svg`).size(14).flex_none().text_color(t.dim)).child(Input.new(this.filter).flex_1().text_color(t.foreground)))
      .child(quick("new-from-head", "New branch…", cx => {
        const cur = this.branches.find(b => b.current);
        if (!cur) return;
        this.sel = cur; this.selKey = null; this.flyTop = 44; this.startName("new", "", cx);
      }))
      .child(v_flex().id("branch-list").flex_1().min_h(0).gap(1).overflow_y_scrollbar().children(rows)
        .when(rows.length === 0, el => el.child(div().p(10).text_color(t.dim).child(this.loaded ? "Aucune branche" : "Chargement…"))))
      .when(Boolean(this.busy), el => el.child(div().h(22).px(10).flex().items_center().text_size(12).text_color(t.dim).child(`${this.busy}…`)))
      .when(Boolean(this.error), el => el.child(div().px(10).py(4).text_size(12).text_color(t.blocked).child(this.error)));
    // A flyout as tall as its content, level with the hovered row (kept inside the popup).
    const need = this.sel && !this.mode ? 40 + this.actions(this.sel).length * 31 + (this.force ? 40 : 0) : 150;
    const flyY = Math.max(0, Math.min(this.flyTop, HEIGHT - need));
    const fly = this.sel && div().absolute().left(CARD - 2).top(flyY).w(FLY)
      .rounded(10).border(1).border_color(t.border).bg(t.popover).shadow_lg().child(this.panel(t));
    return div().id("idea-branches").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .relative().w(CARD + FLY).h(this.sel ? Math.max(cardH, flyY + need) : cardH).text_size(13).child(card).when(Boolean(fly), el => el.child(fly));
  }
}