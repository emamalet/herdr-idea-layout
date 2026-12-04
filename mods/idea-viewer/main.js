import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState } from "gpui-base";
import { props, readTextFile, writeTextFile, theme, settings, shared, setShared, run, window, appHome } from "herdr";
import SYNTAX from "./syntax.js";
import { Finder, bindFindKeys, findActions, findBar } from "./find.js";
import { Code, LANGS } from "./code.js";

// A file opened from Project, Find in Files or a diff: props { file (absolute path), on (machine), line (1-based) }.
// Shared idea.viewer.goto = { key: JSON [on, file], line, n } moves an open viewer to a line.
// The file is always editable and colored at once, like IntelliJ: XML and YAML in Code (code.js: tags, attributes and
// keys colored apart, folding), the rest in the native Editor. Ctrl+F finds, Ctrl+S saves; edits
// are also saved a moment after the last keystroke and when the Editor loses the keyboard. A change on disk
// reloads the view, or offers a choice when there are unsaved edits.
// Colors: syntax.js, overridden by <appHome>/idea-colors.json (the palette button), re-read on every poll. While that
// file is open, a side panel previews XML, YAML and Java samples with the colors being typed.
const ICONS = "mods/idea-viewer/icons";
const CTX = "IdeaViewer";
const LANG = {
  ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", yml: "yaml", jsonc: "json", svelte: "html", vue: "html",
  xsd: "xml", xsl: "xml", xslt: "xml", wsdl: "xml", fxml: "xml", iml: "xml", jrxml: "xml", pom: "xml",
};
const POLL = 2500, AUTOSAVE = 1200;
const COLORS = () => `${appHome()}/idea-colors.json`;
const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;
// Native Editor keys, and "<language>:<key>" for one language only. xml.* and yaml.* color Code; editor.* its caret
// line, selection and caret.
const EDITOR_KEYS = ["keyword", "string", "string.escape", "comment", "function", "type", "number", "constant", "boolean", "variable", "operator", "punctuation"];
const defaultColors = () => ({
  "_aide": "Couleurs hexadecimales. XML : xml.tag0/tag1/tag2 (balises par profondeur), xml.attr, xml.ns, xml.value, xml.comment, xml.entity, xml.text. YAML : yaml.top, yaml.key, yaml.value, yaml.string, yaml.comment, yaml.anchor, yaml.plain. Editeur XML/YAML : editor.caretRow, editor.selection, editor.caret. Autres langages : " + EDITOR_KEYS.join(", ") + " ; prefixer par la langue (java:, json:...) pour une seule langue.",
  ...SYNTAX, "editor.caretRow": "#26282e", "editor.selection": "#214283", "editor.caret": "#bbbbbb" });
const mergeColors = user => ({ ...defaultColors(), ...Object.fromEntries(Object.entries(user ?? {}).filter(([, v]) => typeof v === "string" && HEX.test(v))) });
const samePath = (a, b) => String(a).replace(/\\/g, "/").toLowerCase() === String(b).replace(/\\/g, "/").toLowerCase();
const SAMPLE = {
  xml: `<?xml version="1.0" encoding="UTF-8"?>
<!-- Commande client -->
<ns:commande xmlns:ns="urn:exemple" id="42">
  <client type="pro">
    <nom>Dupont &amp; Fils</nom>
    <adresse>
      <ville cp="75001">Paris</ville>
    </adresse>
  </client>
</ns:commande>`,
  yaml: `# Configuration
server:
  port: 8080
  name: "hubcomx"
  enabled: true
defaults: &base
  timeout: 30
jobs:
  - name: lotissement
    <<: *base`,
  java: `// Exemple
public class Hello {
    private static final int MAX = 10;
    /** Salue. */
    public String greet(String name) {
        return "Bonjour " + name + "\\n";
    }
}`,
};

const lineStart = (text, n) => { let at = 0; for (let i = 0; i < n; i++) { const j = text.indexOf("\n", at); if (j < 0) return text.length; at = j + 1; } return at; };

