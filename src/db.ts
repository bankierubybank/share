import type { BillInput, Fx, SplitMode } from "./lib/validate";
import type { Share } from "./lib/money";
import { entityId, groupId } from "./lib/ids";
import { versionStatement } from "./db-overview";
import { categoriesStatement, type CustomCategory } from "./db-v11";
import { templatesStatement, type TemplateRow } from "./db-v12";

export interface Group {
  id: string;
  name: string;
  currency: string;
  archived: boolean;
  createdAt: string;
  /** Spending target for the trip (minor units of `currency`); null = none. */
  budget: number | null;
  /** Trip dates (v0.11), YYYY-MM-DD or null. */
  startDate: string | null;
  endDate: string | null;
}
export interface Member {
  id: string;
  name: string;
  promptpay: string | null;
  /** Linked identity (Access email, or `svc:<client id>`): who may open the trip as this person. */
  email: string | null;
}
/** A trip as seen from one identity (home "My trips"). */
export interface MyGroup extends Group {
  memberId: string;
  memberName: string;
}
export interface GroupAccess {
  group: Group;
  /** The caller's member id in this group, or null. */
  meId: string | null;
  /** Some member is linked; false for trips created before v0.4 until someone claims them. */
  claimed: boolean;
  /** Set while the trip is in the bin (v0.10). */
  deletedAt: string | null;
  /** The caller has opened this trip before (members.seen_at set). */
  seen: boolean;
}
export interface Bill {
  id: string;
  kind: "expense" | "payment";
  description: string;
  amount: number;
  /** First payer, kept for single-payer clients. */
  paidBy: string;
  payers: Share[];
  date: string;
  category: string;
  splitMode: SplitMode;
  split: Record<string, unknown>;
  shares: Share[];
  fx: Fx | null;
  hasReceipt: boolean;
  recurrenceId: string | null;
  /** Payments: when the person who was paid confirmed the money arrived (0.12.19). */
  receivedAt: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  commentCount: number;
}
export interface Activity {
  id: string;
  at: string;
  actor: string | null;
  action: string;
  entityId: string | null;
  detail: Record<string, unknown> | null;
}
export interface Recurrence {
  id: string;
  frequency: "weekly" | "monthly";
  nextDate: string;
  active: boolean;
  lastError: string | null;
  template: Record<string, unknown>;
  createdBy: string | null;
  createdAt: string;
}

interface GroupRow {
  id: string; name: string; currency: string; archived_at: string | null; created_at: string; budget: number | null;
  start_date: string | null; end_date: string | null;
}
const GROUP_COLS = "id, name, currency, archived_at, created_at, budget, start_date, end_date";
interface BillRow {
  id: string; kind: "expense" | "payment"; description: string; amount: number; paid_by: string; date: string;
  split_mode: SplitMode; split_json: string | null; category: string; original_currency: string | null;
  original_amount: number | null; fx_rate: string | null; receipt_key: string | null; recurrence_id: string | null; received_at: string | null;
  created_by: string | null; created_at: string; updated_at: string; comment_count: number;
}
interface ShareRow { bill_id: string; member_id: string; amount: number }

const BILL_COLS =
  "(SELECT count(*) FROM bill_comments c WHERE c.bill_id = b.id) AS comment_count, b.id, b.kind, b.description, b.amount, b.paid_by, b.date, b.split_mode, b.split_json, b.category, b.original_currency, b.original_amount, b.fx_rate, b.receipt_key, b.recurrence_id, b.received_at, b.created_by, b.created_at, b.updated_at";
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

const toGroup = (r: GroupRow): Group => ({
  id: r.id, name: r.name, currency: r.currency, archived: r.archived_at !== null, createdAt: r.created_at, budget: r.budget ?? null,
  startDate: r.start_date ?? null, endDate: r.end_date ?? null,
});

/** Legacy rows (pre-0002) have no split_json: derive it from resolved shares. */
function splitOf(b: BillRow, shares: Share[]): Record<string, unknown> {
  if (b.split_json) return JSON.parse(b.split_json);
  return b.split_mode === "equal"
    ? { mode: "equal", members: shares.map((s) => s.memberId) }
    : { mode: "exact", shares };
}

function toBill(b: BillRow, shares: Share[], payers: Share[]): Bill {
  const p = payers.length ? payers : [{ memberId: b.paid_by, amount: b.amount }];
  return {
    id: b.id,
    kind: b.kind,
    description: b.description,
    amount: b.amount,
    paidBy: p[0].memberId,
    payers: p,
    date: b.date,
    category: b.category,
    splitMode: b.split_mode,
    split: splitOf(b, shares),
    shares,
    fx: b.original_currency && b.original_amount !== null && b.fx_rate
      ? { currency: b.original_currency, amount: b.original_amount, rate: b.fx_rate }
      : null,
    hasReceipt: b.receipt_key !== null,
    recurrenceId: b.recurrence_id,
    receivedAt: b.received_at ?? null,
    createdBy: b.created_by,
    createdAt: b.created_at,
    updatedAt: b.updated_at,
    commentCount: b.comment_count ?? 0,
  };
}

// ---------- groups ----------

/** The creator (`identity`) is linked to member number `me`. */
/** Trips this sign-in created that still exist (the bin counts; deleted for good doesn't). */
export async function tripsCreatedBy(db: D1Database, identity: string): Promise<number> {
  return (await db.prepare("SELECT COUNT(*) AS n FROM groups WHERE created_by = ?").bind(identity).first<{ n: number }>())!.n;
}

