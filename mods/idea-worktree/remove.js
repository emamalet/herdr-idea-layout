// Remove a linked worktree: what would be lost first, then Supprimer / Annuler.
// props: { action: "remove", space, folder (the worktree) }
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, theme, spaces, panes, terminals, exec, home } from "herdr";

const CHROME = "mods/workspace-chrome";
const norm = (p) => (p ?? "").replace(/\\/g, "/").replace(/^\/([a-z])\//i, (_m, d) => `${d.toUpperCase()}:/`).replace(/\/+$/, "");
const tilde = (p) => {
  const h = norm(home());
  return norm(p).toLowerCase().startsWith(h.toLowerCase()) ? `~${norm(p).slice(h.length)}` : norm(p);
};

async function git(cwd, args, timeout = 15000) {
  try {
    const r = await exec("git", args, { cwd, timeout });
    return { ok: r.code === 0, out: (r.stdout ?? "").trim(), err: (r.stderr || r.stdout || "").trim() };
  } catch (e) { return { ok: false, out: "", err: String(e?.message ?? e) }; }
}

// What removing loses: uncommitted files, commits on no remote, and whether git needs --force (submodules).
async function inspect(folder) {
  const [top, common, branch] = await Promise.all([
    git(folder, ["rev-parse", "--show-toplevel"]),
    git(folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    git(folder, ["branch", "--show-current"]),
  ]);
  if (!top.ok || !common.ok) return null;
  const main = common.out.endsWith("/.git") ? common.out.slice(0, -5) : common.out;
  const [status, ahead, mods] = await Promise.all([
    git(top.out, ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain"]),
    git(top.out, ["rev-list", "--count", "HEAD", "--not", "--remotes"]),
    git(top.out, ["config", "--file", ".gitmodules", "--get-regexp", "path"]),
  ]);
  return {
    top: norm(top.out), main: norm(main), linked: norm(main) !== norm(top.out), branch: branch.out,
    dirty: status.out ? status.out.split("\n").length : 0, ahead: Number(ahead.out) || 0, submodules: mods.ok && mods.out !== "",
  };
}

export function initRemove(cx) {
  this.info = undefined;
  this.dropBranch = false;
  this.busy = false;
  this.error = "";
  this.handle = cx.focus_handle();
  this.handle.focus();
  cx.spawn(async (cx) => {
    this.info = await inspect(props().folder);
    cx.notify();
    this.handle.focus();
  });
}

async function removeEmptyDir(cx, dir) {
  const win = /^[A-Z]:\//.test(dir);
  for (let n = 0; n < 10; n++) {
    try {
      const r = win ? await exec("cmd", ["/c", "rmdir", dir.replace(/\//g, "\\")], { timeout: 5000 })
        : await exec("rmdir", [dir], { timeout: 5000 });
      if (r.code === 0) return;
    } catch { /* retried */ }
    await cx.sleep(300);
  }
}

async function removeNow(cx) {
  const i = this.info, s = spaces().find((x) => x.id === props().space);
  const list = await git(i.main, ["worktree", "list", "--porcelain"]);
  const lock = list.out.split(/\n\n+/).map((b) => b.split("\n")).find(([w]) => norm(w.slice(9)).toLowerCase() === i.top.toLowerCase())
    ?.find((l) => l === "locked" || l.startsWith("locked "));
  if (lock) return `Ce worktree est verrouillé${lock.length > 6 ? ` : ${lock.slice(7)}` : ""}.`;
  const mine = new Set(s ? panes().filter((p) => p.terminal && s.tabs.some((t) => t.id === p.tab)).map((p) => p.terminal) : []);
  if (s) run("space.close", { id: s.id, confirmed: true });
  // Every terminal still in the folder (the space's, and the Terminal/Run tool ones that outlive it) must stop:
  // Windows cannot delete a folder a process has as its current directory.
  const inside = (t) => t.state === "live" && t.cwd && (norm(t.cwd).toLowerCase() + "/").startsWith(i.top.toLowerCase() + "/");
  for (const t of terminals()) if (inside(t)) run("terminal.kill", { terminal: t.address });
  const until = Date.now() + 10000;
  while (terminals().some((t) => t.state === "live" && (mine.has(t.address) || inside(t)))) {
    if (Date.now() > until) return "Des terminaux tournent encore dans ce dossier. Réessayez.";
    await cx.sleep(50);
  }
  const force = i.dirty > 0 || i.submodules;
  const r = await git(i.main, ["worktree", "remove", ...(force ? ["--force"] : []), i.top], 600000);
  if (!r.ok) {
    // Windows: git empties and unregisters the worktree but cannot delete a folder some process still has as cwd.
    const after = await git(i.main, ["worktree", "list", "--porcelain"]);
    if (!after.ok || after.out.split("\n").some((l) => l.startsWith("worktree ") && norm(l.slice(9)).toLowerCase() === i.top.toLowerCase()))
      return r.err || "git worktree remove a échoué.";
    await removeEmptyDir(cx, i.top);
  }
  if (this.dropBranch && i.branch) {
    const b = await git(i.main, ["branch", "-D", i.branch]);
    if (!b.ok) return `Worktree supprimé, mais pas la branche : ${b.err}`;
  }
  return "";
}

function go(cx) {
  if (this.busy || !this.info?.linked) return;
  this.busy = true;
  this.error = "";
  cx.notify();
  cx.spawn(async (cx) => {
    try { this.error = await removeNow.call(this, cx); } catch (e) { this.error = String(e?.message ?? e); }
    this.busy = false;
    if (!this.error) return closeOverlay(props().overlay);
    cx.notify();
  });
}

export function renderRemove() {
  const t = theme(), i = this.info, close = () => closeOverlay(props().overlay);
  const red = t.ansi1 ?? "#e5534b", amber = t.blocked ?? "#d9a343";
  const warn = (color, text) => h_flex().gap(8).items_start().px(10).py(8).rounded(8).bg(`${color}1f`).border(1).border_color(`${color}55`)
    .child(div().flex_none().text_color(color).child("⚠"))
    .child(div().flex_1().text_color(color).child(text));
  const button = (id, label, primary, enabled, onClick) => h_flex().id(id).h(34).px(16).gap(8).items_center().justify_center().rounded(8)
    .when(primary, (el) => el.bg(enabled ? red : `${red}66`).text_color("#ffffff").font_semibold())
    .when(!primary, (el) => el.border(1).border_color(t.input).bg(t.background).text_color(t.foreground))
    .when(enabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click((_e, cx) => onClick(cx)))
    .child(label);
  const box = h_flex().size(16).flex_none().items_center().justify_center().rounded(4).border(1)
    .border_color(this.dropBranch ? red : t.input).bg(this.dropBranch ? red : t.background)
    .when(this.dropBranch, (el) => el.child(svg(`${CHROME}/check.svg`).size(12).text_color("#ffffff")));

  return v_flex().id("idea-worktree-remove").track_focus(this.handle)
    .on_key_down((e, cx) => { if (e.key === "escape") close(); else if (e.key === "enter") go.call(this, cx); else return; cx.stop_propagation(); })
    .size_full().p(20).gap(12).bg(t.popover).text_size(13)
    .child(h_flex().gap(10).items_center()
      .child(h_flex().size(32).flex_none().items_center().justify_center().rounded(8).bg(`${red}26`)
        .child(svg("mods/idea-projects/icons/trash.svg").size(16).text_color(red)))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Supprimer le worktree ?"))
        .child(h_flex().gap(6).items_center().text_color(t.muted)
          .child(svg(`${CHROME}/git-branch.svg`).size(12).flex_none().text_color(t.ansi2 ?? t.accent))
          .child(div().truncate().child(i?.branch || "détaché"))))
      .child(h_flex().id("x").size(24).flex_none().items_center().justify_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click(close).child(svg(`${CHROME}/x.svg`).size(14).text_color(t.muted))))
    .child(div().text_color(t.muted).child(i === undefined ? "Analyse du worktree…" : i === null ? `${tilde(props().folder)} n'est pas un dépôt git.`
      : !i.linked ? "C'est le checkout principal du dépôt, pas un worktree." : `${props().space ? "Ferme son space et supprime" : "Supprime"} ${tilde(i.top)}.`))
    .when(Boolean(i?.linked && i.dirty), (el) => el.child(warn(amber, `${i.dirty} fichier${i.dirty > 1 ? "s" : ""} modifié${i.dirty > 1 ? "s" : ""} non commité${i.dirty > 1 ? "s" : ""} : ils seront perdus.`)))
    .when(Boolean(i?.linked && i.ahead), (el) => el.child(warn(amber, `${i.ahead} commit${i.ahead > 1 ? "s" : ""} poussé${i.ahead > 1 ? "s" : ""} nulle part${this.dropBranch ? " : ils seront perdus avec la branche." : " : la branche les garde."}`)))
    .when(Boolean(i?.linked && i.branch), (el) => el.child(h_flex().id("drop").gap(8).items_center().cursor_pointer()
      .on_click((_e, cx) => { this.dropBranch = !this.dropBranch; cx.notify(); })
      .child(box).child(div().text_color(t.foreground).child(`Supprimer aussi la branche ${i.branch}`))))
    .when(Boolean(this.error), (el) => el.child(div().text_color(red).child(this.error)))
    .child(div().flex_1())
    .child(h_flex().gap(10).items_center()
      .when(this.busy, (el) => el.child(svg(`${CHROME}/spinner.svg`).size(14).text_color(t.dim).spin(900)))
      .child(div().flex_1().text_size(11).text_color(t.dim).child("↵ supprimer · esc annuler"))
      .child(button("cancel", "Annuler", false, true, () => close()))
      .child(button("remove", this.busy ? "Suppression…" : "Supprimer", true, Boolean(i?.linked) && !this.busy, (cx) => go.call(this, cx))));
}
