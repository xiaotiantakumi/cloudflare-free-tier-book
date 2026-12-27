-- 手元の PC が取りに来る「待ち」の表。
CREATE TABLE jobs (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  input TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'taken', 'done', 'failed')),
  claimed_at INTEGER NOT NULL DEFAULT 0,
  tries INTEGER NOT NULL DEFAULT 0
) STRICT;
-- 終わっていない行だけを載せる索引。終わった行がいくら増えても、読む行は増えない。
CREATE INDEX jobs_open ON jobs (id) WHERE status IN ('waiting', 'taken');

-- 期限の切れる行の例。片づけの相手。
CREATE TABLE drafts (
  id INTEGER PRIMARY KEY,
  expires_at INTEGER NOT NULL
) STRICT;
-- 期限で探すための索引。ないと、消すものがない日も全部の行を読む。
CREATE INDEX drafts_expiry ON drafts (expires_at);

-- 1日に送ったメールの数。
CREATE TABLE mail_count (
  day TEXT PRIMARY KEY,
  sent INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
