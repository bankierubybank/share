// The trip page after a change (0.12.11): src/lib/delta.ts, typed for the app.
import type { Bill, Summary, TripPage } from "./api";
import { mergeDelta as merge } from "../../src/lib/delta";
export { sinceOf } from "../../src/lib/delta";

export type DeltaPage = Omit<TripPage, "summary"> & { summary?: Summary; stamps?: [string, string][] };

export const mergeDelta = (d: DeltaPage, base: Bill[]): TripPage | null => merge(d, base) as TripPage | null;
