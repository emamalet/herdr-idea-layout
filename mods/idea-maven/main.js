// Maven tool window: profiles, every module's lifecycle and plugin goals.
// Double-click (or ▶) runs the selection in the dock's Run console, with mvnw when the project has one.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, panes, focused, shared, exec, readTextFile, theme as herdrTheme, window, setShared, run, notify, nextCommand, checking, props } from "herdr";
// Herdr gives mods only the root's colors for now: the layout block can override some in props.colors.
const theme = () => { const p = props(); return { ...herdrTheme(), ...(p?.tint && { background: p.tint, chrome: p.tint }), ...p?.colors }; };

const icon = (name) => `mods/idea-stripe/icons/${name}.svg`;
const chevron = (open) => `mods/files/chevron-${open ? "down" : "right"}.svg`;
const LIFECYCLE = ["clean", "validate", "compile", "test", "package", "verify", "install", "site", "deploy"];
const DEFAULTS = {
  jar: ["clean", "resources", "compiler", "surefire", "jar", "install", "deploy", "site"],
  war: ["clean", "resources", "compiler", "surefire", "war", "install", "deploy", "site"],
  "maven-plugin": ["clean", "resources", "compiler", "surefire", "jar", "plugin", "install", "deploy", "site"],
  pom: ["clean", "install", "deploy", "site"],
};
const GOALS = {
  clean: ["clean"], resources: ["resources", "testResources", "copy-resources"], compiler: ["compile", "testCompile"],
  surefire: ["test"], failsafe: ["integration-test", "verify"], jar: ["jar", "test-jar"], war: ["war", "exploded"],
  install: ["install", "install-file"], deploy: ["deploy", "deploy-file"], site: ["site", "deploy", "run", "stage"],
  dependency: ["tree", "analyze", "resolve", "copy-dependencies", "purge-local-repository"],
  "spring-boot": ["run", "start", "stop", "repackage", "build-image", "build-info"], exec: ["exec", "java"],
  versions: ["display-dependency-updates", "display-plugin-updates", "set"], enforcer: ["enforce", "display-info"],
  source: ["jar", "jar-no-fork"], javadoc: ["javadoc", "jar"], jacoco: ["prepare-agent", "report", "check"],
  flyway: ["migrate", "info", "validate", "clean", "repair"], assembly: ["single"], shade: ["shade"],
  antrun: ["run"], help: ["effective-pom", "describe"], plugin: ["descriptor", "helpmojo"],
};

// A small XML reader for pom.xml: elements and their text, nothing else.
function parseXml(text) {
  const root = { name: "#root", children: [], text: "" }, stack = [root];
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/\s*([\w:.-]+)\s*>|<\s*([\w:.-]+)((?:\s[^>]*?)?)\s*(\/?)>|([^<]+)/g;
  for (const m of text.matchAll(re)) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.text += m[1];
    else if (m[2]) { if (stack.length > 1) stack.pop(); }
    else if (m[3]) { const node = { name: m[3].replace(/^.*:/, ""), children: [], text: "" }; top.children.push(node); if (!m[5]) stack.push(node); }
    else if (m[6]) top.text += m[6];
  }
  return root;
}
const kids = (node, name) => (node?.children ?? []).filter(c => c.name === name);
const kid = (node, name) => kids(node, name)[0] ?? null;
const text = (node, name) => kid(node, name)?.text.trim().replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&") || null;
const prefix = (artifactId) => artifactId.match(/^maven-(.+)-plugin$/)?.[1] ?? artifactId.match(/^(.+)-maven-plugin$/)?.[1] ?? artifactId;
const join = (dir, rel) => `${dir.replace(/[\\/]+$/, "")}/${rel}`;

function load(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback; } catch { return fallback; }
}

