-- 会員ごと、単元ごとの合計。画面を開くたびに plays を全部数え直さないために持つ。
CREATE TABLE progress (
  user_id TEXT NOT NULL REFERENCES users (id),
  topic TEXT NOT NULL,
  answered INTEGER NOT NULL,
  correct INTEGER NOT NULL,
  PRIMARY KEY (user_id, topic)
) STRICT, WITHOUT ROWID;

-- 全員に同じ値を、名前ごとに1行の JSON で置く。
CREATE TABLE settings (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT, WITHOUT ROWID;

-- 退会の途中の人だけを載せる索引。ふだんは空なので、登録のときの書く行は増えない。
CREATE INDEX users_deleting ON users (created_at) WHERE status = 'deleting';
