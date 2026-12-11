// A pane's header (layout "pane.header.content": { "mod": "idea-pane" }): the IDE editor tabs. Every tab of the
// space is listed in order, Copilot / terminal tabs next to the file tabs (idea-viewer, an idea-commit diff, an
// idea-database grid), like IntelliJ's editor tabs: click shows it, × or a middle click closes it, a double click
// renames a terminal tab, a right click opens the tab menu, + opens the new tab menu. On a terminal pane, split /
// zoom / close show on hover at the right.
// Props from the app: { pane, terminal }.

import { View, div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { panes, props, run, theme, spaces, openOverlay } from "herdr";

const FILE_MODS = new Set(["idea-viewer", "idea-commit", "idea-database"]);
// Same badges as the Project tree (tools/tint-mods.mjs).
const BADGES = {
  "pom.xml": ["m", "#e05555"], dockerfile: ["D", "#2496ed"], gitignore: ["G", "#e0714c"],
  java: ["C", "#548af7", 7], kt: ["K", "#b877db"], groovy: ["G", "#4fa8a8"], gradle: ["G", "#4fa8a8"],
  xml: ["<>", "#e08855"], xsd: ["<>", "#e08855"], xsl: ["<>", "#e08855"], xslt: ["<>", "#e08855"], wsdl: ["<>", "#e08855"],
  html: ["<>", "#e3794b"], css: ["#", "#5c8fd6"], scss: ["#", "#c6538c"],
  json: ["J", "#d6ae58"], yml: ["Y", "#d36ba3"], yaml: ["Y", "#d36ba3"], toml: ["T", "#9aa0a6"],
  properties: ["P", "#9aa0a6"], conf: ["P", "#9aa0a6"], ini: ["P", "#9aa0a6"], env: ["P", "#9aa0a6"],
  sql: ["S", "#36b6c6"], md: ["M", "#8a9bb0"], adoc: ["A", "#8a9bb0"], txt: ["T", "#8a9bb0"], log: ["L", "#8a9bb0"], csv: [",", "#5fb865"],
  sh: [">", "#5fb865"], bat: [">", "#5fb865"], cmd: [">", "#5fb865"], ps1: [">", "#5fb865"],
  js: ["JS", "#e8c547"], mjs: ["JS", "#e8c547"], ts: ["TS", "#3d7cd6"], py: ["Py", "#4b8bbe"],
};

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

// Same as the tabs of the top bar: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// A tab Herdr named (unnamed, or after its program) follows its agent's live title; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

function fileIcon(mod, name, t) {
  if (mod === "idea-database") return svg("mods/idea-stripe/icons/table.svg").size(14).flex_none().text_color("#36b6c6");
  const lower = name.replace(/ \(diff\)$/, "").toLowerCase(), dot = lower.lastIndexOf(".");
  const b = BADGES[lower] ?? (dot >= 0 ? BADGES[lower.slice(dot + 1)] : null);
  if (!b) return svg("mods/files/file.svg").size(14).flex_none().text_color(t.muted);
  const [label, color, radius = 3] = b;
  return h_flex().size(14).flex_none().rounded(radius).bg(color).items_center().justify_center()
    .text_size(label.length > 1 ? 7 : 9).font_semibold().text_color(t.background).child(label);
}

export default class Pane extends View {
  init() { this.hovered = false; this.scroll = ScrollHandle.new(); }

  me() {
    return panes().find((p) => p.pane === props()?.pane);
  }

  button(t, id, icon, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/idea-pane/${icon}.svg`).size(14));
  }

  // The space's tabs with a pane, in the space's order.
  spaceTabs(tab) {
    const space = spaces().find(s => s.tabs.some(x => x.id === tab));
    if (!space) return [];
    const byTab = new Map();
    for (const p of panes()) {
      if (!byTab.has(p.tab)) byTab.set(p.tab, []);
      byTab.get(p.tab).push(p);
    }
    return space.tabs.filter(x => !x.settled || x.id === tab).map(x => ({ ...x, panes: byTab.get(x.id) ?? [], space: space.id }))
      .filter(x => x.panes.length);
  }

  tabIcon(x, t) {
    const lead = x.panes.find(p => p.program?.agent) ?? x.panes[0];
    if (x.panes.every(p => FILE_MODS.has(p.mod))) return fileIcon(lead.mod, x.name, t);
    return icon(lead.program, 14, t.muted) ?? svg("mods/idea-stripe/icons/terminal.svg").size(14).flex_none().text_color(t.muted);
  }

  editorTabs(t, p) {
    const tabs = this.spaceTabs(p.tab), active = tabs.findIndex(x => x.id === p.tab);
    if (p.tab !== this.shownTab) { this.shownTab = p.tab; if (active >= 0) this.scroll.scroll_to_item(active); }
    const item = x => {
      const on = x.id === p.tab, file = x.panes.every(q => FILE_MODS.has(q.mod));
      const lead = x.panes.find(q => q.program?.agent) ?? x.panes[0], name = file ? x.name : label(x, lead);
      return h_flex().id(`et-${x.id}`).h(24).flex_none().pl(8).pr(4).gap(6).items_center().rounded(5).cursor_pointer()
        .border_1().border_color(on ? t.accent ?? t.border : "#00000000")
        .bg(on ? t.selected : "#00000000").text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(on ? t.selected : t.hover).text_color(t.foreground))
        .tooltip(name)
        .on_mouse_down("left", (e, cx) => { if (e.click_count === 2 && !file) { cx.stop_propagation(); run("tab.rename", { id: x.id }); } })
        .on_click((_e, cx) => { cx.stop_propagation(); if (!on) run("tab.select", { id: x.id }); else run("pane.focus", { pane: p.pane }); })
        .on_mouse_down("middle", (_e, cx) => { cx.stop_propagation(); run("tab.close", { id: x.id }); })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: x.id, space: x.space } } }); })
        .child(this.tabIcon(x, t))
        .child(div().max_w(220).truncate().text_size(12.5).child(x.zoomed ? `${name} Z` : name))
        .when(x.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(x.status === "blocked" || x.status === "done", el => el.child(div().size(6).flex_none().rounded(3).bg(t[x.status])))
        .child(div().id(`et-x-${x.id}`).size(16).flex_none().flex().items_center().justify_center().rounded(4)
          .text_color(on ? t.dim : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: x.id }); })
          .child(svg("mods/idea-pane/close.svg").size(11)));
    };
    const plus = div().id(`et-new-${p.pane}`).size(24).flex_none().flex().items_center().justify_center().rounded(5).text_color(t.dim)
      .hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "idea-new-menu", kind: "popup", width: 250, height: 543 }); })
      .child("+");
    return h_flex().id(`pane-tabs-${p.pane}`).size_full().px(4).gap(2).items_center().bg(t.background)
      .border_b(1).border_color(t.border)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .child(h_flex().id(`pane-tabs-row-${p.pane}`).flex_1().min_w(0).h_full().gap(2).items_center().overflow_x_scroll().track_scroll(this.scroll)
        .children(tabs.map(item)).child(plus))
      .when(this.hovered && p.terminal, el => el
        .child(this.button(t, `ph-r-${p.pane}`, "split-right", "pane.split", { direction: "right", pane: p.pane }))
        .child(this.button(t, `ph-d-${p.pane}`, "split-down", "pane.split", { direction: "down", pane: p.pane }))
        .child(this.button(t, `ph-z-${p.pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane: p.pane }))
        .child(this.button(t, `ph-x-${p.pane}`, "close", "pane.close", { pane: p.pane })));
  }

  render() {
    const t = theme(), p = this.me();
    return p ? this.editorTabs(t, p) : div();
  }
}