export default class Maven extends View {
  init(_props, cx) {
    this.projects = []; this.profiles = []; this.open = new Set(); this.selection = [];
    this.options = load("options", { offline: false, skipTests: false });
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "execute") this.execute();
        else if (cmd === "reload") this.reload(cx);
        cx.notify();
      }
    });
  }

  // The project shown: the focused terminal's folder, else the file viewer's or the space's last terminal folder (idea-files).
  folder() {
    const space = spaces().find(s => s.active), f = focused();
    if (!space) return null;
    const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null, here = pane?.cwd || f?.cwd;
    const keep = here ? null : (pane?.mod === "idea-viewer" && shared("idea.viewer.tabs")?.[f.tab]) || shared("idea.project")?.[space.id];
    return { machine: keep?.on ?? space.machine, folder: here || keep?.cwd || space.folder };
  }

  async findRoot(space) {
    const on = space.machine ?? null;
    const top = space.folder ? await exec("git", ["rev-parse", "--show-toplevel"], { cwd: space.folder, on }).catch(() => null) : null;
    const dir = top?.code === 0 ? top.stdout.trim() : null;
    if (dir && await readTextFile(join(dir, "pom.xml"), { on }) !== null) return dir;
    if (space.folder && await readTextFile(join(space.folder, "pom.xml"), { on }) !== null) return space.folder;
    return null;
  }

  async loadProject(dir, rel, depth, on, out, profiles) {
    if (out.length > 200 || depth > 8) return;
    const pomText = await readTextFile(join(dir, "pom.xml"), { on });
    if (pomText === null) return;
    const p = kid(parseXml(pomText), "project");
    if (!p) return;
    const artifactId = text(p, "artifactId") ?? rel ?? "project";
    const packaging = text(p, "packaging") ?? "jar";
    const declared = new Map();
    const addPlugins = (build) => {
      for (const pl of kids(kid(build, "plugins"), "plugin")) {
        const a = text(pl, "artifactId");
        if (!a) continue;
        const goals = new Set(declared.get(a)?.goals ?? []);
        for (const ex of kids(kid(pl, "executions"), "execution")) for (const g of kids(kid(ex, "goals"), "goal")) goals.add(g.text.trim());
        declared.set(a, { groupId: text(pl, "groupId") ?? "org.apache.maven.plugins", artifactId: a, goals: [...goals] });
      }
    };
    addPlugins(kid(p, "build"));
    const modules = kids(kid(p, "modules"), "module").map(m => m.text.trim());
    const repos = [...kids(kid(p, "repositories"), "repository"), ...kids(kid(p, "pluginRepositories"), "pluginRepository")]
      .map(r => ({ id: text(r, "id") ?? text(r, "url") ?? "?", url: text(r, "url") ?? "" }));
    for (const pr of kids(kid(p, "profiles"), "profile")) {
      const id = text(pr, "id");
      if (id && !profiles.some(x => x.id === id)) profiles.push({ id, byDefault: text(kid(pr, "activation"), "activeByDefault") === "true" });
      for (const m of kids(kid(pr, "modules"), "module")) if (!modules.includes(m.text.trim())) modules.push(m.text.trim());
    }
    const byPrefix = new Map();
    for (const d of DEFAULTS[packaging] ?? DEFAULTS.jar) byPrefix.set(d, { prefix: d, goals: GOALS[d] ?? [] });
    for (const d of declared.values()) {
      const px = prefix(d.artifactId), have = byPrefix.get(px);
      byPrefix.set(px, { prefix: px, artifactId: d.artifactId, goals: [...new Set([...(have?.goals ?? []), ...(GOALS[px] ?? []), ...d.goals])].filter(Boolean) });
    }
    for (const pl of byPrefix.values()) if (!pl.goals.length) pl.goals = ["help"];
    out.push({ key: rel || ".", dir, rel, depth, name: text(p, "name") || artifactId, artifactId, packaging, repos,
      plugins: [...byPrefix.values()].sort((a, b) => a.prefix.localeCompare(b.prefix)) });
    for (const m of modules) await this.loadProject(join(dir, m), rel ? `${rel}/${m}` : m, depth + 1, on, out, profiles);
  }

  reload(cx) {
    const space = this.folder();
    this.key = space ? `${space.machine ?? ""}|${space.folder}` : null;
    this.loading = true; this.error = null;
    const key = this.key;
    cx.spawn(async (cx) => {
      try {
        const on = space?.machine ?? null;
        const root = space ? await this.findRoot(space) : null;
        if (key !== this.key) return;
        this.root = root; this.on = on; this.projects = []; this.profiles = [];
        if (!root) { this.error = "Aucun pom.xml dans le projet"; return; }
        const projects = [], profiles = [];
        await this.loadProject(root, "", 0, on, projects, profiles);
        if (key !== this.key) return;
        this.projects = projects; this.profiles = profiles;
        this.selectedProfiles = new Set(load(`profiles:${root}`, profiles.filter(p => p.byDefault).map(p => p.id)));
        const wrapper = window()?.platform === "windows" && !on ? "mvnw.cmd" : "mvnw";
        this.mvnw = await readTextFile(join(root, wrapper), { on }) !== null ? join(root, wrapper) : null;
        this.runs = load(`runs:${root}`, []);
        if (!this.open.size && projects[0]) this.open.add(projects[0].key);
      } catch (e) { this.error = String(e?.message ?? e); }
      finally { if (key === this.key) this.loading = false; cx.notify(); }
    });
  }

  saveOptions() {
    localStorage.setItem("options", JSON.stringify(this.options));
    if (this.root) localStorage.setItem(`profiles:${this.root}`, JSON.stringify([...this.selectedProfiles]));
  }

  pick(project, goal, e, cx) {
    const add = e?.modifiers?.control || e?.modifiers?.platform;
    if (add && this.selection.length && this.selection[0].project === project.key) {
      const i = this.selection.findIndex(s => s.goal === goal);
      if (i >= 0) this.selection.splice(i, 1); else this.selection.push({ project: project.key, goal });
    } else this.selection = [{ project: project.key, goal }];
    if (e?.click_count >= 2 && !add) this.execute();
    cx.notify();
  }

  execute() {
    if (!this.selection.length || !this.root) return;
    const project = this.projects.find(p => p.key === this.selection[0].project);
    const goals = this.selection.map(s => s.goal);
    const done = { project: project?.key ?? ".", goals };
    this.runs = [done, ...(this.runs ?? []).filter(r => r.project !== done.project || r.goals.join(" ") !== goals.join(" "))].slice(0, 15);
    localStorage.setItem(`runs:${this.root}`, JSON.stringify(this.runs));
    const argv = [this.mvnw ?? "mvn", ...goals];
    if (project?.rel) argv.push("-f", `${project.rel}/pom.xml`);
    if (this.selectedProfiles?.size) argv.push("-P", [...this.selectedProfiles].join(","));
    if (this.options.offline) argv.push("-o");
    if (this.options.skipTests) argv.push("-DskipTests");
    setShared("idea.run", { cwd: this.root, argv, label: `${project?.name ?? ""} [${goals.join(" ")}]` });
    run("idea-stripe.run-request");
  }

  // ---- rendering ----

  tool(id, name, tip, on, onClick, t) {
    return div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(5)
      .bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
      .hover(s => s.bg(on ? t.selected : t.hover).text_color(t.foreground)).tooltip(tip)
      .on_click(onClick).child(svg(icon(name)).size(15));
  }

  row(id, depth, opts, t) {
    const { open, iconName, badge, iconColor, label, hint, selected, onClick, tip, strike } = opts;
    return h_flex().id(id).h(24).flex_none().pl(6 + depth * 16).pr(8).gap(6).items_center().rounded(5).cursor_pointer()
      .bg(selected ? t.selected : t.chrome).hover(s => s.bg(selected ? t.selected : t.hover))
      .when(Boolean(tip), el => el.tooltip(tip))
      .on_click(onClick ?? (() => {}))
      .child(open === undefined ? div().w(11).flex_none() : svg(chevron(open)).size(11).flex_none().text_color(t.dim))
      .when(Boolean(iconName), el => el.child(this.icon(iconName, badge, iconColor, t)))
      .child(div().flex_none().whitespace_nowrap().text_color(strike ? t.dim : t.foreground).when(Boolean(strike), el => el.line_through()).child(label))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(hint || ""));
  }

  // Icon: a base glyph with an optional small blue badge (gear, check) in its bottom-right corner.
  icon(name, badge, color, t) {
    const blue = t.ansi4 ?? t.accent;
    return div().size(16).flex_none().relative()
      .child(svg(icon(name)).size(15).text_color(color === "blue" ? blue : t.muted))
      .when(Boolean(badge), el => el.child(div().absolute().right(-2).bottom(-2).size(10).rounded(5).bg(t.chrome).flex().items_center().justify_center()
        .child(svg(icon(badge)).size(9).text_color(blue))));
  }

  toggleOpen(key, cx) { if (this.open.has(key)) this.open.delete(key); else this.open.add(key); cx.notify(); }

  goalRow(project, goal, label, depth, t) {
    const selected = this.selection.some(s => s.project === project.key && s.goal === goal);
    return this.row(`g-${project.key}-${goal}`, depth, { iconName: "cog", label, selected, strike: goal === "test" && this.options.skipTests, tip: `mvn ${goal} · double-clic pour lancer, Ctrl+clic pour en choisir plusieurs`,
      onClick: (e, cx) => this.pick(project, goal, e, cx) }, t);
  }

  tree(t) {
    const out = [];
    if (this.profiles.length) {
      const open = this.open.has("#profiles");
      out.push(this.row("profiles", 0, { open, iconName: "folder", badge: "check", label: "Profiles", onClick: (_e, cx) => this.toggleOpen("#profiles", cx) }, t));
      if (open) for (const pr of this.profiles) {
        const on = this.selectedProfiles.has(pr.id);
        out.push(h_flex().id(`pr-${pr.id}`).h(24).flex_none().pl(6 + 16 + 17).pr(8).gap(7).items_center().rounded(5).cursor_pointer().hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { if (on) this.selectedProfiles.delete(pr.id); else this.selectedProfiles.add(pr.id); this.saveOptions(); cx.notify(); })
          .child(div().size(14).flex_none().flex().items_center().justify_center().rounded(3).border_1().border_color(on ? t.accent : t.input).bg(on ? t.accent : t.background)
            .when(on, el => el.child(svg(icon("check")).size(11).text_color(t.accent_foreground))))
          .child(div().flex_1().min_w(0).truncate().child(pr.id)));
      }
    }
    let hiddenBelow = Infinity;
    for (const p of this.projects) {
      if (p.depth > hiddenBelow) continue;
      hiddenBelow = Infinity;
      const open = this.open.has(p.key);
      out.push(this.row(`p-${p.key}`, p.depth, { open, iconName: "maven-module", iconColor: "blue", label: p.name, tip: p.rel || p.dir, onClick: (_e, cx) => this.toggleOpen(p.key, cx) }, t));
      if (!open) { hiddenBelow = p.depth; continue; }
      const d = p.depth + 1, node = (k, label, iconName, badge, children) => {
        const ok = `${p.key}#${k}`, o = this.open.has(ok);
        out.push(this.row(`${k}-${p.key}`, d, { open: o, iconName, badge, label, onClick: (_e, cx) => this.toggleOpen(ok, cx) }, t));
        if (o) children();
      };
      node("lifecycle", "Lifecycle", "folder", "cog", () => { for (const phase of LIFECYCLE) out.push(this.goalRow(p, phase, phase, d + 1, t)); });
      node("plugins", "Plugins", "folder", "cog", () => {
        for (const pl of p.plugins) {
          const k = `${p.key}#plugin:${pl.prefix}`, po = this.open.has(k);
          out.push(this.row(`pg-${k}`, d + 1, { open: po, iconName: "plugin", label: pl.prefix, hint: pl.artifactId && pl.artifactId !== pl.prefix ? pl.artifactId : null, onClick: (_e, cx) => this.toggleOpen(k, cx) }, t));
          if (po) for (const g of pl.goals) out.push(this.goalRow(p, `${pl.prefix}:${g}`, `${pl.prefix}:${g}`, d + 2, t));
        }
      });
      const runs = (this.runs ?? []).filter(r => r.project === p.key);
      if (runs.length) node("runs", "Run Configurations", "cog", null, () => {
        for (const r of runs) out.push(this.row(`rc-${p.key}-${r.goals.join("_")}`, d + 1, { iconName: "run", label: `${p.name} [${r.goals.join(" ")}]`,
          tip: "Double-clic pour relancer", onClick: (e, cx) => { if (e?.click_count >= 2) { this.selection = r.goals.map(goal => ({ project: p.key, goal })); this.execute(); cx.notify(); } } }, t));
      });
      if (p.repos.length) node("repos", "Repositories", "folder", null, () => {
        for (const r of p.repos) out.push(this.row(`rp-${p.key}-${r.id}`, d + 1, { iconName: "repository", label: r.id, hint: r.url, tip: r.url }, t));
      });
    }    return out;
  }

  render(cx) {
    const space = this.folder(), key = space ? `${space.machine ?? ""}|${space.folder}` : null;
    if (key !== this.key) this.reload(cx);
    const t = theme(), o = this.options;
    const flip = (name) => (_e, cx) => { o[name] = !o[name]; this.saveOptions(); cx.notify(); };
    return v_flex().id("maven").size_full().min_h(0).bg(t.chrome).text_color(t.foreground).text_size(12.5)
      .child(h_flex().h(36).flex_none().px(10).items_center().child(div().font_semibold().child("Maven"))
        .child(div().flex_1().min_w(0).pl(8).truncate().text_size(11).text_color(t.dim).child(this.mvnw ? "mvnw" : this.root ? "mvn" : "")))
      .child(h_flex().h(32).flex_none().px(6).gap(2).items_center().border_b(1).border_color(t.border)
        .child(this.tool("mvn-reload", "refresh", "Recharger les projets Maven", false, (_e, cx) => this.reload(cx), t))
        .child(this.tool("mvn-run", "execute", "Lancer la sélection", false, () => this.execute(), t))
        .child(div().w(1).h(16).mx(4).bg(t.border))
        .child(this.tool("mvn-offline", "offline", `Mode offline (-o) : ${o.offline ? "activé" : "désactivé"}`, o.offline, flip("offline"), t))
        .child(this.tool("mvn-skip", "skip", `Skip tests (-DskipTests) : ${o.skipTests ? "activé" : "désactivé"}`, o.skipTests, flip("skipTests"), t))
        .child(div().flex_1())
        .when(this.selection.length > 1, el => el.child(div().text_size(11).text_color(t.dim).child(`${this.selection.length} goals`))))
      .child(this.error || (this.loading && !this.projects.length)
        ? div().p(12).text_color(t.dim).child(this.error ?? "Chargement…")
        : v_flex().id("maven-tree").flex_1().min_h(0).overflow_y_scrollbar().p(4).children(this.tree(t)));
  }
}
