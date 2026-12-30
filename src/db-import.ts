// D1 access for importing bills from another app (0.13.0).
import { logActivity } from "./db";
import { entityId } from "./lib/ids";
import type { BillInput } from "./lib/validate";

/** Which of these client refs this trip already has (deleted bills count): their bills came through earlier. */
export async function knownRefs(db: D1Database, gid: string, refs: string[]): Promise<Set<string>> {
  const { results } = await db
    .prepare("SELECT client_ref AS r FROM bills WHERE group_id = ? AND client_ref IN (SELECT value FROM json_each(?))")
    .bind(gid, JSON.stringify(refs))
    .all<{ r: string }>();
  return new Set(results.map((x) => x.r));
}

/**
 * Adds many bills in one batch (all or nothing), with a single history entry. Rows travel as one JSON value per table,
 * so 100 bills for 50 people are still four statements.
 * `created_at` is the bill's own day (never later than now), in file order: it sorts bills within a day, and keeps
 * the "Received?" question, which looks at recent payments only, off years-old ones.
 */
export async function importBills(
  db: D1Database, gid: string, bills: { input: BillInput; clientRef: string; received: boolean }[], actor: string | null, offset: number,
): Promise<void> {
  const now = new Date().toISOString();
  const rows = bills.map((b, i) => {
    const own = new Date(Date.parse(`${b.input.date}T00:00:00Z`) + offset + i).toISOString();
    return { ...b, id: entityId(), at: own < now ? own : now };
  });
  const parts = (key: "shares" | "payers") => JSON.stringify(rows.flatMap((r) => r.input[key].map((s) => [r.id, s.memberId, s.amount])));
  await db.batch([
    db
      .prepare(
        `INSERT INTO bills (id, group_id, kind, description, amount, paid_by, date, split_mode, split_json, category,
           original_currency, original_amount, fx_rate, created_by, client_ref, received_at, created_at)
         SELECT value ->> 0, ?1, value ->> 1, value ->> 2, value ->> 3, value ->> 4, value ->> 5, value ->> 6, value ->> 7, value ->> 8,
           value ->> 9, value ->> 10, value ->> 11, ?2, value ->> 12, value ->> 13, value ->> 14 FROM json_each(?3)`,
      )
      .bind(gid, actor, JSON.stringify(rows.map(({ id, at, input: b, clientRef, received }) => [
        id, b.kind, b.description, b.amount, b.payers[0].memberId, b.date, b.splitMode, JSON.stringify(b.split), b.category,
        b.fx?.currency ?? null, b.fx?.amount ?? null, b.fx?.rate ?? null, clientRef, received ? now : null, at,
      ]))),
    db.prepare("INSERT INTO bill_shares (bill_id, member_id, amount) SELECT value ->> 0, value ->> 1, value ->> 2 FROM json_each(?)").bind(parts("shares")),
    db.prepare("INSERT INTO bill_payers (bill_id, member_id, amount) SELECT value ->> 0, value ->> 1, value ->> 2 FROM json_each(?)").bind(parts("payers")),
    logActivity(db, gid, actor, "bill.import", null, { bills: rows.length }),
  ]);
}
