// A pane's header (layout "pane.header.content": { "mod": "idea-pane" }), a copy of the shipped `pane` mod with
// IDE editor tabs: on a file pane (idea-viewer, an idea-commit diff, an idea-database grid) it lists every file
// tab of the space in order, like IntelliJ's editor tabs: click shows it, × or a middle click closes it. Terminal panes keep the
// shipped header: program icon, name, folder, agent status, and split / zoom / close on hover.
// Props from the app: { pane, terminal }.

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, theme, home, layout, spaces } from "herdr";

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

function paneFrame(node) {
  if (!node || node.hidden) return null;
  if (node.content?.tab && node.content.pane) return node.content.pane;
  let children = node.children ?? [];
  if (node.type === "stack") {
    const visible = children.filter(child => !child.hidden);
    children = [visible.find(child => child.id === node.active) ?? visible[0]];
  }
  for (const child of children) {
    const frame = paneFrame(child);
    if (frame) return frame;
  }
  return null;
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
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
  init() { this.hovered = false; }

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

  // The space's tabs whose panes are all file mods, in the space's order.
  fileTabs(tab) {
    const space = spaces().find(s => s.tabs.some(x => x.id === tab));
    if (!space) return [];
    const byTab = new Map();
    for (const p of panes()) {
      if (!byTab.has(p.tab)) byTab.set(p.tab, []);
      byTab.get(p.tab).push(p);
    }
    return space.tabs.filter(x => !x.settled || x.id === tab).map(x => ({ ...x, panes: byTab.get(x.id) ?? [] }))
      .filter(x => x.panes.length && x.panes.every(p => FILE_MODS.has(p.mod)));
  }

  editorTabs(t, p) {
    const tabs = this.fileTabs(p.tab);
    const item = x => {
      const active = x.id === p.tab, mod = x.panes[0].mod;
      return h_flex().id(`et-${x.id}`).h(24).flex_none().pl(8).pr(4).gap(6).items_center().rounded(5).cursor_pointer()
        .border_1().border_color(active ? t.accent ?? t.border : "#00000000")
        .bg(active ? t.selected : "#00000000").text_color(active ? t.foreground : t.muted)
        .hover(s => s.bg(active ? t.selected : t.hover).text_color(t.foreground))
        .tooltip(x.name)
        .on_click((_e, cx) => { cx.stop_propagation(); if (!active) run("tab.select", { id: x.id }); else run("pane.focus", { pane: p.pane }); })
        .on_mouse_down("middle", (_e, cx) => { cx.stop_propagation(); run("tab.close", { id: x.id }); })
        .child(fileIcon(mod, x.name, t))
        .child(div().max_w(220).truncate().text_size(12.5).child(x.name))
        .child(div().id(`et-x-${x.id}`).size(16).flex_none().flex().items_center().justify_center().rounded(4)
          .text_color(active ? t.dim : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: x.id }); })
          .child(svg("mods/idea-pane/close.svg").size(11)));
    };
    return h_flex().id(`pane-tabs-${p.pane}`).size_full().px(4).gap(2).items_center().bg(t.background)
      .border_b(1).border_color(t.border)
      .child(h_flex().id(`pane-tabs-row-${p.pane}`).flex_1().min_w(0).h_full().gap(2).items_center().overflow_x_scroll()
        .children(tabs.map(item)));
  }

  render(cx) {
    const t = theme();
    const p = this.me();
    if (!p) return div();
    if (!p.terminal && FILE_MODS.has(p.mod)) return this.editorTabs(t, p);
    const name = p.name || ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
    const pic = icon(p.program, 14, t.dim);
    const st = p.status;
    const pane = p.pane;
    const bottom = paneFrame(layout())?.header?.position === "bottom";
    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .bg(t.background)
      .when(bottom, el => el.border_t(1))
      .when(!bottom, el => el.border_b(1))
      .border_color(t.border)
      .text_size(12)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(t.foreground).child(name))
      .child(div().flex_1().truncate().text_color(t.dim).child(folder(p.cwd)))
      .when(st === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(this.hovered, el => el
        .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane })));
  }
}
