import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { layout, spaces, focused, shared, setShared, run, hc, theme as herdrTheme, notify, props, openOverlay, closeOverlay } from "herdr";
// Herdr gives mods only the root's colors for now: the layout block can override some in props.colors.
const theme = () => { const p = props(); return { ...herdrTheme(), ...(p?.tint && { background: p.tint, chrome: p.tint }), ...p?.colors }; };

// Terminal tabs belong to idea-stripe (shared "idea.terms"); this bar shows them and sends requests.
const termsOf = (space) => shared("idea.terms")?.[space.id] ?? { tabs: [], active: null };
const shells = () => shared("idea.term.shells") ?? [];
const defaultShell = () => shared("idea.term.default") ?? "bash";
const shellTitle = (id) => shells().find(s => s.id === id)?.title ?? id;
const request = (req) => { setShared("idea.term.req", { ...req, n: Date.now() }); run("idea-stripe.term"); };
function tabLabels(tabs) {
  const seen = {};
  return tabs.map(t => {
    const title = t.title ?? shellTitle(t.shell), n = (seen[title] = (seen[title] ?? 0) + 1);
    return n > 1 ? `${title} (${n})` : title;
  });
}

// The bottom dock's title bar: which tool is shown, its actions, and hide.
const TITLES = { terminal: "Terminal", run: "Run", git: "Git", dbconsole: "Console SQL" };
const icon = (name) => `mods/idea-stripe/icons/${name}.svg`;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

export default class DockBar extends View {
  action(id, name, tip, onClick, t) {
    return div().id(id).size(24).flex_none().flex().items_center().justify_center().rounded(5).text_color(t.muted)
      .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(onClick).child(svg(icon(name)).size(14));
  }

  hide() {
    run("layout.hide", { id: "idea-bottom" });
    const pane = shared("idea.pane");
    if (focused()?.pane === null && pane) run("pane.focus", { pane });
  }

  terminalTabs(space, t) {
    const st = termsOf(space), labels = tabLabels(st.tabs), def = defaultShell();
    const tab = (tb, i) => {
      const on = tb.name === st.active;
      return h_flex().id(`tab-${tb.name}`).h(22).flex_none().pl(8).pr(3).gap(4).items_center().rounded(5)
        .bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(on ? t.selected : t.hover).text_color(t.foreground))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(() => { if (!this.closing) request({ op: "select", space: space.id, name: tb.name }); this.closing = false; })
        .child(div().whitespace_nowrap().child(labels[i]))
        .child(div().id(`close-${tb.name}`).size(16).flex_none().flex().items_center().justify_center().rounded(4)
          .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Fermer l'onglet")
          .on_mouse_down("left", (_e, cx) => { this.closing = true; cx.stop_propagation(); })
          .on_click((_e, cx) => { cx.stop_propagation(); this.closing = false; request({ op: "close", space: space.id, name: tb.name }); })
          .child(svg(icon("close")).size(10)));
    };
    return h_flex().flex_1().min_w(0).gap(4).items_center().overflow_hidden()
      .children(st.tabs.map(tab))
      .child(this.action("term-new", "plus", `Nouveau terminal (${shellTitle(def)})`, () => request({ op: "new", space: space.id, shell: def }), t))
      .child(this.action("term-pick", "chevron", "Choisir le shell…", (e) => openOverlay({
        mod: "idea-dockbar", kind: "popup", width: 230, height: 76 + shells().length * 54, at: e.position, props: { menu: "shells", space: space.id },
      }), t));
  }

  // The ▾ popup: open a tab with a given shell, or choose the shell of the + button.
  menu() {
    const t = theme(), overlay = props().overlay, space = props().space, def = defaultShell();
    const row = (id, label, hint, on, onClick) => h_flex().id(id).h(26).flex_none().px(8).gap(8).items_center().rounded(5)
      .text_color(t.foreground).hover(s => s.bg(t.hover)).on_click(onClick)
      .child(div().size(14).flex_none().child(on ? svg(icon("check")).size(14).text_color(t.accent) : div()))
      .child(div().flex_1().child(label))
      .child(div().text_color(t.dim).text_size(11.5).child(hint));
    const header = (text) => div().flex_none().px(8).pt(6).pb(2).text_size(11.5).text_color(t.dim).child(text);
    return v_flex().size_full().p(4).gap(1).bg(t.popover).text_size(13)
      .child(header("Nouveau terminal"))
      .children(shells().map(s => row(`new-${s.id}`, s.title, s.id === def ? "+" : "", false, () => {
        closeOverlay(overlay);
        request({ op: "new", space, shell: s.id });
      })))
      .child(div().h(1).flex_none().mx(6).my(3).bg(t.border))
      .child(header("Shell par défaut (bouton +)"))
      .children(shells().map(s => row(`def-${s.id}`, s.title, "", s.id === def, () => { setShared("idea.term.default", s.id); closeOverlay(overlay); })));
  }

  render() {
    if (props()?.menu === "shells") return this.menu();
    const t = theme(), root = layout(), active = find(root, "idea-bottom-body")?.active ?? "terminal";
    const space = spaces().find(s => s.active);
    const address = find(root, active)?.content?.terminal ?? null;
    const req = shared("idea.run");
    const keys = (k) => hc(["keys", address, k]).then(r => { if (r.code) notify({ title: "Run", body: r.stderr.trim(), level: "error" }); });
    let subtitle = "";
    if (active === "run") subtitle = req?.label ?? "";
    else if (active === "git") subtitle = space?.branch ? `branche ${space.branch}` : "";
    else if (active === "dbconsole") subtitle = shared("idea.db.console")?.source ?? "";
    return h_flex().id("dockbar").size_full().px(10).gap(8).items_center().bg(t.chrome).border_b(1).border_color(t.border).text_size(12.5)
      .child(div().flex_none().font_semibold().text_color(t.foreground).child(TITLES[active] ?? active))
      .when(active === "terminal" && Boolean(space), el => el.child(this.terminalTabs(space, t)))
      .when(active !== "terminal", el => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(subtitle)))
      .when(active === "run" && Boolean(req?.argv), el => el.child(this.action("dock-rerun", "rerun", "Relancer", () => run("idea-stripe.run-request"), t)))
      .when(active === "run" && Boolean(address), el => el.child(this.action("dock-stop", "stop", "Arrêter (Ctrl+C)", () => keys("ctrl+c"), t)))
      .child(this.action("dock-hide", "chevron", "Masquer (Shift+Esc)", () => this.hide(), t));
  }
}
