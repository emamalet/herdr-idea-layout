// Read-only code view drawn from [text, kind] spans per line, for languages whose Editor colors are too coarse.
// gpui has no styled text runs: a line is a wrapping row of spans, and `wrap` kinds are split into words so long
// lines wrap like text. The indentation stays outside the row so wrapped lines keep it.
// opts.scroll (a ScrollHandle) and opts.mark (1-based line, highlighted) let the viewer jump to a line.
import { div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar } from "gpui-base";

export function spanView(id, lines, t, font, { color, bold = new Set(), wrap = new Set(), scroll, mark }) {
  const gutter = String(lines.length).length * font.font_size * 0.62 + 24;
  const fg = kind => color[kind] ?? color.default ?? t.foreground;
  let rows = v_flex().id(id).size_full().overflow_y_scroll().py(4);
  if (scroll) rows = rows.track_scroll(scroll);
  lines.forEach((spans, i) => {
    const indent = spans[0] && !/\S/.test(spans[0][0]) ? spans[0][0] : "";
    let row = h_flex().flex_1().min_w(0).flex_wrap().items_start();
    let prev = null;
    for (const [text, kind] of indent ? spans.slice(1) : spans) {
      // Same-colored neighbours are drawn as one span: fewer elements, no gap between them.
      if (prev && fg(prev[1]) === fg(kind) && bold.has(prev[1]) === bold.has(kind) && !wrap.has(kind) && !wrap.has(prev[1])) { prev[0] += text; continue; }
      if (prev) row = row.children(pieces(prev));
      prev = [text, kind];
    }
    if (prev) row = row.children(pieces(prev));
    rows = rows.child(h_flex().w_full().items_start().pr(12).when(i + 1 === mark, el => el.bg(t.selection ?? t.selected))
      .child(h_flex().w(gutter).flex_none().justify_end().pr(14).text_color(t.dim).child(String(i + 1)))
      .child(div().flex_none().whitespace_nowrap().child(indent))
      .child(row));
  });
  function pieces([text, kind]) {
    return (wrap.has(kind) ? text.match(/\s*\S+\s*|\s+/g) : [text]).map(s => {
      const span = div().flex_none().max_w_full().text_color(fg(kind)).child(s);
      return bold.has(kind) ? span.font_bold() : span;
    });
  }
  return div().flex_1().min_h(0).relative().font_family(font.font_family).text_size(font.font_size)
    .child(rows)
    .child(Scrollbar.vertical(id).absolute().inset_0());
}
