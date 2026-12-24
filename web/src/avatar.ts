// A person's round initial. The colour follows their place in the trip's list, so two people with the same first
// letter look different (0.12.19). Colours: .avatar.c0 … .c7 in styles.css.
import { h } from "./dom";

export const AVATAR_COLOURS = 8;

export const avatar = (name: string, index: number, slot?: string) =>
  h("div", { ...(slot ? { slot } : {}), class: `avatar initial c${Math.max(index, 0) % AVATAR_COLOURS}`, "aria-hidden": "true" },
    [...name.trim()][0]?.toUpperCase() ?? "?");