/** `people[me]` is the creator (linked to `identity`). `extra` = more rows for the new trip, written in the same batch (copy). */
export async function createGroup(
  db: D1Database, name: string, currency: string, people: { name: string; promptpay?: string | null; email?: string | null }[], me: number,
  identity: string, actor: string | null, limit: number | null = null, extra: (gid: string, members: Member[]) => D1PreparedStatement[] = () => [],
) {
  const gid = groupId();
  const members: Member[] = people.map((p, i) => ({ id: entityId(), name: p.name, promptpay: p.promptpay ?? null, email: i === me ? identity : p.email ?? null }));
  const r = await db.batch([
    // 0.12.9 (ISSUES #72): with a limit, the insert only happens while the creator is under it (checked in the same
    // statement, so two creates at once can't both pass); the members' inserts then fail on the missing trip.
    limit === null
      ? db.prepare("INSERT INTO groups (id, name, currency, created_by) VALUES (?, ?, ?, ?)").bind(gid, name, currency, identity)
      : db.prepare("INSERT INTO groups (id, name, currency, created_by) SELECT ?1, ?2, ?3, ?4 WHERE (SELECT COUNT(*) FROM groups WHERE created_by = ?4) < ?5")
          .bind(gid, name, currency, identity, limit),
    ...members.map((m, i) =>
      db.prepare(`INSERT INTO members (id, group_id, name, position, promptpay, email, seen_at) VALUES (?, ?, ?, ?, ?, ?, ${i === me ? NOW : "NULL"})`)
        .bind(m.id, gid, m.name, i, m.promptpay, m.email),
    ),
    ...extra(gid, members),
    logActivity(db, gid, actor, "group.create", gid, { name, members: members.length }),
    db.prepare(`SELECT ${GROUP_COLS} FROM groups WHERE id = ?`).bind(gid),
  ]);
  return { group: toGroup((r[r.length - 1].results as GroupRow[])[0]), members };
}

/** A live trip (not in the bin). */
export async function getGroup(db: D1Database, gid: string): Promise<Group | null> {
  const r = await db.prepare(`SELECT ${GROUP_COLS} FROM groups WHERE id = ? AND deleted_at IS NULL`).bind(gid).first<GroupRow>();
  return r ? toGroup(r) : null;
}

/** Group + the caller's place in it, in one round trip (runs on every group request). */
export async function getGroupAccess(db: D1Database, gid: string, identity: string): Promise<GroupAccess | null> {
  const r = await db
    .prepare(
      `SELECT g.id, g.name, g.currency, g.archived_at, g.created_at, g.budget, g.start_date, g.end_date, g.deleted_at,
         m.id AS me_id, m.seen_at AS me_seen,
         EXISTS (SELECT 1 FROM members WHERE group_id = g.id AND email IS NOT NULL) AS claimed
       FROM groups g LEFT JOIN members m ON m.group_id = g.id AND m.email = ?2 WHERE g.id = ?1`,
    )
    .bind(gid, identity)
    .first<GroupRow & { deleted_at: string | null; me_id: string | null; me_seen: string | null; claimed: number }>();
  return r ? { group: toGroup(r), meId: r.me_id, claimed: r.claimed === 1, deletedAt: r.deleted_at, seen: r.me_seen !== null } : null;
}

/** First visit of a linked person: from now on only they can change their sign-in email. */
export async function markSeen(db: D1Database, gid: string, mid: string) {
  await db.prepare(`UPDATE members SET seen_at = ${NOW} WHERE id = ? AND group_id = ? AND seen_at IS NULL`).bind(mid, gid).run();
}

export async function isLinked(db: D1Database, gid: string, identity: string): Promise<boolean> {
  return (await db.prepare("SELECT 1 FROM members WHERE group_id = ? AND email = ?").bind(gid, identity).first()) !== null;
}

/** Every trip `identity` is linked to, newest first. */
export async function groupsFor(db: D1Database, identity: string): Promise<MyGroup[]> {
  const { results } = await db
    .prepare(
      `SELECT g.id, g.name, g.currency, g.archived_at, g.created_at, g.budget, g.start_date, g.end_date, m.id AS member_id, m.name AS member_name
       FROM members m JOIN groups g ON g.id = m.group_id WHERE m.email = ? AND g.deleted_at IS NULL ORDER BY g.created_at DESC LIMIT 200`,
    )
    .bind(identity)
    .all<GroupRow & { member_id: string; member_name: string }>();
  return results.map((r) => ({ ...toGroup(r), memberId: r.member_id, memberName: r.member_name }));
}

export async function linkedCount(db: D1Database, gid: string): Promise<number> {
  const r = await db.prepare("SELECT COUNT(*) AS n FROM members WHERE group_id = ? AND email IS NOT NULL").bind(gid).first<{ n: number }>();
  return r?.n ?? 0;
}

/**
 * Links `identity` to member `mid` ("this is me"): moves the caller's existing link, or claims an unclaimed trip.
 * "taken" = that person is linked to someone else; "race" = someone claimed the trip meanwhile.
 */
export async function linkMe(
  db: D1Database, gid: string, mid: string, identity: string, meId: string | null, actor: string | null,
): Promise<"ok" | "not_found" | "taken" | "race"> {
  const target = await db.prepare("SELECT name, email FROM members WHERE id = ? AND group_id = ?").bind(mid, gid).first<{ name: string; email: string | null }>();
  if (!target) return "not_found";
  if (target.email === identity) return "ok";
  if (target.email !== null) return "taken";
  if (meId === null) {
    // Claim: only while nobody is linked, so two first visitors can't both get in.
    const r = await db
      .prepare(`UPDATE members SET email = ?1, seen_at = ${NOW} WHERE id = ?2 AND group_id = ?3 AND NOT EXISTS (SELECT 1 FROM members WHERE group_id = ?3 AND email IS NOT NULL)`)
      .bind(identity, mid, gid)
      .run();
    if (!r.meta.changes) return "race";
  } else {
    try {
      await db.batch([
        db.prepare("UPDATE members SET email = NULL, seen_at = NULL WHERE id = ? AND group_id = ?").bind(meId, gid),
        db.prepare(`UPDATE members SET email = ?, seen_at = ${NOW} WHERE id = ? AND group_id = ? AND email IS NULL`).bind(identity, mid, gid),
        keepsALink(db, gid), // the target got taken meanwhile: don't leave me unlinked with nobody else
      ]);
    } catch (e) {
      if (isLastLink(e)) return "taken";
      throw e;
    }
  }
  await logActivity(db, gid, actor, "member.link", mid, { name: target.name }).run();
  return "ok";
}

