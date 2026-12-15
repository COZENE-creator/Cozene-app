-- Cozene — link Square bills to the LINE guests who checked in.
-- Idempotent: PGlite replays every migration on boot.
--
-- A bill from the Square register has no LINE id. Mother matches it to the
-- guests checked in at the same store: by seat (the Square ticket name, e.g.
-- "C3" or "Table 2") and time. Bills it can't decide go to the 要確認 list
-- in Mother → 会計, where staff pick the guests.

ALTER TABLE orders ADD COLUMN IF NOT EXISTS ticket_name text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS visit_id uuid REFERENCES visits(visit_id) ON DELETE SET NULL;
-- reference: in-app order (LINE id on the order)   seat: ticket name = seat
-- time: the only guest checked in at the time       manual: staff picked
-- pending: several possible guests (要確認)          none: nobody checked in
-- ignored: staff said no guest
ALTER TABLE orders ADD COLUMN IF NOT EXISTS match_status text;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_match_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_match_status_check
  CHECK (match_status IS NULL OR match_status IN ('reference', 'seat', 'time', 'manual', 'pending', 'none', 'ignored'));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS matched_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS matched_by text;
CREATE INDEX IF NOT EXISTS idx_orders_match ON orders(store_id, match_status);

-- Everyone who shared the bill (a table of 3 who all checked in).
-- orders.user_id stays the first guest, for older queries.
CREATE TABLE IF NOT EXISTS order_guests (
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  user_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  visit_id uuid REFERENCES visits(visit_id) ON DELETE SET NULL,
  PRIMARY KEY (order_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_order_guests_user ON order_guests(user_id);
CREATE INDEX IF NOT EXISTS idx_order_guests_visit ON order_guests(visit_id);

-- Orders already linked (in-app ordering) keep their guest.
INSERT INTO order_guests (order_id, user_id)
  SELECT id, user_id FROM orders WHERE user_id IS NOT NULL
  ON CONFLICT DO NOTHING;
UPDATE orders SET match_status = 'reference' WHERE user_id IS NOT NULL AND match_status IS NULL;
