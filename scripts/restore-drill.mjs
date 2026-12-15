#!/usr/bin/env node
// Restore drill: prove a nightly backup actually restores.
//
//   npm run db:drill                      # newest backups/YYYY-MM-DD.json.gz from R2 (looks back 7 days)
//   npm run db:drill -- 2026-12-14        # that day's backup from R2
//   npm run db:drill -- path/to/b.json.gz # a file you already have (left in place)
//
// Steps: fetch the backup → restore-backup.mjs → a brand-new local D1 (own temp dir, all migrations applied) →
// run the INSERTs → compare row counts per table with the file → PRAGMA foreign_key_check + quick_check (D1 refuses integrity_check).
// Prints only table names and counts (no rows: backups hold user data). Everything fetched or created is deleted
// at the end, pass or fail. Exit 0 = restorable; 1 = it isn't (or no backup found).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const WRANGLER = path.join(ROOT, "node_modules", ".bin", "wrangler");
const DB = "share-db";
const BUCKET = "share-backups";
const arg = process.argv[2];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "share-drill-"));
const state = path.join(tmp, "state");
const env = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
const wrangler = (args, opts = {}) =>
  execFileSync(WRANGLER, args, { cwd: ROOT, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20, ...opts });
const day = (d) => d.toISOString().slice(0, 10);

/** Downloads backups/<date>.json.gz; false when that object doesn't exist. */
function fetchDay(date, to) {
  try {
    wrangler(["r2", "object", "get", `${BUCKET}/backups/${date}.json.gz`, "--file", to, "--remote"]);
    return fs.existsSync(to) && fs.statSync(to).size > 0;
  } catch {
    return false;
  }
}

function getBackup() {
  if (arg && !/^\d{4}-\d{2}-\d{2}$/.test(arg)) return { file: path.resolve(arg), label: path.basename(arg) };
  const to = path.join(tmp, "backup.json.gz");
  const dates = arg ? [arg] : Array.from({ length: 8 }, (_, i) => day(new Date(Date.now() - i * 86_400_000)));
  for (const d of dates) if (fetchDay(d, to)) return { file: to, label: `r2:${BUCKET}/backups/${d}.json.gz` };
  throw new Error(`no backup found for ${dates.join(", ")}`);
}

/** Last JSON array in wrangler's --json output → rows of the last statement. */
function query(sql) {
  const out = wrangler(["d1", "execute", DB, "--local", "--persist-to", state, "--json", "--command", sql]);
  const res = JSON.parse(out.slice(out.indexOf("[")));
  return res[res.length - 1].results;
}

let ok = false;
try {
  const { file, label } = getBackup();
  const raw = fs.readFileSync(file);
  const backup = JSON.parse((raw[0] === 0x1f && raw[1] === 0x8b ? zlib.gunzipSync(raw) : raw).toString("utf8"));
  const tables = Object.keys(backup.tables);
  const ageH = (Date.now() - Date.parse(backup.createdAt)) / 3_600_000;
  console.log(`backup  ${label}\ncreated ${backup.createdAt} (${ageH.toFixed(1)} h ago)`);

  const sql = path.join(tmp, "restore.sql");
  fs.writeFileSync(sql, execFileSync(process.execPath, [path.join(ROOT, "scripts", "restore-backup.mjs"), file], { maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "ignore"] }));

  wrangler(["d1", "migrations", "apply", DB, "--local", "--persist-to", state]);
  wrangler(["d1", "execute", DB, "--local", "--persist-to", state, "--file", sql]);

  for (const t of tables) if (!/^[a-z_]+$/.test(t)) throw new Error(`bad table name in backup: ${t}`);
  // One row of scalar subqueries: D1 refuses a UNION of this many SELECTs ("too many terms in compound SELECT").
  const counts = query(`SELECT ${tables.map((t) => `(SELECT COUNT(*) FROM ${t}) AS ${t}`).join(", ")}`)[0];
  const fk = query("PRAGMA foreign_key_check");
  const integrity = query("PRAGMA quick_check").map((r) => Object.values(r)[0]);

  let bad = 0;
  console.log(`\n${"table".padEnd(16)}${"backup".padStart(8)}${"restored".padStart(10)}`);
  for (const t of tables) {
    const want = backup.tables[t].length;
    const got = counts[t] ?? 0;
    if (want !== got) bad++;
    console.log(`${t.padEnd(16)}${String(want).padStart(8)}${String(got).padStart(10)}${want === got ? "" : "  ✗"}`);
  }
  const total = tables.reduce((a, t) => a + backup.tables[t].length, 0);
  console.log(`${"total".padEnd(16)}${String(total).padStart(8)}`);
  console.log(`\nforeign_key_check ${fk.length ? `✗ ${fk.length} broken references` : "ok"}`);
  console.log(`quick_check       ${integrity.join(", ")}`);
  if (!arg && ageH > 36) console.log(`\n⚠ newest backup is ${ageH.toFixed(0)} h old: the nightly job may be failing`);

  ok = bad === 0 && fk.length === 0 && integrity.length === 1 && integrity[0] === "ok";
  console.log(ok ? "\nRESTORE DRILL PASSED" : `\nRESTORE DRILL FAILED (${bad} table(s) differ)`);
} catch (e) {
  // Errors from the INSERT step can quote a statement (= user data): drop those lines.
  const msg = [e.message || String(e), e.stdout, e.stderr].filter(Boolean).join("\n").trim().split("\n").filter((l) => !/INSERT|VALUES/i.test(l));
  console.error(`\nRESTORE DRILL FAILED: ${msg.slice(-5).join("\n")}`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(ok ? 0 : 1);
