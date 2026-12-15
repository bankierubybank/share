/// <reference types="node" />
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { BACKUP_TABLES } from "../../src/backup";

// 0.12.7: scripts/restore-backup.mjs had its own fixed table list, which missed categories and bill_templates.
describe("restore-backup.mjs", () => {
  it("writes INSERTs for every table in the backup, in the file's (parents-first) order", () => {
    const tables = Object.fromEntries(BACKUP_TABLES.map((t, i) => [t, [{ id: `${t}-1`, n: i, note: "it's" }]]));
    const dir = mkdtempSync(join(tmpdir(), "restore-"));
    const file = join(dir, "b.json.gz");
    writeFileSync(file, gzipSync(JSON.stringify({ version: 1, createdAt: "2032-01-01T00:00:00.000Z", tables })));
    const sql = execFileSync(process.execPath, ["scripts/restore-backup.mjs", file], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const into = [...sql.matchAll(/^INSERT INTO (\w+) /gm)].map((m) => m[1]);
    expect(into).toEqual([...BACKUP_TABLES]);
    expect(sql).toContain("VALUES ('bill_templates-1', 10, 'it''s');");
  });
});

// Restore drill (0.12.12): a backup restored into a fresh local D1 must give the same row counts and no broken
// references. Runs wrangler, so it's slow-ish.
describe("restore-drill.mjs", () => {
  const backup = (tables: Record<string, unknown[]>) => {
    const file = join(mkdtempSync(join(tmpdir(), "drill-")), "b.json.gz");
    const all = Object.fromEntries(BACKUP_TABLES.map((t) => [t, tables[t] ?? []]));
    writeFileSync(file, gzipSync(JSON.stringify({ version: 1, createdAt: new Date().toISOString(), tables: all })));
    return file;
  };
  const drill = (file: string) => spawnSync(process.execPath, ["scripts/restore-drill.mjs", file], { encoding: "utf8" });
  const group = { id: "g1", name: "Trip", currency: "THB", created_at: "2026-01-01T00:00:00.000Z" };
  const member = (id: string, groupId: string) => ({ id, group_id: groupId, name: id, position: 0, created_at: "2026-01-01T00:00:00.000Z" });

  it("passes when every row comes back", () => {
    const r = drill(backup({ groups: [group], members: [member("m1", "g1"), member("m2", "g1")] }));
    expect(r.stdout).toMatch(/members\s+2\s+2\n/);
    expect(r.stdout).toContain("RESTORE DRILL PASSED");
    expect(r.status).toBe(0);
  }, 120_000);

  it("fails on a row that points nowhere, without printing row data", () => {
    const r = drill(backup({ groups: [group], members: [member("m1", "g1"), member("secret-name", "nope")] }));
    expect(r.stdout + r.stderr).toContain("RESTORE DRILL FAILED");
    expect(r.stdout + r.stderr).not.toContain("secret-name");
    expect(r.status).toBe(1);
  }, 120_000);
});
