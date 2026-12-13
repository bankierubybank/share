// Nightly logical backup of D1 → R2 (bucket "share-backups"), gzip JSON, 30-day retention.
// Complements D1 Time Travel (point-in-time restore, 30 days) with an off-database copy.
// Restore: scripts/restore-backup.mjs → SQL file → `wrangler d1 execute --file`.
import { deleteKeys } from "./lib/r2";

/** FK order: parents first, so a restore can insert in this order. */
// push_subscriptions are left out on purpose: endpoints are capability URLs, and a browser re-subscribes anyway.
export const BACKUP_TABLES = ["groups", "members", "bills", "bill_shares", "bill_payers", "activity", "recurrences", "bill_comments", "subgroups", "categories", "bill_templates"] as const;
/** Rows per query. Small on purpose: one page is all the backup holds in memory (a maxed bill is ~32 KB). */
export const BACKUP_PAGE = 200;
/** R2 multipart: every part but the last must be the same size, at least 5 MiB. */
export const BACKUP_PART = 5 * 1024 * 1024;
export const BACKUP_RETENTION_DAYS = 30;
/** Pre-deploy exports (`predeploy/<YYYY-MM-DD>T<HHMM>-<sha>.sql`, written by deploy.yml): same 30 days, newest few always kept. */
export const PREDEPLOY_KEEP = 3;

export interface BackupFile {
  version: 1;
  createdAt: string;
  tables: Record<string, Record<string, unknown>[]>;
}

/** Pages through a table by rowid (keyset, not OFFSET: each page costs the same). */
async function* tablePages(db: D1Database, table: string) {
  for (let after = -1; ;) {
    const { results } = await db
      .prepare(`SELECT rowid AS __backup_rowid, * FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ?`)
      .bind(after, BACKUP_PAGE)
      .all<Record<string, unknown>>();
    if (!results.length) return;
    after = results[results.length - 1].__backup_rowid as number;
    for (const r of results) delete r.__backup_rowid;
    yield results;
    if (results.length < BACKUP_PAGE) return;
  }
}

/**
 * The backup file's JSON, written a page at a time (ISSUES #71: the old version built every table, then one string,
 * then the whole gzip in memory — a big DB would end the nightly run). Same shape as before:
 * `{"version":1,"createdAt":…,"tables":{"groups":[…],…}}`.
 */
function backupJson(db: D1Database, createdAt: string, counted: { rows: number }): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  async function* parts() {
    yield `{"version":1,"createdAt":${JSON.stringify(createdAt)},"tables":{`;
    for (const [i, t] of BACKUP_TABLES.entries()) {
      yield `${i ? "," : ""}${JSON.stringify(t)}:[`;
      let first = true;
      for await (const page of tablePages(db, t)) {
        counted.rows += page.length;
        yield (first ? "" : ",") + page.map((r) => JSON.stringify(r)).join(",");
        first = false;
      }
      yield "]";
    }
    yield "}}";
  }
  const it = parts();
  return new ReadableStream({
    async pull(ctrl) {
      const { value, done } = await it.next();
      if (done) ctrl.close();
      else ctrl.enqueue(enc.encode(value));
    },
  });
}

/** Uploads a stream as R2 multipart parts of exactly `partSize` (last one shorter); aborts on failure. */
export async function uploadStream(bucket: R2Bucket, key: string, body: ReadableStream<Uint8Array>, opts: R2MultipartOptions, partSize = BACKUP_PART) {
  const up = await bucket.createMultipartUpload(key, opts);
  try {
    const parts: R2UploadedPart[] = [];
    let buf = new Uint8Array(partSize);
    let fill = 0;
    const flush = async (bytes: Uint8Array) => parts.push(await up.uploadPart(parts.length + 1, bytes));
    const reader = body.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      for (let off = 0; off < value.length; ) {
        const n = Math.min(partSize - fill, value.length - off);
        buf.set(value.subarray(off, off + n), fill);
        fill += n;
        off += n;
        if (fill === partSize) {
          await flush(buf);
          buf = new Uint8Array(partSize);
          fill = 0;
        }
      }
    }
    if (fill || !parts.length) await flush(buf.slice(0, fill));
    await up.complete(parts);
  } catch (e) {
    await up.abort().catch(() => {});
    throw e;
  }
}

export async function runBackup(env: Env, now = new Date()): Promise<{ key: string; rows: number }> {
  // Metadata is set when the upload starts, so the row count comes from COUNT(*) first; `rows` returned is what was
  // actually written (they only differ if someone writes during the backup).
  let expected = 0;
  for (const t of BACKUP_TABLES) expected += (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first<{ n: number }>())!.n;
  const counted = { rows: 0 };
  const key = `backups/${now.toISOString().slice(0, 10)}.json.gz`;
  await uploadStream(env.BACKUPS, key, backupJson(env.DB, now.toISOString(), counted).pipeThrough(new CompressionStream("gzip")), {
    httpMetadata: { contentType: "application/json", contentEncoding: "gzip" },
    customMetadata: { rows: String(expected) },
  });
  await pruneBackups(env, now);
  return { key, rows: counted.rows };
}

async function listKeys(env: Env, prefix: string) {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.BACKUPS.list({ prefix, cursor });
    keys.push(...page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return keys;
}

export async function pruneBackups(env: Env, now: Date) {
  const cutoff = new Date(now.getTime() - BACKUP_RETENTION_DAYS * 86_400_000).toISOString().slice(0, 10);
  const old = (await listKeys(env, "backups/")).filter((k) => k.slice(8, 18) < cutoff);
  // Keys sort by time (date first); the newest PREDEPLOY_KEEP stay even when a long quiet spell made them old.
  const pre = (await listKeys(env, "predeploy/")).sort();
  old.push(...pre.slice(0, Math.max(0, pre.length - PREDEPLOY_KEEP)).filter((k) => k.slice(10, 20) < cutoff));
  await deleteKeys(env.BACKUPS, old);
}