export default class Viewer extends View {
  init(_props, cx) {
    this.cx = cx;
    this.focus = cx.focus_handle();
    this.goto = shared("idea.viewer.goto")?.n;
    this.finder = new Finder(cx => this.search(cx), (d, cx) => this.step(d, cx));
    this.colors = { ...defaultColors() };
    bindFindKeys(cx, CTX, [["ctrl-s", "save"]]);
    this.load(cx);
    cx.timer.every(POLL, cx => this.poll(cx));
  }

  load(cx) {
    const { file, on, line } = props() ?? {};
    this.code?.release();
    this.dropPreview();
    Object.assign(this, { code: null, own: null, file, on: on ?? null, mark: line ?? null, error: null, saved: null, disk: null,
      dirty: false, saving: false, conflict: null, saveError: null });
    if (!file) { this.error = "Aucun fichier"; return; }
    cx.spawn(async cx => {
      try {
        await this.readColors();
        const raw = await readTextFile(file, { on });
        if (this.file !== file) return;
        if (raw === null) { this.error = "Ce fichier n'existe plus"; return; }
        if (raw.includes("\0")) { this.error = "Fichier binaire"; return; }
        this.setDisk(raw);
      } catch { if (this.file === file) this.error = "Ouverture impossible (binaire, plus de 1 Mo ou illisible)"; }
      finally { this.reveal(); cx.notify(); }
    });
  }

  editable() { return !this.on && this.saved !== null; }

  setDisk(raw) {
    const name = this.file.split(/[\\/]/).pop();
    this.ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "txt";
    this.disk = raw; this.eol = raw.includes("\r\n") ? "\r\n" : "\n";
    this.saved = raw.replace(/\r\n/g, "\n");
    this.own = LANGS[this.language()] ?? null;
    this.editor();
    if (samePath(this.file, COLORS()) && !this.on) this.makePreview(this.saved);
  }

  language() { return LANG[this.ext] ?? this.ext; }

  // The Editor colors: theme defaults, then the plain keys, then the ones for this language.
  editorSyntax(lang = this.language(), colors = this.colors) {
    const t = theme(), syntax = { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 };
    for (const [k, v] of Object.entries(colors)) if (EDITOR_KEYS.includes(k)) syntax[k] = v;
    for (const [k, v] of Object.entries(colors)) if (k.startsWith(`${lang}:`) && EDITOR_KEYS.includes(k.slice(lang.length + 1))) syntax[k.slice(lang.length + 1)] = v;
    return syntax;
  }

  // User colors over syntax.js; true when they changed.
  async readColors() {
    const raw = await readTextFile(COLORS()).catch(() => null);
    if (raw === this.colorsRaw) return false;
    this.colorsRaw = raw;
    let user = {};
    try { user = raw ? JSON.parse(raw) : {}; } catch { return false; }
    this.colors = mergeColors(user);
    return true;
  }

  // The palette preview: XML and YAML in Code, Java in the Editor, all read-only.
  makePreview(text) {
    this.pv = { colors: this.colors, raw: null };
    const cx = this.cx;
    this.pv.xml = new Code(cx, LANGS.xml, SAMPLE.xml, { id: "pv-xml", readonly: true });
    this.pv.yaml = new Code(cx, LANGS.yaml, SAMPLE.yaml, { id: "pv-yaml", readonly: true });
    this.previewColors(text);
  }

  // Colors from the text being typed; invalid JSON keeps the last good ones.
  previewColors(text) {
    if (!this.pv || text === this.pv.raw) return;
    this.pv.raw = text;
    try { this.pv.colors = mergeColors(JSON.parse(text)); } catch { if (this.pv.java) return; }
    const font = settings();
    this.pv.java?.release();
    this.pv.java = EditorState.new({ language: "java", readonly: true, tab_size: 4, value: SAMPLE.java,
      font_family: font.font_family, font_size: font.font_size, syntax: this.editorSyntax("java", this.pv.colors) });
  }

  dropPreview() {
    if (!this.pv) return;
    this.pv.xml.release(); this.pv.yaml.release(); this.pv.java?.release();
    this.pv = null;
  }

