// Swapping content under a finger loses the tap: the element pressed is gone by the time it's released (ISSUES #91).
let pressed = false;
let timer: number | undefined;
let waiting: (() => void)[] = [];

function released() {
  // The click comes just after the release: let it land first.
  clearTimeout(timer);
  timer = window.setTimeout(() => {
    pressed = false;
    const run = waiting;
    waiting = [];
    run.forEach((fn) => fn());
  }, 100);
}

window.addEventListener("pointerdown", () => {
  clearTimeout(timer); // still settling the tap before: this one counts now
  pressed = true;
}, true);
window.addEventListener("pointerup", released, true);
window.addEventListener("pointercancel", released, true);

/** Runs `fn` now, or right after the tap in progress. */
export function afterPress(fn: () => void) {
  if (pressed) waiting.push(fn);
  else fn();
}
