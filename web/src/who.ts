import type { Member } from "./api";

/**
 * Who did something, as the trip knows them (UI review #15). The server records the sign-in email; people in the trip
 * see the name it is linked to. Someone no longer linked keeps their email: there is no name left to show.
 */
export const whoDid = (actor: string | null, members: Pick<Member, "name" | "email">[]): string | null =>
  actor === null ? null : members.find((m) => m.email === actor)?.name ?? actor;
