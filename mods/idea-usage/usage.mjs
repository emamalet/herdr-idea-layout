// AI credits (AIC) for the current billing month, printed as JSON for the idea-usage mod.
// Account total: GitHub's Copilot quota (`gh api /copilot_internal/user`, all clients).
// Per-model split: the Copilot CLI sessions of this machine (~/.copilot/session-state/*/events.jsonl,
// `session.usage_record` events), read incrementally; byte offsets are kept in a cache file.
import { execFileSync } from "node:child_process";
import { openSync, readSync, closeSync, readdirSync, statSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const NANO = 1e9;
const month = new Date().toISOString().slice(0, 7);
const since = Date.parse(`${month}-01T00:00:00Z`);
const root = join(process.env.COPILOT_HOME || join(homedir(), ".copilot"), "session-state");
const cacheFile = join(tmpdir(), "herdr-idea-usage.json");

function account() {
  try {
    const out = execFileSync("gh", ["api", "/copilot_internal/user"], { encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    const u = JSON.parse(out), q = u.quota_snapshots?.premium_interactions;
    if (!q) return null;
    return { used: q.credits_used ?? q.entitlement - q.remaining, entitlement: q.entitlement, unlimited: q.unlimited, reset: u.quota_reset_date ?? null };
  } catch {
    return null;
  }
}

function read(file, from, size) {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(size - from);
    let got = 0;
    while (got < buf.length) {
      const n = readSync(fd, buf, got, buf.length - got, from + got);
      if (n === 0) break;
      got += n;
    }
    return buf.subarray(0, got);
  } finally {
    closeSync(fd);
  }
}

function scan(cache) {
  let dirs = [];
  try { dirs = readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); } catch { return; }
  for (const id of dirs) {
    const file = join(root, id, "events.jsonl");
    let st;
    try { st = statSync(file); } catch { continue; }
    let c = cache.sessions[id];
    if (!c && st.mtimeMs < since) continue;
    if (!c || st.size < c.offset) c = cache.sessions[id] = { offset: 0, months: {} };
    if (st.size === c.offset) continue;
    const buf = read(file, c.offset, st.size);
    const end = buf.lastIndexOf(10);
    if (end < 0) continue;
    for (const line of buf.subarray(0, end).toString("utf8").split("\n")) {
      if (!line.includes('"session.usage_record"')) continue;
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      const u = e.data?.usage, nano = u?.copilotUsage?.totalNanoAiu;
      if (!u || typeof nano !== "number") continue;
      const m = (c.months[(e.timestamp ?? "").slice(0, 7)] ??= {});
      const r = (m[u.model ?? "?"] ??= { name: u.modelDisplayName ?? u.model ?? "?", nano: 0, calls: 0 });
      r.nano += nano;
      r.calls += 1;
    }
    c.offset += end + 1;
  }
}

let cache = { sessions: {} };
try { cache = JSON.parse(readFileSync(cacheFile, "utf8")); } catch { /* first run */ }
cache.sessions ??= {};
scan(cache);
try { writeFileSync(cacheFile, JSON.stringify(cache)); } catch { /* read-only temp */ }

const models = {};
for (const c of Object.values(cache.sessions)) {
  for (const [key, r] of Object.entries(c.months?.[month] ?? {})) {
    const t = (models[key] ??= { model: key, name: r.name, nano: 0, calls: 0 });
    t.nano += r.nano;
    t.calls += r.calls;
  }
}
const list = Object.values(models).map(m => ({ model: m.model, name: m.name, aic: m.nano / NANO, calls: m.calls })).sort((a, b) => b.aic - a.aic);
process.stdout.write(JSON.stringify({ month, account: account(), local: list.reduce((s, m) => s + m.aic, 0), models: list }));
