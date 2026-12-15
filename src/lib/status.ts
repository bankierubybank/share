// What the outside check (scripts/uptime.mjs) needs to know, kept as two small objects in the BACKUPS bucket (0.12.13):
// how the last nightly run went, and the last unexpected error. R2, not D1, so a broken database can still be reported.
// Never holds ids, emails or error text: only step names, route shapes and times.

export interface JobRun { at: string; failed: string[] }
export interface LastError { at: string; method: string; route: string }

export const JOB_KEY = "status/job.json";
export const ERROR_KEY = "status/error.json";

/** Ids and link tokens in a path are secrets: keep the route's shape only. */
export const routeShape = (path: string) => path.replace(/[A-Za-z0-9_-]{16,}/g, ":id");

async function put(env: Env, key: string, value: JobRun | LastError) {
  try {
    await env.BACKUPS.put(key, JSON.stringify(value), { httpMetadata: { contentType: "application/json" } });
  } catch (e) {
    // Never hides the problem being recorded. A job that can't be recorded shows up as overdue.
    console.warn("status write failed", key, e instanceof Error ? e.name : "error");
  }
}

export const recordJob = (env: Env, failed: string[], now = new Date()) =>
  put(env, JOB_KEY, { at: now.toISOString(), failed });

/** One object, overwritten: a flood of errors can't fill the bucket. */
export const recordError = (env: Env, method: string, path: string, now = new Date()) =>
  put(env, ERROR_KEY, { at: now.toISOString(), method, route: routeShape(path) });

async function get<T>(env: Env, key: string): Promise<T | null> {
  const o = await env.BACKUPS.get(key);
  return o ? await o.json<T>() : null;
}

export async function readStatus(env: Env): Promise<{ job: JobRun | null; lastError: LastError | null }> {
  const [job, lastError] = await Promise.all([get<JobRun>(env, JOB_KEY), get<LastError>(env, ERROR_KEY)]);
  return { job, lastError };
}
