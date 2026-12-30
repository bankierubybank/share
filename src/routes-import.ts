// Importing bills from another app's file (0.13.0). The app reads the file and sends normal bill bodies in small
// packs; this only checks them like any other bill. Registered by routes.ts on the group router (members only).
import type { Context, Hono } from "hono";
import * as db from "./db";
import { importBills, knownRefs } from "./db-import";
import { actorLabel } from "./lib/identity";
import { LIMITS, parseBill, parseClientRef, ValidationError } from "./lib/validate";
import type { GroupEnv } from "./routes";

export const IMPORT_PER_CALL = 100;

const isUnique = (e: unknown) => e instanceof Error && /UNIQUE constraint failed/i.test(e.message);

export function registerImport(g: Hono<GroupEnv>, { apiError, readJson }: {
  apiError: (c: Context, status: number, code: string, message: string) => Response;
  readJson: (c: Context) => Promise<unknown>;
}) {
  /** All or nothing per call. Sending a pack again (its answer was lost) adds nothing twice: every bill has a clientRef. */
  g.post("/import", async (c) => {
    const { id: gid, currency } = c.get("group");
    const body = await readJson(c);
    const list = typeof body === "object" && body !== null ? (body as { bills?: unknown }).bills : undefined;
    if (!Array.isArray(list) || !list.length) throw new ValidationError("bills must be a non-empty array");
    if (list.length > IMPORT_PER_CALL) throw new ValidationError(`at most ${IMPORT_PER_CALL} bills in one import call`);
    const ctx = await db.billWriteContext(c.env.DB, gid);
    const seen = new Set<string>();
    const parsed = list.map((raw, i) => {
      try {
        const input = parseBill(raw, ctx.memberIds, currency, ctx.categoryIds);
        const clientRef = parseClientRef(raw);
        if (!clientRef || seen.has(clientRef)) throw new ValidationError("clientRef is required, once per bill");
        seen.add(clientRef);
        const received = input.kind === "payment" && input.shares[0].memberId === c.get("me");
        return { input, clientRef, received };
      } catch (e) {
        if (e instanceof ValidationError) throw new ValidationError(`bill ${i + 1}: ${e.message}`);
        throw e;
      }
    });
    const known = await knownRefs(c.env.DB, gid, [...seen]);
    const fresh = parsed.filter((b) => !known.has(b.clientRef));
    if (!fresh.length) return c.json({ created: 0 });
    if (ctx.billCount + fresh.length > LIMITS.billsPerGroup) return apiError(c, 409, "conflict", `at most ${LIMITS.billsPerGroup} bills per group`);
    try {
      await importBills(c.env.DB, gid, fresh, actorLabel(c.get("identity")), ctx.billCount);
    } catch (e) {
      if (isUnique(e)) return apiError(c, 409, "conflict", "please try again"); // the same pack is arriving twice
      if (db.isGoneRef(e)) return apiError(c, 409, "conflict", "someone in this bill was just removed from the trip");
      throw e;
    }
    return c.json({ created: fresh.length }, 201);
  });
}
