// Runs one database request for the idea-database mod and prints JSON.
// Usage: node query.mjs '<json>'  with {op: "sources" | "tree" | "columns" | "query", source, ...}.
// Connections come from ~/.dbhub/dbhub.toml; passwords never leave this process.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import pg from "pg";

const MAX_ROWS = 500;

function sources() {
  const file = process.env.DBHUB_CONFIG || join(homedir(), ".dbhub", "dbhub.toml");
  const out = [];
  let cur = null;
  for (const raw of readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "[[sources]]") { cur = {}; out.push(cur); continue; }
    const m = cur && line.match(/^(\w+)\s*=\s*"(.*)"\s*$/);
    if (m) cur[m[1]] = m[2];
  }
  return out.filter(s => s.id && s.dsn);
}

function describe(s) {
  try {
    const u = new URL(s.dsn);
    return { id: s.id, kind: u.protocol.replace(/:$/, ""), host: u.hostname, port: u.port || "5432", database: u.pathname.slice(1), user: decodeURIComponent(u.username) };
  } catch { return { id: s.id, kind: "?" }; }
}

async function connect(id) {
  const s = sources().find(x => x.id === id);
  if (!s) throw new Error(`Source inconnue : ${id}`);
  if (!/^postgres(ql)?:/.test(s.dsn)) throw new Error(`Seul PostgreSQL est supporté (${describe(s).kind})`);
  const open = async (dsn, timeout) => {
    const client = new pg.Client({ connectionString: dsn, connectionTimeoutMillis: timeout, statement_timeout: 60000, application_name: "herdr-idea-database" });
    await client.connect();
    return client;
  };
  // host.docker.internal is meant for containers (dbhub runs in one); from the host, try localhost.
  if (new URL(s.dsn).hostname === "host.docker.internal") {
    try { return await open(s.dsn, 3000); }
    catch { const u = new URL(s.dsn); u.hostname = "127.0.0.1"; return open(u.toString(), 10000); }
  }
  return open(s.dsn, 10000);
}

const cell = (v) => v === null || v === undefined ? null
  : v instanceof Date ? v.toISOString()
  : Buffer.isBuffer(v) ? `\\x${v.toString("hex").slice(0, 64)}${v.length > 32 ? "…" : ""}`
  : typeof v === "object" ? JSON.stringify(v)
  : String(v);

async function main() {
  const req = JSON.parse(process.argv[2] ?? "{}");
  if (req.op === "sources") return sources().map(describe);
  const client = await connect(req.source);
  try {
    if (req.op === "tree") {
      const r = await client.query(`select table_schema as schema, table_name as name, table_type as type
        from information_schema.tables where table_schema not in ('pg_catalog','information_schema') and table_schema not like 'pg_toast%'
        order by 1, 2`);
      return r.rows;
    }
    if (req.op === "columns") {
      const r = await client.query(`select c.column_name as name, c.data_type as type, c.is_nullable = 'YES' as nullable,
          exists (select 1 from information_schema.table_constraints tc join information_schema.key_column_usage k
            on k.constraint_name = tc.constraint_name and k.table_schema = tc.table_schema and k.table_name = tc.table_name
            where tc.constraint_type = 'PRIMARY KEY' and tc.table_schema = c.table_schema and tc.table_name = c.table_name and k.column_name = c.column_name) as pk
        from information_schema.columns c where c.table_schema = $1 and c.table_name = $2 order by c.ordinal_position`, [req.schema, req.table]);
      return r.rows;
    }
    if (req.op === "query") {
      const started = Date.now();
      await client.query(req.write ? "begin" : "begin read only");
      let results;
      try {
        results = await client.query(req.sql);
        await client.query(req.write ? "commit" : "rollback");
      } catch (e) {
        await client.query("rollback").catch(() => {});
        throw e;
      }
      const list = Array.isArray(results) ? results : [results];
      const last = [...list].reverse().find(r => r.fields?.length) ?? list[list.length - 1];
      return {
        command: last?.command ?? null,
        rowCount: last?.rowCount ?? null,
        fields: (last?.fields ?? []).map(f => f.name),
        rows: (last?.rows ?? []).slice(0, MAX_ROWS).map(row => (last.fields ?? []).map(f => cell(row[f.name]))),
        truncated: (last?.rows?.length ?? 0) > MAX_ROWS,
        ms: Date.now() - started,
      };
    }
    throw new Error(`Opération inconnue : ${req.op}`);
  } finally {
    await client.end().catch(() => {});
  }
}

main().then(
  (result) => process.stdout.write(JSON.stringify({ ok: true, result })),
  (e) => process.stdout.write(JSON.stringify({ ok: false, error: e?.message ?? String(e) })),
);
