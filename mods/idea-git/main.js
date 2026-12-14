// Git tool window: branches, the log with its graph, and a commit's files and diffs.
// Questions (message, confirmation, interactive rebase) open as a dialog of this same mod.
// Right-click a commit or a branch for its actions: checkout, branch, tag, cherry-pick, revert, reset, reword,
// fixup/squash, drop, merge, rebase and interactive rebase (rebase.js). A banner drives an ongoing
// rebase/merge/cherry-pick/revert: continue, skip, abort and the conflicted files.
import { View, div, svg, PathBuilder } from "gpui-kit";
import { v_flex, h_flex, v_virtual_list, Scrollbar, Editor, EditorState, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { spaces, panes, focused, layout, exec, theme as herdrTheme, settings, window, openOverlay, closeOverlay, nextCommand, checking, props, shared, setShared, run } from "herdr";
import { ACTIONS, todo, sequenceEditor, invalid } from "./rebase.js";
// Herdr gives mods only the root's colors for now: the layout block can override some in props.colors.
const theme = () => { const p = props(); return { ...herdrTheme(), ...(p?.tint && { background: p.tint, chrome: p.tint }), ...p?.colors }; };

const GIT = ["-c", "core.quotepath=false", "-c", "i18n.logOutputEncoding=UTF-8", "--no-optional-locks"];
const LIMIT = 400;
const LANE = 14, ROW = 24, MAX_LANES = 14;
const icon = (name) => `mods/idea-stripe/icons/${name}.svg`;
const gitIcon = (name) => `mods/idea-git/icons/${name}.svg`;
const chevron = (open) => `mods/files/chevron-${open ? "down" : "right"}.svg`;
const STATUS = { A: "ajouté", M: "modifié", D: "supprimé", R: "renommé", C: "copié", T: "type" };
// The operation in progress and its conflicted files, in one call (git aliases starting with ! run in sh).
const STATE = `!g=$(git rev-parse --git-dir); for f in rebase-merge rebase-apply MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD; do [ -e "$g/$f" ] && echo "@op $f $(cat "$g/rebase-merge/msgnum" 2>/dev/null)/$(cat "$g/rebase-merge/end" 2>/dev/null)"; done; git -c core.quotepath=false diff --name-only --diff-filter=U; true`;
const OPS = { "rebase-merge": "rebase", "rebase-apply": "rebase", MERGE_HEAD: "merge", CHERRY_PICK_HEAD: "cherry-pick", REVERT_HEAD: "revert" };
const OP_LABEL = { rebase: "Rebase", merge: "Merge", "cherry-pick": "Cherry-pick", revert: "Revert" };
const ACTION_TIP = { pick: "garder", reword: "modifier le message", edit: "s'arrêter pour modifier", squash: "fusionner avec le précédent (messages concaténés)", fixup: "fusionner avec le précédent (garder son message)", drop: "supprimer" };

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

// "origin/feat/x" -> ["origin", "feat/x"].
const splitRemote = (name) => { const i = name.indexOf("/"); return [name.slice(0, i), name.slice(i + 1)]; };
const FAVORITES = ["main", "master", "develop"];
const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

// Lanes of the commit graph, row by row: each lane carries the hash it waits for and a color.
// A commit takes the lane waiting for it (lanes also waiting for it join its dot), its first
// parent continues that lane, other parents open lanes to its right; empty lanes close up.
function layoutGraph(log) {
  let lanes = [], next = 0;
  for (const e of log) {
    const before = lanes, work = before.slice();
    let col = work.findIndex(l => l.hash === e.hash);
    const color = col >= 0 ? work[col].color : next++;
    if (col < 0) col = work.push({ hash: e.hash, color }) - 1;
    for (let j = 0; j < work.length; j++) if (work[j]?.hash === e.hash) work[j] = null;
    const [first, ...rest] = e.parents;
    if (first && !work.some(l => l?.hash === first)) work[col] = { hash: first, color };
    let at = col + 1;
    for (const parent of rest) if (!work.some(l => l?.hash === parent)) work.splice(at++, 0, { hash: parent, color: next++ });
    lanes = work.filter(Boolean);
    e.lane = { col, color, before, after: lanes, width: Math.min(Math.max(before.length, lanes.length, col + 1), MAX_LANES) };
  }
}

export default class Git extends View {
  init(_props, cx) {
    this.filter = InputState.new({ placeholder: "Filtrer (message, auteur, hash)" });
    this.filter.on("change", (_e, cx) => cx.notify());
    this.brFilter = InputState.new({ placeholder: "Branche" });
    this.brFilter.on("change", (_e, cx) => cx.notify());
    this.branches = []; this.log = []; this.open = {}; this.favs = null;
    this.ref = null; this.selected = null; this.picked = []; this.anchor = null; this.detail = null; this.diff = null;
    this.menu = null; this.modal = null; this.op = null; this.status = null;
    this.origin = { x: 0, y: 0 }; this.size = { width: 900, height: 300 };
    this.handle = cx.focus_handle();
    if (props()?.view === "modal") return this.initModal(props().spec, cx);
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "checkout" && this.pendingCheckout) await this.checkout(this.pendingCheckout, cx);
        cx.notify();
      }
    });
    cx.timer.every(4000, (cx) => this.poll(cx));
    cx.timer.every(200, (cx) => this.takeAnswer(cx));
  }

  shown() {
    const root = layout();
    return !find(root, "idea-bottom")?.hidden && find(root, "idea-bottom-body")?.active === "git" && window()?.active !== false;
  }

  git(args, timeout = 20000) {
    return exec("git", [...GIT, ...args], { cwd: this.root, on: this.on, timeout });
  }

  current() { return this.branches.find(b => b.current) ?? null; }

  // Reloads when the shown folder changes; otherwise only when refs, HEAD or the ongoing operation moved.
  async poll(cx) {
    if (!this.shown() || this.loading || this.busy) return;
    const loc = location();
    if (loc.cwd !== this.cwd || loc.on !== this.on) return this.reload(cx);
    if (!this.root) return;
    const r = await this.git(["for-each-ref", "--format=%(objectname)", "refs/heads", "refs/remotes", "refs/tags"]).catch(() => null);
    const head = await this.git(["rev-parse", "HEAD"]).catch(() => null);
    await this.loadOp();
    const sig = `${r?.stdout}|${head?.stdout}|${JSON.stringify(this.op)}`;
    if (sig !== this.sig) { this.sig = sig; this.reload(cx, true); }
  }

  reload(cx, keep = false) {
    const { cwd, on } = location();
    if (!keep) { this.selected = null; this.picked = []; this.detail = null; this.closeDiff(); }
    this.cwd = cwd; this.on = on; this.loading = true; this.error = null;
    cx.spawn(async (cx) => {
      try {
        if (!cwd) { this.root = null; this.error = "Aucun dossier"; return; }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (top?.code !== 0) { this.root = null; this.error = "Pas un dépôt Git"; this.branches = []; this.log = []; this.op = null; return; }
        this.root = top.stdout.trim();
        try { this.favs = JSON.parse(localStorage.getItem(`favs:${this.root}`)); } catch { this.favs = null; }
        await Promise.all([this.loadBranches(), this.loadLog(), this.loadOp()]);
        this.picked = this.picked.filter(h => this.log.some(e => e.hash === h));
        if (this.selected && !this.log.some(e => e.hash === this.selected)) { this.selected = null; this.detail = null; this.closeDiff(); }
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
    const r = await this.git(["log", "--date-order", `-n${LIMIT}`, "--date=format:%d/%m/%Y %H:%M",
      "--format=%h%x1f%H%x1f%P%x1f%d%x1f%s%x1f%an%x1f%ad", ...target, "--"]);
    if (r.code !== 0) throw new Error(r.stderr.trim());
    this.log = r.stdout.split("\n").filter(Boolean).map(line => {
      const [short, hash, parents, refs, subject, author, date] = line.split("\x1f");
      const decorations = refs.trim().replace(/^\(|\)$/g, "").split(", ").filter(Boolean);
      return { short, hash, parents: parents.split(" ").filter(Boolean), decorations, subject, author, date };
    });
    layoutGraph(this.log);
  }

  async loadOp() {
    const r = await this.git(["-c", `alias.idea-state=${STATE}`, "idea-state"]).catch(() => null);
    const lines = (r?.stdout ?? "").split("\n").map(l => l.trim()).filter(Boolean);
    const op = lines.find(l => l.startsWith("@op "));
    if (!op) { this.op = null; return; }
    const [, file, step] = op.split(" ");
    this.op = { kind: OPS[file], step: /^\d+\/\d+$/.test(step ?? "") ? step : null, conflicts: lines.filter(l => !l.startsWith("@op ")) };
  }

  // Plain click: one commit. Ctrl+click toggles, Shift+click extends from the last clicked row.
  clickRow(entry, rows, ev, cx) {
    const mods = ev?.modifiers ?? {};
    const list = rows.filter(r => r.hash);
    if (mods.shift && this.anchor) {
      const a = list.findIndex(r => r.hash === this.anchor), b = list.findIndex(r => r.hash === entry.hash);
      if (a >= 0 && b >= 0) { this.picked = list.slice(Math.min(a, b), Math.max(a, b) + 1).map(r => r.hash); return this.select(entry, cx); }
    }
    if (mods.control || mods.platform) {
      if (!this.picked.length && this.selected) this.picked = [this.selected];
      this.anchor = entry.hash;
      if (!this.picked.includes(entry.hash)) { this.picked = [...this.picked, entry.hash]; return this.select(entry, cx); }
      this.picked = this.picked.filter(h => h !== entry.hash);
      const last = list.find(r => r.hash === this.picked.at(-1));
      if (last) return this.select(last, cx);
      this.selected = null; this.detail = null; this.closeDiff(); cx.notify();
      return;
    }
    this.picked = [entry.hash]; this.anchor = entry.hash;
    this.select(entry, cx);
  }

  // The picked commits, oldest first (the log is newest first).
  pickedEntries() { return this.log.filter(e => e.hash && this.picked.includes(e.hash)).reverse(); }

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

  // Double click on a file: its change in a centre diff tab (idea-commit, props.commit), reusing the one already open.
  openFileDiff(f, cx) {
    const commit = this.detail?.hash;
    if (!commit) return;
    const TABS = "idea.commit.diffs", key = `c${commit}|${this.on ?? ""}|${this.root}|${f.path}`;
    const tabs = shared(TABS) ?? {}, open = Object.keys(tabs).find(id => tabs[id] === key && panes().some(x => x.tab === id && x.mod === "idea-commit"));
    if (open) return run("tab.select", { id: open });
    const before = focused()?.tab;
    run("tab.new", { name: `${f.path.split("/").pop()} (diff)`, mod: "idea-commit", props: { view: "diff", root: this.root, on: this.on, path: f.path, from: f.from, status: f.status, commit } });
    cx.spawn(async (cx) => {
      for (let i = 0; i < 40; i++) {
        const cur = focused();
        if (cur?.tab && cur.tab !== before && panes().some(x => x.pane === cur.pane && x.mod === "idea-commit")) return setShared(TABS, { ...(shared(TABS) ?? {}), [cur.tab]: key });
        await cx.sleep(50);
      }
    });
  }

  // A conflicted file in the three-way merge tab (idea-commit, props.view "merge"), reusing the one already open.
  openMerge(path, cx) {
    const TABS = "idea.commit.diffs", key = `m|${this.on ?? ""}|${this.root}|${path}`;
    const tabs = shared(TABS) ?? {}, open = Object.keys(tabs).find(id => tabs[id] === key && panes().some(x => x.tab === id && x.mod === "idea-commit"));
    if (open) return run("tab.select", { id: open });
    const before = focused()?.tab;
    run("tab.new", { name: `${path.split("/").pop()} (fusion)`, mod: "idea-commit", props: { view: "merge", root: this.root, on: this.on, path } });
    cx.spawn(async (cx) => {
      for (let i = 0; i < 40; i++) {
        const cur = focused();
        if (cur?.tab && cur.tab !== before && panes().some(x => x.pane === cur.pane && x.mod === "idea-commit")) return setShared(TABS, { ...(shared(TABS) ?? {}), [cur.tab]: key });
        await cx.sleep(50);
      }
    });
  }

  closeDiff() { this.fileSel = null; }

  askCheckout(branch) {
    if (branch.current) return;
    const local = branch.remote ? branch.name.replace(/^[^/]+\//, "") : branch.name;
    this.pendingCheckout = branch;
    openOverlay({ mod: "confirm", kind: "dialog", width: 420, height: 180,
      props: { title: `Checkout ${local} ?`, detail: branch.remote ? `Crée la branche locale ${local} qui suit ${branch.name}.` : `Bascule le dépôt sur ${local}. Les modifications non commitées sont conservées si possible.`, command: { name: "idea-git.checkout" } } });
  }

  async checkout(branch, cx) {
    this.pendingCheckout = null;
    this.act(`Checkout ${branch.name}`, [branch.remote ? ["switch", "--track", branch.name] : ["switch", branch.name]], cx);
  }

  setRef(ref, cx) {
    this.ref = this.ref === ref ? null : ref;
    this.selected = null; this.picked = []; this.detail = null; this.closeDiff();
    this.loading = true;
    cx.spawn(async (cx) => {
      try { await this.loadLog(); } catch (e) { this.error = String(e?.message ?? e); }
      finally { this.loading = false; cx.notify(); }
    });
  }

  // ---- actions ----

  // Runs git steps one after the other; stops and reports at the first failure (a conflict leaves the banner).
  act(title, steps, cx, done) {
    if (this.busy) return;
    this.busy = title; this.menu = null;
    cx.notify();
    cx.spawn(async (cx) => {
      let out = "";
      try {
        for (const args of steps) {
          const r = await this.git(args, 300000).catch(e => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
          out += `${r.stdout}\n${r.stderr}\n`;
          if (r.code !== 0) {
            const lines = out.split("\n").map(l => l.trim()).filter(Boolean);
            throw new Error(lines.find(l => /^(error|fatal|CONFLICT)\b|could not apply|\[rejected\]/i.test(l)) ?? lines.at(-1) ?? `git ${args[0]} a échoué`);
          }
        }
        const lines = out.split("\n").map(l => l.trim()).filter(Boolean);
        this.report("success", title, done ?? lines.at(-1) ?? "Terminé", out.trim(), cx);
      } catch (e) { this.report("error", `${title} en échec`, String(e?.message ?? e), out.trim(), cx); }
      finally { this.busy = null; this.sig = null; this.reload(cx, true); }
    });
  }

  // Shown above the log; errors stay until closed, with the full git output on demand.
  report(level, title, body, details, cx) {
    const s = { level, title, body, details: details || null };
    this.status = s; this.statusOpen = false; this.copied = false;
    if (level !== "error") cx.timer.after(6000, (cx) => { if (this.status === s) { this.status = null; cx.notify(); } });
    cx.notify();
  }

  // Questions open in a dialog: this same mod as an overlay (props.view "modal") that sends its answer back
  // through shared "idea.git.modal", which the panel watches; the panel keeps what to do with it.
  dialog(spec, done) {
    const id = `${Date.now()}-${Math.random()}`, lines = `${spec.detail ?? ""}`.split("\n").length;
    const [width, height] = spec.kind === "plan" ? [0.7, 0.8] : spec.kind === "ask" ? (spec.multi ? [720, 460] : [560, 210]) : [600, Math.min(560, 150 + lines * 19)];
    this.pending = { id, done };
    openOverlay({ mod: "idea-git", kind: "dialog", modal: true, width, height, props: { view: "modal", id, spec, colors: props()?.colors } });
  }

  takeAnswer(cx) {
    const answer = this.pending ? shared("idea.git.modal") : null;
    if (answer?.id !== this.pending?.id) return;
    const { done } = this.pending;
    this.pending = null;
    done(answer.result, cx);
    cx.notify();
  }

  // In the overlay: the modal state from the spec, then the answer.
  initModal(spec, cx) {
    const m = { ...spec, error: null };
    if (m.kind === "ask") {
      m.state = m.multi ? TextareaState.new({ rows: 14 }) : InputState.new({});
      m.state.set_value(m.value ?? "");
      if (!m.multi) m.state.on("submit", (_e, cx) => this.submitAsk(cx));
    }
    if (m.kind === "plan") { m.rows = m.rows.map(r => ({ ...r, action: "pick" })); m.sel = m.sel ?? []; m.anchor = null; }
    this.modal = m;
    if (!checking()) cx.timer.after(60, () => (m.state ?? this.handle).focus());
  }

  answer(result) {
    setShared("idea.git.modal", { id: props().id, result });
    this.closeModal();
  }

  ask(title, detail, value, ok, fn, multi = false) {
    this.dialog({ kind: "ask", title, detail, value: value ?? "", ok, multi }, (r, cx) => fn(r.value, cx));
  }

  submitAsk(cx) {
    const value = this.modal?.state.value().trim();
    if (value) this.answer({ value });
  }

  choose(title, detail, choices) {
    this.dialog({ kind: "choose", title, detail, choices: choices.map(c => ({ label: c.label, danger: Boolean(c.danger) })) }, (r, cx) => choices[r.index]?.fn(cx));
  }

  confirm(title, detail, label, fn, danger = false) { this.choose(title, detail, [{ label, fn, danger }]); }

  closeModal() {
    const m = this.modal;
    m?.state?.release?.();
    for (const r of m?.rows ?? []) r.state?.release?.();
    this.modal = null;
    if (props()?.overlay) closeOverlay(props().overlay);
  }

  // The commits after base (null: from the root), oldest first.
  async since(base) {
    const range = base ? `${base}..HEAD` : "HEAD";
    const merges = await this.git(["rev-list", "--merges", "--count", range]);
    if (+merges.stdout.trim() > 0) throw new Error("La plage contient des commits de merge : réécriture non prise en charge");
    const r = await this.git(["log", "--reverse", "--format=%H%x1f%h%x1f%s%x1f%B%x1e", range]);
    if (r.code !== 0) throw new Error(r.stderr.trim());
    return r.stdout.split("\x1e").map(s => s.replace(/^\s+/, "")).filter(Boolean).map(s => {
      const [hash, short, subject, body] = s.split("\x1f");
      return { hash, short, subject, body: (body ?? "").trim(), action: "pick" };
    });
  }

  rebaseArgs(base, plan) {
    return ["-c", "core.editor=true", "-c", `sequence.editor=${sequenceEditor(todo(plan))}`, "rebase", "-i", "--autostash", ...(base ? [base] : ["--root"])];
  }

  // Replays the commits after base with one of them changed by edit (reword, fixup, squash, drop).
  rewrite(title, base, hash, change, cx) {
    if (this.busy) return;
    cx.spawn(async (cx) => {
      try {
        const plan = (await this.since(base)).map(r => r.hash === hash ? { ...r, ...change } : r);
        const why = invalid(plan, base);
        if (why) throw new Error(why);
        this.act(title, [this.rebaseArgs(base, plan)], cx);
      } catch (e) { this.report("error", `${title} impossible`, String(e?.message ?? e), null, cx); }
    });
  }

  async message(hash) { return (await this.git(["log", "-n1", "--format=%B", hash])).stdout.trim(); }
  async parentOf(hash) {
    const r = await this.git(["rev-parse", "-q", "--verify", `${hash}^`]).catch(() => null);
    return r?.code === 0 ? r.stdout.trim() : null;
  }

  openPlanner(base, label, cx, picked = []) {
    if (this.busy) return;
    cx.spawn(async (cx) => {
      try {
        const rows = await this.since(base);
        if (!rows.length) throw new Error("Aucun commit à réécrire");
        const order = rows.map(r => r.hash).join();
        this.dialog({ kind: "plan", label, base, rows: rows.map(({ hash, short, subject, body }) => ({ hash, short, subject, body })), sel: rows.filter(r => picked.includes(r.hash)).map(r => r.hash) }, (r, cx) => {
          if (r.plan.every(s => s.action === "pick") && r.plan.map(s => s.hash).join() === order) return this.report("success", "Rebase interactif", "Rien à changer", null, cx);
          this.act("Rebase interactif", [this.rebaseArgs(base, r.plan)], cx);
        });
      } catch (e) { this.report("error", "Rebase interactif impossible", String(e?.message ?? e), null, cx); }
      cx.notify();
    });
  }

  setAction(row, action) {
    row.action = action;
    if (action === "reword" && !row.state) { row.state = TextareaState.new({ rows: 3 }); row.state.set_value(row.body); }
  }

  startPlan(cx) {
    const m = this.modal;
    const plan = m.rows.map(r => {
      const message = r.action === "reword" ? r.state.value().trim() : undefined;
      return { hash: r.hash, action: r.action === "reword" && message === r.body ? "pick" : r.action, message };
    });
    m.error = invalid(plan, m.base);
    if (m.error) return cx.notify();
    this.answer({ plan });
  }

  opAction(what, cx) {
    const kind = this.op?.kind;
    if (!kind) return;
    const editor = ["-c", "core.editor=true"];
    const args = kind === "merge" ? (what === "continue" ? [...editor, "commit", "--no-edit"] : ["merge", "--abort"]) : [...editor, kind, `--${what}`];
    this.act(`${OP_LABEL[kind]} : ${{ continue: "continuer", skip: "passer", abort: "annuler" }[what]}`, [args], cx);
  }

  resolve(file, side, cx) {
    this.act(`Conflit ${file}`, [...(side ? [["checkout", `--${side}`, "--", file]] : []), ["add", "--", file]], cx, "Marqué comme résolu");
  }

  commitMenu(m) {
    const e = m.item, cur = this.current(), branch = cur?.name ?? "HEAD", busy = Boolean(this.op);
    const single = m.parents.length <= 1, parent = m.parents[0] ?? null;
    const rewrite = m.inHead && single && !busy;
    const warn = m.pushed ? " Ce commit est déjà poussé : il faudra un push forcé." : "";
    const merge = m.parents.length > 1 ? ["-m", "1"] : [];
    return [
      { icon: "copy", label: "Copier le hash", fn: (cx) => { cx.write_to_clipboard(e.hash); this.report("success", "Hash copié", e.hash, null, cx); } },
      { icon: "checkout", label: "Checkout de cette révision", fn: () => this.confirm(`Checkout ${e.short} ?`, "HEAD sera détachée sur ce commit.", "Checkout",
        (cx) => this.act(`Checkout ${e.short}`, [["switch", "--detach", e.hash]], cx)) },
      { icon: "branch-new", label: "Nouvelle branche ici…", fn: () => this.ask("Nouvelle branche", `Depuis ${e.short} · ${e.subject}`, "", "Créer et checkout",
        (name, cx) => this.act(`Branche ${name}`, [["switch", "-c", name, e.hash]], cx)) },
      { icon: "tag", label: "Nouveau tag ici…", fn: () => this.ask("Nouveau tag", `Sur ${e.short} · ${e.subject}`, "", "Créer",
        (name, cx) => this.act(`Tag ${name}`, [["tag", name, e.hash]], cx)) },
      { sep: true },
      m.inHead
        ? { icon: "revert", label: "Revert du commit", disabled: busy, fn: (cx) => this.act(`Revert ${e.short}`, [["revert", "--no-edit", ...merge, e.hash]], cx) }
        : { icon: "cherry", label: `Cherry-pick dans ${branch}`, disabled: busy, fn: (cx) => this.act(`Cherry-pick ${e.short}`, [["cherry-pick", ...merge, e.hash]], cx) },
      { icon: "reset", label: `Reset de ${branch} ici…`, disabled: busy, fn: () => this.choose(`Reset de ${branch} sur ${e.short}`,
        "Soft : les changements restent stagés. Mixed : ils restent dans les fichiers, non stagés. Hard : tout est perdu (fichiers suivis).", [
          { label: "Soft", fn: (cx) => this.act("Reset soft", [["reset", "--soft", e.hash]], cx) },
          { label: "Mixed", fn: (cx) => this.act("Reset mixed", [["reset", "--mixed", e.hash]], cx) },
          { label: "Hard", danger: true, fn: (cx) => this.act("Reset hard", [["reset", "--hard", e.hash]], cx) },
        ]) },
      { sep: true },
      { icon: "edit", label: "Modifier le message…", disabled: !rewrite, fn: (cx) => cx.spawn(async (cx) => {
        const msg = await this.message(e.hash);
        this.ask(`Modifier le message de ${e.short}`, `Réécrit les commits suivants.${warn}`, msg, "Modifier",
          (message, cx) => this.rewrite(`Reword ${e.short}`, parent, e.hash, { action: "reword", message }, cx), true);
        cx.notify();
      }) },
      { icon: "fixup", label: "Fixup dans le commit précédent", disabled: !rewrite || !parent, fn: (cx) => cx.spawn(async (cx) => {
        const base = await this.parentOf(parent);
        this.confirm(`Fixup de ${e.short} ?`, `Ses changements rejoignent le commit précédent, qui garde son message.${warn}`, "Fixup",
          (cx) => this.rewrite(`Fixup ${e.short}`, base, e.hash, { action: "fixup" }, cx));
        cx.notify();
      }) },
      { icon: "squash", label: "Squash avec le commit précédent…", disabled: !rewrite || !parent, fn: (cx) => cx.spawn(async (cx) => {
        const [base, a, b] = await Promise.all([this.parentOf(parent), this.message(parent), this.message(e.hash)]);
        this.ask(`Squash de ${e.short} avec le commit précédent`, `Message du commit fusionné.${warn}`, `${a}\n\n${b}`, "Squash",
          (message, cx) => this.rewrite(`Squash ${e.short}`, base, e.hash, { action: "squash", message }, cx), true);
        cx.notify();
      }) },
      { icon: "trash", label: "Supprimer le commit (drop)…", danger: true, disabled: !rewrite, fn: () => this.confirm(`Supprimer ${e.short} ?`,
        `${e.subject}\n\nSes changements disparaissent de l'historique.${warn}`, "Supprimer",
        (cx) => this.rewrite(`Drop ${e.short}`, parent, e.hash, { action: "drop" }, cx), true) },
      { icon: "rebase", label: "Rebase interactif depuis ici…", disabled: !rewrite, fn: (cx) => this.openPlanner(parent, `depuis ${e.short}`, cx) },
    ];
  }

  // Several commits at once; squash and fixup gather them right after the oldest one.
  commitsMenu(m) {
    const list = m.items, n = list.length, oldest = list[0], hashes = list.map(c => c.hash);
    const branch = this.current()?.name ?? "HEAD", busy = Boolean(this.op);
    const rewrite = m.allInHead && m.single && !busy;
    const warn = m.pushed ? " Des commits sont déjà poussés : il faudra un push forcé." : "";
    const moved = " Les commits intercalés sont conservés après le résultat.";
    return [
      { icon: "copy", label: `Copier les ${n} hashs`, fn: (cx) => { cx.write_to_clipboard(hashes.join("\n")); this.report("success", `${n} hashs copiés`, hashes.map(h => h.slice(0, 8)).join(" "), null, cx); } },
      { sep: true },
      m.allInHead
        ? { icon: "revert", label: `Revert des ${n} commits`, disabled: busy || !m.single, fn: (cx) => this.act(`Revert de ${n} commits`, [["revert", "--no-edit", ...[...hashes].reverse()]], cx) }
        : m.noneInHead ? { icon: "cherry", label: `Cherry-pick des ${n} commits dans ${branch}`, disabled: busy || !m.single, fn: (cx) => this.act(`Cherry-pick de ${n} commits`, [["cherry-pick", ...hashes]], cx) } : null,
      { sep: true },
      { icon: "squash", label: `Squash des ${n} commits…`, disabled: !rewrite, fn: (cx) => cx.spawn(async (cx) => {
        const messages = await Promise.all(hashes.map(h => this.message(h)));
        this.ask(`Squash de ${n} commits`, `Un seul commit à la place de ${oldest.short}.${moved}${warn}`, messages.join("\n\n"), "Squash",
          (message, cx) => this.rewriteMany(`Squash de ${n} commits`, m.base, hashes, "squash", message, cx), true);
        cx.notify();
      }) },
      { icon: "fixup", label: `Fixup dans ${oldest.short} (le plus ancien)`, disabled: !rewrite, fn: () => this.confirm(`Fixup de ${n - 1} commits dans ${oldest.short} ?`,
        `${oldest.subject}\n\nLeurs changements rejoignent ce commit, qui garde son message.${moved}${warn}`, "Fixup",
        (cx) => this.rewriteMany(`Fixup dans ${oldest.short}`, m.base, hashes, "fixup", null, cx)) },
      { icon: "trash", label: `Supprimer les ${n} commits (drop)…`, danger: true, disabled: !rewrite, fn: () => this.confirm(`Supprimer ${n} commits ?`,
        `${list.map(c => `${c.short} ${c.subject}`).join("\n")}\n\nLeurs changements disparaissent de l'historique.${warn}`, "Supprimer",
        (cx) => this.rewriteMany(`Drop de ${n} commits`, m.base, hashes, "drop", null, cx), true) },
      { icon: "rebase", label: `Rebase interactif depuis ${oldest.short}…`, disabled: !rewrite, fn: (cx) => this.openPlanner(m.base, `depuis ${oldest.short}`, cx, hashes) },
    ];
  }

  rewriteMany(title, base, hashes, mode, message, cx) {
    if (this.busy) return;
    cx.spawn(async (cx) => {
      try {
        const rows = await this.since(base);
        if (!hashes.every(h => rows.some(r => r.hash === h))) throw new Error("Commits introuvables dans la branche courante");
        let plan;
        if (mode === "drop") plan = rows.map(r => hashes.includes(r.hash) ? { ...r, action: "drop" } : r);
        else {
          const rest = rows.filter(r => !hashes.slice(1).includes(r.hash));
          const joined = rows.filter(r => hashes.slice(1).includes(r.hash)).map((r, i, a) =>
            mode === "squash" && i === a.length - 1 ? { ...r, action: "squash", message } : { ...r, action: "fixup" });
          const at = rest.findIndex(r => r.hash === hashes[0]) + 1;
          plan = [...rest.slice(0, at), ...joined, ...rest.slice(at)];
        }
        const why = invalid(plan, base);
        if (why) throw new Error(why);
        this.picked = [];
        this.act(title, [this.rebaseArgs(base, plan)], cx);
      } catch (e) { this.report("error", `${title} impossible`, String(e?.message ?? e), null, cx); }
    });
  }

  branchMenu(m) {
    const b = m.item, cur = this.current(), curName = cur?.name ?? "HEAD", busy = Boolean(this.op);
    const [remote, short] = b.remote ? splitRemote(b.name) : b.upstream ? splitRemote(b.upstream) : ["origin", b.name];
    const items = [];
    if (!b.current) items.push({ icon: "checkout", label: "Checkout", fn: () => this.askCheckout(b) });
    items.push({ icon: "star", label: this.isFav(b) ? "Retirer des favoris" : "Ajouter aux favoris", fn: () => this.toggleFav(b) });
    items.push({ icon: "branch-new", label: "Nouvelle branche depuis…", fn: () => this.ask("Nouvelle branche", `Depuis ${b.name}`, b.remote ? short : "", "Créer et checkout",
      (name, cx) => this.act(`Branche ${name}`, [["switch", "-c", name, b.name]], cx)) });
    if (!b.remote) items.push({ icon: "rename", label: "Renommer…", fn: () => this.ask("Renommer la branche", b.name, b.name, "Renommer",
      (name, cx) => this.act(`Renommage en ${name}`, [["branch", "-m", b.name, name]], cx)) });
    if (!b.current) items.push({ sep: true },
      { icon: "merge", label: `Merge dans ${curName}`, disabled: busy || !cur, fn: (cx) => this.act(`Merge de ${b.name}`, [["merge", "--no-edit", b.name]], cx) },
      { icon: "rebase", label: `Rebase de ${curName} sur ${b.name}`, disabled: busy || !cur, fn: (cx) => this.act(`Rebase sur ${b.name}`, [["rebase", "--autostash", b.name]], cx) },
      { icon: "rebase", label: `Rebase interactif de ${curName} sur ${b.name}…`, disabled: busy || !cur, fn: (cx) => this.openPlanner(b.name, `sur ${b.name}`, cx) });
    if (!b.remote) items.push({ sep: true },
      { icon: "push", label: "Push", fn: (cx) => this.act(`Push ${b.name}`, [["push", ...(b.upstream ? [] : ["-u"]), remote, `${b.name}:${short}`]], cx) },
      { icon: "force-push", label: "Push forcé (--force-with-lease)…", danger: true, fn: () => this.confirm(`Push forcé de ${b.name} ?`,
        `Remplace ${remote}/${short} par la branche locale, sauf si quelqu'un d'autre l'a modifiée depuis le dernier fetch.`, "Push forcé",
        (cx) => this.act(`Push forcé ${b.name}`, [["push", "--force-with-lease", ...(b.upstream ? [] : ["-u"]), remote, `${b.name}:${short}`]], cx), true) });
    items.push({ sep: true }, { icon: "copy", label: "Copier le nom", fn: (cx) => { cx.write_to_clipboard(b.name); this.report("success", "Nom copié", b.name, null, cx); } });
    if (b.remote) items.push({ icon: "trash", label: "Supprimer la branche distante…", danger: true, fn: () => this.confirm(`Supprimer ${b.name} ?`,
      `Supprime la branche ${short} sur ${remote}.`, "Supprimer", (cx) => this.act(`Suppression de ${b.name}`, [["push", remote, "--delete", short]], cx), true) });
    else if (!b.current) items.push({ icon: "trash", label: "Supprimer…", danger: true, fn: () => this.confirm(`Supprimer ${b.name} ?`,
      "Supprime la branche locale. Si elle n'est pas mergée, vous pourrez forcer.", "Supprimer", (cx) => this.deleteBranch(b, cx), true) });
    return items;
  }

  deleteBranch(b, cx) {
    cx.spawn(async (cx) => {
      const r = await this.git(["branch", "-d", b.name]).catch(e => ({ code: 1, stderr: String(e) }));
      if (r.code === 0) { this.report("success", `Branche ${b.name} supprimée`, r.stdout.trim(), null, cx); this.sig = null; this.reload(cx, true); return; }
      if (/not fully merged/i.test(r.stderr)) this.confirm(`${b.name} n'est pas mergée`, "Ses commits seront perdus s'ils ne sont sur aucune autre branche.",
        "Forcer la suppression", (cx) => this.act(`Suppression de ${b.name}`, [["branch", "-D", b.name]], cx), true);
      else this.report("error", "Suppression impossible", r.stderr.trim(), r.stderr, cx);
      cx.notify();
    });
  }

  openMenu(kind, item, e, cx) {
    cx.stop_propagation();
    if (this.busy) return;
    const at = { x: e.position.x - this.origin.x, y: e.position.y - this.origin.y };
    const id = this.menuId = (this.menuId ?? 0) + 1;
    if (kind === "branch") { this.menu = { kind, item, ...at }; cx.notify(); return; }
    const ok = (args) => this.git(args).then(r => r.code === 0, () => false);
    const parentsOf = (hash) => this.git(["rev-list", "--parents", "-n1", hash]).then(r => r.stdout.trim().split(" ").slice(1), () => []);
    if (this.picked.length > 1 && this.picked.includes(item.hash)) {
      const items = this.pickedEntries();
      cx.spawn(async (cx) => {
        const [inHead, parents, pushed] = await Promise.all([
          Promise.all(items.map(c => ok(["merge-base", "--is-ancestor", c.hash, "HEAD"]))),
          Promise.all(items.map(c => parentsOf(c.hash))),
          ok(["merge-base", "--is-ancestor", items[0].hash, "@{u}"]),
        ]);
        if (this.menuId !== id) return;
        this.menu = { kind: "commits", items, ...at, pushed, base: parents[0][0] ?? null,
          allInHead: inHead.every(Boolean), noneInHead: !inHead.some(Boolean), single: parents.every(p => p.length <= 1) };
        cx.notify();
      });
      return;
    }
    this.picked = [item.hash]; this.anchor = item.hash;
    if (this.selected !== item.hash) this.select(item, cx);
    cx.spawn(async (cx) => {
      const [inHead, pushed, parents] = await Promise.all([
        ok(["merge-base", "--is-ancestor", item.hash, "HEAD"]),
        ok(["merge-base", "--is-ancestor", item.hash, "@{u}"]),
        parentsOf(item.hash),
      ]);
      if (this.menuId !== id) return;
      this.menu = { kind, item, ...at, inHead, pushed, parents };
      cx.notify();
    });
  }

  // ---- rendering ----

  toolButton(id, name, tip, onClick, t, on = false) {
    return div().id(id).size(24).flex_none().flex().items_center().justify_center().rounded(5)
      .bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tip).on_click(onClick).child(svg(icon(name)).size(14));
  }

  button(id, label, t, fn, { primary = false, danger = false, disabled = false, tip } = {}) {
    const bg = disabled ? t.chrome : danger ? t.blocked : primary ? t.solid : t.raised;
    return h_flex().id(id).h(24).px(10).flex_none().items_center().rounded(5).border_1().border_color(disabled ? t.border : danger || primary ? bg : t.input)
      .bg(bg).text_size(12).text_color(disabled ? t.dim : danger || primary ? t.solid_foreground : t.foreground)
      .when(!disabled, el => el.cursor_pointer().hover(s => s.opacity(0.88)).on_click((_e, cx) => { cx.stop_propagation(); fn(cx); cx.notify(); }))
      .when(Boolean(tip), el => el.tooltip(tip)).child(label);
  }

  isFav(b) {
    return this.favs ? this.favs.includes(b.name) : FAVORITES.includes(b.remote ? splitRemote(b.name)[1] : b.name);
  }

  toggleFav(b) {
    const favs = this.branches.filter(x => this.isFav(x)).map(x => x.name);
    this.favs = favs.includes(b.name) ? favs.filter(n => n !== b.name) : [...favs, b.name];
    localStorage.setItem(`favs:${this.root}`, JSON.stringify(this.favs));
  }

  // Branches as a tree split on "/": favorites first, then folders, then the others, in natural order.
  tree(list) {
    const root = { folders: new Map(), leaves: [] };
    for (const b of list) {
      const parts = b.name.split("/");
      let node = root;
      for (const part of parts.slice(0, -1)) {
        if (!node.folders.has(part)) node.folders.set(part, { folders: new Map(), leaves: [] });
        node = node.folders.get(part);
      }
      node.leaves.push({ b, label: parts.at(-1) });
    }
    return root;
  }

  branchTree(t) {
    const query = this.brFilter.value().trim().toLowerCase();
    const matches = (b) => !query || b.name.toLowerCase().includes(query);
    const cur = this.current();
    const row = (id, depth, on) => h_flex().id(id).h(24).flex_none().pl(6 + depth * 16).pr(6).gap(5).items_center().rounded(4).cursor_pointer()
      .bg(on ? t.selected : t.chrome).hover(s => s.bg(on ? t.selected : t.hover));
    const toggle = (key, open) => (_e, cx) => { this.open[key] = !open; cx.notify(); };
    const arrow = (open) => svg(chevron(open)).size(11).flex_none().text_color(t.dim);
    const leaf = ({ b, label }, depth) => {
      const on = this.ref === b.ref || this.menu?.item === b, fav = this.isFav(b);
      return row(`br-${b.ref}`, depth, on)
        .tooltip(b.current ? `${b.name} (branche courante) · clic droit : actions` : `${b.name} · double-clic : checkout · clic droit : actions`)
        .on_click((e, cx) => { if (e.click_count >= 2) this.askCheckout(b); else this.setRef(b.ref, cx); })
        .on_mouse_down("right", (e, cx) => this.openMenu("branch", b, e, cx))
        .child(div().w(11).flex_none())
        .child(svg(b.current ? icon("tag") : fav ? gitIcon("star") : icon("branch")).size(13).flex_none()
          .text_color(b.current ? t.accent : fav ? t.ansi3 : t.muted))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).when(b.current, el => el.font_semibold()).child(label))
        .when(Boolean(b.track), el => el.child(div().flex_none().text_size(10.5).text_color(t.ansi4)
          .child(b.track.replace(/[[\]]/g, "").replace("ahead ", "↑").replace("behind ", "↓").replace(", ", " "))));
    };
    // Opens by default the first level and the folders holding the current branch.
    const node = (n, key, depth) => {
      const leaves = n.leaves.filter(l => matches(l.b));
      const folders = [...n.folders].map(([name, child]) => [name, child, node(child, `${key}/${name}`, depth + 1)]).filter(([, , rows]) => rows.length);
      const favs = leaves.filter(l => this.isFav(l.b)).sort((a, b) => natural(a.label, b.label));
      const rest = leaves.filter(l => !this.isFav(l.b)).sort((a, b) => natural(a.label, b.label));
      return [
        ...favs.map(l => leaf(l, depth)),
        ...folders.sort(([a], [b]) => natural(a, b)).flatMap(([name, , rows]) => {
          const k = `${key}/${name}`, holdsCurrent = Boolean(cur) && `local/${cur.name}`.startsWith(`${k}/`);
          const open = query ? true : this.open[k] ?? (key === "remote" || holdsCurrent);
          return [row(`fold-${k}`, depth, false).on_click(toggle(k, open)).child(arrow(open))
            .child(svg(icon("folder")).size(13).flex_none().text_color(t.muted)).child(div().flex_1().min_w(0).truncate().child(name)),
          ...(open ? rows : [])];
        }),
        ...rest.map(l => leaf(l, depth)),
      ];
    };
    const group = (key, title, list) => {
      const rows = node(this.tree(list), key, 1), open = query ? true : this.open[key] ?? true;
      if (query && !rows.length) return [];
      return [row(`grp-${key}`, 0, false).on_click(toggle(key, open)).child(arrow(open)).child(div().text_color(t.foreground).child(title)), ...(open ? rows : [])];
    };
    const head = this.ref === "HEAD";
    return [
      ...(query ? [] : [row("br-head", 0, head).on_click((_e, cx) => this.setRef("HEAD", cx)).tooltip("Log de la branche courante uniquement")
        .child(div().w(11).flex_none()).child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(`HEAD (${cur ? "branche courante" : "détachée"})`))]),
      ...group("local", "Local", this.branches.filter(b => !b.remote)),
      ...group("remote", "Remote", this.branches.filter(b => b.remote)),
    ];
  }

  // One row of the graph: lines passing through, lines joining the dot, lines to its parents, the dot.
  graph(e, t) {
    const palette = [t.ansi1, t.ansi4, t.ansi2, t.ansi3, t.ansi5, t.ansi6];
    const { col, color, before, after } = e.lane, x = (j) => 6 + j * LANE + LANE / 2, mid = ROW / 2;
    const strokes = new Map();
    const stroke = (c) => { const k = c % palette.length; if (!strokes.has(k)) strokes.set(k, PathBuilder.stroke(1.6)); return strokes.get(k); };
    const link = (c, x1, y1, x2, y2) => {
      if (Math.min(x1, x2) > x(MAX_LANES)) return;
      const path = stroke(c).move_to(x1, y1);
      if (x1 === x2) path.line_to(x2, y2);
      else path.cubic_bezier_to(x2, y2, x1, (y1 + y2) / 2, x2, (y1 + y2) / 2);
    };
    before.forEach((l, j) => {
      if (l.hash === e.hash) return link(l.color, x(j), 0, x(col), mid);
      const k = after.findIndex(a => a.hash === l.hash);
      if (k >= 0) link(l.color, x(j), 0, x(k), ROW);
    });
    for (const parent of e.parents) {
      const k = after.findIndex(a => a.hash === parent);
      if (k >= 0) link(after[k].color, x(col), mid, x(k), ROW);
    }
    const circle = (r) => PathBuilder.fill().move_to(x(col) + r, mid).arc_to(r, r, 0, false, true, x(col) - r, mid).arc_to(r, r, 0, false, true, x(col) + r, mid).close().build();
    const head = e.decorations.some(d => d === "HEAD" || d.startsWith("HEAD -> "));
    const paint = (path, c) => globalThis.window.paint_path(path, c).absolute().top(0).left(0).size_full();
    return div().relative().flex_none().w(12 + e.lane.width * LANE).h(ROW).overflow_hidden()
      .children([...strokes].map(([k, path]) => paint(path.build(), palette[k])))
      .child(paint(circle(head ? 5 : 3.6), palette[color % palette.length]))
      .when(head, el => el.child(paint(circle(2.2), t.background)));
  }

  chip(label, t) {
    const head = label.startsWith("HEAD"), tag = label.startsWith("tag: "), remote = /^[^/ ]+\//.test(label) && !head && !tag;
    const color = head ? t.blocked : tag ? t.ansi3 : remote ? t.ansi5 : t.ansi2;
    return div().flex_none().px(5).rounded(4).border_1().border_color(color).text_color(color).text_size(10.5).child(label.replace("HEAD -> ", "HEAD → ").replace("tag: ", "🏷 "));
  }

  logRows(t, mono) {
    const q = this.filter.value().trim().toLowerCase();
    const rows = q ? this.log.filter(e => e.hash && `${e.subject} ${e.author} ${e.hash}`.toLowerCase().includes(q)) : this.log;
    return v_virtual_list("log", rows.length, ROW, (i) => rows[i].hash, (range) => rows.slice(range.start, range.end).map((e, n) => {
      const i = range.start + n, on = this.selected === e.hash || this.picked.includes(e.hash);
      return h_flex().id(`lg-${i}`).h(ROW).flex_none().pr(8).gap(6).items_center().cursor_pointer()
        .bg(on ? t.selected : t.background).hover(s => s.bg(on ? t.selected : t.hover))
        .child(q ? div().w(2).flex_none() : this.graph(e, t))
        .children(e.decorations.map(d => this.chip(d, t)))
        .child(div().flex_1().min_w(0).truncate().text_color(e.parents.length > 1 ? t.dim : t.foreground).child(e.subject))
        .child(div().w(150).flex_none().truncate().text_color(t.muted).child(e.author))
        .child(div().w(112).flex_none().text_color(t.dim).child(e.date))
        .child(div().w(80).flex_none().whitespace_nowrap().overflow_hidden().font_family(mono).text_size(11.5).text_color(t.dim).child(e.short));
    })).size_full()
      .on_item_click((key, cx) => { const e = rows.find(r => r.hash === key); if (e) this.clickRow(e, rows, this.press, cx); })
      .on_item_secondary_click((key, ev, cx) => { const e = rows.find(r => r.hash === key); if (e) this.openMenu("commit", e, ev, cx); });
  }

  detailView(t, mono) {
    const d = this.detail;
    if (!this.selected) return div().p(12).text_color(t.dim).child("Sélectionnez un commit · Ctrl/Maj+clic pour en sélectionner plusieurs · clic droit pour les actions");
    if (!d) return div().p(12).text_color(t.dim).child("Chargement…");
    if (d.error) return div().p(12).text_color(t.blocked).child(d.error);
    const color = { A: t.ansi2, M: t.ansi4, D: t.ansi1, R: t.ansi5 };
    const files = v_flex().id("detail-files").w_full().min_h(0).overflow_y_scrollbar().p(6).gap(1)
      .when(this.picked.length > 1, el => el.child(div().px(6).py(4).mb(4).rounded(4).bg(t.selected).text_size(11.5).text_color(t.foreground)
        .child(`${this.picked.length} commits sélectionnés · clic droit pour squash, fixup, drop…`)))
      .children(d.files.map((f, i) => h_flex().id(`f-${i}`).h(22).flex_none().px(4).gap(6).items_center().rounded(4).cursor_pointer()
        .bg(this.fileSel === f.path ? t.selected : "#00000000").hover(s => s.bg(this.fileSel === f.path ? t.selected : t.hover))
        .tooltip(`${STATUS[f.status] ?? f.status}${f.from ? ` depuis ${f.from}` : ""} · double-clic : modifications`)
        .on_click((e, cx) => { this.fileSel = f.path; if (e?.click_count >= 2) this.openFileDiff(f, cx); cx.notify(); })
        .child(div().w(12).flex_none().font_family(mono).text_color(color[f.status] ?? t.muted).child(f.status))
        .child(div().flex_1().min_w(0).truncate().text_color(color[f.status] ?? t.foreground).child(f.path))));
    const message = v_flex().id("detail-message").w_full().min_h(0).overflow_y_scrollbar().p(10).gap(8)
      .child(div().text_color(t.foreground).whitespace_normal().child(d.body))
      .child(div().text_size(11.5).text_color(t.muted).child(`${d.hash.slice(0, 10)} · ${d.author}`))
      .child(div().text_size(11.5).text_color(t.dim).child(d.date));
    const h = Math.max(50, Math.min(this.filesH ?? 200, (this.detailH || 400) - 70));
    return v_flex().id("git-detail").size_full().min_h(0)
      .on_size_change((size) => { this.detailH = size.height; })
      .on_window_mouse_move((e, cx) => {
        const y = e.local_position?.y ?? -1;
        if (e.pressed_button !== "left") { this.splitDrag = null; this.overSplit = y >= h - 2 && y <= h + 11; return; }
        if (!this.splitDrag && this.overSplit) this.splitDrag = { y: this.lastY ?? e.position.y, h };
        this.lastY = e.position.y;
        if (!this.splitDrag) return;
        this.filesH = Math.max(50, this.splitDrag.h + e.position.y - this.splitDrag.y); cx.notify();
      })
      .child(files.h(h).flex_none())
      .child(h_flex().id("git-detail-split").h(9).w_full().flex_none().cursor_row_resize().items_center().bg(t.chrome)
        .child(div().w_full().h(1).bg(t.input)))
      .child(message.flex_1());
  }

  statusBox(t, mono) {
    const s = this.status, open = this.statusOpen && Boolean(s.details);
    const color = t[{ error: "blocked", warning: "working", success: "done" }[s.level] ?? "accent"];
    return v_flex().id("git-status").flex_none().mx(8).mt(6).rounded(5).border_1().border_color(color).bg(t.background).overflow_hidden()
      .child(h_flex().id("git-status-head").min_h(26).px(8).gap(6).items_center()
        .when(Boolean(s.details), el => el.cursor_pointer().on_click((_e, cx) => { this.statusOpen = !this.statusOpen; cx.notify(); })
          .child(svg(chevron(open)).size(11).flex_none().text_color(t.dim)))
        .child(div().size(7).flex_none().rounded(4).bg(color))
        .child(div().flex_none().font_semibold().text_size(11.5).child(s.title))
        .child(div().id("git-status-body").flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).tooltip(s.body ?? "").child(s.body ?? ""))
        .when(Boolean(s.details), el => el.child(div().id("git-status-copy").flex_none().px(6).h(20).flex().items_center().rounded(4).text_size(11).text_color(t.muted)
          .cursor_pointer().hover(st => st.bg(t.raised).text_color(t.foreground)).tooltip("Copier la sortie complète")
          .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(s.details); this.copied = true; cx.notify(); }).child(this.copied ? "Copié" : "Copier")))
        .child(div().id("git-status-close").size(20).flex_none().flex().items_center().justify_center().rounded(4).text_color(t.muted)
          .hover(st => st.bg(t.raised).text_color(t.foreground)).tooltip("Fermer")
          .on_click((_e, cx) => { cx.stop_propagation(); this.status = null; cx.notify(); }).child(svg(icon("close")).size(11))))
      .when(open, el => el.child(v_flex().id("git-status-details").max_h(160).overflow_y_scroll().px(8).py(6).border_t(1).border_color(t.raised)
        .font_family(mono).text_size(11).text_color(t.muted).children(s.details.split("\n").map(l => div().child(l || " ")))));
  }

  // Ongoing rebase/merge/cherry-pick/revert: continue, skip, abort, and each conflicted file.
  opBanner(t, mono) {
    const op = this.op, n = op.conflicts.length;
    const title = `${OP_LABEL[op.kind] ?? "Opération"} en cours${op.step ? ` · étape ${op.step}` : ""}`;
    const theirs = op.kind === "rebase" ? "le commit rejoué" : "la branche ou le commit entrant";
    const ours = op.kind === "rebase" ? "la base sur laquelle on rejoue" : "la branche courante";
    return v_flex().id("git-op").flex_none().mx(8).mt(6).rounded(5).border_1().border_color(t.working).bg(t.background)
      .child(h_flex().min_h(32).px(8).gap(6).items_center()
        .child(div().size(7).flex_none().rounded(4).bg(t.working))
        .child(div().flex_none().font_semibold().text_size(12).child(title))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(n ? t.blocked : t.muted)
          .child(n ? `${n} fichier${n > 1 ? "s" : ""} en conflit` : "Pas de conflit : continuez, ou modifiez puis continuez"))
        .child(this.button("op-continue", "Continuer", t, (cx) => this.opAction("continue", cx), { primary: true, disabled: n > 0 || Boolean(this.busy), tip: n ? "Résolvez d'abord les conflits" : "Valide l'étape et poursuit" }))
        .when(op.kind !== "merge", el => el.child(this.button("op-skip", "Passer", t, (cx) => this.opAction("skip", cx), { disabled: Boolean(this.busy), tip: "Abandonne ce commit et poursuit" })))
        .child(this.button("op-abort", "Annuler", t, (cx) => this.opAction("abort", cx), { danger: true, disabled: Boolean(this.busy), tip: "Revient à l'état d'avant l'opération" })))
      .when(n > 0, el => el.child(v_flex().id("git-conflicts").max_h(130).overflow_y_scrollbar().px(8).pb(6).gap(2)
        .children(op.conflicts.map((f, i) => h_flex().id(`cf-${i}`).h(24).flex_none().gap(6).items_center()
          .child(div().w(12).flex_none().font_family(mono).text_color(t.blocked).child("U"))
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).tooltip(f).child(f))
          .child(this.button(`cf-merge-${i}`, "Fusionner…", t, (cx) => this.openMerge(f, cx), { primary: true, disabled: Boolean(this.on), tip: this.on ? "Non disponible sur une machine distante" : "Ouvre la fusion à trois volets (HEAD, résultat, entrant)" }))
          .child(this.button(`cf-ours-${i}`, "Garder HEAD", t, (cx) => this.resolve(f, "ours", cx), { disabled: Boolean(this.busy), tip: `Prend la version de ${ours}` }))
          .child(this.button(`cf-theirs-${i}`, "Garder entrant", t, (cx) => this.resolve(f, "theirs", cx), { disabled: Boolean(this.busy), tip: `Prend la version de ${theirs}` }))
          .child(this.button(`cf-add-${i}`, "Résolu", t, (cx) => this.resolve(f, null, cx), { disabled: Boolean(this.busy), tip: "Le fichier a été corrigé à la main : git add" }))))));
  }

  // Sections stay whole; when the dock is too short for one column they flow into the next.
  menuView(t) {
    const m = this.menu;
    const sections = [[]];
    for (const it of ({ commit: () => this.commitMenu(m), commits: () => this.commitsMenu(m), branch: () => this.branchMenu(m) })[m.kind]().filter(Boolean)) {
      if (it.sep) sections.push([]); else sections.at(-1).push(it);
    }
    const room = Math.max(120, this.size.height - 8 - 32), columns = [[]];
    let used = 0;
    for (const sec of sections.filter(s => s.length)) {
      const need = sec.length * 24 + (columns.at(-1).length ? 9 : 0);
      if (used + need > room && columns.at(-1).length) { columns.push([]); used = 0; }
      used += sec.length * 24 + (columns.at(-1).length ? 9 : 0);
      columns.at(-1).push(sec);
    }
    const colW = 280, w = colW * columns.length + 10;
    const h = Math.max(...columns.map(c => c.reduce((n, sec, k) => n + sec.length * 24 + (k ? 9 : 0), 0))) + 32;
    const x = Math.max(4, Math.min(m.x, this.size.width - w - 4)), y = Math.max(4, Math.min(m.y, this.size.height - h - 4));
    const title = m.kind === "commit" ? `${m.item.short} · ${m.item.subject}` : m.kind === "commits" ? `${m.items.length} commits sélectionnés` : m.item.name;
    const row = (it, key) => h_flex().id(`mi-${key}`).h(24).flex_none().px(8).gap(8).items_center().rounded(5)
      .text_color(it.disabled ? t.dim : it.danger ? t.blocked : t.foreground)
      .when(!it.disabled, el => el.cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { cx.stop_propagation(); this.menu = null; it.fn(cx); cx.notify(); }))
      .child(it.icon ? svg(gitIcon(it.icon)).size(14).flex_none().text_color(it.disabled ? t.dim : it.danger ? t.blocked : t.muted) : div().w(14).flex_none())
      .child(div().flex_1().min_w(0).truncate().child(it.label));
    return div().absolute().left(x).top(y).w(w)
      .child(v_flex().id("git-menu").w_full().p(4).rounded(7).border_1().border_color(t.border).bg(t.popover).shadow_lg().text_size(12.5)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_mouse_down("right", (_e, cx) => cx.stop_propagation())
        .on_mouse_down_out((_e, cx) => { this.menu = null; cx.notify(); })
        .child(div().h(22).flex_none().px(8).flex().items_center().text_size(11).text_color(t.dim).truncate().child(title))
        .child(h_flex().items_start().children(columns.map((col, c) => v_flex().w(colW).flex_none()
          .when(c > 0, el => el.border_l(1).border_color(t.border).pl(4))
          .children(col.flatMap((sec, k) => [
            ...(k ? [div().h(1).flex_none().mx(4).my(4).bg(t.border)] : []),
            ...sec.map((it, i) => row(it, `${c}-${k}-${i}`)),
          ]))))));
  }
  modalView(t, mono) {
    const m = this.modal;
    const close = (cx) => { this.closeModal(); cx.notify(); };
    let body, buttons;
    if (m.kind === "ask") {
      body = m.multi
        ? Textarea.new(m.state).w_full().px(8).py(6).rounded(5).border_1().border_color(t.input).bg(t.background).text_size(12.5)
        : Input.new(m.state).h(30).w_full().px(8).rounded(5).border_1().border_color(t.input).bg(t.background).text_size(12.5);
      buttons = [this.button("md-ok", m.ok, t, (cx) => this.submitAsk(cx), { primary: true, tip: m.multi ? "Ctrl+Entrée" : "Entrée" })];
    } else if (m.kind === "choose") {
      body = null;
      buttons = m.choices.map((c, i) => this.button(`md-c${i}`, c.label, t, () => this.answer({ index: i }), { primary: !c.danger && i === m.choices.length - 1, danger: c.danger }));
    } else {
      body = this.planView(m, t, mono);
      buttons = [this.button("md-go", "Démarrer le rebase", t, (cx) => this.startPlan(cx), { primary: true })];
    }
    return v_flex().id("git-modal-box").size_full().min_h(0).p(14).gap(8).bg(t.popover).text_color(t.foreground).text_size(12.5)
        .on_size_change((size, cx) => { const h = size.height / (settings().zoom ?? 1); if (h !== this.size.height) { this.size = { width: size.width, height: h }; cx.notify(); } })
        .track_focus(this.handle)
        .on_key_down((e, cx) => {
          if (e.key === "escape") close(cx);
          else if (e.key === "enter" && (e.modifiers?.control || e.modifiers?.platform)) { if (m.kind === "ask") this.submitAsk(cx); else if (m.kind === "plan") this.startPlan(cx); }
          else return;
          cx.stop_propagation();
        })
        .child(h_flex().flex_none().items_center().gap(8)
          .child(div().flex_1().min_w(0).truncate().text_size(14).font_semibold().child(m.title ?? `Rebase interactif ${m.label}`))
          .child(div().text_size(11).text_color(t.dim).child("Échap")))
        .when(Boolean(m.detail), el => el.child(div().flex_none().text_size(12).text_color(t.muted).whitespace_normal().children(`${m.detail}`.split("\n").map(l => div().child(l || " ")))))
        .when(Boolean(body), el => el.child(body))
        .child(div().flex_1())
        .when(Boolean(m.error), el => el.child(div().flex_none().text_size(12).text_color(t.blocked).child(m.error)))
        .child(h_flex().flex_none().justify_end().gap(8).pt(4)
          .child(this.button("md-cancel", "Annuler", t, close))
          .children(buttons));
  }

  planView(m, t, mono) {
    const move = (i, d, cx) => { const j = i + d; if (j < 0 || j >= m.rows.length) return; [m.rows[i], m.rows[j]] = [m.rows[j], m.rows[i]]; m.error = null; cx.notify(); };
    const arrow = (id, label, tip, fn, disabled) => div().id(id).size(20).flex_none().flex().items_center().justify_center().rounded(4)
      .text_color(disabled ? t.border : t.muted).when(!disabled, el => el.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).on_click(fn)).tooltip(tip).child(label);
    const color = { pick: t.foreground, reword: t.ansi4, edit: t.ansi3, squash: t.ansi5, fixup: t.ansi5, drop: t.blocked };
    const pick = (r, ev, cx) => {
      const mods = ev?.modifiers ?? {}, a = m.rows.findIndex(x => x.hash === m.anchor), b = m.rows.indexOf(r);
      if (mods.shift && a >= 0) m.sel = m.rows.slice(Math.min(a, b), Math.max(a, b) + 1).map(x => x.hash);
      else if (mods.control || mods.platform) m.sel = m.sel.includes(r.hash) ? m.sel.filter(h => h !== r.hash) : [...m.sel, r.hash];
      else m.sel = m.sel.length === 1 && m.sel[0] === r.hash ? [] : [r.hash];
      m.anchor = r.hash; cx.notify();
    };
    const apply = (r, a) => { for (const x of m.sel.includes(r.hash) ? m.rows.filter(x => m.sel.includes(x.hash)) : [r]) this.setAction(x, a); };
    return v_flex().gap(6)
      .child(div().flex_none().text_size(11.5).text_color(t.dim).child("Du plus ancien (en haut) au plus récent. Flèches : réordonner. squash / fixup : fusionner avec le commit du dessus. Ctrl/Maj+clic sur les lignes : appliquer une action à plusieurs commits."))
      .child(v_flex().id("plan-rows").max_h(Math.max(90, this.size.height - 150)).overflow_y_scrollbar().gap(2).children(m.rows.map((r, i) => v_flex().id(`pr-${r.hash}`).flex_none().rounded(5)
        .bg(m.sel.includes(r.hash) ? t.selected : r.action === "drop" ? t.chrome : t.background)
        .child(h_flex().h(28).px(4).gap(6).items_center()
          .child(arrow(`up-${i}`, "↑", "Monter", (_e, cx) => move(i, -1, cx), i === 0))
          .child(arrow(`dn-${i}`, "↓", "Descendre", (_e, cx) => move(i, 1, cx), i === m.rows.length - 1))
          .child(h_flex().flex_none().gap(2).children(ACTIONS.map(a => div().id(`pa-${i}-${a}`).h(20).px(6).flex().items_center().rounded(4).cursor_pointer()
            .text_size(11).bg(r.action === a ? (m.sel.includes(r.hash) ? t.accent : t.selected) : t.chrome).text_color(r.action === a ? (m.sel.includes(r.hash) ? t.accent_foreground : color[a]) : t.dim)
            .hover(s => s.text_color(t.foreground)).tooltip(ACTION_TIP[a])
            .on_click((_e, cx) => { apply(r, a); m.error = null; cx.notify(); }).child(a))))
          .child(h_flex().id(`ps-${r.hash}`).flex_1().min_w(0).h_full().gap(6).items_center().cursor_pointer().on_click((ev, cx) => pick(r, ev, cx))
            .child(div().w(70).flex_none().font_family(mono).text_size(11.5).text_color(t.dim).child(r.short))
            .child(div().flex_1().min_w(0).truncate().text_color(r.action === "drop" ? t.dim : t.foreground).child(r.subject))))
        .when(r.action === "reword" && Boolean(r.state), el => el.child(div().pl(54).pr(6).pb(6)
          .child(Textarea.new(r.state).w_full().px(8).py(4).rounded(5).border_1().border_color(t.input).bg(t.background).text_size(12)))))));
  }

  render(cx) {
    if (this.modal) return this.modalView(theme(), settings().font_family);
    if (this.cwd === undefined || (this.shown() && !this.loading && (location().cwd !== this.cwd))) this.reload(cx);
    const t = theme(), mono = settings().font_family;
    const current = this.current();
    return h_flex().id("git").relative().size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(12.5)
      .on_mouse_move((e) => { if (e.local_position) this.origin = { x: e.position.x - e.local_position.x, y: e.position.y - e.local_position.y }; })
      .on_size_change((size) => { this.size = size; })
      .child(v_flex().w(230).flex_none().h_full().bg(t.chrome).border_r(1).border_color(t.border)
        .child(h_flex().h(32).flex_none().px(8).gap(4).items_center()
          .child(div().flex_1().min_w(0).truncate().font_semibold().child(current ? current.name : this.root ? "HEAD détachée" : ""))
          .child(this.toolButton("git-refresh", "refresh", "Rafraîchir", (_e, cx) => { this.sig = null; this.reload(cx, true); }, t)))
        .child(div().px(6).pb(6).flex_none().child(h_flex().h(26).px(7).gap(6).items_center().rounded(5).border_1().border_color(t.input).bg(t.background)
          .child(svg(gitIcon("search")).size(13).flex_none().text_color(t.dim))
          .child(Input.new(this.brFilter).flex_1().min_w(0).text_size(12))))
        .child(v_flex().id("branches").flex_1().min_h(0).overflow_y_scrollbar().px(4).pb(6).children(this.root ? this.branchTree(t) : [])))
      .child(v_flex().flex_1().min_w(0).h_full()
        .child(h_flex().h(32).flex_none().px(8).gap(8).items_center().border_b(1).border_color(t.border)
          .child(Input.new(this.filter).h(24).flex_1().px(8).rounded(5).border_1().border_color(t.input).bg(t.background).text_size(12))
          .when(Boolean(this.busy || this.loading), el => el.child(div().text_size(11).text_color(this.busy ? t.working : t.dim).child(this.busy ? `${this.busy}…` : "Chargement…")))
          .child(this.ref
            ? h_flex().id("ref-chip").h(24).px(8).gap(6).flex_none().items_center().rounded(5).bg(t.raised).text_size(12)
              .child(div().text_color(t.muted).child("Branche :")).child(div().text_color(t.foreground).child(this.ref.replace(/^refs\/(heads|remotes)\//, "")))
              .child(div().id("ref-clear").cursor_pointer().text_color(t.dim).hover(s => s.text_color(t.foreground)).tooltip("Toutes les branches")
                .on_click((_e, cx) => this.setRef(this.ref, cx)).child(svg(icon("close")).size(11)))
            : div().text_size(11.5).text_color(t.dim).child("Toutes les branches")))
        .when(Boolean(this.status), el => el.child(this.statusBox(t, mono)))
        .when(Boolean(this.op), el => el.child(this.opBanner(t, mono)))
        .child(this.error
          ? div().p(12).text_color(t.dim).child(this.error)
          : v_flex().id("log-box").flex_1().min_h(0).relative().on_mouse_down("left", (ev) => { this.press = ev; }).child(this.logRows(t, mono)).child(Scrollbar.vertical("log").viewport_from_layout().absolute().inset_0())))
      .child(v_flex().w(400).flex_none().h_full().min_h(0).border_l(1).border_color(t.border).child(this.detailView(t, mono)))
      .when(Boolean(this.menu), el => el.child(this.menuView(t)));
  }
}
