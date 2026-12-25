CREATE TABLE IF NOT EXISTS maze_players (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'player' CHECK (role IN ('player','admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS maze_player_saves (
  player_id UUID PRIMARY KEY REFERENCES maze_players(id) ON DELETE CASCADE,
  save_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  revision BIGINT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT maze_save_object CHECK (jsonb_typeof(save_data) = 'object')
);
CREATE TABLE IF NOT EXISTS maze_refresh_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id UUID NOT NULL REFERENCES maze_players(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  replaced_by UUID REFERENCES maze_refresh_sessions(id)
);
CREATE INDEX IF NOT EXISTS maze_refresh_sessions_player_idx ON maze_refresh_sessions(player_id);
CREATE INDEX IF NOT EXISTS maze_refresh_sessions_expiry_idx ON maze_refresh_sessions(expires_at);
CREATE TABLE IF NOT EXISTS maze_announcements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS maze_products (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  price_minor INTEGER NOT NULL CHECK (price_minor >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  active BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO maze_products (id, title, price_minor, currency, active)
VALUES ('premium_lifetime', 'Premium Edition', 14900, 'INR', FALSE),
       ('whisper_hints_10', '10 Whisper Hints', 3900, 'INR', FALSE)
ON CONFLICT (id) DO NOTHING;

-- Razorpay test/live orders, webhook idempotency, and purchased player entitlements.
CREATE TABLE IF NOT EXISTS maze_payment_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id UUID NOT NULL REFERENCES maze_players(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES maze_products(id),
  razorpay_order_id TEXT NOT NULL UNIQUE,
  razorpay_payment_id TEXT UNIQUE,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency CHAR(3) NOT NULL,
  status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created','paid','failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS maze_payment_orders_player_idx ON maze_payment_orders(player_id,created_at DESC);
CREATE TABLE IF NOT EXISTS maze_payment_receipts (
  razorpay_payment_id TEXT PRIMARY KEY,
  razorpay_order_id TEXT NOT NULL,
  source TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS maze_payment_webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS maze_player_entitlements (
  player_id UUID NOT NULL REFERENCES maze_players(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES maze_products(id),
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(player_id,product_id)
);


-- Google Play Billing entitlements (purchase tokens are unique and idempotent).
ALTER TABLE maze_players ADD COLUMN IF NOT EXISTS premium_entitled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE maze_players ADD COLUMN IF NOT EXISTS hint_credits INTEGER NOT NULL DEFAULT 0 CHECK (hint_credits >= 0);
CREATE TABLE IF NOT EXISTS maze_play_purchases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  player_id UUID NOT NULL REFERENCES maze_players(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL CHECK (product_id IN ('premium_lifetime','whisper_hints_10')),
  purchase_token TEXT NOT NULL UNIQUE,
  order_id TEXT,
  purchase_time_millis BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS maze_play_purchases_player_idx ON maze_play_purchases(player_id);