export async function updateGroup(
  db: D1Database, gid: string,
  patch: { name?: string; currency?: string; archived?: boolean; budget?: number | null; startDate?: string | null; endDate?: string | null },
  actor: string | null, before: Group,
) {
  const archivedSql = patch.archived === undefined ? "archived_at" : patch.archived ? `COALESCE(archived_at, ${NOW})` : "NULL";
  const stmts = [
    db
      .prepare(
        `UPDATE groups SET name = COALESCE(?1, name), currency = COALESCE(?2, currency), archived_at = ${archivedSql},
         budget = CASE WHEN ?3 THEN ?4 ELSE budget END,
         start_date = CASE WHEN ?6 THEN ?7 ELSE start_date END, end_date = CASE WHEN ?8 THEN ?9 ELSE end_date END WHERE id = ?5`,
      )
      .bind(
        patch.name ?? null, patch.currency ?? null, patch.budget !== undefined ? 1 : 0, patch.budget ?? null, gid,
        patch.startDate !== undefined ? 1 : 0, patch.startDate ?? null, patch.endDate !== undefined ? 1 : 0, patch.endDate ?? null,
      ),
  ];
  const datesChanged = (patch.startDate !== undefined && patch.startDate !== before.startDate) || (patch.endDate !== undefined && patch.endDate !== before.endDate);
  if (datesChanged)
    stmts.push(logActivity(db, gid, actor, "group.dates", gid, { start: patch.startDate === undefined ? before.startDate : patch.startDate, end: patch.endDate === undefined ? before.endDate : patch.endDate }));
  if (patch.budget !== undefined && patch.budget !== before.budget)
    stmts.push(logActivity(db, gid, actor, "group.budget", gid, { from: before.budget, to: patch.budget }));
  if (patch.name !== undefined && patch.name !== before.name)
    stmts.push(logActivity(db, gid, actor, "group.rename", gid, { from: before.name, to: patch.name }));
  if (patch.currency !== undefined && patch.currency !== before.currency)
    stmts.push(logActivity(db, gid, actor, "group.currency", gid, { from: before.currency, to: patch.currency }));
  if (patch.archived !== undefined && patch.archived !== before.archived)
    stmts.push(logActivity(db, gid, actor, patch.archived ? "group.archive" : "group.unarchive", gid, null));
  const r = await db.batch([...stmts, db.prepare(`SELECT ${GROUP_COLS} FROM groups WHERE id = ?`).bind(gid)]);
  const row = (r[r.length - 1].results as GroupRow[])[0];
  return row ? toGroup(row) : null;
}

/** Moves the trip to the bin (v0.10): hidden everywhere, restorable for BIN_DAYS. False if already there. */
export async function binGroup(db: D1Database, gid: string, actor: string | null): Promise<boolean> {
  const [upd] = await db.batch([
    db.prepare(`UPDATE groups SET deleted_at = ${NOW} WHERE id = ? AND deleted_at IS NULL`).bind(gid),
    db.prepare("INSERT INTO activity (id, group_id, actor, action, entity_id, detail) SELECT ?, ?, ?, 'group.delete', NULL, NULL WHERE changes() > 0")
      .bind(entityId(), gid, actor),
  ]);
  return upd.meta.changes > 0;
}

export async function restoreGroup(db: D1Database, gid: string, actor: string | null): Promise<Group | null> {
  const r = await db.batch([
    db.prepare("UPDATE groups SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL").bind(gid),
    db.prepare("INSERT INTO activity (id, group_id, actor, action, entity_id, detail) SELECT ?, ?, ?, 'group.restore', NULL, NULL WHERE changes() > 0")
      .bind(entityId(), gid, actor),
    db.prepare(`SELECT ${GROUP_COLS} FROM groups WHERE id = ?`).bind(gid),
  ]);
  const row = (r[2].results as GroupRow[])[0];
  return r[0].meta.changes && row ? toGroup(row) : null;
}

/** Trips of mine in the bin, newest first; `alone` = I'm the only one linked (I may delete it for good now). */
export async function binnedGroupsFor(db: D1Database, identity: string) {
  const { results } = await db
    .prepare(
      `SELECT g.id, g.name, g.currency, g.deleted_at,
         (SELECT COUNT(*) FROM members x WHERE x.group_id = g.id AND x.email IS NOT NULL) AS linked
       FROM members m JOIN groups g ON g.id = m.group_id WHERE m.email = ? AND g.deleted_at IS NOT NULL ORDER BY g.deleted_at DESC LIMIT 100`,
    )
    .bind(identity)
    .all<{ id: string; name: string; currency: string; deleted_at: string; linked: number }>();
  return results.map((r) => ({ id: r.id, name: r.name, currency: r.currency, deletedAt: r.deleted_at, alone: r.linked <= 1 }));
}

