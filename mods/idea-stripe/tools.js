// The tool windows. Every tool shows one child of a layout stack;
// `term` tools put a live terminal (one per space) in that child: "t" a shell, "r" the Run console.
export const TOOLS = {
  agents:   { side: "left",  group: "top",    title: "Agents",   key: "Alt+8",       panel: "panel",       stack: "panel-body",       child: "agents" },
  project:  { side: "left",  group: "top",    title: "Project",  key: "Alt+1",       panel: "panel",       stack: "panel-body",       child: "files" },
  run:      { side: "left",  group: "bottom", title: "Run",      key: "Alt+4",       panel: "idea-bottom", stack: "idea-bottom-body", child: "run", term: "r" },
  terminal: { side: "left",  group: "bottom", title: "Terminal", key: "Alt+F12",     panel: "idea-bottom", stack: "idea-bottom-body", child: "terminal", term: "t" },
  git:      { side: "left",  group: "bottom", title: "Git",      key: "Alt+9",       panel: "idea-bottom", stack: "idea-bottom-body", child: "git" },
  dbconsole: { side: "left", group: "bottom", title: "Console SQL", key: "Alt+Shift+Q", panel: "idea-bottom", stack: "idea-bottom-body", child: "dbconsole" },
  commit:   { side: "right", group: "top",    title: "Commit",   key: "Alt+0",       panel: "idea-right",  stack: "idea-right-body",  child: "commit" },
  maven:    { side: "right", group: "top",    title: "Maven",    key: "Alt+Shift+M", panel: "idea-right",  stack: "idea-right-body",  child: "maven" },
  database: { side: "right", group: "top",    title: "Database", key: "Alt+Shift+D", panel: "idea-right",  stack: "idea-right-body",  child: "database" },
};

// What a terminal child shows while it has no live terminal (also what the shared layout file holds).
export const IDLE = {
  terminal: { mod: "idea-placeholder", props: { title: "Terminal", icon: "terminal", text: "Ouverture du terminal…" } },
  run: { mod: "idea-placeholder", props: { title: "Run", icon: "run", text: "Rien n'a encore été lancé. Double-cliquez un goal dans Maven." } },
};

export const icon = (name) => `mods/idea-stripe/icons/${name}.svg`;

// Shells the Terminal tool can open in a tab. "bash" is Git for Windows' bash, found from `git --exec-path`;
// no argv is the machine's default shell (PowerShell 7 when available on Windows).
export const SHELLS = {
  bash: { title: "Git Bash" },
  pwsh: { title: "PowerShell", argv: [] },
  cmd: { title: "Cmd", argv: ["cmd.exe"] },
};
export const DEFAULT_SHELL = "bash";
export const defaultShell = (shared) => SHELLS[shared("idea.term.default")] ? shared("idea.term.default") : DEFAULT_SHELL;

// The Terminal tool's tabs, per space: shared "idea.terms"[space id] = {tabs: [{name, shell, address?}], active, next}.
// A tab without an address is started by idea-stripe the next time it is shown.
export const spaceKey = (space) => space.id.replace(/^.*\//, "").replace(/[^a-z0-9]/gi, "").toLowerCase().slice(-20);
export const termsOf = (shared, space) => shared("idea.terms")?.[space.id] ?? { tabs: [], active: null, next: 1 };
export function saveTerms(shared, setShared, spaces, space, st) {
  const ids = new Set(spaces().map(s => s.id)), all = {};
  for (const [id, v] of Object.entries(shared("idea.terms") ?? {})) if (ids.has(id)) all[id] = v;
  setShared("idea.terms", { ...all, [space.id]: st });
}
export function addTab(st, space, shell) {
  const n = st.next ?? 1, name = `idea-t${n}-${spaceKey(space)}`;
  return { tabs: [...st.tabs, { name, shell }], active: name, next: n + 1 };
}
