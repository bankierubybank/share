/** Trips one sign-in may create (ISSUES #72). Same as the newest-200 my-trips list / overview. The bin counts. */
export const TRIP_LIMIT = 200;

/**
 * The trip limit for this caller, or null for none. Service tokens (`svc:…`, our test automation; users can't get
 * one) have none, as with rate limits. `TRIP_LIMIT` (env) overrides the number — local and CI runs raise it, because
 * their test identity keeps the trips earlier runs made.
 */
export function tripLimit(env: { TRIP_LIMIT?: string }, identity: string): number | null {
  if (identity.startsWith("svc:")) return null;
  const n = Number(env.TRIP_LIMIT);
  return Number.isInteger(n) && n > 0 ? n : TRIP_LIMIT;
}
