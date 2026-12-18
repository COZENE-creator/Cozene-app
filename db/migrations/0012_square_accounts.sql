-- Cozene — Square accounts managed in Mother (会計 page) instead of the env file.
-- Idempotent: PGlite replays every migration on boot.
--
-- Each store can save several Square accounts (e.g. sandbox for testing and the
-- live account) and switch which one is active. Tokens are encrypted by the app
-- (AES-GCM, key from SETTINGS_SECRET / ADMIN_SESSION_SECRET) and never sent to
-- the browser. With no saved account the SQUARE_* env vars still work.

CREATE TABLE IF NOT EXISTS square_accounts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id         uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  label            text NOT NULL,
  environment      text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  access_token_enc text NOT NULL,
  token_hint       text NOT NULL,          -- last 4 characters, to tell tokens apart
  webhook_key_enc  text,                   -- Square webhook signature key
  location_id      text,
  location_name    text,
  is_active        boolean NOT NULL DEFAULT false,
  created_by       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS square_accounts_one_active ON square_accounts(store_id) WHERE is_active;
