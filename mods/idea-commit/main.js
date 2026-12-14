// Commit tool window, without a preview pane (double-click opens a diff tab, diff.js): staged and unstaged files with +/− buttons,
// a message (history button: your recent messages), then one button that steps Commit -> Push -> Create the MR (glab, gh for GitHub)
// (Push forcé --force-with-lease instead when the local history was rewritten),
// the last step skipped when the branch already has one (its head ref, from ls-remote).
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { initDiff, renderDiff, openDiff, closeDiffs } from "./diff.js";
import { initMerge, renderMerge, openMerge } from "./merge.js";
import { spaces, panes, focused, shared, layout, exec, run, settings, checking, props, theme as herdrTheme, window } from "herdr";
// Herdr gives mods only the root's colors for now: the layout block can override some in props.colors.
const theme = () => { const p = props(); return { ...herdrTheme(), ...(p?.tint && { background: p.tint, chrome: p.tint }), ...p?.colors }; };

const GIT = ["-c", "core.quotepath=false", "--no-optional-locks"];
const icon = (name) => `mods/idea-stripe/icons/${name}.svg`;
const chevron = (open) => `mods/files/chevron-${open ? "down" : "right"}.svg`;
const LABEL = { M: "modifié", A: "ajouté", D: "supprimé", R: "renommé", C: "copié", T: "type", U: "conflit", "?": "non suivi" };
const URL_RE = /https?:\/\/\S+?\/(?:-\/)?(?:merge_requests|pull)\/(?:new\S*|\d+)/;
const MR_REFS = ["refs/merge-requests/*/head", "refs/pull/*/head"];