  // Colors are fixed when an EditorState is made: a new one takes the text and the caret, but loses the undo history,
  // so only when this language's colors changed, and never in the colors file itself (its preview shows them).
  // Code reads them at render.
  recolor() {
    if (!this.code || this.own || this.pv || JSON.stringify(this.editorSyntax()) === this.syntaxKey) return;
    const value = this.code.value(), sel = this.code.selected_range();
    this.code.release();
    this.code = null;
    this.editor(value).set_selected_range(sel);
  }

  // Creates the file, or adds the keys it lacks (and the current help) before opening it.
  async editColors(cx) {
    const raw = await readTextFile(COLORS()).catch(() => null);
    let user = null;
    try { user = raw === null ? {} : JSON.parse(raw); } catch { /* invalid: open it as it is */ }
    const defaults = defaultColors(), missing = user && Object.keys(defaults).some(k => k !== "_aide" && !(k in user));
    if (user && (raw === null || missing || user._aide !== defaults._aide)) {
      try { await writeTextFile(COLORS(), JSON.stringify({ ...defaults, ...user, _aide: defaults._aide }, null, 2) + "\n", raw); }
      catch (e) { this.saveError = `Ecriture de ${COLORS()} impossible : ${e?.message ?? e}`; cx.notify(); return; }
    }
    setShared("idea.open.req", { file: COLORS(), on: null, line: 1, n: Date.now() });
    run("idea-stripe.open-file");
  }

  editor(value) {
    if (this.code) return this.code;
    if (this.own) {
      this.code = new Code(this.cx, this.own, value ?? this.saved ?? "", { readonly: !this.editable(), onChange: cx => this.edited(cx) });
      return this.code;
    }
    const font = settings(), syntax = this.editorSyntax();
    this.syntaxKey = JSON.stringify(syntax);
    this.code = EditorState.new({ language: this.language(), readonly: !this.editable(), tab_size: 4,
      value: value ?? this.saved ?? "", font_family: font.font_family, font_size: font.font_size, syntax });
    this.code.on("change", (_e, cx) => this.edited(cx));
    this.code.on("blur", (_e, cx) => this.save(cx));
    return this.code;
  }

  edited(cx) {
    const dirty = this.code.value() !== this.saved;
    if (dirty !== this.dirty) { this.dirty = dirty; cx.notify(); }
    if (this.finder.open) { this.finder.run(this.lines(), this.caretLine()); cx.notify(); }
    if (this.pv) {
      const p = this.previews = (this.previews ?? 0) + 1;
      cx.timer.after(300, cx => { if (p === this.previews && this.code) { this.previewColors(this.code.value()); cx.notify(); } });
    }
    if (!dirty) return;
    const n = this.edits = (this.edits ?? 0) + 1;
    cx.timer.after(AUTOSAVE, cx => { if (n === this.edits) this.save(cx); });
  }