/** Ids of trips in the bin for more than `days` (the daily purge). */
export async function expiredBinnedGroups(db: D1Database, days: number): Promise<string[]> {
  const { results } = await db
    .prepare(`SELECT id FROM groups WHERE deleted_at IS NOT NULL AND deleted_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${Math.floor(days)} days') LIMIT 200`)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

/** Hard delete (cascades). Returns receipt keys so the caller can remove them from R2. */
export async function deleteGroup(db: D1Database, gid: string): Promise<string[]> {
  const { results } = await db
    .prepare("SELECT receipt_key FROM bills WHERE group_id = ? AND receipt_key IS NOT NULL")
    .bind(gid)
    .all<{ receipt_key: string }>();
  await db.prepare("DELETE FROM groups WHERE id = ?").bind(gid).run();
  return results.map((r) => r.receipt_key);
}

// ---------- members ----------

export async function listMembers(db: D1Database, gid: string): Promise<Member[]> {
  const { results } = await db
    .prepare("SELECT id, name, promptpay, email FROM members WHERE group_id = ? ORDER BY position, created_at")
    .bind(gid)
    .all<Member>();
  return results;
}

export async function addMember(
  db: D1Database, gid: string, name: string, promptpay: string | null, email: string | null, actor: string | null,
): Promise<Member> {
  const id = entityId();
  await db.batch([
    db
      .prepare(
        "INSERT INTO members (id, group_id, name, promptpay, email, position) VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM members WHERE group_id = ?))",
      )
      .bind(id, gid, name, promptpay, email, gid),
    logActivity(db, gid, actor, "member.add", id, { name }),
  ]);
  return { id, name, promptpay, email };
}

/**
 * Last statement of any batch that unlinks or removes a person (0.12.10, ISSUES #68): fails (CHECK `last_link`) and
 * rolls the batch back if the trip would be left with nobody linked. See migrations/0012_link_guard.sql.
 */
export const keepsALink = (db: D1Database, gid: string) =>
  db.prepare("INSERT INTO link_guard (never) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM members WHERE group_id = ? AND email IS NOT NULL)").bind(gid);
export const isLastLink = (e: unknown) => e instanceof Error && /last_link/.test(e.message);
/** A write named a row that was deleted a moment before (0.12.20): e.g. a bill for a person being removed. */
export const isGoneRef = (e: unknown) => e instanceof Error && /FOREIGN KEY constraint failed/i.test(e.message);

export async function updateMember(
  db: D1Database, gid: string, mid: string, patch: { name?: string; promptpay?: string | null; email?: string | null }, actor: string | null,
): Promise<Member | null> {
  const before = await getMember(db, gid, mid);
  if (!before) return null;
  const after: Member = {
    id: mid,
    name: patch.name ?? before.name,
    promptpay: patch.promptpay === undefined ? before.promptpay : patch.promptpay,
    email: patch.email === undefined ? before.email : patch.email,
  };
  const stmts = [
    db.prepare("UPDATE members SET name = ?, promptpay = ?, email = ?, seen_at = CASE WHEN email IS ? THEN seen_at ELSE NULL END WHERE id = ? AND group_id = ?")
      .bind(after.name, after.promptpay, after.email, after.email, mid, gid),
  ];
  if (after.name !== before.name) stmts.push(logActivity(db, gid, actor, "member.rename", mid, { from: before.name, to: after.name }));
  if (after.promptpay !== before.promptpay) stmts.push(logActivity(db, gid, actor, "member.promptpay", mid, { name: after.name, set: after.promptpay !== null }));
  // The address itself stays out of the activity log.
  if (after.email !== before.email) stmts.push(logActivity(db, gid, actor, "member.email", mid, { name: after.name, set: after.email !== null }));
  if (before.email !== null && after.email === null) stmts.push(keepsALink(db, gid));
  await db.batch(stmts);
  return after;
}

/** Unlink my identity from my person (v0.12 leave); the person, their bills and name stay. */
export async function leaveTrip(db: D1Database, gid: string, mid: string, actor: string | null) {
  await db.batch([
    db.prepare("UPDATE members SET email = NULL, seen_at = NULL WHERE id = ? AND group_id = ?").bind(mid, gid),
    db.prepare("INSERT INTO activity (id, group_id, actor, action, entity_id, detail) SELECT ?, ?, ?, 'member.leave', id, json_object('name', name) FROM members WHERE id = ? AND group_id = ?")
      .bind(entityId(), gid, actor, mid, gid),
    keepsALink(db, gid),
  ]);
}

export async function getMember(db: D1Database, gid: string, mid: string): Promise<Member | null> {
  return db.prepare("SELECT id, name, promptpay, email FROM members WHERE id = ? AND group_id = ?").bind(mid, gid).first<Member>();
}

/** Whether `mid`'s sign-in email is theirs: linked AND that person has opened the trip (v0.10). */
export async function emailLocked(db: D1Database, gid: string, mid: string): Promise<{ name: string; email: string | null; promptpay: string | null; locked: boolean } | null> {
  const r = await db.prepare("SELECT name, email, promptpay, seen_at FROM members WHERE id = ? AND group_id = ?").bind(mid, gid)
    .first<{ name: string; email: string | null; promptpay: string | null; seen_at: string | null }>();
  return r ? { name: r.name, email: r.email, promptpay: r.promptpay, locked: r.email !== null && r.seen_at !== null } : null;
}

/** First "added you" notice for this person in this trip (audit lead 4)? Records it either way. */
export async function firstAddedNotice(db: D1Database, gid: string, identity: string): Promise<boolean> {
  const r = await db.prepare("INSERT OR IGNORE INTO added_notices (group_id, identity) VALUES (?, ?)").bind(gid, identity).run();
  return r.meta.changes === 1;
}

/** In use = on a live bill (payer or share) or in an active recurring template. Soft-deleted bills don't count. */
export async function memberInUse(db: D1Database, gid: string, mid: string): Promise<boolean> {
  const r = await db
    .prepare(
      `SELECT 1 FROM bill_payers p JOIN bills b ON b.id = p.bill_id WHERE b.group_id = ?1 AND p.member_id = ?2 AND b.deleted_at IS NULL
       UNION ALL
       SELECT 1 FROM bill_shares s JOIN bills b ON b.id = s.bill_id WHERE b.group_id = ?1 AND s.member_id = ?2 AND b.deleted_at IS NULL
       UNION ALL
       SELECT 1 FROM recurrences WHERE group_id = ?1 AND active = 1 AND instr(template, ?2) > 0
       LIMIT 1`,
    )
    .bind(gid, mid)
    .first();
  return r !== null;
}

/** Deletes a member; first purges soft-deleted bills that still reference them. Returns purged receipt keys. */
export async function deleteMember(db: D1Database, gid: string, mid: string, actor: string | null): Promise<{ ok: boolean; receiptKeys: string[] }> {
  const m = await db.prepare("SELECT name FROM members WHERE id = ? AND group_id = ?").bind(mid, gid).first<{ name: string }>();
  if (!m) return { ok: false, receiptKeys: [] };
  const refs = `SELECT b.id FROM bills b WHERE b.group_id = ?1 AND b.deleted_at IS NOT NULL AND (
      b.paid_by = ?2 OR EXISTS (SELECT 1 FROM bill_payers p WHERE p.bill_id = b.id AND p.member_id = ?2)
      OR EXISTS (SELECT 1 FROM bill_shares s WHERE s.bill_id = b.id AND s.member_id = ?2))`;
  const { results } = await db
    .prepare(`SELECT receipt_key FROM bills WHERE id IN (${refs}) AND receipt_key IS NOT NULL`)
    .bind(gid, mid)
    .all<{ receipt_key: string }>();
  await db.batch([
    db.prepare(`DELETE FROM bills WHERE id IN (${refs})`).bind(gid, mid),
    db.prepare("DELETE FROM recurrences WHERE group_id = ? AND active = 0 AND instr(template, ?) > 0").bind(gid, mid),
    db.prepare("DELETE FROM members WHERE id = ? AND group_id = ?").bind(mid, gid),
    logActivity(db, gid, actor, "member.remove", mid, { name: m.name }),
    keepsALink(db, gid),
  ]);
  return { ok: true, receiptKeys: results.map((r) => r.receipt_key) };
}

export async function countRows(db: D1Database, table: "members" | "bills" | "recurrences", gid: string): Promise<number> {
  const extra = table === "bills" ? " AND deleted_at IS NULL" : table === "recurrences" ? " AND active = 1" : "";
  const r = await db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE group_id = ?${extra}`).bind(gid).first<{ n: number }>();
  return r?.n ?? 0;
}

// ---------- bills ----------

function groupShares(rows: ShareRow[]) {
  const by = new Map<string, Share[]>();
  for (const s of rows) {
    const list = by.get(s.bill_id) ?? [];
    list.push({ memberId: s.member_id, amount: s.amount });
    by.set(s.bill_id, list);
  }
  return by;
}

const JOIN_MEMBER = "JOIN members m ON m.id = x.member_id";
const MEMBER_ORDER = "ORDER BY m.position, m.created_at";
const ORDER_BY_MEMBER = `${JOIN_MEMBER} ${MEMBER_ORDER}`;

// Reads come as statement triples (bills, shares, payers) so they can ride in the same batch as a write:
// on prod every D1 round trip costs ~40 ms+ and a write batch far more, so a save is one batch, not write + reads.

const listBillStatements = (db: D1Database, gid: string) => {
  const live = "b.group_id = ? AND b.deleted_at IS NULL";
  return [
    db.prepare(`SELECT ${BILL_COLS} FROM bills b WHERE ${live} ORDER BY b.date DESC, b.created_at DESC`).bind(gid),
    db.prepare(`SELECT x.bill_id, x.member_id, x.amount FROM bill_shares x JOIN bills b ON b.id = x.bill_id AND ${live} ${ORDER_BY_MEMBER}`).bind(gid),
    db.prepare(`SELECT x.bill_id, x.member_id, x.amount FROM bill_payers x JOIN bills b ON b.id = x.bill_id AND ${live} ${ORDER_BY_MEMBER}`).bind(gid),
  ];
};

const billStatements = (db: D1Database, gid: string, bid: string, includeDeleted = false) => [
  db.prepare(`SELECT ${BILL_COLS} FROM bills b WHERE b.id = ? AND b.group_id = ?${includeDeleted ? "" : " AND b.deleted_at IS NULL"}`).bind(bid, gid),
  db.prepare(`SELECT x.bill_id, x.member_id, x.amount FROM bill_shares x ${JOIN_MEMBER} WHERE x.bill_id = ? ${MEMBER_ORDER}`).bind(bid),
  db.prepare(`SELECT x.bill_id, x.member_id, x.amount FROM bill_payers x ${JOIN_MEMBER} WHERE x.bill_id = ? ${MEMBER_ORDER}`).bind(bid),
];

function billsFrom([bills, shares, payers]: D1Result[]): Bill[] {
  const s = groupShares(shares.results as ShareRow[]);
  const p = groupShares(payers.results as ShareRow[]);
  return (bills.results as BillRow[]).map((b) => toBill(b, s.get(b.id) ?? [], p.get(b.id) ?? []));
}

export async function listBills(db: D1Database, gid: string): Promise<Bill[]> {
  return billsFrom(await db.batch(listBillStatements(db, gid)));
}

export async function getBill(db: D1Database, gid: string, bid: string, includeDeleted = false): Promise<Bill | null> {
  return billsFrom(await db.batch(billStatements(db, gid, bid, includeDeleted)))[0] ?? null;
}

/**
 * What a bill write needs to validate, in one round trip: member ids, live bill count, whether `bid` exists (and
 * when it last changed), and the trip's own category ids.
 */
export async function billWriteContext(db: D1Database, gid: string, bid?: string) {
  const [members, count, exists, cats] = await db.batch([
    db.prepare("SELECT id FROM members WHERE group_id = ?").bind(gid),
    db.prepare("SELECT COUNT(*) AS n FROM bills WHERE group_id = ? AND deleted_at IS NULL").bind(gid),
    db.prepare("SELECT updated_at FROM bills WHERE id = ? AND group_id = ? AND deleted_at IS NULL").bind(bid ?? "", gid),
    db.prepare("SELECT id FROM categories WHERE group_id = ?").bind(gid),
  ]);
  const row = (exists.results as { updated_at: string }[])[0];
  return {
    memberIds: new Set((members.results as { id: string }[]).map((m) => m.id)),
    billCount: (count.results as { n: number }[])[0]?.n ?? 0,
    exists: !!row,
    updatedAt: row?.updated_at ?? null,
    categoryIds: new Set((cats.results as { id: string }[]).map((x) => x.id)),
  };
}

/** Everything the trip page shows, in one batch (was five requests of 2–4 round trips each). */
/** (0.12.11) A bill's stamp in a delta page: changes whenever anything the list shows of it changes. */
export const BILL_STAMP =
  "b.updated_at || '/' || (SELECT count(*) FROM bill_comments c WHERE c.bill_id = b.id) || '/' || (b.receipt_key IS NOT NULL)";
export const SINCE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/** Bills changed after `since` (updated_at), with their shares/payers: the delta page's `bills`. */
const changedBillStatements = (db: D1Database, gid: string, since: string) => {
  const live = "b.group_id = ? AND b.deleted_at IS NULL AND b.updated_at > ?";
  return [
    db.prepare(`SELECT ${BILL_COLS} FROM bills b WHERE ${live} ORDER BY b.date DESC, b.created_at DESC`).bind(gid, since),
    db.prepare(`SELECT x.bill_id, x.member_id, x.amount FROM bill_shares x JOIN bills b ON b.id = x.bill_id AND ${live} ${ORDER_BY_MEMBER}`).bind(gid, since),
    db.prepare(`SELECT x.bill_id, x.member_id, x.amount FROM bill_payers x JOIN bills b ON b.id = x.bill_id AND ${live} ${ORDER_BY_MEMBER}`).bind(gid, since),
  ];
};

/**
 * The trip page in one round trip. With `since` (0.12.11, refresh after a save): `bills` holds only the bills changed
 * after it, and `stamps` lists every live bill as [id, stamp] in list order — the app keeps its own copy of the rest
 * and reloads in full if any stamp differs from that copy (a restore, merge, comment or receipt doesn't move
 * updated_at; the stamp catches them).
 */
export async function groupPage(db: D1Database, gid: string, activityLimit: number, since?: string) {
  const bills = since ? changedBillStatements(db, gid, since) : listBillStatements(db, gid);
  const r = await db.batch([
    db.prepare("SELECT id, name, promptpay, email FROM members WHERE group_id = ? ORDER BY position, created_at").bind(gid),
    ...bills,
    db.prepare("SELECT * FROM recurrences WHERE group_id = ? ORDER BY active DESC, next_date").bind(gid),
    activityStatement(db, gid, activityLimit),
    db.prepare("SELECT id FROM bills WHERE group_id = ? AND deleted_at IS NOT NULL").bind(gid),
    db.prepare("SELECT id, name, member_ids FROM subgroups WHERE group_id = ? ORDER BY created_at, id").bind(gid),
    db.prepare("SELECT invite_expires FROM groups WHERE id = ? AND invite_hash IS NOT NULL").bind(gid),
    versionStatement(db, gid),
    categoriesStatement(db, gid),
    templatesStatement(db, gid),
    ...(since
      ? [db.prepare(`SELECT b.id, ${BILL_STAMP} AS s FROM bills b WHERE b.group_id = ? AND b.deleted_at IS NULL ORDER BY b.date DESC, b.created_at DESC`).bind(gid)]
      : []),
  ]);
  const inv = (r[8].results as { invite_expires: string }[])[0];
  const inviteLive = !!inv && inv.invite_expires > new Date().toISOString();
  return {
    invite: { active: inviteLive, expiresAt: inviteLive ? inv.invite_expires : null },
    version: (r[9].results as { v: string }[])[0]?.v ?? "",
    members: r[0].results as unknown as Member[],
    bills: billsFrom(r.slice(1, 4)),
    recurring: (r[4].results as unknown as RecRow[]).map(toRec),
    activity: (r[5].results as unknown as ActivityRow[]).map(toActivity),
    deleted: new Set((r[6].results as { id: string }[]).map((x) => x.id)),
    subgroups: (r[7].results as { id: string; name: string; member_ids: string }[]).map((s) => ({ id: s.id, name: s.name, memberIds: JSON.parse(s.member_ids) as string[] })),
    categories: r[10].results as unknown as CustomCategory[],
    templates: r[11].results as unknown as TemplateRow[],
    stamps: since ? (r[12].results as { id: string; s: string }[]).map((x) => [x.id, x.s] as [string, string]) : null,
  };
}

const childInserts = (db: D1Database, bid: string, input: BillInput) => [
  ...input.shares.map((s) =>
    db.prepare("INSERT INTO bill_shares (bill_id, member_id, amount) VALUES (?, ?, ?)").bind(bid, s.memberId, s.amount),
  ),
  ...input.payers.map((p) =>
    db.prepare("INSERT INTO bill_payers (bill_id, member_id, amount) VALUES (?, ?, ?)").bind(bid, p.memberId, p.amount),
  ),
];

const billDetail = (input: BillInput) => ({ description: input.description, amount: input.amount, kind: input.kind });

function billInsertStatements(
  db: D1Database, gid: string, bid: string, input: BillInput, actor: string | null, recurrenceId: string | null, clientRef: string | null = null,
  received = false,
) {
  return [
    db
      .prepare(
        `INSERT INTO bills (id, group_id, kind, description, amount, paid_by, date, split_mode, split_json, category,
          original_currency, original_amount, fx_rate, recurrence_id, created_by, client_ref, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${received ? NOW : "NULL"})`,
      )
      .bind(
        bid, gid, input.kind, input.description, input.amount, input.payers[0].memberId, input.date, input.splitMode,
        JSON.stringify(input.split), input.category, input.fx?.currency ?? null, input.fx?.amount ?? null, input.fx?.rate ?? null,
        recurrenceId, actor, clientRef,
      ),
    ...childInserts(db, bid, input),
    logActivity(db, gid, actor, recurrenceId ? "bill.recurring" : "bill.create", bid, billDetail(input)),
  ];
}

/** `received`: a payment recorded by the person who got it needs no confirming. */
export async function createBill(
  db: D1Database, gid: string, input: BillInput, actor: string | null, recurrenceId: string | null = null, clientRef: string | null = null,
  received = false,
): Promise<Bill> {
  const bid = entityId();
  const r = await db.batch([...billInsertStatements(db, gid, bid, input, actor, recurrenceId, clientRef, received), ...billStatements(db, gid, bid)]);
  return billsFrom(r.slice(-3))[0];
}

/** The bill an earlier (offline-queued) create with this key made, deleted or not; null if none. */
export async function billByClientRef(db: D1Database, gid: string, clientRef: string): Promise<Bill | null> {
  const row = await db.prepare("SELECT id FROM bills WHERE group_id = ? AND client_ref = ?").bind(gid, clientRef).first<{ id: string }>();
  return row ? getBill(db, gid, row.id, true) : null;
}

/**
 * Creates several occurrences of a recurring bill. First claims them by advancing next_date with a guard on the
 * expected value (only one concurrent caller wins), then inserts all bills in as few batches as possible.
 * If the insert fails after the claim, those occurrences are skipped (not duplicated) — same as before.
 */
export async function createOccurrences(
  db: D1Database, gid: string, rid: string, fromDate: string, toDate: string, inputs: BillInput[],
): Promise<boolean> {
  const claim = await db.prepare("UPDATE recurrences SET next_date = ? WHERE id = ? AND next_date = ? AND active = 1").bind(toDate, rid, fromDate).run();
  if (!claim.meta.changes) return false; // another request already created these
  const stmts = inputs.flatMap((input) => billInsertStatements(db, gid, entityId(), input, "recurring", rid));
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
  return true;
}

/**
 * A payment's confirmation survives an edit only while amount, payer and receiver stay the same; else it is dropped,
 * unless `byReceiver` (the person who gets the money made the edit).
 * `base` = the updatedAt the edit started from: "stale" if the bill changed since. null = the bill is gone.
 */
export async function updateBill(
  db: D1Database, gid: string, bid: string, input: BillInput, actor: string | null, byReceiver = false, base: string | null = null,
): Promise<Bill | "stale" | null> {
  // The batch is atomic and reads the result back in the same round trip. Its first statement repeats the caller's
  // checks inside the write (0.12.20): someone may have saved or deleted the bill since. It fails link_guard's CHECK,
  // as in keepsALink, which rolls the whole batch back.
  const batch = db.batch([
    db
      .prepare(
        `INSERT INTO link_guard (never) SELECT 1 WHERE NOT EXISTS
           (SELECT 1 FROM bills WHERE id = ?1 AND group_id = ?2 AND deleted_at IS NULL AND (?3 IS NULL OR updated_at = ?3))`,
      )
      .bind(bid, gid, base),
    db
      .prepare(
        `UPDATE bills SET received_at = CASE
           WHEN ?1 <> 'payment' THEN NULL
           WHEN kind = 'payment' AND amount = ?3 AND paid_by = ?4 AND EXISTS (SELECT 1 FROM bill_shares s WHERE s.bill_id = bills.id AND s.member_id = ?14) THEN received_at
           ${byReceiver ? `ELSE ${NOW}` : "ELSE NULL"} END, kind = ?1, description = ?2, amount = ?3, paid_by = ?4, date = ?5, split_mode = ?6, split_json = ?7, category = ?8,
         original_currency = ?9, original_amount = ?10, fx_rate = ?11, updated_at = ${NOW} WHERE id = ?12 AND group_id = ?13`,
      )
      .bind(
        input.kind, input.description, input.amount, input.payers[0].memberId, input.date, input.splitMode, JSON.stringify(input.split),
        input.category, input.fx?.currency ?? null, input.fx?.amount ?? null, input.fx?.rate ?? null, bid, gid,
        input.shares[0]?.memberId ?? "",
      ),
    db.prepare("DELETE FROM bill_shares WHERE bill_id = ?").bind(bid),
    db.prepare("DELETE FROM bill_payers WHERE bill_id = ?").bind(bid),
    ...childInserts(db, bid, input),
    logActivity(db, gid, actor, "bill.update", bid, billDetail(input)),
    ...billStatements(db, gid, bid),
  ]);
  try {
    return billsFrom((await batch).slice(-3))[0] ?? null;
  } catch (e) {
    if (!isLastLink(e)) throw e;
    return (await getBill(db, gid, bid)) ? "stale" : null;
  }
}

/** Activity row for bill `bid`, built from the row itself (no read first). Logged only if the previous statement changed it. */
const billActivity = (db: D1Database, gid: string, bid: string, actor: string | null, action: string) =>
  db
    .prepare(
      `INSERT INTO activity (id, group_id, actor, action, entity_id, detail)
       SELECT ?, group_id, ?, ?, id, json_object('description', description, 'amount', amount, 'kind', kind)
       FROM bills WHERE id = ? AND group_id = ? AND changes() > 0`,
    )
    .bind(entityId(), actor, action, bid, gid);

/** Soft delete (one round trip): restorable via restoreBill until purged (30 days). */
export async function deleteBill(db: D1Database, gid: string, bid: string, actor: string | null): Promise<boolean> {
  const [upd] = await db.batch([
    db.prepare(`UPDATE bills SET deleted_at = ${NOW} WHERE id = ? AND group_id = ? AND deleted_at IS NULL`).bind(bid, gid),
    billActivity(db, gid, bid, actor, "bill.delete"),
  ]);
  return upd.meta.changes > 0;
}

export async function restoreBill(db: D1Database, gid: string, bid: string, actor: string | null): Promise<Bill | null> {
  const r = await db.batch([
    db.prepare("UPDATE bills SET deleted_at = NULL WHERE id = ? AND group_id = ? AND deleted_at IS NOT NULL").bind(bid, gid),
    billActivity(db, gid, bid, actor, "bill.restore"),
    ...billStatements(db, gid, bid),
  ]);
  return r[0].meta.changes ? billsFrom(r.slice(-3))[0] : null;
}

/**
 * The receiver (`me`) confirms a payment arrived, or takes that back. Only their own payments match; `changed` is
 * false when it already was so. The bill is null if it isn't in this trip.
 */
export async function setReceived(db: D1Database, gid: string, bid: string, me: string, on: boolean, actor: string | null) {
  const r = await db.batch([
    db.prepare(
      `UPDATE bills SET received_at = ${on ? NOW : "NULL"}, updated_at = ${NOW} WHERE id = ? AND group_id = ? AND deleted_at IS NULL
         AND kind = 'payment' AND received_at IS ${on ? "NULL" : "NOT NULL"}
         AND EXISTS (SELECT 1 FROM bill_shares s WHERE s.bill_id = bills.id AND s.member_id = ?)`,
    ).bind(bid, gid, me),
    billActivity(db, gid, bid, actor, on ? "payment.received" : "payment.unreceived"),
    ...billStatements(db, gid, bid),
  ]);
  return { changed: r[0].meta.changes > 0, bill: billsFrom(r.slice(-3))[0] ?? null };
}

export async function deletedBillIds(db: D1Database, gid: string): Promise<Set<string>> {
  const { results } = await db.prepare("SELECT id FROM bills WHERE group_id = ? AND deleted_at IS NOT NULL").bind(gid).all<{ id: string }>();
  return new Set(results.map((r) => r.id));
}

/** Removes soft-deleted bills older than `days`. Returns receipt keys to remove from R2. */
export async function purgeDeleted(db: D1Database, days: number): Promise<string[]> {
  const cutoff = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${Math.floor(days)} days')`;
  // One statement: a bill restored between a separate SELECT and DELETE can't lose its receipt (ISSUES #52).
  const { results } = await db
    .prepare(`DELETE FROM bills WHERE deleted_at IS NOT NULL AND deleted_at < ${cutoff} RETURNING receipt_key`)
    .all<{ receipt_key: string | null }>();
  return results.flatMap((r) => (r.receipt_key ? [r.receipt_key] : []));
}

/** Activity older than `days` (v0.12); ≤ `max` rows a run so the daily job stays short. Returns rows removed. */
export async function pruneActivity(db: D1Database, days: number, max = 5000): Promise<number> {
  const cutoff = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${Math.floor(days)} days')`;
  const r = await db.prepare(`DELETE FROM activity WHERE rowid IN (SELECT rowid FROM activity WHERE at < ${cutoff} LIMIT ?)`).bind(max).run();
  return r.meta.changes;
}

// ---------- receipts ----------

export async function setReceipt(db: D1Database, gid: string, bid: string, key: string | null, actor: string | null): Promise<string | null> {
  const prev = await db.prepare("SELECT receipt_key, description FROM bills WHERE id = ? AND group_id = ?").bind(bid, gid).first<{ receipt_key: string | null; description: string }>();
  await db.batch([
    db.prepare("UPDATE bills SET receipt_key = ? WHERE id = ? AND group_id = ?").bind(key, bid, gid),
    logActivity(db, gid, actor, key ? "receipt.add" : "receipt.remove", bid, { description: prev?.description ?? "" }),
  ]);
  return prev?.receipt_key ?? null;
}

export async function receiptKey(db: D1Database, gid: string, bid: string): Promise<string | null> {
  const r = await db.prepare("SELECT receipt_key FROM bills WHERE id = ? AND group_id = ? AND deleted_at IS NULL").bind(bid, gid).first<{ receipt_key: string | null }>();
  return r?.receipt_key ?? null;
}

// ---------- activity ----------

/** Archive a group (statements only, for a caller's batch): no-op + no activity if it already is. */
export function archiveStatements(db: D1Database, g: Group, actor: string | null): D1PreparedStatement[] {
  if (g.archived) return [];
  return [
    db.prepare(`UPDATE groups SET archived_at = COALESCE(archived_at, ${NOW}) WHERE id = ?`).bind(g.id),
    logActivity(db, g.id, actor, "group.archive", g.id, null),
  ];
}

export function logActivity(db: D1Database, gid: string, actor: string | null, action: string, ref: string | null, detail: unknown) {
  return db
    .prepare("INSERT INTO activity (id, group_id, actor, action, entity_id, detail) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(entityId(), gid, actor, action, ref, detail === null ? null : JSON.stringify(detail));
}

interface ActivityRow { id: string; at: string; actor: string | null; action: string; entity_id: string | null; detail: string | null }
const toActivity = (r: ActivityRow): Activity => ({
  id: r.id, at: r.at, actor: r.actor, action: r.action, entityId: r.entity_id, detail: r.detail ? JSON.parse(r.detail) : null,
});
const activityStatement = (db: D1Database, gid: string, limit: number, before?: string) =>
  db
    .prepare(
      `SELECT id, at, actor, action, entity_id, detail FROM activity WHERE group_id = ?${before ? " AND at < ?" : ""} ORDER BY at DESC, id DESC LIMIT ${Math.floor(limit)}`,
    )
    .bind(...(before ? [gid, before] : [gid]));

export async function listActivity(db: D1Database, gid: string, limit: number, before?: string): Promise<Activity[]> {
  const { results } = await activityStatement(db, gid, limit, before).all<ActivityRow>();
  return results.map(toActivity);
}

// ---------- recurrences ----------

interface RecRow {
  id: string; group_id: string; frequency: "weekly" | "monthly"; anchor_day: number; next_date: string; template: string;
  active: number; last_error: string | null; created_by: string | null; created_at: string;
}
const toRec = (r: RecRow): Recurrence => ({
  id: r.id, frequency: r.frequency, nextDate: r.next_date, active: r.active === 1, lastError: r.last_error,
  template: JSON.parse(r.template), createdBy: r.created_by, createdAt: r.created_at,
});

export async function listRecurrences(db: D1Database, gid: string): Promise<Recurrence[]> {
  const { results } = await db
    .prepare("SELECT * FROM recurrences WHERE group_id = ? ORDER BY active DESC, next_date")
    .bind(gid)
    .all<RecRow>();
  return results.map(toRec);
}

export async function createRecurrence(
  db: D1Database, gid: string, frequency: "weekly" | "monthly", startDate: string, template: Record<string, unknown>, actor: string | null,
): Promise<Recurrence> {
  const id = entityId();
  await db.batch([
    db
      .prepare("INSERT INTO recurrences (id, group_id, frequency, anchor_day, next_date, template, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(id, gid, frequency, Number(startDate.slice(8, 10)), startDate, JSON.stringify(template), actor),
    logActivity(db, gid, actor, "recurring.create", id, { description: template.description, frequency }),
  ]);
  const r = await db.prepare("SELECT * FROM recurrences WHERE id = ?").bind(id).first<RecRow>();
  return toRec(r!);
}

export async function stopRecurrence(db: D1Database, gid: string, rid: string, actor: string | null): Promise<boolean> {
  const r = await db.prepare("SELECT template FROM recurrences WHERE id = ? AND group_id = ? AND active = 1").bind(rid, gid).first<{ template: string }>();
  if (!r) return false;
  await db.batch([
    db.prepare("UPDATE recurrences SET active = 0 WHERE id = ? AND group_id = ?").bind(rid, gid),
    logActivity(db, gid, actor, "recurring.stop", rid, { description: JSON.parse(r.template).description }),
  ]);
  return true;
}

export async function dueRecurrences(db: D1Database, today: string, gid?: string): Promise<(RecRow & { anchor_day: number })[]> {
  const { results } = await db
    .prepare(
      `SELECT r.* FROM recurrences r JOIN groups g ON g.id = r.group_id
       WHERE r.active = 1 AND r.next_date <= ? AND g.archived_at IS NULL AND g.deleted_at IS NULL${gid ? " AND r.group_id = ?" : ""} ORDER BY r.next_date LIMIT 100`,
    )
    .bind(...(gid ? [today, gid] : [today]))
    .all<RecRow>();
  return results;
}

export async function failRecurrence(db: D1Database, rid: string, error: string) {
  await db.prepare("UPDATE recurrences SET active = 0, last_error = ? WHERE id = ?").bind(error.slice(0, 200), rid).run();
}
