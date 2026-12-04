import { View, div } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, ScrollHandle } from "gpui-base";
import { props, readTextFile, theme, settings, shared } from "herdr";
import SYNTAX from "./syntax.js";
import * as yaml from "./yaml.js";
import * as xml from "./xml.js";

// Read-only view of a file opened from Project: props { file (absolute path), on (machine), line (optional, 1-based) }.
// Shared idea.viewer.goto = { key: JSON [on, file], line, n } moves an open viewer to a line (Find in Files).
// Languages drawn by idea-viewer itself (spans.js) because the Editor cannot color them well enough.
const OWN = [[/^ya?ml$/i, "yaml.key", yaml.tokenize, yaml.yamlView], [/^(xml|xsd|xsl|xslt|wsdl|fxml|iml|jrxml)$/i, "xml.tag0", xml.tokenize, xml.xmlView]];
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };

export default class Viewer extends View {
  init(_props, cx) { this.scroll = ScrollHandle.new(); this.goto = shared("idea.viewer.goto")?.n; this.load(cx); }

  load(cx) {
    const { file, on } = props() ?? {};
    this.code?.release(); this.code = null; this.spans = null; this.error = null; this.file = file; this.mark = props()?.line ?? null;
    if (!file) { this.error = "Aucun fichier"; return; }
    cx.spawn(async cx => {
      try {
        let text = await readTextFile(file, { on });
        if (this.file !== file) return;
        if (text === null) { this.error = "Ce fichier n'existe plus"; return; }
        if (text.includes("\0")) { this.error = "Fichier binaire · pas d'aperçu"; return; }
        const t = theme(), name = file.split(/[\\/]/).pop(), ext = name.includes(".") ? name.split(".").pop() : "txt";
        // The editor draws tab characters with no width: expand them (read-only view).
        text = text.replace(/\t/g, "    ");
        const own = OWN.find(([re, key]) => re.test(ext) && SYNTAX[key]);
        if (own && text.length <= 400000 && text.split("\n").length <= 3000) { this.spans = { lines: own[2](text), view: own[3] }; return; }
        const syntax = Object.fromEntries(Object.entries(SYNTAX).filter(([k]) => !/^(yaml|xml)\./.test(k)));
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true, tab_size: 4,
          value: text.length > 400000 ? text.slice(0, 400000) + "\n… (fichier tronqué)" : text,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6, ...syntax } });
      } catch { if (this.file === file) this.error = "Aperçu impossible (binaire, trop gros ou illisible)"; }
      finally { this.reveal(); cx.notify(); }
    });
  }

  // Selects the marked line in the Editor, or scrolls the span view to it (a few lines of context above).
  reveal() {
    const n = this.mark;
    if (!n) return;
    if (this.spans) return this.scroll.scroll_to_item(Math.max(0, n - 4));
    if (!this.code) return;
    const lines = this.code.value().split("\n");
    let start = 0;
    for (let i = 0; i < Math.min(n - 1, lines.length - 1); i++) start += lines[i].length + 1;
    this.code.set_selected_range({ start, end: start + (lines[n - 1]?.length ?? 0) });
  }

  render(cx) {
    if ((props()?.file ?? undefined) !== this.file) this.load(cx);
    const go = shared("idea.viewer.goto");
    if (go && go.n !== this.goto && go.key === JSON.stringify([props()?.on, this.file])) { this.goto = go.n; this.mark = go.line; cx.spawn(async cx => { this.reveal(); cx.notify(); }); }
    const t = theme(), font = settings();
    return v_flex().size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13)
      .child(h_flex().h(26).flex_none().px(10).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(this.file ?? "")))
      .child(this.spans ? this.spans.view(this.spans.lines, t, font, SYNTAX, { scroll: this.scroll, mark: this.mark })
        : this.code
        ? Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0)
        : div().p(12).text_color(t.dim).child(this.error || "Chargement…"));
  }
}