  save(cx) {
    if (!this.code || !this.dirty || this.saving || this.conflict || !this.editable()) return;
    const value = this.code.value(), out = this.eol === "\n" ? value : value.replace(/\r?\n/g, this.eol);
    this.saving = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        await writeTextFile(this.file, out, this.disk);
        Object.assign(this, { disk: out, saved: value, saveError: null, conflict: null });
      } catch (e) {
        const now = await readTextFile(this.file).catch(() => null);
        if (now !== null && now !== this.disk) this.conflict = now;
        else this.saveError = `Enregistrement impossible : ${e?.message ?? e}`;
      } finally {
        this.saving = false;
        this.dirty = this.code ? this.code.value() !== this.saved : false;
        cx.notify();
      }
    });
  }

  // A change on disk: shown at once without local edits, otherwise kept in this.conflict for the banner.
  poll(cx) {
    if (!this.file || this.saved === null || this.saving || this.polling || window()?.active === false) return;
    this.polling = true;
    cx.spawn(async cx => {
      try {
        if (await this.readColors()) { this.recolor(); cx.notify(); }
        if (this.own && this.dirty && !this.code.focus.is_focused()) this.save(cx);
        if (this.on) return;
        const raw = await readTextFile(this.file);
        if (raw === null || raw === this.disk || this.saving) return;
        if (this.dirty) { if (raw !== this.conflict) { this.conflict = raw; cx.notify(); } return; }
        this.reload(raw);
        cx.notify();
      } catch { /* unreadable for now: try again on the next tick */ }
      finally { this.polling = false; }
    });
  }

  reload(raw) {
    const caret = this.code?.selected_range();
    Object.assign(this, { disk: raw, saved: raw.replace(/\r\n/g, "\n"), conflict: null, saveError: null, dirty: false });
    this.previewColors(this.saved);
    if (this.own) this.code?.set(this.saved);
    else if (this.code) {
      this.code.set_value(this.saved);
      if (caret) { const at = Math.min(caret.start, this.saved.length); this.code.set_selected_range({ start: at, end: at }); }
    }
  }

  caret(n, len = 0, col = 0) {
    if (this.own) return this.code.select(n, col, len);
    const text = this.code.value(), at = Math.min(text.length, lineStart(text, n) + col);
    this.code.set_selected_range({ start: at, end: at + len });
  }

  caretLine() {
    if (!this.code) return 0;
    if (this.own) return this.code.caret.l;
    const text = this.code.value(), at = this.code.selected_range().start;
    let n = 0;
    for (let i = text.indexOf("\n"); i >= 0 && i < at; i = text.indexOf("\n", i + 1)) n++;
    return n;
  }

  // Moves the Editor's caret to the marked line.
  reveal() {
    if (this.mark && this.code) this.caret(this.mark - 1);
  }

  lines() { return this.code ? this.own ? this.code.lines : this.code.value().split("\n") : []; }

  focusCode() { if (this.own) this.code?.focus.focus(); else this.code?.focus(); }

  selectedText() {
    if (!this.code) return null;
    if (this.own) { const s = this.code.sel(); return s ? this.code.text(s[0], s[1]) : null; }
    const r = this.code.selected_range();
    return r.end > r.start ? this.code.value().slice(r.start, r.end) : null;
  }

  search(cx) {
    this.finder.run(this.lines(), this.caretLine());
    this.showHit(cx);
  }

  showHit(cx) {
    const h = this.finder.current();
    if (h) this.caret(h.line, h.end - h.start, h.start);
    cx.notify();
  }

  openFind(cx) {
    this.finder.show(this.selectedText());
    this.search(cx);
  }

  closeFind(cx) {
    if (!this.finder.open) return;
    this.finder.open = false;
    this.finder.hits = [];
    this.focusCode();
    cx.notify();
  }

  step(d, cx) {
    if (!this.finder.open) return this.openFind(cx);
    this.finder.run(this.lines(), this.caretLine());
    if (this.finder.step(d)) this.showHit(cx);
  }

  toolbar(t) {
    const btn = (id, icon, tip, fn, active = false) => div().id(id).size(24).flex_none().flex().items_center().justify_center().rounded(5)
      .bg(active ? t.selected : "#00000000").text_color(active ? t.foreground : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tip).on_click((_e, cx) => fn(cx)).child(svg(`${ICONS}/${icon}.svg`).size(14));
    const state = this.saveError ? [t.ansi1, this.saveError]
      : this.saving ? [t.dim, "Enregistrement…"]
      : this.dirty ? [t.working ?? t.ansi3, "● Modifié"]
      : this.saved !== null && !this.editable() ? [t.dim, "Lecture seule (machine distante)"]
      : null;
    return h_flex().h(32).flex_none().px(8).gap(4).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(this.file ?? ""))
      .when(Boolean(state), el => el.child(div().flex_none().px(6).text_size(11.5).text_color(state[0]).child(state[1])))
      .when(Boolean(this.own && this.code), el => el
        .child(btn("fold-all", "collapse", "Tout replier (Ctrl+Maj+-)", cx => { this.code.foldAll(true); cx.notify(); }))
        .child(btn("unfold-all", "expand", "Tout déplier (Ctrl+Maj++)", cx => { this.code.foldAll(false); cx.notify(); })))
      .when(this.saved !== null, el => el.child(btn("find", "search", "Rechercher (Ctrl+F)", cx => this.finder.open ? this.closeFind(cx) : this.openFind(cx), this.finder.open)))
      .child(btn("colors", "palette", "Couleurs de la coloration syntaxique", cx => this.editColors(cx)))
      .when(this.editable(), el => el.child(btn("save", "save", "Enregistrer (Ctrl+S)", cx => this.save(cx))));
  }

  banner(t) {
    const act = (id, label, fn) => div().id(id).h(22).px(8).flex_none().flex().items_center().rounded(4).cursor_pointer()
      .bg(t.raised).text_color(t.foreground).hover(s => s.bg(t.hover)).on_click((_e, cx) => { fn(cx); cx.notify(); }).child(label);
    return h_flex().h(32).flex_none().px(10).gap(8).items_center().bg("#4a3a1c").text_size(12)
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child("Le fichier a changé sur le disque alors qu'il a des modifications non enregistrées."))
      .child(act("conflict-reload", "Recharger (perdre mes modifications)", () => this.reload(this.conflict)))
      .child(act("conflict-keep", "Garder mes modifications", cx => { this.disk = this.conflict; this.conflict = null; this.save(cx); }));
  }

  // Samples colored with the colors being edited.
  preview(t, font) {
    const head = label => div().h(26).flex_none().px(10).flex().items_center().text_size(11.5).text_color(t.dim).bg(t.chrome).border_b(1).border_color(t.border).child(label);
    const box = el => v_flex().h(250).flex_none().min_h(0).border_b(1).border_color(t.border).child(el);
    return v_flex().w(440).flex_none().min_h(0).border_l(1).border_color(t.border).bg(t.background)
      .child(div().h(30).flex_none().px(10).flex().items_center().text_size(12).font_bold().text_color(t.foreground).border_b(1).border_color(t.border).child("Aperçu en direct"))
      .child(head("XML")).child(box(this.pv.xml.render(t, font, this.pv.colors, null)))
      .child(head("YAML")).child(box(this.pv.yaml.render(t, font, this.pv.colors, null)))
      .child(head("Java (autres langages)")).child(v_flex().flex_1().min_h(120)
        .child(Editor.new(this.pv.java).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0)));
  }

  render(cx) {
    if ((props()?.file ?? undefined) !== this.file) this.load(cx);
    const go = shared("idea.viewer.goto");
    if (go && go.n !== this.goto && go.key === JSON.stringify([props()?.on ?? null, this.file])) {
      this.goto = go.n; this.mark = go.line ?? this.mark;
      cx.spawn(async cx => { this.reveal(); this.focusCode(); cx.notify(); });
    }
    const t = theme(), font = settings();
    let body = this.saved === null
      ? div().p(12).text_color(t.dim).child(this.error || "Chargement…")
      : this.own
        ? this.editor().render(t, font, this.colors, this.finder.open ? this.finder.byLine() : null)
        : Editor.new(this.editor()).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0);
    if (this.pv && this.saved !== null) body = h_flex().flex_1().min_h(0).items_stretch()
      .child(v_flex().flex_1().min_w(0).min_h(0).child(body))
      .child(this.preview(t, font));
    const root = v_flex().id("idea-viewer").key_context(CTX).track_focus(this.focus).size_full().min_h(0)
      .bg(t.background).text_color(t.foreground).text_size(13)
      .child(this.toolbar(t))
      .when(Boolean(this.conflict) && this.dirty, el => el.child(this.banner(t)))
      .when(this.finder.open, el => el.child(findBar(this.finder, t, font, {
        step: (d, cx) => this.step(d, cx), close: cx => this.closeFind(cx), changed: cx => this.search(cx) })))
      .child(body);
    return findActions(root, {
      find: cx => this.openFind(cx), find_next: cx => this.step(1, cx), find_prev: cx => this.step(-1, cx),
      find_close: cx => this.closeFind(cx), save: cx => this.save(cx),
    });
  }
}