// "git@host:group/repo.git" or "https://user@host/group/repo.git" -> "https://host/group/repo".
function webUrl(remote) {
  const r = remote.trim().replace(/\.git$/, "");
  const ssh = r.match(/^(?:ssh:\/\/)?[^@/]+@([^:/]+)(?::\d+)?[:/](.+)$/);
  if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
  return r.replace(/^(https?:\/\/)[^@/]+@/, "$1");
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// "## XTS-1...origin/XTS-1 [ahead 2, behind 1]" plus "XY path" entries (a rename is followed by its old path).
function parseStatus(out) {
  const parts = out.split("\0");
  const head = { branch: null, upstream: null, ahead: 0, behind: 0 }, staged = [], unstaged = [];
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (!e) continue;
    if (e.startsWith("## ")) {
      const m = e.slice(3).match(/^(?:No commits yet on |Initial commit on )?(.+?)(?:\.\.\.(\S+))?(?: \[(.*)\])?$/);
      head.branch = m?.[1] ?? null; head.upstream = m?.[2] ?? null;
      head.ahead = Number(m?.[3]?.match(/ahead (\d+)/)?.[1] ?? 0); head.behind = Number(m?.[3]?.match(/behind (\d+)/)?.[1] ?? 0);
      continue;
    }
    const x = e[0], y = e[1], path = e.slice(3);
    const from = x === "R" || x === "C" ? parts[++i] : null;
    if (x === "?") { unstaged.push({ path, status: "?" }); continue; }
    if (x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D")) { unstaged.push({ path, status: "U" }); continue; }
    if (x !== " ") staged.push({ path, from, status: x });
    if (y !== " ") unstaged.push({ path, status: y });
  }
  return { head, staged, unstaged };
}

export default class Commit extends View {
  init(_props, cx) {
    if (props()?.view === "diff") return checking() ? (this.diff = props()) : initDiff(this, props(), cx);
    if (props()?.view === "merge") return checking() ? (this.merge = props()) : initMerge(this, props(), cx);
    this.staged = []; this.unstaged = []; this.head = {}; this.open = { staged: true, unstaged: true };
    this.mr = null; this.mrKey = null; this.history = null;
    this.message = TextareaState.new({ placeholder: "Message de commit", rows: 4 });
    this.message.on("change", (_e, cx) => cx.notify());
    this.target = InputState.new({ placeholder: "Branche cible" });
    this.target.on("change", (_e, cx) => { if (this.root) localStorage.setItem(`target:${this.root}`, this.target.value()); cx.notify(); });
    if (checking()) return;
    cx.timer.every(2000, (cx) => this.poll(cx));
  }

  shown() {
    const root = layout();
    return !find(root, "idea-right")?.hidden && find(root, "idea-right-body")?.active === "commit" && window()?.active !== false;
  }

  // The project shown: same rule as Project and Maven (focused terminal, file viewer, space's last terminal folder).
  location() {
    const space = spaces().find(s => s.active), f = focused();
    if (!space) return { cwd: null, on: null };
    const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null, here = pane?.cwd || f?.cwd;
    const keep = here ? null : (pane?.mod === "idea-viewer" && shared("idea.viewer.tabs")?.[f.tab]) || shared("idea.project")?.[space.id];
    return { on: keep?.on ?? space.machine ?? null, cwd: here || keep?.cwd || space.folder || null };
  }

  git(args, timeout = 30000) {
    return exec("git", [...GIT, ...args], { cwd: this.root, on: this.on, timeout });
  }

  async poll(cx) {
    if (this.busy || this.polling || !this.shown()) return;
    this.polling = true;
    try {
      const { cwd, on } = this.location();
      if (cwd !== this.cwd || on !== this.on) {
        this.cwd = cwd; this.on = on; this.root = null; this.error = null; this.sig = null; this.mr = null; this.mrKey = null; this.stale = false; this.history = null;
        const top = cwd ? await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null) : null;
        if (top?.code !== 0) { this.error = cwd ? "Pas un dépôt Git" : "Aucun dossier"; this.staged = []; this.unstaged = []; return; }
        this.root = top.stdout.trim();
        const saved = localStorage.getItem(`target:${this.root}`);
        const def = saved ?? (await this.git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]).catch(() => null))?.stdout?.trim().replace(/^origin\//, "") ?? "";
        this.target.set_value(def || "main");
        const remote = await this.git(["remote", "get-url", "origin"]).catch(() => null);
        this.github = /github\.com/i.test(remote?.stdout ?? "");
        this.web = webUrl(remote?.stdout ?? "");
      }
      if (!this.root) return;
      const r = await this.git(["status", "--porcelain=v1", "-z", "-b"]);
      if (r.code !== 0) { this.error = r.stderr.trim(); return; }
      if (r.stdout !== this.sig) {
        this.sig = r.stdout;
        Object.assign(this, parseStatus(r.stdout));
        this.error = null;
        this.rewritten = await this.isRewritten();
      }
      this.checkMr(cx);
      if (this.showHistory && !this.history) this.loadHistory(cx);
    } catch (e) { this.error = String(e?.message ?? e); }
    finally { this.polling = false; cx.notify(); }
  }

  refresh(cx) { this.sig = null; this.cwd = undefined; this.poll(cx); }

  // Runs git steps one after the other; stops and reports at the first failure.
  act(label, steps, cx, after) {
    if (this.busy) return;
    this.busy = label;
    cx.notify();
    cx.spawn(async (cx) => {
      let out = "";
      try {
        for (const args of steps) {
          const r = await this.git(args, 300000);
          out += `${r.stdout}\n${r.stderr}\n`;
          if (r.code !== 0) {
            const lines = (r.stderr || r.stdout).split("\n").map(l => l.trim()).filter(Boolean);
            const e = new Error(lines.find(l => /^(error|fatal)\b|\[rejected\]|\[remote rejected\]/i.test(l)) ?? lines.at(-1) ?? `git ${args[0]} a échoué`);
            e.details = out.trim();
            throw e;
          }
        }
        await after?.(out, cx);
      } catch (e) { this.report("error", `${label} en échec`, String(e?.message ?? e), e?.details, cx); }
      finally { this.busy = null; this.sig = null; this.polling = false; await this.poll(cx); cx.notify(); }
    });
  }

  // The outcome of the last action, shown in the panel above the message (a toast would cover the button).
  // Errors stay until closed or replaced, with the full git output on demand; the rest fades after a few seconds.
  report(level, title, body, details, cx) {
    const s = { level, title, body, details: details || null };
    this.status = s; this.statusOpen = false; this.copied = false;
    if (level !== "error") cx.timer.after(6000, (cx) => { if (this.status === s) { this.status = null; cx.notify(); } });
    cx.notify();
  }

  stage(files, cx) { this.act("Ajout", [["add", "-A", "--", ...files.map(f => f.path)]], cx); }
  unstage(files, cx) { this.act("Retrait", [["reset", "-q", "--", ...files.flatMap(f => f.from ? [f.path, f.from] : [f.path])]], cx); }

  // Behind an upstream we pushed ourselves (it is in the branch's reflog): the history was rewritten here
  // (rebase, squash, drop, reset), so the remote must be replaced, not merged back.
  async isRewritten() {
    const h = this.head;
    if (!h.branch || !h.upstream || !h.behind) return false;
    const [u, log] = await Promise.all([this.git(["rev-parse", "@{u}"]), this.git(["reflog", "show", "-n", "500", "--format=%H", `refs/heads/${h.branch}`])]);
    return u.code === 0 && log.code === 0 && log.stdout.split("\n").includes(u.stdout.trim());
  }

  async behind() {
    const r = await this.git(["rev-list", "--left-right", "--count", "HEAD...@{u}"]);
    const [ahead, behind] = r.code === 0 ? r.stdout.trim().split(/\s+/).map(Number) : [];
    return r.code === 0 ? { ahead, behind } : null;
  }

  fetch(cx) {
    this.act("Fetch", [["fetch", "--prune", "origin"]], cx, async (_out, cx) => {
      const c = await this.behind();
      this.report("success", "Fetch", !c ? "Références distantes à jour"
        : c.behind ? `${c.behind} commit${c.behind > 1 ? "s" : ""} à récupérer (Pull)` : "Branche à jour", null, cx);
      this.mrKey = null;
    });
  }

  // Merge or rebase as git is configured (pull.rebase); local changes are stashed and put back.
  pull(cx) {
    this.act("Pull", [["pull", "--no-edit", "--autostash"]], cx, async (out, cx) => {
      const lines = out.split("\n").map(l => l.trim()).filter(Boolean);
      const what = lines.find(l => /already up to date|déjà à jour/i.test(l)) ? "Déjà à jour"
        : lines.find(l => /files? changed/.test(l)) ?? lines.find(l => /^(Fast-forward|Successfully rebased)/.test(l)) ?? "Branche mise à jour";
      this.report("success", "Pull", what, out.trim(), cx);
      this.mrKey = null;
    });
  }

  // An open merge request has its head ref (refs/merge-requests/N/head on GitLab, refs/pull/N/head on GitHub)
  // on the pushed commit: one ls-remote, no token. Checked again when the upstream moves, or every minute.
  // The same call reads the remote branch itself: if it moved since the last fetch, the branch needs a pull
  // (and the MR is matched against that remote head, not the stale local copy).
  checkMr(cx, force = false) {
    const h = this.head;
    if (this.mrBusy || !this.root || !h.branch || !h.upstream) return;
    this.mrBusy = true;
    cx.spawn(async (cx) => {
      try {
        const sha = (await this.git(["rev-parse", "@{u}"])).stdout.trim();
        const key = `${this.root}|${h.branch}|${sha}`;
        if (!sha || (!force && key === this.mrKey && Date.now() - this.mrAt < 60000)) return;
        const ref = h.upstream.startsWith("origin/") ? `refs/heads/${h.upstream.slice(7)}` : null;
        const r = await this.git(["ls-remote", "origin", ...(ref ? [ref] : []), ...MR_REFS], 60000);
        if (r.code !== 0) return;
        const refs = r.stdout.split("\n").map(l => l.trim().split("\t")).filter(([s, n]) => s && n);
        const remote = (ref && refs.find(([, n]) => n === ref)?.[0]) || sha;
        const id = refs.find(([s, n]) => s === remote && /\/\d+\/head$/.test(n))?.[1].match(/\/(\d+)\/head$/)[1];
        this.mr = id ? { id, url: `${this.web}/${this.github ? "pull" : "-/merge_requests"}/${id}` } : null;
        this.stale = remote !== sha;
        this.mrKey = key; this.mrAt = Date.now();
      } catch { }
      finally { this.mrBusy = false; cx.notify(); }
    });
  }

  // What the single button does next: commit, then pull when behind, then push, then open the merge request (unless one is already open).
  step() {
    const h = this.head ?? {}, target = this.target.value().trim();
    if (this.staged.length) return "commit";
    if (h.upstream && this.rewritten && !this.stale) return "force";
    if (h.upstream && (h.behind > 0 || this.stale)) return "pull";
    if (h.branch && (!h.upstream || h.ahead > 0)) return "push";
    const known = this.mrKey?.startsWith(`${this.root}|${h.branch}|`);
    if (h.upstream && known && !this.mr && target && target !== h.branch) return "mr";
    return null;
  }

  submit(cx) {
    const step = this.step(), msg = this.message.value().trim();
    if (step === "commit" && msg) this.act("Commit", [["commit", "-m", msg]], cx, async (_out, cx) => {
      this.message.set_value(""); this.history = null;
      this.report("commit", "Commit", msg.split("\n")[0], null, cx);
    });
    if (step === "push") this.act("Push", [["push", ...(this.head.upstream ? [] : ["-u", "origin", "HEAD"])]], cx, async (out, cx) => {
      const url = out.match(URL_RE)?.[0];
      this.report("success", "Push", `Branche ${this.head.branch ?? ""} poussée${url && !/\/new/.test(url) ? ` : ${url}` : ""}`, null, cx);
      closeDiffs(this.root, this.on);
      this.mrKey = null;
      cx.timer.after(4000, (cx) => this.checkMr(cx, true));
    });
    if (step === "force") this.act("Push forcé", [["push", "--force-with-lease"]], cx, async (_out, cx) => {
      this.report("success", "Push forcé", `Branche ${this.head.branch ?? ""} remplacée sur ${this.head.upstream ?? "le dépôt distant"}`, null, cx);
      closeDiffs(this.root, this.on);
      this.mrKey = null;
      cx.timer.after(4000, (cx) => this.checkMr(cx, true));
    });
    if (step === "pull") this.pull(cx);
    if (step === "mr") this.act(this.github ? "PR" : "MR", [], cx, async (_out, cx) => this.createMr(cx));
  }

  async createMr(cx) {
    const target = this.target.value().trim(), branch = this.head.branch;
    const [cmd, args] = this.github
      ? ["gh", ["pr", "create", "--fill", "--base", target]]
      : ["glab", ["mr", "create", "--fill", "--yes", "--push=false", "--target-branch", target]];
    const r = await exec(cmd, args, { cwd: this.root, on: this.on, timeout: 120000 }).catch(e => ({ code: -1, stderr: String(e?.message ?? e) }));
    const text = `${r.stdout ?? ""}\n${r.stderr ?? ""}`, url = text.match(URL_RE)?.[0];
    if (r.code === 0 && url) {
      const id = url.match(/(\d+)$/)?.[1];
      this.mr = id ? { id, url } : this.mr;
      cx.open_url(url);
      this.report("success", this.github ? "Pull request créée" : "Merge request créée", url, null, cx);
      return;
    }
    // No CLI (or it failed): the prefilled creation form, in the browser.
    const q = (k, v) => `merge_request%5B${k}%5D=${encodeURIComponent(v)}`;
    cx.open_url(this.github ? `${this.web}/compare/${encodeURIComponent(target)}...${encodeURIComponent(branch)}?expand=1`
      : `${this.web}/-/merge_requests/new?${q("source_branch", branch)}&${q("target_branch", target)}`);
    this.report("warning", `${cmd} indisponible`, "formulaire ouvert dans le navigateur", text.trim(), cx);
  }

  // Your last commit messages in this repo, newest first, without duplicates.
  loadHistory(cx) {
    if (this.historyLoading || !this.root) return;
    this.historyLoading = true;
    cx.spawn(async (cx) => {
      const email = (await this.git(["config", "user.email"]).catch(() => null))?.stdout?.trim();
      const r = await this.git(["log", "-n", "40", "--no-merges", ...(email ? [`--author=${email}`] : []), "--format=%B%x1e"]).catch(() => null);
      const seen = new Set();
      this.history = (r?.stdout ?? "").split("\x1e").map(m => m.trim()).filter(m => m && !seen.has(m) && seen.add(m)).slice(0, 25);
      this.historyLoading = false;
      cx.notify();
    });
  }

  toggleHistory(cx) {
    this.showHistory = !this.showHistory;
    if (this.showHistory && !this.history) this.loadHistory(cx);
    cx.notify();
  }
  // ---- rendering ----

  statusBox(t) {
    const s = this.status, open = this.statusOpen && Boolean(s.details);
    // Commit in blue, push/pull/fetch in green, an error in red.
    const color = { error: t.ansi1 ?? t.blocked, warning: t.working, commit: t.ansi4 ?? t.accent }[s.level] ?? t.ansi2 ?? t.done;
    const btn = (id, label, tip, fn) => div().id(id).flex_none().px(6).h(20).flex().items_center().rounded(4).text_size(11).text_color(t.muted)
      .cursor_pointer().hover(st => st.bg(t.raised).text_color(t.foreground)).tooltip(tip)
      .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); cx.notify(); }).child(label);
    return v_flex().id("commit-status").rounded(5).border_1().border_color(color).bg(t.background).overflow_hidden()
      .child(h_flex().id("commit-status-head").min_h(26).px(8).gap(6).items_center()
        .when(Boolean(s.details), el => el.cursor_pointer().on_click((_e, cx) => { this.statusOpen = !this.statusOpen; cx.notify(); }))
        .when(Boolean(s.details), el => el.child(svg(chevron(open)).size(11).flex_none().text_color(t.dim)))
        .child(div().size(7).flex_none().rounded(4).bg(color))
        .child(div().flex_none().font_semibold().text_size(11.5).text_color(color).child(s.title))
        .child(div().id("commit-status-body").flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).tooltip(s.body ?? "").child(s.body ?? ""))
        .when(Boolean(s.details), el => el.child(btn("commit-status-copy", this.copied ? "Copié" : "Copier", "Copier la sortie complète",
          (cx) => { cx.write_to_clipboard(s.details); this.copied = true; })))
        .child(this.tool("commit-status-close", "close", "Fermer", (_e, cx) => { this.status = null; cx.notify(); }, t)))
      .when(open, el => el.child(v_flex().id("commit-status-details").max_h(220).overflow_y_scroll().px(8).py(6).border_t(1).border_color(t.raised)
        .font_family(settings().font_family).text_size(11).text_color(t.muted)
        .children(s.details.split("\n").map(l => div().child(l || " ")))));
  }

  tool(id, name, tip, onClick, t) {
    return div().id(id).size(22).flex_none().flex().items_center().justify_center().rounded(5).text_color(t.muted)
      .hover(s => s.bg(t.raised).text_color(t.foreground)).tooltip(tip)
      .on_click((e, cx) => { cx.stop_propagation(); onClick(e, cx); }).child(svg(icon(name)).size(13));
  }

  section(id, title, files, staged, t) {
    const open = this.open[id];
    const head = h_flex().id(`sec-${id}`).h(26).flex_none().pl(6).pr(4).gap(6).items_center().rounded(5).cursor_pointer().hover(s => s.bg(t.hover))
      .on_click((_e, cx) => { this.open[id] = !open; cx.notify(); })
      .child(svg(chevron(open)).size(11).flex_none().text_color(t.dim))
      .child(div().font_semibold().child(title))
      .child(div().text_size(11).text_color(t.dim).child(`${files.length} fichier${files.length > 1 ? "s" : ""}`))
      .child(div().flex_1())
      .when(files.length > 0, el => el.child(staged
        ? this.tool(`all-${id}`, "minus", "Retirer tous les fichiers du commit", (_e, cx) => this.unstage(files, cx), t)
        : this.tool(`all-${id}`, "plus", "Ajouter tous les fichiers au commit (git add)", (_e, cx) => this.stage(files, cx), t)));
    return [head, ...(open ? files.map(f => this.fileRow(f, staged, t)) : [])];
  }

  fileRow(f, staged, t) {
    const color = { M: t.ansi4, A: t.ansi2, D: t.dim, R: t.ansi6, C: t.ansi6, U: t.ansi1, "?": t.ansi1 }[f.status] ?? t.foreground;
    const slash = f.path.replace(/\/$/, "").lastIndexOf("/"), name = f.path.slice(slash + 1), dir = slash > 0 ? f.path.slice(0, slash) : "";
    return h_flex().id(`f-${staged ? "s" : "u"}-${f.path}`).h(24).flex_none().pl(23).pr(4).gap(6).items_center().rounded(5).cursor_pointer().hover(s => s.bg(t.hover))
      .tooltip(`${f.from ? `${f.from} → ` : ""}${f.path} · ${LABEL[f.status] ?? f.status} · double-clic : voir les changements`)
      .on_click((e, cx) => { if (e?.click_count >= 2) (f.status === "U" && !this.on ? openMerge : openDiff)({ root: this.root, on: this.on, path: f.path, from: f.from ?? null, status: f.status, staged }, cx); })
      .child(div().w(12).flex_none().text_size(11).font_semibold().text_color(color).child(f.status === "?" ? "U" : f.status))
      .child(div().flex_none().whitespace_nowrap().text_color(color).when(f.status === "D", el => el.line_through()).child(name))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(dir))
      .child(staged
        ? this.tool(`u-${f.path}`, "minus", "Retirer du commit (unstage)", (_e, cx) => this.unstage([f], cx), t)
        : this.tool(`s-${f.path}`, "plus", "Ajouter au commit (git add)", (_e, cx) => this.stage([f], cx), t));
  }

  historyList(t) {
    const list = this.history;
    return v_flex().id("commit-history").max_h(220).flex_none().overflow_y_scrollbar().p(3).rounded(5).border_1().border_color(t.input).bg(t.background)
      .child(div().px(6).py(3).text_size(11).text_color(t.dim).child(list ? (list.length ? "Messages récents" : "Aucun commit à votre nom") : "Chargement…"))
      .children((list ?? []).map((m, i) => h_flex().id(`hist-${i}`).h(24).flex_none().px(6).gap(6).items_center().rounded(4).cursor_pointer()
        .hover(s => s.bg(t.hover)).tooltip(m)
        .on_click((_e, cx) => { this.message.set_value(m); this.showHistory = false; cx.notify(); })
        .child(div().flex_1().min_w(0).truncate().child(m.split("\n")[0]))
        .when(m.includes("\n"), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child("…")))));
  }

  render() {
    if (this.diff) return renderDiff(this, theme());
    if (this.merge) return checking() ? div() : renderMerge(this, theme());
    const t = theme(), h = this.head ?? {}, step = this.step(), msg = this.message.value().trim();
    const enabled = !this.busy && Boolean(step) && (step !== "commit" || msg.length > 0);
    const n = h.ahead, what = this.github ? "PR" : "MR";
    const label = this.busy ? `${this.busy}…`
      : step === "pull" ? (h.behind ? `Pull ${h.behind} commit${h.behind > 1 ? "s" : ""}` : "Pull")
      : step === "force" ? "Push forcé (--force-with-lease)"
      : step === "push" ? (h.upstream ? `Push ${n} commit${n > 1 ? "s" : ""}` : "Publier la branche")
      : step === "mr" ? `Créer la ${what}` : "Commit";
    const why = this.busy ? ""
      : step === "commit" ? (msg ? "" : "Saisissez un message")
      : step === "force" ? "Historique réécrit : la branche distante sera remplacée (refusé si quelqu'un a poussé depuis)"
      : step === "pull" ? (h.ahead ? `${h.ahead} commit${h.ahead > 1 ? "s" : ""} local à pousser ensuite` : h.behind ? "" : "La branche distante a avancé")
      : step === "mr" || this.mr ? "" : this.unstaged.length ? "Ajoutez des fichiers au commit" : "Rien à commiter";
    const track = [h.ahead ? `↑${h.ahead}` : "", h.behind ? `↓${h.behind}` : ""].filter(Boolean).join(" ");
    return v_flex().id("commit").size_full().min_h(0).bg(t.chrome).text_color(t.foreground).text_size(12.5)
      .child(h_flex().h(36).flex_none().px(10).gap(6).items_center()
        .child(div().font_semibold().child("Commit"))
        .when(Boolean(h.branch), el => el.child(svg(icon("branch")).size(12).flex_none().text_color(t.dim)).child(div().min_w(0).truncate().text_size(11).text_color(t.muted).child(h.branch)))
        .when(Boolean(track), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(track)))
        .child(div().flex_1())
        .child(this.tool("commit-fetch", "fetch", "Fetch (git fetch --prune)", (_e, cx) => this.fetch(cx), t))
        .child(this.tool("commit-pull", "pull", h.upstream ? `Pull depuis ${h.upstream}` : "Pull (pas de branche distante suivie)", (_e, cx) => this.pull(cx), t))
        .child(this.tool("commit-refresh", "refresh", "Rafraîchir", (_e, cx) => this.refresh(cx), t)))
      .child(this.error
        ? div().flex_1().p(12).text_color(t.dim).child(this.error)
        : v_flex().id("commit-files").flex_1().min_h(0).overflow_y_scrollbar().p(4).border_t(1).border_color(t.raised)
          .children([...this.section("staged", "Changements à commiter", this.staged, true, t), ...this.section("unstaged", "Non stagés", this.unstaged, false, t)]))
      .when(!this.error, el => el.child(v_flex().flex_none().p(8).gap(8).border_t(1).border_color(t.raised)
        .when(Boolean(this.status), el => el.child(this.statusBox(t)))
        .when(Boolean(this.showHistory), el => el.child(this.historyList(t)))
        .child(div().relative().w_full()
          .child(Textarea.new(this.message).w_full().px(8).py(6).pr(30).rounded(5).border_1().border_color(t.input).bg(t.background).text_size(12.5))
          .child(div().absolute().top(4).right(4)
            .child(this.tool("commit-history-btn", "history", "Reprendre un message de commit récent", (_e, cx) => this.toggleHistory(cx), t))))
        .when(step === "mr", el => el.child(h_flex().gap(6).items_center()
          .child(div().flex_none().text_size(11.5).text_color(t.muted).child("Vers"))
          .child(Input.new(this.target).h(24).flex_1().px(8).rounded(5).border_1().border_color(t.input).bg(t.background).text_size(12))))
        .child(h_flex().gap(8).items_center()
          .child(div().id("commit-go").h(28).px(14).flex_none().flex().items_center().justify_center().rounded(5).font_semibold()
            .bg(enabled ? t.accent : t.raised).text_color(enabled ? t.accent_foreground : t.dim)
            .when(enabled, b => b.cursor_pointer().hover(s => s.opacity(0.9)).on_click((_e, cx) => this.submit(cx)))
            .child(label))
          .when(Boolean(this.mr), el => el.child(h_flex().id("commit-mr").flex_none().gap(4).items_center().px(6).h(22).rounded(4).cursor_pointer()
            .text_size(11.5).text_color(t.accent).hover(s => s.bg(t.hover)).tooltip(`Ouvrir ${this.mr.url}`)
            .on_click((_e, cx) => cx.open_url(this.mr.url))
            .child(`${what} ${this.github ? "#" : "!"}${this.mr?.id} ↗`)))
          .child(div().id("commit-why").flex_1().min_w(0).truncate().text_size(11).text_color((h.behind && step === "push") || step === "force" ? t.ansi3 : t.dim).when(Boolean(why), el => el.tooltip(why)).child(why)))));
  }}
