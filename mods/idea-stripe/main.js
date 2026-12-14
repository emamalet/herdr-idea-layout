import { View, div, svg } from "gpui-kit";
import { v_flex } from "gpui-base";
import { layout, focused, spaces, terminals, panes, props, run, theme, hc, exec, notify, nextCommand, shared, setShared, checking, window, openOverlay } from "herdr";
import { TOOLS, IDLE, SHELLS, defaultShell, spaceKey, termsOf, saveTerms, addTab, icon } from "./tools.js";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Both stripes listen to the same key commands: the first copy to see one handles it.
const handled = {};
// Terminal creations in flight, and those terminals() may not list yet, by name; shared by both copies.
const creating = new Map();
const created = new Map();

const activeSpace = () => spaces().find(s => s.active) ?? null;
const termName = (kind, space) => `idea-${kind}-${spaceKey(space)}`;
const live = (name) => {
  const term = terminals().find(t => t.name === name);
  if (term) { created.delete(name); return term.state === "live" ? term : null; }
  const recent = created.get(name);
  return recent && Date.now() - recent.at < 5000 ? { address: recent.address, name, state: "live" } : null;
};
const quote = (s) => `'${String(s).replace(/'/g, "''")}'`;
const shQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// Starts a named terminal (a shell in the space's folder, or `argv`), or returns the live one.
async function startTerm(name, space, cwd, argv = []) {
  const have = live(name);
  if (have) return have.address;
  if (!creating.has(name)) {
    const args = ["run", "--rm", "--bg", "--json", "--no-parent", "--name", name];
    if (cwd || space.folder) args.push("--cwd", cwd || space.folder);
    if (space.machine) args.push("--on", space.machine);
    if (argv.length) args.push("--", ...argv);
    creating.set(name, hc(args).then(r => {
      if (r.code !== 0) throw new Error(r.stderr.trim() || "hc run a échoué");
      const address = JSON.parse(r.stdout).address;
      created.set(name, { address, at: Date.now() });
      return address;
    }).finally(() => creating.delete(name)));
  }
  return creating.get(name);
}
const ensureTerm = (kind, space, cwd) => startTerm(termName(kind, space), space, cwd);

let gitBash = null;
async function shellArgv(shell, space) {
  if (space.machine) return [];
  if (shell !== "bash") return SHELLS[shell]?.argv ?? [];
  if (window()?.platform !== "windows") return ["bash", "-l"];
  gitBash ??= exec("git", ["--exec-path"]).then(r => r.code === 0
    ? r.stdout.trim().replace(/[\\/]mingw64[\\/]libexec[\\/]git-core$/i, "") + "/bin/bash.exe"
    : null).catch(() => null);
  const path = await gitBash;
  // A login bash goes to $HOME unless CHERE_INVOKING is set; hc run cannot set env, so set it from a wrapper.
  if (path) return [path, "-c", 'CHERE_INVOKING=1 exec "$0" --login -i', path];
  notify({ title: "Terminal", body: "Git Bash introuvable (Git for Windows) : ouverture du shell par défaut.", level: "warning" });
  return [];
}

const terms = (space) => termsOf(shared, space);
const saveSpaceTerms = (space, st) => saveTerms(shared, setShared, spaces, space, st);

// Starts the space's active terminal tab (a first one with the default shell if there is none).
async function ensureTab(space) {
  let st = terms(space);
  if (!st.tabs.length) {
    // The single dock terminal of earlier versions becomes the first tab.
    const old = live(termName("t", space));
    st = old ? { tabs: [{ name: old.name, shell: "pwsh", address: old.address }], active: old.name, next: 1 } : addTab(st, space, defaultShell(shared));
    saveSpaceTerms(space, st);
  }
  const tab = st.tabs.find(t => t.name === st.active) ?? st.tabs[0];
  const address = await startTerm(tab.name, space, null, await shellArgv(tab.shell, space));
  const now = terms(space);
  if (now.tabs.some(t => t.name === tab.name && t.address !== address))
    saveSpaceTerms(space, { ...now, tabs: now.tabs.map(t => t.name === tab.name ? { ...t, address } : t) });
  return address;
}

