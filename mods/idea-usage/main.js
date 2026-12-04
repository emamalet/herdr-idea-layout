// AI credits used this month, at the right of the status bar (left of the palette hint); a click shows or hides the split by model.
// usage.mjs (run with node) gives the account total (gh) and the per-model split (Copilot CLI logs).
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, appHome, props, run, theme, openOverlay, closeOverlay, shared, setShared, window, keys } from "herdr";

const REFRESH = 60000;
// The open popup beats here: a press outside closes it before the chip's click, which then mustn't reopen it.
const BEAT = "idea.usage.popup";
const COLORS = ["#4b8ff0", "#c77dff", "#5fb865", "#e0a340", "#e06c75", "#56b6c2", "#a0a0a0"];
const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];

const fmt = (n) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, "\u202f");
const pct = (part, all) => (all > 0 ? Math.round((part / all) * 100) : 0);
const level = (t, p) => (p >= 90 ? t.blocked ?? "#e06c75" : p >= 75 ? "#e0a340" : "#5fb865");

async function load() {
  const script = `${appHome().replace(/[\\/]+$/, "")}/mods/idea-usage/usage.mjs`;
  const r = await exec("node", [script], { timeout: 120000 });
  try { return JSON.parse(r.stdout); } catch { throw new Error((r.stderr || `node a échoué (${r.code})`).trim().slice(0, 300)); }
}

const bar = (t, p, color, w) => div().w(w).h(5).flex_none().rounded(3).bg(t.raised ?? t.hover)
  .child(div().h_full().rounded(3).bg(color).w(Math.max(0, Math.min(100, p)) / 100 * w));

export default class Usage extends View {
  init(_p, cx) {
    if (props()?.detail) { setShared(BEAT, Date.now()); cx.timer.every(150, () => setShared(BEAT, Date.now())); return; }
    this.refresh(cx);
    cx.timer.every(REFRESH, (cx) => { if (window()?.active !== false) this.refresh(cx); });
  }

  async refresh(cx) {
    if (this.busy) return;
    this.busy = true;
    try { this.data = await load(); this.error = null; }
    catch (e) { this.error = String(e?.message ?? e); }
    finally { this.busy = false; cx.notify(); }
  }

  render() {
    return props()?.detail ? this.detail(props().detail) : this.chip();
  }

