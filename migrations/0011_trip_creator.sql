-- v0.12.9 (security audit lead 8, ISSUES #72): who created a trip, so one sign-in can't create trips without end.
-- Existing trips stay NULL (not counted). Additive only.
ALTER TABLE groups ADD COLUMN created_by TEXT;
CREATE INDEX groups_created_by ON groups(created_by) WHERE created_by IS NOT NULL;
