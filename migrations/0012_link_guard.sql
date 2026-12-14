-- v0.12.10 (security audit lead 5, ISSUES #68): "a trip always keeps one linked person", enforced in the write itself.
-- Never holds a row. A batch that unlinks or removes someone ends with
--   INSERT INTO link_guard (never) SELECT 1 WHERE <the trip has no linked person left>
-- which fails this CHECK and rolls the whole batch back, so two removals at once can't both pass the app's count.
-- (A trigger can't do it: moving my link to another person clears one email before setting the other.) Additive.
CREATE TABLE link_guard (
  never INTEGER CONSTRAINT last_link CHECK (never IS NULL)
);