  // The palette hint as actually bound (it moved here from workspace-status, so the chip sits left of it).
  hint() {
    const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
    const mac = window()?.platform === "macos";
    const names = mac ? { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘", super: "⌘", secondary: "⌘" } : { ctrl: "Ctrl", alt: "Alt", shift: "⇧", cmd: "Super", super: "Super", win: "Super", secondary: "Ctrl" };
    const key = (b?.keys ?? "").split(/\s+/).filter(Boolean).map(stroke => stroke.split("-")
      .map(part => names[part.toLowerCase()] ?? part.charAt(0).toUpperCase() + part.slice(1)).join(mac ? "" : " ")).join(", ");
    return key ? `${key}  commands` : "commands";
  }

  chip() {
    const t = theme(), d = this.data, a = d?.account;
    const used = a?.used ?? d?.local;
    const p = a && !a.unlimited ? pct(a.used, a.entitlement) : null;
    const text = used == null ? (this.error ? "AIC indisponible" : "AIC …") : a && !a.unlimited ? `${fmt(used)} / ${fmt(a.entitlement)} AIC` : `${fmt(used)} AIC`;
    const height = 150 + Math.max(1, d?.models?.length ?? 0) * 54;
    // The block is sized to its content, at the right of the workspace status.
    return h_flex().size_full().pr(14).justify_end().items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)
      .child(h_flex().flex_none().gap(12).items_center()
        .on_size_change((size) => {
          const want = Math.ceil(size.width) + 18;
          if (Math.abs(want - (this.width ?? 0)) > 1) { this.width = want; run("layout.resize", { id: "idea-usage", px: want }); }
        })
        .child(h_flex().id("aic").flex_none().h(20).px(6).gap(6).items_center().rounded(4).cursor_pointer().hover(s => s.bg(t.hover))
          .tooltip(this.error ?? "Crédits IA utilisés ce mois — clic : répartition par modèle")
          .on_size_change((size) => { this.chipW = size.width; })
          // The popup is anchored on the chip (not the pointer): right-aligned with it, just above the status bar.
          .on_mouse_down("left", (e) => {
            const l = e.local_position;
            this.anchor = l ? { x: e.position.x - l.x, y: e.position.y - l.y } : e.position;
            this.wasOpen = Date.now() - (shared(BEAT) ?? 0) < 400;
          })
          .on_click(() => {
            if (this.wasOpen || !d) { if (this.popup) closeOverlay(this.popup); this.popup = null; setShared(BEAT, 0); return; }
            const at = this.anchor && { x: Math.max(8, this.anchor.x + (this.chipW ?? 0) - 360), y: Math.max(8, this.anchor.y - height - 6) };
            this.popup = openOverlay({ mod: "idea-usage", kind: "popup", width: 360, height, props: { detail: d }, ...(at && { at }) });
          })
          .child(svg("icons/copilot.svg").size(13).text_color(t.muted))
          .child(text)
          .when(p != null, el => el.child(bar(t, p, level(t, p), 46)).child(div().text_color(level(t, p)).child(`${p} %`))))
        .child(div().id("palette").flex_none().text_color(t.dim).cursor_pointer().on_click(() => run("app.palette")).child(this.hint())));
  }
  detail(d) {
    const t = theme(), a = d.account, total = d.local || 0;
    const [y, m] = d.month.split("-");
    const reset = a?.reset ? a.reset.split("-").reverse().join("/") : null;
    const p = a && !a.unlimited ? pct(a.used, a.entitlement) : null;
    const row = (x, i) => v_flex().gap(4)
      .child(h_flex().gap(8).items_center()
        .child(div().size(8).flex_none().rounded(2).bg(COLORS[i % COLORS.length]))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(x.name))
        .child(div().text_color(t.foreground).child(`${fmt(x.aic)} AIC`))
        .child(div().w(36).flex_none().text_color(t.dim).text_right().child(`${pct(x.aic, total)} %`)))
      .child(h_flex().pl(16).gap(8).items_center()
        .child(bar(t, pct(x.aic, total), COLORS[i % COLORS.length], 230))
        .child(div().text_size(11).text_color(t.dim).child(`${fmt(x.calls)} appels`)));
    return v_flex().size_full().p(14).gap(10).bg(t.popover).text_size(12.5).text_color(t.muted)
      .child(div().text_size(13.5).font_semibold().text_color(t.foreground).child(`Consommation IA — ${MONTHS[+m - 1]} ${y}`))
      .when(Boolean(a), el => el.child(v_flex().gap(5)
        .child(h_flex().gap(8).items_center()
          .child(div().flex_1().child("Compte (tous outils)"))
          .child(div().text_color(t.foreground).font_semibold().child(a.unlimited ? `${fmt(a.used)} AIC` : `${fmt(a.used)} / ${fmt(a.entitlement)} AIC`)))
        .when(p != null, el => el.child(h_flex().gap(8).items_center().child(bar(t, p, level(t, p), 290)).child(`${p} %`)))
        .when(Boolean(reset), el => el.child(div().text_size(11).text_color(t.dim).child(`Réinitialisation le ${reset}`)))))
      .child(div().h(1).bg(t.raised ?? t.border))
      .child(div().text_size(11).text_color(t.dim).child(`Par modèle — sessions Copilot CLI de ce poste (${fmt(total)} AIC)`))
      .children(d.models.length ? d.models.map(row) : [div().text_color(t.dim).child("Aucune consommation ce mois-ci.")]);
  }
}
