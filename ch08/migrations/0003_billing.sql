-- Stripe の顧客 ID と、アプリの利用者 ID の対応。メールアドレスは持たない。
CREATE TABLE customers (
  user_id TEXT PRIMARY KEY REFERENCES users (id),
  customer_id TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
) STRICT;

-- 契約1つにつき1行。権利があるかどうかは access_until と refunded で決める。
CREATE TABLE subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  status TEXT NOT NULL,
  access_until INTEGER NOT NULL,
  refunded INTEGER NOT NULL DEFAULT 0 CHECK (refunded IN (0, 1)),
  rev INTEGER NOT NULL DEFAULT 0,
  synced_at INTEGER NOT NULL
) STRICT;
CREATE INDEX subscriptions_by_user ON subscriptions (user_id);

-- 処理し終えた通知の ID。同じ通知が2回届いても、1回だけ処理する。
CREATE TABLE stripe_events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  processed_at INTEGER NOT NULL
) STRICT;
