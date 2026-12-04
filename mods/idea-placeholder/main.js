import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, theme } from "herdr";

// A tool window whose content comes later: its title bar and a short note.
export default class Placeholder extends View {
  render() {
    const t = theme(), p = props() ?? {};
    return v_flex().size_full().bg(t.chrome)
      .child(h_flex().h(36).px(12).items_center().flex_none().text_size(13).font_semibold().text_color(t.foreground).child(p.title ?? "Tool"))
      .child(v_flex().flex_1().items_center().justify_center().gap(10).px(24).text_color(t.dim)
        .when(Boolean(p.icon), el => el.child(svg(`mods/idea-stripe/icons/${p.icon}.svg`).size(36)))
        .child(div().text_size(13).text_color(t.muted).child(p.text ?? "Bientôt disponible")));
  }
}
