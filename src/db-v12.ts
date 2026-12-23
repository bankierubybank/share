// D1 access for v0.12: a trip's favourite bills (#4) and copying a trip (0.12.18). Everything takes the group id.
import { createGroup, listMembers } from "./db";
import { listSubgroups } from "./db-social";
import { listCategories } from "./db-v11";
import { entityId } from "./lib/ids";

export interface TemplateRow { id: string; name: string; template: string }

export const templatesStatement = (db: D1Database, gid: string) =>
  db.prepare("SELECT id, name, template FROM bill_templates WHERE group_id = ? ORDER BY created_at, id").bind(gid);

export async function listTemplates(db: D1Database, gid: string): Promise<TemplateRow[]> {
  return (await templatesStatement(db, gid).all<TemplateRow>()).results;
}

export async function countTemplates(db: D1Database, gid: string): Promise<number> {
  return (await db.prepare("SELECT COUNT(*) n FROM bill_templates WHERE group_id = ?").bind(gid).first<{ n: number }>())?.n ?? 0;
}

/** Throws on a duplicate name (UNIQUE). */
export async function addTemplate(db: D1Database, gid: string, name: string, template: unknown): Promise<TemplateRow> {
  const row = { id: entityId(), name, template: JSON.stringify(template) };
  await db.prepare("INSERT INTO bill_templates (id, group_id, name, template) VALUES (?, ?, ?, ?)").bind(row.id, gid, name, row.template).run();
  return row;
}

export async function deleteTemplate(db: D1Database, gid: string, tid: string): Promise<boolean> {
  return (await db.prepare("DELETE FROM bill_templates WHERE id = ? AND group_id = ?").bind(tid, gid).run()).meta.changes > 0;
}

/** `v` with every string that is exactly a key of `ids` replaced (ids inside a favourite's bill). */
function remap(v: unknown, ids: ReadonlyMap<string, string>): unknown {
  if (typeof v === "string") return ids.get(v) ?? v;
  if (Array.isArray(v)) return v.map((x) => remap(x, ids));
  if (typeof v === "object" && v !== null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, remap(x, ids)]));
  return v;
}

/**
 * A new trip with the same people (names, PromptPay), currency, own categories, subgroups and favourite bills — no
 * bills, dates, budget, links or history. Only the caller is linked, unless `keepAccess` carries everyone's email over.
 * `usable` = the favourites that still fit the trip (the others name people who are gone). Nothing in the copy says
 * where it came from: a trip's id is a secret.
 */
export async function copyTrip(
  db: D1Database, src: { id: string; currency: string }, me: string, name: string, keepAccess: boolean,
  usable: (rows: TemplateRow[], memberIds: ReadonlySet<string>, categories: { id: string; name: string; icon: string }[]) => TemplateRow[],
  identity: string, actor: string | null, limit: number | null,
) {
  const [people, categories, subgroups, templates] = await Promise.all([
    listMembers(db, src.id), listCategories(db, src.id), listSubgroups(db, src.id), listTemplates(db, src.id),
  ]);
  const favourites = usable(templates, new Set(people.map((p) => p.id)), categories);
  const meIndex = people.findIndex((p) => p.id === me);
  return createGroup(db, name, src.currency, people.map((p) => ({ name: p.name, promptpay: p.promptpay, email: keepAccess ? p.email : null })), meIndex,
    identity, actor, limit, (gid, members) => {
      const ids = new Map(people.map((p, i) => [p.id, members[i].id]));
      // Lists are ordered by (created_at, id) and a batch shares one time: spread it to keep the order.
      const at = (i: number) => new Date(Date.now() + i).toISOString();
      return [
        ...categories.map((c, i) => {
          const id = entityId();
          ids.set(`c:${c.id}`, `c:${id}`);
          return db.prepare("INSERT INTO categories (id, group_id, name, icon, created_at) VALUES (?, ?, ?, ?, ?)").bind(id, gid, c.name, c.icon, at(i));
        }),
        ...subgroups.map((s, i) =>
          db.prepare("INSERT INTO subgroups (id, group_id, name, member_ids, created_at) VALUES (?, ?, ?, ?, ?)")
            .bind(entityId(), gid, s.name, JSON.stringify(s.memberIds.flatMap((m) => ids.get(m) ?? [])), at(i))),
        ...favourites.map((f, i) =>
          db.prepare("INSERT INTO bill_templates (id, group_id, name, template, created_at) VALUES (?, ?, ?, ?, ?)")
            .bind(entityId(), gid, f.name, JSON.stringify(remap(JSON.parse(f.template), ids)), at(i))),
      ];
    });
}
