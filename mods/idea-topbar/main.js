import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, props, run, theme, openOverlay, closeOverlay, pickFolder, panes } from "herdr";

const icon = (name) => `mods/idea-stripe/icons/${name}.svg`;
const TILES = ["#4b6eaf", "#6a8759", "#9876aa", "#cc7832", "#3d8a8a", "#a9553f", "#8a7a3d"];

// Project tile: two letters on a color picked from the name.
function tile(name, size) {
  const words = (name || "?").split(/[\s\-_.]+/).filter(Boolean);
  const letters = (words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? "?").slice(0, 2)).toUpperCase();
  let h = 0;
  for (const c of name || "") h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return div().size(size).flex_none().flex().items_center().justify_center().rounded(5)
    .bg(TILES[h % TILES.length]).text_color("#ffffff").text_size(size * 0.45).font_semibold().child(letters);
}

const stop = (_e, cx) => cx.stop_propagation();

export default class Topbar extends View {
  render() {
    return props()?.menu === "spaces" ? this.menu() : this.bar();
  }

  bar() {
    const t = theme(), space = spaces().find(s => s.active);
    const chip = (id, children, action, tip, down = stop) => h_flex().id(id).h(28).px(8).gap(6).flex_none().items_center().rounded(6)
      .text_color(t.foreground).hover(s => s.bg(t.hover)).tooltip(tip)
      .on_mouse_down("left", down).on_click(action).children(children);
    // The block is sized to its content, so the tabs start right after the branch.
    return h_flex().size_full().pl(8).items_center().bg(t.chrome).text_size(13).child(h_flex().flex_none().gap(2).items_center()
      .on_size_change((size) => {
        const want = Math.ceil(size.width) + 6;
        if (Math.abs(want - (this.width ?? 0)) > 1) { this.width = want; run("layout.resize", { id: "idea-topbar", px: want }); }
      })
      .child(chip("menu", [svg(icon("menu")).size(16).text_color(t.muted)], () => run("app.palette"), "Commandes (Ctrl+Shift+P)"))
      .child(chip("space", [
        tile(space?.name, 20),
        div().font_semibold().max_w(180).truncate().child(space?.name ?? "Aucun space"),
        svg(icon("chevron")).size(14).text_color(t.muted),
      ], (e) => openOverlay({ mod: "idea-topbar", kind: "popup", width: 300, height: 360, at: { x: 40, y: 38 }, props: { menu: "spaces" } }), "Changer de space"))
      .when(Boolean(space?.branch), el => el.child(chip("branch", [
        svg(icon("branch")).size(15).text_color(t.muted),
        div().max_w(200).truncate().child(space.branch),
        svg(icon("chevron")).size(14).text_color(t.muted),
      ], () => openOverlay({ mod: "idea-branches", kind: "popup", frame: "none", width: 700, height: 440, at: { x: this.branchX ?? 150, y: 38 },
        props: { folder: panes().find(p => p.focused)?.cwd ?? space.folder, machine: space.machine } }), "Branches",
      // The popup opens under the chip: its left edge, in window pixels.
      (e, cx) => { cx.stop_propagation(); if (e.position && e.local_position) this.branchX = Math.max(0, e.position.x - e.local_position.x); }))));
  }

  menu() {
    const t = theme(), overlay = props().overlay;
    const pick = (fn) => () => { closeOverlay(overlay); fn(); };
    const row = (s) => h_flex().id(`space-${s.id}`).h(36).px(10).gap(10).items_center().rounded(6)
      .bg(s.active ? t.selected : t.popover).hover(el => el.bg(s.active ? t.selected : t.hover))
      .on_click(pick(() => run("space.select", { id: s.id })))
      .child(tile(s.name, 22))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(13).text_color(t.foreground).truncate().child(s.machine ? `${s.name}  (${s.machine})` : s.name))
        .when(Boolean(s.branch), el => el.child(div().text_size(11).text_color(t.dim).truncate().child(s.branch))))
      .when(Boolean(s.status) && s.status !== "idle", el => el.child(div().size(7).rounded(4).bg(t[s.status])));
    const action = (id, label, fn) => h_flex().id(id).h(30).px(10).items_center().rounded(6).text_size(13).text_color(t.foreground)
      .hover(el => el.bg(t.hover)).on_click(fn).child(label);
    return v_flex().size_full().p(6).gap(2).bg(t.popover)
      .child(v_flex().id("list").flex_1().gap(2).overflow_y_scrollbar().children(spaces().map(row)))
      .child(div().h(1).my(4).bg(t.raised))
      .child(action("new", "Nouveau space", pick(() => run("space.new"))))
      .child(action("open", "Ouvrir un dossier…", (_e, cx) => {
        closeOverlay(overlay);
        cx.spawn(async () => { const folder = await pickFolder({ prompt: "Ouvrir" }); if (folder) run("space.new", { folder }); });
      }));
  }
}
