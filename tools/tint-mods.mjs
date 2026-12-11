// Usage: node tint-mods.mjs <herdr-app home>
// Herdr applies only the root's colors to mods for now, so the side panels can't get their own background.
// Copies the shipped files/changes/agents mods to idea-* copies whose theme() merges the block's props.colors.
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { join } from "node:path";

// Project: a click on a file opens it in a centre tab (mod idea-viewer) instead of the panel's preview.
// The same file reuses its tab while it is still open. Shared idea.viewer.tabs maps each viewer tab
// to the folder Project showed, so the tree stays on that folder while the viewer has the focus.
// Shared idea.project keeps each space's last terminal folder: other mod panes and idea-maven fall back to it.
function openInCentre(names, src) {
  const click = ": this.show(path, cx))", ret = "\n  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };";
  if (!src.includes(click) || !src.includes("\n  show(path, cx) {") || !src.includes(ret)) throw new Error("mods/files: code inattendu");
  for (const n of ["run", "shared", "setShared", "spaces", "panes", "focused"]) if (!new RegExp(`\\b${n}\\b`).test(names)) names += `, ${n}`;
  src = src.replace(ret, `
  const last = shared("idea.project") ?? {}, here = pane?.cwd || f?.cwd;
  if (here && space && (last[space.id]?.cwd !== here || last[space.id]?.on !== on)) setShared("idea.project", { ...last, [space.id]: { cwd: here, on } });
  const viewer = pane?.mod === "idea-viewer" ? shared("idea.viewer.tabs")?.[f.tab] : null;
  const keep = viewer ?? (!here && pane && !pane.terminal ? last[space?.id] : null);
  if (keep?.cwd) return { cwd: keep.cwd, on: keep.on, space: space?.id };${ret}`);
  // Project follows the file shown in the centre (like IntelliJ's "always select opened file"): its folders open,
  // the row is selected and scrolled into view. A click on a file selects its row too.
  const patches = [
    ['import { v_flex, h_flex, Editor, EditorState } from "gpui-base";', 'import { v_flex, h_flex, Editor, EditorState, ScrollHandle } from "gpui-base";'],
    ["    this.saved = new Map();\n", "    this.saved = new Map(); this.scroll = ScrollHandle.new(); this.selected = null;\n"],
    ["    else this.refreshIfDue(cx);\n", "    else this.refreshIfDue(cx);\n    this.reveal(cx);\n"],
    ["overflow_y_scrollbar().p(6).children(this.rows(\"\", 0, [], t))", "overflow_y_scrollbar().track_scroll(this.scroll).p(6).children(this.treeRows(t, cx))"],
    ["      out.push(h_flex().id(`file-${top}`)", "      if (!entry.dir && path === this.selected) this.selIndex = out.length;\n      out.push(h_flex().id(`file-${top}`)"],
    [".cursor_pointer().hover(s => s.bg(t.hover))\n        .on_click((_e, cx) => entry.dir ?", ".cursor_pointer().bg(!entry.dir && path === this.selected ? t.selected : \"#00000000\").hover(s => s.bg(!entry.dir && path === this.selected ? t.selected : t.hover))\n        .on_click((_e, cx) => entry.dir ?"],
    ["\n  show(path, cx) {", `
  treeRows(t, cx) {
    this.selIndex = -1;
    const rows = this.rows("", 0, [], t);
    if (this.wantScroll && this.selIndex >= 0 && !this.pending.size) {
      this.wantScroll = false;
      this.scroll.scroll_to_item(this.selIndex);
      cx.spawn(async cx => { await cx.sleep(150); this.scroll.scroll_to_item(this.selIndex); });
    }
    return rows;
  }

  reveal(cx) {
    const f = focused(), pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
    const v = pane?.mod === "idea-viewer" ? shared("idea.viewer.tabs")?.[f.tab] : null;
    if (!v?.key || !this.root || v.cwd !== this.root) return;
    const id = \`\${f.tab}|\${v.key}\`;
    if (id === this.revealed) return;
    const norm = s => s.replace(/\\\\/g, "/"), root = norm(this.root).replace(/\\/$/, ""), file = norm(JSON.parse(v.key)[1]);
    if (!file.toLowerCase().startsWith(root.toLowerCase() + "/")) return;
    this.revealed = id;
    const parts = file.slice(root.length + 1).split("/");
    this.selected = parts.join("/"); this.wantScroll = true;
    for (let i = 1; i < parts.length; i++) {
      const path = parts.slice(0, i).join("/");
      if (this.folders.has(path)) continue;
      this.folders.add(path);
      if (this.entries.has(path) || this.pending.has(path)) continue;
      const context = this.context;
      this.pending.add(path);
      cx.spawn(async cx => {
        try { await this.loadFolder(path, context); this.compact(path, cx); }
        catch (e) { if (this.current(context)) this.error = String(e); }
        finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
      });
    }
  }

  show(path, cx) {`],
  ];
  src = src.replace(/\r\n/g, "\n");
  for (const [a, b] of patches) {
    if (!src.includes(a)) throw new Error(`mods/files: code inattendu (reveal): ${a.slice(0, 50)}`);
    src = src.replace(a, () => b);
  }
  src = src.replace(click,   ": this.open(path, cx))").replace("\n  show(path, cx) {", `
    open(path, cx) {
    this.selected = path;
    const root = this.root, on = this.on, file = \`\${root}/\${path}\`, key = JSON.stringify([on, file]);
    const before = focused()?.tab, all = shared("idea.viewer.tabs") ?? {}, tabs = {};
    for (const [id, v] of Object.entries(all)) if (v?.key && panes().some(p => p.tab === id && p.mod === "idea-viewer")) tabs[id] = v;
    const open = Object.keys(tabs).find(id => tabs[id].key === key);
    if (open) return run("tab.select", { id: open });
    setShared("idea.viewer.tabs", tabs);
    run("tab.new", { name: path.split("/").pop(), mod: "idea-viewer", props: { file, on } });
    // The new tab gets the focus a few frames later.
    cx.spawn(async cx => {
      for (let i = 0; i < 40; i++) {
        const f = focused(), id = f?.tab;
        if (id && id !== before && panes().some(p => p.pane === f.pane && p.mod === "idea-viewer")) {
          setShared("idea.viewer.tabs", { ...(shared("idea.viewer.tabs") ?? {}), [id]: { key, cwd: root, on } });
          return cx.notify();
        }
        await cx.sleep(50);
      }
    });
  }

  show(path, cx) {`);
  return { names, src };
}

