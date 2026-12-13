import { exports } from "cloudflare:workers";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { BACKUP_PAGE, BACKUP_PART, BACKUP_TABLES, runBackup, uploadStream } from "../../src/backup";

// ISSUES #71 (0.12.7): the nightly backup streams — rows page by page → JSON → gzip → R2 multipart parts — instead of
// holding the whole database, one big string and the whole gzip in one 128 MB isolate.

function random(n: number) {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 65_536) crypto.getRandomValues(out.subarray(i, Math.min(n, i + 65_536)));
  return out;
}
/** A stream of `data` in odd-sized chunks, so part boundaries fall inside chunks. */
function chunked(data: Uint8Array, size = 300_001, failAfter?: number) {
  let off = 0;
  return new ReadableStream<Uint8Array>({
    pull(ctrl) {
      if (failAfter !== undefined && off >= failAfter) return ctrl.error(new Error("source broke"));
      if (off >= data.length) return ctrl.close();
      ctrl.enqueue(data.slice(off, off + size));
      off += size;
    },
  });
}
/** Records each uploaded part's size. */
function recording(b: R2Bucket) {
  const sizes: number[] = [];
  const bucket = new Proxy(b, {
    get(t, p) {
      if (p !== "createMultipartUpload") return Reflect.get(t, p).bind?.(t) ?? Reflect.get(t, p);
      return async (key: string, o?: R2MultipartOptions) => {
        const up = await t.createMultipartUpload(key, o);
        return new Proxy(up, {
          get(u, q) {
            if (q === "uploadPart") return (n: number, v: Uint8Array) => (sizes.push(v.byteLength), u.uploadPart(n, v));
            const v = Reflect.get(u, q);
            return typeof v === "function" ? v.bind(u) : v;
          },
        });
      };
    },
  });
  return { bucket, sizes };
}
async function gunzipJson(key: string) {
  const obj = await env.BACKUPS.get(key);
  expect(obj, key).not.toBeNull();
  return JSON.parse(await new Response(obj!.body.pipeThrough(new DecompressionStream("gzip"))).text());
}

describe("uploadStream (backup multipart)", () => {
  it("splits a stream into equal 5 MiB parts with a shorter last one, byte for byte", async () => {
    const data = random(2 * BACKUP_PART + 123_457);
    const { bucket, sizes } = recording(env.BACKUPS);
    await uploadStream(bucket, "test/multi.bin", chunked(data), {});
    expect(sizes).toEqual([BACKUP_PART, BACKUP_PART, 123_457]);
    const back = new Uint8Array(await (await env.BACKUPS.get("test/multi.bin"))!.arrayBuffer());
    expect(back.length).toBe(data.length);
    expect(back.every((v, i) => v === data[i])).toBe(true);
  }, 30_000);

  it("an empty stream still makes an (empty) object", async () => {
    await uploadStream(env.BACKUPS, "test/empty.bin", chunked(new Uint8Array(0)), {});
    expect((await env.BACKUPS.head("test/empty.bin"))?.size).toBe(0);
  });

  it("a failing source aborts the upload: the error surfaces and no object is left", async () => {
    const data = random(BACKUP_PART + 1000);
    await expect(uploadStream(env.BACKUPS, "test/broken.bin", chunked(data, 300_001, BACKUP_PART + 1), {})).rejects.toThrow("source broke");
    expect(await env.BACKUPS.head("test/broken.bin")).toBeNull();
  }, 30_000);
});

describe("runBackup streams the tables page by page", () => {
  it("a table over two pages comes out whole, in rowid order, with no helper column", async () => {
    const res = await exports.default.fetch(new Request("http://example.com/api/groups", {
      method: "POST",
      headers: { "Cf-Access-Authenticated-User-Email": "bk@x.io", "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Paged", currency: "THB", members: ["A", "B"] }),
    }));
    const gid = ((await res.json()) as any).group.id as string;
    const n = 2 * BACKUP_PAGE + 3;
    const ids = Array.from({ length: n }, (_, i) => `bkpage${String(i).padStart(4, "0")}`);
    await env.DB.batch(ids.map((id) => env.DB.prepare("INSERT INTO activity (id, group_id, action, detail) VALUES (?, ?, 'test.page', ?)").bind(id, gid, "d".repeat(50))));

    const { key, rows } = await runBackup(env, new Date("2032-01-02T00:00:00.000Z"));
    const file = await gunzipJson(key);
    expect(Object.keys(file.tables)).toEqual([...BACKUP_TABLES]);
    let total = 0;
    for (const t of BACKUP_TABLES) {
      const c = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first<{ n: number }>())!.n;
      expect(file.tables[t].length, t).toBe(c);
      total += c;
    }
    expect(rows).toBe(total);
    expect((await env.BACKUPS.head(key))?.customMetadata).toEqual({ rows: String(total) });
    const mine = file.tables.activity.filter((a: any) => a.action === "test.page").map((a: any) => a.id);
    expect(mine).toEqual(ids);
    expect(file.tables.activity.some((a: any) => "__backup_rowid" in a)).toBe(false);
  }, 30_000);
});