// Puts `content` in a layout block (a personal layout, so layout.set may change its tree).
// Herdr drops a block whose terminal ended: a dock terminal child comes back at its place.
function setBlock(id, content) {
  const root = JSON.parse(JSON.stringify(layout()));
  let node = find(root, id);
  if (!node) {
    const [key, tool] = Object.entries(TOOLS).find(([, t]) => t.term && t.child === id) ?? [], stack = tool && find(root, tool.stack);
    if (!stack) return;
    node = { id, type: "block", background: "background" };
    const order = Object.values(TOOLS).filter(t => t.stack === tool.stack).map(t => t.child);
    const at = stack.children.findIndex(c => order.indexOf(c.id) > order.indexOf(id));
    stack.children.splice(at < 0 ? stack.children.length : at, 0, node);
    if (shared("idea.last") === key) stack.active = id;
  } else if (JSON.stringify(node.content) === JSON.stringify(content)) return;
  node.content = content;
  run("layout.set", { layout: root });
}

export default class Stripe extends View {
  init(_props, cx) {
    if (checking()) return;
    this.main = (props()?.side ?? "left") === "left";
    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        const now = Date.now();
        if (handled[cmd] && now - handled[cmd] < 200) continue;
        handled[cmd] = now;
        try {
          if (cmd === "hide") this.hideActive();
          else if (cmd === "run-request") await this.runRequest(cx);
          else if (cmd === "term") await this.termRequest(cx);
          else if (cmd === "find-in-files" || cmd === "find-file") this.search(cmd === "find-file" ? "name" : "text");
          else if (cmd === "open-file") await this.openFile(cx);
          else if (cmd.startsWith("term-")) await this.termKey(cmd.slice(5), cx);
          else if (TOOLS[cmd]) await this.toggle(cmd, cx);
        } catch (e) { notify({ title: "idea-layout", body: String(e?.message ?? e), level: "error" }); }
        cx.notify();
      }
    });
    if (!this.main) return;
    // The dock bar (another mod) lists the shells from here.
    const list = Object.entries(SHELLS).map(([id, s]) => ({ id, title: s.title }));
    if (JSON.stringify(shared("idea.term.shells")) !== JSON.stringify(list)) setShared("idea.term.shells", list);
    // The tabs mod restores the left panel per space only for children it knows.
    const enabled = shared("workspace.panels") ?? ["files", "changes"];
    // Commit moved to the right panel: the left "changes" child is gone.
    const want = Array.isArray(enabled) ? [...enabled.filter(p => p !== "changes"), ...(enabled.includes("agents") ? [] : ["agents"])] : enabled;
    if (JSON.stringify(want) !== JSON.stringify(enabled)) setShared("workspace.panels", want);
    cx.timer.every(300, (cx) => this.syncDock(cx));
  }

  isOpen(id) {
    const tool = TOOLS[id], root = layout();
    const panel = find(root, tool.panel), stack = find(root, tool.stack);
    return Boolean(panel && !panel.hidden && stack?.active === tool.child);
  }

  // Keeps the dock's terminal children on the shown space's terminals.
  syncDock(cx) {
    const space = activeSpace(), root = layout();
    if (!space || this.syncing) return;
    const shown = (tool) => !find(root, tool.panel)?.hidden && find(root, tool.stack)?.active === tool.child;

    const runTerm = live(termName("r", space));
    if (runTerm) setBlock("run", { terminal: runTerm.address });
    else if (find(root, "run")?.content?.terminal) setBlock("run", IDLE.run);

    // Tabs whose shell has ended (exit, closed elsewhere) go away.
    let st = terms(space);
    const known = terminals().length > 0;
    const alive = st.tabs.filter(t => !t.address || !known || live(t.name) || creating.has(t.name));
    if (alive.length !== st.tabs.length) {
      let active = st.active;
      if (!alive.some(t => t.name === active)) {
        const i = st.tabs.findIndex(t => t.name === active);
        active = (alive[Math.min(Math.max(i, 0), alive.length - 1)] ?? null)?.name ?? null;
      }
      saveSpaceTerms(space, { ...st, tabs: alive, active });
      if (!alive.length) {
        setBlock("terminal", IDLE.terminal);
        if (!find(root, TOOLS.terminal.panel)?.hidden && shared("idea.last") === "terminal") { run("layout.hide", { id: TOOLS.terminal.panel }); this.refocus(); }
      }
      return;
    }
    const tab = st.tabs.find(t => t.name === st.active), term = tab && live(tab.name);
    if (term) setBlock("terminal", { terminal: term.address });
    else if (shown(TOOLS.terminal)) {
      this.syncing = true;
      cx.spawn(async (cx) => {
        try { setBlock("terminal", { terminal: await ensureTab(space) }); }
        catch (e) { notify({ title: "Terminal", body: String(e?.message ?? e), level: "error" }); }
        finally { this.syncing = false; cx.notify(); }
      });
    } else if (find(root, "terminal")?.content?.terminal) setBlock("terminal", IDLE.terminal);
  }

  rememberPane() {
    const f = focused();
    if (f?.pane) setShared("idea.pane", f.pane);
  }

  refocus() {
    const pane = shared("idea.pane");
    if (focused()?.pane === null && pane) run("pane.focus", { pane });
  }

  async show(id, cx) {
    const tool = TOOLS[id];
    this.rememberPane();
    let address = null;
    if (tool.term) {
      const space = activeSpace();
      if (space && tool.term === "t") address = await ensureTab(space);
      else address = space ? live(termName(tool.term, space))?.address ?? null : null;
      setBlock(tool.child, address ? { terminal: address } : IDLE[tool.child]);
    }
    run("layout.select", { stack: tool.stack, child: tool.child });
    run("layout.show", { id: tool.panel });
    setShared("idea.last", id);
    if (address) {
      await cx.sleep(50);
      run("pane.focus", { terminal: address });
    }
  }

  async toggle(id, cx) {
    const tool = TOOLS[id];
    if (!this.isOpen(id)) return this.show(id, cx);
    // A shown terminal without the keyboard gets it; otherwise the tool closes.
    const address = find(layout(), tool.child)?.content?.terminal;
    if (address && focused()?.terminal !== address) { run("pane.focus", { terminal: address }); return; }
    run("layout.hide", { id: tool.panel });
    this.refocus();
  }

  hideActive() {
    const f = focused(), root = layout();
    const inDock = f?.pane === null && f.terminal && Object.values(TOOLS).some(t => t.term && find(root, t.child)?.content?.terminal === f.terminal);
    const last = inDock ? TOOLS.terminal : TOOLS[shared("idea.last")];
    if (last) run("layout.hide", { id: last.panel });
    this.refocus();
  }

  // Keys for the shown space's terminal tabs: new (default shell, or new-<shell>), next, prev, close.
  async termKey(what, cx) {
    const space = activeSpace();
    if (!space) return;
    const st = terms(space), i = st.tabs.findIndex(t => t.name === st.active);
    let req = null;
    if (what === "menu") {
      openOverlay({ mod: "idea-dockbar", kind: "dialog", width: 230, height: 76 + Object.keys(SHELLS).length * 54, props: { menu: "shells", space: space.id } });
      return;
    }
    if (what === "new") req = { op: "new", shell: defaultShell(shared) };
    else if (what.startsWith("new-")) req = { op: "new", shell: what.slice(4) };
    else if ((what === "next" || what === "prev") && st.tabs.length) {
      const j = (i + (what === "next" ? 1 : -1) + st.tabs.length) % st.tabs.length;
      req = { op: "select", name: st.tabs[j].name };
    } else if (what === "close" && st.active) req = { op: "close", name: st.active };
    if (!req) return;
    if (req.op !== "close") {
      run("layout.select", { stack: TOOLS.terminal.stack, child: TOOLS.terminal.child });
      run("layout.show", { id: TOOLS.terminal.panel });
      setShared("idea.last", "terminal");
    }
    await this.termRequest(cx, { ...req, space: space.id });
  }

  // The dock bar's terminal tabs: shared "idea.term.req" = {op: "new"|"select"|"close", space, shell?, name?}.
  async termRequest(cx, req = shared("idea.term.req")) {
    const space = spaces().find(s => s.id === req?.space);
    if (!space) return;
    const st = terms(space);
    if (req.op === "close") {
      const i = st.tabs.findIndex(t => t.name === req.name);
      if (i < 0) return;
      const tabs = st.tabs.filter(t => t.name !== req.name);
      const active = st.active === req.name ? (tabs[Math.min(i, tabs.length - 1)]?.name ?? null) : st.active;
      saveSpaceTerms(space, { ...st, tabs, active });
      if (live(req.name)) await hc(["kill", req.name]);
      if (!tabs.length) {
        setBlock("terminal", IDLE.terminal);
        run("layout.hide", { id: TOOLS.terminal.panel });
        this.refocus();
        return;
      }
    } else if (req.op === "new") saveSpaceTerms(space, addTab(st, space, SHELLS[req.shell] ? req.shell : defaultShell(shared)));
    else if (req.op === "select" && st.tabs.some(t => t.name === req.name)) saveSpaceTerms(space, { ...st, active: req.name });
    else return;
    if (activeSpace()?.id !== space.id) return;
    this.syncing = true;
    try {
      const address = await ensureTab(space);
      setBlock("terminal", { terminal: address });
      await cx.sleep(50);
      run("pane.focus", { terminal: address });
    } finally { this.syncing = false; }
  }

  // The Maven mod asks for a command line in the Run console: shared "idea.run" = {cwd, argv}.
  // Ctrl+Shift+F / Ctrl+Shift+N: the idea-search dialog over the folder shown (focused terminal, else Project's), in its git repo.
  search(mode) {
    const space = activeSpace();
    if (!space) return;
    const root = focused()?.cwd || shared("idea.project")?.[space.id]?.cwd || space.folder;
    if (!root) return notify({ title: "Recherche", body: "Cet espace n'a pas de dossier.", level: "warning" });
    openOverlay({ mod: "idea-search", kind: "dialog", width: 920, height: 660, props: { mode, root, on: space.machine ?? null } });
  }

  // idea-search's pick (or a diff's line): shared "idea.open.req" = {file, on, line, root, edit, n}. Opens it in a viewer tab
  // (one per file), at that line, and in its Editor when edit is set.
  async openFile(cx, req = shared("idea.open.req")) {
    if (!req?.file) return;
    const key = JSON.stringify([req.on ?? null, req.file]), before = focused()?.tab, all = shared("idea.viewer.tabs") ?? {}, tabs = {};
    for (const [id, v] of Object.entries(all)) if (v?.key && panes().some(p => p.tab === id && p.mod === "idea-viewer")) tabs[id] = v;
    setShared("idea.viewer.goto", { key, line: req.line ?? null, n: Date.now() });
    const open = Object.keys(tabs).find(id => tabs[id].key === key);
    if (open) return run("tab.select", { id: open });
    setShared("idea.viewer.tabs", tabs);
    run("tab.new", { name: req.file.split(/[\\/]/).pop(), mod: "idea-viewer", props: { file: req.file, on: req.on ?? null, line: req.line ?? null } });
    for (let i = 0; i < 40; i++) {
      const f = focused(), id = f?.tab;
      if (id && id !== before && panes().some(p => p.pane === f.pane && p.mod === "idea-viewer")) {
        return setShared("idea.viewer.tabs", { ...(shared("idea.viewer.tabs") ?? {}), [id]: { key, cwd: req.root, on: req.on ?? null } });
      }
      await cx.sleep(50);
    }
  }

  async runRequest(cx) {
    const req = shared("idea.run"), space = activeSpace();
    if (!req?.argv?.length || !space) return;
    const name = termName("r", space);
    if (live(name)) {
      await hc(["kill", name]);
      for (let i = 0; i < 40 && live(name); i++) await cx.sleep(50);
    }
    const address = await ensureTerm("r", space, req.cwd);
    setBlock("run", { terminal: address });
    run("layout.select", { stack: TOOLS.run.stack, child: "run" });
    run("layout.show", { id: TOOLS.run.panel });
    setShared("idea.last", "run");
    await cx.sleep(700); // Let the shell draw its prompt before typing.
    const [program, ...args] = req.argv;
    const line = window()?.platform === "windows" && !space.machine
      ? `& ${[program, ...args].map(quote).join(" ")}`
      : [program, ...args].map(shQuote).join(" ");
    const r = await hc(["send", address, line]);
    if (r.code !== 0) notify({ title: "Run", body: r.stderr.trim(), level: "error" });
  }

  button(id, t) {
    const tool = TOOLS[id], on = this.isOpen(id);
    return div().id(`tool-${id}`).size(30).flex_none().flex().items_center().justify_center().rounded(7)
      .bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
      .hover(s => s.bg(on ? t.selected : t.hover).text_color(t.foreground))
      .tooltip(`${tool.title} (${tool.key})`)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => cx.spawn(async (cx) => {
        try { await this.toggle(id, cx); }
        catch (e) { notify({ title: tool.title, body: String(e?.message ?? e), level: "error" }); }
        cx.notify();
      }))
      .child(svg(icon(id)).size(18));
  }

  render() {
    const t = theme(), side = props()?.side ?? "left";
    const ids = (group) => Object.keys(TOOLS).filter(id => TOOLS[id].side === side && TOOLS[id].group === group);
    return v_flex().id("root").size_full().items_center().py(6).gap(4).bg(t.chrome)
      .children(ids("top").map(id => this.button(id, t)))
      .child(div().flex_1())
      .children(ids("bottom").map(id => this.button(id, t)));
  }
}
