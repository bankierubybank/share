// Here, not only in the trip page: home (Sign out) and the join page ask questions too (ISSUES #90).
import "@material/web/dialog/dialog.js";
import { h } from "./dom";
import { t } from "./i18n";
import { afterPendingBack, onBack } from "./router";

export type MdDialog = HTMLElement & { open: boolean; returnValue: string; show(): Promise<void>; close(v?: string): Promise<void> };

/** Asks before a dialog with unsaved changes is cancelled (0.12.15, UX review #1). Set by `guardUnsaved`. */
const guards = new WeakMap<MdDialog, () => boolean>();

/**
 * Cancel, Escape, a tap outside and Back ask "Discard changes?" while `dirty()` is true; Save closes as usual.
 * Cancel buttons call `cancelDialog(d)` instead of `d.close("cancel")`.
 */
export function guardUnsaved(d: MdDialog, dirty: () => boolean) {
  guards.set(d, dirty);
  // md-dialog fires a cancelable "cancel" on Escape and on a tap outside.
  d.addEventListener("cancel", (e) => {
    if (!dirty()) return;
    e.preventDefault();
    void cancelDialog(d);
  });
}

/** Closes with "cancel" unless it has unsaved changes the user wants to keep. Resolves true when it closed. */
export async function cancelDialog(d: MdDialog): Promise<boolean> {
  if (guards.get(d)?.() && !(await confirmDialog(t("discard.title"), t("discard.text"), t("discard.ok")))) return false;
  await d.close("cancel");
  return true;
}

/** Mounts a dialog, opens it, removes it from DOM after close. Resolves with returnValue. */
export function openDialog(dialog: MdDialog): Promise<string> {
  document.body.appendChild(dialog);
  // Back closes the dialog, not the page under it (asking first if it has unsaved changes).
  let release: (() => void) | null = null;
  const arm = () => {
    release = onBack(() => {
      release = null;
      void cancelDialog(dialog).then((closed) => { if (!closed && dialog.isConnected) arm(); });
    });
  };
  arm();
  return new Promise((resolve) => {
    // data-ready marks the end of the open animation (E2E waits for it before typing).
    dialog.addEventListener("opened", () => (dialog.dataset.ready = "1"), { once: true });
    const letGo = () => {
      release?.();
      release = null;
    };
    // The history entry goes as the dialog starts to close, and callers go on only once that has landed: a pending
    // history.back() cancels a page load started right after it, e.g. sign-out's (0.12.16, ISSUES #89).
    dialog.addEventListener("close", letGo);
    dialog.addEventListener("closed", () => {
      letGo();
      afterPendingBack(() => {
        dialog.remove();
        resolve(dialog.returnValue);
      });
    }, { once: true });
    // Wait one frame so the element upgrades before opening (Safari).
    requestAnimationFrame(() => dialog.show());
  });
}

export async function confirmDialog(title: string, text: string, confirmLabel = t("common.delete")): Promise<boolean> {
  const d = h(
    "md-dialog",
    { dataset: { testid: "confirm-dialog" } },
    h("div", { slot: "headline" }, title),
    h("div", { slot: "content", class: "md-typescale-body-medium" }, text),
    h(
      "div",
      { slot: "actions" },
      h("md-text-button", { onclick: () => d.close("cancel"), dataset: { testid: "confirm-cancel" } }, t("common.cancel")),
      h("md-filled-tonal-button", { onclick: () => d.close("ok"), dataset: { testid: "confirm-ok" } }, confirmLabel),
    ),
  ) as MdDialog;
  return (await openDialog(d)) === "ok";
}

type Field = HTMLElement & { value: string; error: boolean; errorText: string; focus(): void };

/** Single text-field prompt. `validate` returns an error message or null. */
export async function promptDialog(
  title: string,
  label: string,
  value: string,
  submit: (v: string) => Promise<string | null>,
): Promise<boolean> {
  const field = h("md-outlined-text-field", { label, value, maxLength: 60, dataset: { testid: "prompt-input" } }) as Field;
  const save = async () => {
    const v = field.value.trim();
    if (!v) {
      field.error = true;
      field.errorText = t("common.required");
      return;
    }
    const err = await submit(v);
    if (err) {
      field.error = true;
      field.errorText = err;
      return;
    }
    d.close("ok");
  };
  const d = h(
    "md-dialog",
    { dataset: { testid: "prompt-dialog" } },
    h("div", { slot: "headline" }, title),
    h(
      "form",
      { slot: "content", id: "prompt-form", onsubmit: (e: Event) => { e.preventDefault(); save(); } },
      field,
    ),
    h(
      "div",
      { slot: "actions" },
      h("md-text-button", { onclick: () => d.close("cancel") }, t("common.cancel")),
      h("md-filled-button", { onclick: save, dataset: { testid: "prompt-save" } }, t("common.save")),
    ),
  ) as MdDialog;
  d.addEventListener("opened", () => field.focus(), { once: true });
  return (await openDialog(d)) === "ok";
}
