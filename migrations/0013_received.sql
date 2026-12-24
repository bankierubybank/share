-- v0.12.19: the person who was paid confirms that a payment arrived. NULL = not confirmed (or not a payment).
-- Never changes a balance. Payments from before stay NULL. Additive only.
ALTER TABLE bills ADD COLUMN received_at TEXT;
