-- Cozene — reservations taken by phone / Instagram, and friend-only rewards.
-- Idempotent: PGlite replays every migration on boot.

-- ─── manual reservations ────────────────────────────────────────────────────
-- Staff enter bookings that came by phone or DM. They have no LINE guest.
ALTER TABLE reservations ALTER COLUMN guest_id DROP NOT NULL;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'miniapp';
ALTER TABLE reservations DROP CONSTRAINT IF EXISTS reservations_source_check;
ALTER TABLE reservations ADD CONSTRAINT reservations_source_check
  CHECK (source IN ('miniapp', 'phone', 'instagram', 'walk_in', 'other'));

-- History steps for them: staff added / changed a booking.
ALTER TABLE reservation_events DROP CONSTRAINT IF EXISTS reservation_events_action_check;
ALTER TABLE reservation_events ADD CONSTRAINT reservation_events_action_check
  CHECK (action IN ('requested', 'confirmed', 'proposed', 'declined', 'cancelled', 'accepted', 'created', 'updated'));

-- ─── friend-only rewards ────────────────────────────────────────────────────
-- The first-visit reward is given only to guests who add the Official Account
-- as a LINE friend (switchable in Mother → Store).
ALTER TABLE benefits ADD COLUMN IF NOT EXISTS requires_friend boolean NOT NULL DEFAULT true;
