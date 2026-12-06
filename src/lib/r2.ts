/** R2's binding takes at most 1000 keys per delete() (R2 Workers API reference); local R2 doesn't enforce it. */
export const R2_DELETE_MAX = 1000;

/** Deletes any number of keys, 1000 per call. */
export async function deleteKeys(bucket: R2Bucket, keys: string[]): Promise<void> {
  for (let i = 0; i < keys.length; i += R2_DELETE_MAX) await bucket.delete(keys.slice(i, i + R2_DELETE_MAX));
}