// Project: IDE-like icons. Files get a colored badge by type, src/*/java (or kotlin...) roots and resources
// are tinted, and folders under them are packages whose single-folder chains open and show as com.example.app.
const ICONS = `
const SOURCES = /(^|\\/)src\\/[^/]+\\/(java|kotlin|groovy|scala)$/;
const isPackage = (path) => /(^|\\/)src\\/[^/]+\\/(java|kotlin|groovy|scala)\\/./.test(path);
const BADGES = {
  "pom.xml": ["m", "#e05555"], dockerfile: ["D", "#2496ed"], gitignore: ["G", "#e0714c"], gitattributes: ["G", "#e0714c"],
  java: ["C", "#548af7", 7], kt: ["K", "#b877db"], kts: ["K", "#b877db"], groovy: ["G", "#4fa8a8"], gradle: ["G", "#4fa8a8"],
  xml: ["<>", "#e08855"], xsd: ["<>", "#e08855"], xsl: ["<>", "#e08855"], xslt: ["<>", "#e08855"], wsdl: ["<>", "#e08855"],
  html: ["<>", "#e3794b"], htm: ["<>", "#e3794b"], css: ["#", "#5c8fd6"], scss: ["#", "#c6538c"],
  json: ["J", "#d6ae58"], yml: ["Y", "#d36ba3"], yaml: ["Y", "#d36ba3"], toml: ["T", "#9aa0a6"],
  properties: ["P", "#9aa0a6"], conf: ["P", "#9aa0a6"], cfg: ["P", "#9aa0a6"], ini: ["P", "#9aa0a6"], env: ["P", "#9aa0a6"],
  sql: ["S", "#36b6c6"], md: ["M", "#8a9bb0"], adoc: ["A", "#8a9bb0"], txt: ["T", "#8a9bb0"], log: ["L", "#8a9bb0"], csv: [",", "#5fb865"],
  sh: [">", "#5fb865"], bash: [">", "#5fb865"], bat: [">", "#5fb865"], cmd: [">", "#5fb865"], ps1: [">", "#5fb865"],
  js: ["JS", "#e8c547"], mjs: ["JS", "#e8c547"], ts: ["TS", "#3d7cd6"], py: ["Py", "#4b8bbe"],
  jar: ["Z", "#9aa0a6"], war: ["Z", "#9aa0a6"], zip: ["Z", "#9aa0a6"], gz: ["Z", "#9aa0a6"],
  png: ["I", "#5cb8a8"], jpg: ["I", "#5cb8a8"], gif: ["I", "#5cb8a8"], svg: ["I", "#5cb8a8"], pdf: ["P", "#e05555"],
};
function fileIcon(name, t) {
  const lower = name.toLowerCase(), dot = lower.lastIndexOf(".");
  const b = ((dot > 0 || lower === "dockerfile") && BADGES[lower]) || (dot >= 0 ? BADGES[lower.slice(dot + 1)] : null);
  if (!b) return svg("mods/files/file.svg").size(14).flex_none().text_color(t.muted);
  const [label, color, radius = 3] = b;
  return h_flex().size(14).flex_none().rounded(radius).bg(color).items_center().justify_center()
    .text_size(label.length > 1 ? 7 : 9).font_semibold().text_color(t.background).child(label);
}
function folderIcon(path, pkg, t) {
  const color = SOURCES.test(path) ? (/(^|\\/)src\\/test\\//.test(path) ? "#5fb865" : "#548af7")
    : /(^|\\/)src\\/[^/]+\\/resources$/.test(path) ? "#d6ae58" : /(^|\\/)(target|node_modules)$/.test(path) ? t.dim : t.muted;
  return svg(pkg ? "mods/idea-stripe/icons/package.svg" : "mods/files/folder.svg").size(14).flex_none().text_color(color);
}
`;
const ROWS = `
  compact(path, cx) {
    const e = this.entries.get(path), child = e?.length === 1 && e[0].dir ? \`\${path}/\${e[0].name}\` : null;
    if (child && (isPackage(path) || SOURCES.test(path)) && !this.folders.has(child)) this.toggle(child, cx);
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const top = prefix ? \`\${prefix}/\${entry.name}\` : entry.name, open = this.folders.has(top), pkg = entry.dir && isPackage(top);
      let path = top, label = entry.dir ? entry.name : entry.name.replace(/\\.java$/, "");
      if (pkg && open) for (let e = this.entries.get(path); e?.length === 1 && e[0].dir && this.folders.has(\`\${path}/\${e[0].name}\`); e = this.entries.get(path)) {
        path = \`\${path}/\${e[0].name}\`; label += \`.\${e[0].name}\`;
      }
      const mark = this.marks[\`\${this.root}/\${path}\`];
      out.push(h_flex().id(\`file-\${top}\`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => entry.dir ? this.toggle(top, cx) : this.show(path, cx))
        .child(entry.dir ? svg(\`mods/files/chevron-\${open ? "down" : "right"}.svg\`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(entry.dir ? folderIcon(top, pkg, t) : fileIcon(entry.name, t))
        .child(div().flex_1().min_w(0).truncate().child(label))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }
`;
function ideaIcons(src) {
  const start = src.indexOf("\n  rows(prefix, depth, out, t) {"), end = src.indexOf("\n  render(cx) {");
  const load = "try { await this.loadFolder(path, context); }", cls = "\nexport default class Files extends View {";
  if (start < 0 || end < start || !src.includes(load) || !src.includes(cls) || !/\bh_flex\b/.test(src)) throw new Error("mods/files: code inattendu (icones)");
  src = src.replace(load, "try { await this.loadFolder(path, context); this.compact(path, cx); }").replace(cls, `${ICONS}${cls}`);
  const from = src.indexOf("\n  rows(prefix, depth, out, t) {"), to = src.indexOf("\n  render(cx) {");
  return src.slice(0, from) + ROWS + src.slice(to);
}

