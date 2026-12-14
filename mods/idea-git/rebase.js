// Interactive rebase without an editor: git runs `sequence.editor` through sh with the todo
// file as $1, so the plan is written by a small shell function. A new message travels
// base64-encoded in an `exec` line that amends the commit just picked.
export const ACTIONS = ["pick", "reword", "edit", "squash", "fixup", "drop"];

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function utf8(text) {
  const out = [];
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | c >> 6, 0x80 | c & 63);
    else if (c < 0x10000) out.push(0xe0 | c >> 12, 0x80 | c >> 6 & 63, 0x80 | c & 63);
    else out.push(0xf0 | c >> 18, 0x80 | c >> 12 & 63, 0x80 | c >> 6 & 63, 0x80 | c & 63);
  }
  return out;
}

export function base64(text) {
  const b = utf8(text);
  let s = "";
  for (let i = 0; i < b.length; i += 3) {
    const n = b[i] << 16 | (b[i + 1] ?? 0) << 8 | (b[i + 2] ?? 0);
    s += B64[n >> 18 & 63] + B64[n >> 12 & 63] + (i + 1 < b.length ? B64[n >> 6 & 63] : "=") + (i + 2 < b.length ? B64[n & 63] : "=");
  }
  return s;
}

const amend = (message) => `exec printf %s ${base64(message)} | base64 -d | git commit --amend --allow-empty -q -F -`;

// plan: oldest first, [{ hash, action, message? }]. A squash with a message becomes a fixup plus an amend.
export function todo(plan) {
  return plan.flatMap(s => {
    if (s.action === "reword") return [`pick ${s.hash}`, amend(s.message)];
    if (s.action === "squash" && s.message != null) return [`fixup ${s.hash}`, amend(s.message)];
    return [`${s.action} ${s.hash}`];
  });
}

export function sequenceEditor(lines) {
  return `f() { printf '%s\\n' ${lines.map(l => `'${l}'`).join(" ")} > "$1"; }; f`;
}

// Why the plan can't run, or null.
export function invalid(plan, base) {
  const kept = plan.filter(s => s.action !== "drop");
  if (!kept.length && !base) return "Tous les commits seraient supprimés";
  if (kept[0].action === "squash" || kept[0].action === "fixup") return "Le premier commit conservé ne peut pas être fusionné avec un précédent";
  const empty = plan.find(s => s.action === "reword" && !s.message?.trim());
  if (empty) return `Message vide pour ${empty.hash.slice(0, 8)}`;
  return null;
}
