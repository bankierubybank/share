type Handler = (params: Record<string, string>) => void;

const routes: { re: RegExp; keys: string[]; handler: Handler }[] = [];
let fallback: Handler = () => {};

export function route(pattern: string, handler: Handler) {
  const keys: string[] = [];
  const re = new RegExp(
    "^" + pattern.replace(/:(\w+)/g, (_, k) => {
      keys.push(k);
      return "([^/]+)";
    }) + "/?$",
  );
  routes.push({ re, keys, handler });
}

export function notFound(handler: Handler) {
  fallback = handler;
}

export function dispatch() {
  const path = location.pathname;
  for (const r of routes) {
    const m = path.match(r.re);
    if (m) {
      r.handler(Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])));
      return;
    }
  }
  fallback({});
}

export function navigate(path: string, replace = false) {
  afterPendingBack(() => {
    if (replace) history.replaceState(null, "", path);
    else history.pushState(null, "", path);
    window.scrollTo(0, 0);
    dispatch();
  });
}

// ---------- Back closes what's open first (0.12.15, UX review #2) ----------
// An open dialog adds a history entry of its own (same URL). The phone's Back button (or a swipe back) then closes
// the dialog instead of leaving the page under it. A dialog closed another way takes its entry off again: that
// history.back() is async, so pushes and navigations wait for it (else they'd be the entry it removes).
const backHandlers: (() => void)[] = [];
let ownBacks = 0;
let waiting: (() => void)[] = [];

function afterPendingBack(fn: () => void) {
  if (ownBacks > 0) waiting.push(fn);
  else fn();
}

/** Back runs `onBack` (once) instead of changing the page. The returned release takes the entry off again. */
export function onBack(onBackFn: () => void): () => void {
  const entry = () => onBackFn();
  afterPendingBack(() => {
    history.pushState({ ...(history.state ?? {}), overlay: backHandlers.length + 1 }, "", location.href);
    backHandlers.push(entry);
  });
  return () => afterPendingBack(() => {
    const i = backHandlers.lastIndexOf(entry);
    if (i < 0) return; // Back already used it
    backHandlers.splice(i, 1);
    ownBacks++;
    history.back();
  });
}

window.addEventListener("popstate", () => {
  if (ownBacks > 0) {
    ownBacks--;
    if (ownBacks === 0) {
      const run = waiting;
      waiting = [];
      run.forEach((fn) => fn());
    }
    return;
  }
  const top = backHandlers.pop();
  if (top) return top();
  dispatch();
});