const home = process.argv[2];
for (const name of ["files", "changes", "agents"]) {
  const from = join(home, "mods", name), to = join(home, "mods", `idea-${name}`);
  let src = readFileSync(join(from, "main.js"), "utf8");
  const imp = src.match(/^import \{([^}]*)\} from "herdr";$/m);
  if (!imp || !/\btheme\b/.test(imp[1])) throw new Error(`mods/${name}: import herdr inattendu`);
  let names = imp[1].replace(/\btheme\b/, "theme as herdrTheme");
  if (!/\bprops\b/.test(names)) names += ", props";
  if (name === "files") ({ names, src } = openInCentre(names, ideaIcons(src)));
  src = src.replace(imp[0], `import {${names}} from "herdr";\nconst theme = () => { const p = props(); return { ...herdrTheme(), ...(p?.tint && { background: p.tint, chrome: p.tint }), ...p?.colors }; };`);
  mkdirSync(to, { recursive: true });
  writeFileSync(join(to, "main.js"), `// Generated by herdr-idea-layout/tools/tint-mods.mjs from mods/${name}. Do not edit.\n${src}`);
  copyFileSync(join(from, "mod.json"), join(to, "mod.json"));
}

// Top bar tabs: switching space may show that space's remembered tool, but never hides the left panel.
// // No Files button at the right: the left stripe already has it.
// No tabs at all: idea-pane shows every tab (Copilot / terminals and files) above the centre pane, with the +.
// The left panel follows the active tab: a file tab shows Project (files), an agent tab shows Agents.
{
  const from = join(home, "mods", "tabs"), to = join(home, "mods", "idea-tabs");
  const hide = `\n          else run("layout.hide", { id: "panel" });`;
  const plus = `        .children(shown.map(item)))
      .child(button("tab-new", "+", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })))`;
  let src = readFileSync(join(from, "main.js"), "utf8").replace(/\r\n/g, "\n");
  const files = `\n      .when(enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))`;
  const shown = "const shown = space?.tabs ?? [];";
  const right = `        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay(`;
  if (!src.includes(right) || !src.includes(hide) || !src.includes(shown) || !src.includes(plus) || !src.includes(files) || !src.includes("const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;")) throw new Error("mods/tabs: code inattendu");
  src = src.replace(hide, "").replace(files, "").replace(shown, `const FILE_MODS = new Set(["idea-viewer", "idea-commit", "idea-database"]), all = panes();
    const shown = [];`).replace("const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;",
    "const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : now;")
    .replace(right, `        .on_mouse_down("middle", (_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); })
${right}`)
    .replace(plus, `        .children(shown.map(item)))`)
    .replace("    this.syncPanel(space, panel, body, enabled);", "    this.syncPanel(space, panel, body, enabled);\n    this.followTab(space, all, body, FILE_MODS);")
    .replace("  render() {\n    const t = theme();", `  // A new active tab picks the left panel: files for a file tab, Agents for an agent tab. A space switch keeps its own choice.
  followTab(space, all, body, FILE_MODS) {
    const tab = space?.tabs.find(x => x.active);
    if (!tab) return;
    if (this.followSpace !== space.id) { this.followSpace = space.id; this.followTabId = tab.id; return; }
    if (this.followTabId === tab.id) return;
    this.followTabId = tab.id;
    const ps = all.filter(p => p.tab === tab.id);
    const want = !ps.length ? null : ps.every(p => FILE_MODS.has(p.mod)) ? "files" : ps.some(p => p.program?.agent) ? "agents" : null;
    if (want && body?.active !== want) run("layout.select", { stack: "panel-body", child: want });
  }

  render() {
    const t = theme();`);
  mkdirSync(to, { recursive: true });
  writeFileSync(join(to, "main.js"), `// Generated by herdr-idea-layout/tools/tint-mods.mjs from mods/tabs. Do not edit.\n${src}`);
  copyFileSync(join(from, "mod.json"), join(to, "mod.json"));
}

