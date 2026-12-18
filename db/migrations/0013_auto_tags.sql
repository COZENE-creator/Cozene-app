-- Cozene — automatic tags (Mother → タグ).
-- Idempotent: PGlite replays every migration on boot.
--
-- A tag with a rule is given to every customer the rule matches (orders by menu
-- category / keywords, check-in time, spend per person, days since the last
-- visit) and removed when it stops matching. Those rows are user_tags.source =
-- 'rule'; tags staff set by hand stay 'manual'. Rule shapes: mother/src/lib/auto-tag-rules.ts.

ALTER TABLE tags ADD COLUMN IF NOT EXISTS rule jsonb;
ALTER TABLE tags ADD COLUMN IF NOT EXISTS sort_order int NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_user_tags_source ON user_tags(tag_id, source);
