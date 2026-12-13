/// <reference types="node" />
import { execFileSync } from "node:child_process";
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
