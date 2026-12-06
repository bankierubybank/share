import { describe, expect, it } from "vitest";
import { deleteKeys, R2_DELETE_MAX } from "../../src/lib/r2";

describe("deleteKeys (ISSUES #74)", () => {
  const bucket = () => {
    const calls: string[][] = [];
    return { calls, b: { delete: async (k: string[]) => { if (k.length > R2_DELETE_MAX) throw new Error("too many"); calls.push(k); } } as unknown as R2Bucket };
  };

  it("splits 2501 keys into calls of at most 1000, in order", async () => {
    const { calls, b } = bucket();
    const keys = Array.from({ length: 2501 }, (_, i) => `k${i}`);
    await deleteKeys(b, keys);
    expect(calls.map((c) => c.length)).toEqual([1000, 1000, 501]);
    expect(calls.flat()).toEqual(keys);
  });

  it("makes no call for no keys", async () => {
    const { calls, b } = bucket();
    await deleteKeys(b, []);
    expect(calls).toEqual([]);
  });
});
