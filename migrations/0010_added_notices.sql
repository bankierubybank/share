-- v0.12.2 (security audit lead 4): the "X added you to this trip" push goes to a person at most once per trip.
-- Without this, toggling someone's email (or removing and re-adding them) re-sent it every time. Additive only.
-- Not in the nightly backup: losing it only means one more notice.
CREATE TABLE added_notices (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  identity TEXT NOT NULL,
  PRIMARY KEY (group_id, identity)
);