// The + menu: on Windows, a Git Bash row under Terminal (Git for Windows' bash, found from `git --exec-path`).
{
  const from = join(home, "mods", "new-menu"), to = join(home, "mods", "idea-new-menu");
  let src = readFileSync(join(from, "main.js"), "utf8").replace(/\r\n/g, "\n");
  const imp = `import { theme, spaces, panes, knownAgents, run, openOverlay, closeOverlay, props, window, keys, shared, setShared } from "herdr";`;
  const focus = "    this.handle.focus();\n";
  const height = "h(Math.min(491, 167 + ";
  const terminal = `.child(this.row("terminal", svg("icons/shell.svg").size(14), "Terminal", () => run("tab.new", { space: space?.id }), shortcut("tab.new")))`;
  if (![imp, focus, height, terminal].every(s => src.includes(s))) throw new Error("mods/new-menu: code inattendu");
  src = src.replace(imp, imp.replace("setShared }", "setShared, exec }"))
    .replace(focus, `${focus}    if (!machine && window()?.platform === "windows") cx.spawn(async cx => {
      const r = await exec("git", ["--exec-path"]).catch(() => null);
      if (r?.code === 0) { this.bash = r.stdout.trim().replace(/[\\\\/]mingw64[\\\\/]libexec[\\\\/]git-core$/i, "") + "/bin/bash.exe"; cx.notify(); }
    });
`)
    .replace(height, "h(Math.min(522, 167 + (this.bash ? 31 : 0) + ")
    .replace(terminal, `${terminal}
      .when(Boolean(this.bash), el => el.child(this.row("git-bash", image("mods/idea-stripe/icons/git-bash.svg").size(14), "Git Bash", () => run("tab.new", { space: space?.id, name: "Git Bash", argv: [this.bash, "--login", "-i"] }))))`);
  mkdirSync(to, { recursive: true });
  writeFileSync(join(to, "main.js"), `// Generated by herdr-idea-layout/tools/tint-mods.mjs from mods/new-menu. Do not edit.\n${src}`);
  copyFileSync(join(from, "mod.json"), join(to, "mod.json"));
}

// The status bar without the palette hint: idea-usage draws it, right after the AI credits chip.
{
  const from = join(home, "mods", "workspace-status"), to = join(home, "mods", "idea-workspace-status");
  const palette = `
      .child(div().id("palette").text_color(t.dim).on_click(() => run("app.palette")).child(this.hint(t)));`;
  let src = readFileSync(join(from, "main.js"), "utf8").replace(/\r\n/g, "\n");
  if (!src.includes(palette)) throw new Error("mods/workspace-status: code inattendu");
  src = src.replace(palette, ";");
  mkdirSync(to, { recursive: true });
  writeFileSync(join(to, "main.js"), `// Generated by herdr-idea-layout/tools/tint-mods.mjs from mods/workspace-status. Do not edit.\n${src}`);
  copyFileSync(join(from, "mod.json"), join(to, "mod.json"));
}