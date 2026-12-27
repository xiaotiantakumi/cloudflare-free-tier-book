CREATE TABLE users (id TEXT PRIMARY KEY) STRICT, WITHOUT ROWID;

-- 利用者の数。登録のたびに全部の行を数えないために持つ。
CREATE TABLE counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL) STRICT, WITHOUT ROWID;
INSERT INTO counters (name, value) VALUES ('users', 0);

CREATE TABLE answers (
  user_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  PRIMARY KEY (user_id, question_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE access (user_id TEXT PRIMARY KEY, paid_until INTEGER NOT NULL) STRICT, WITHOUT ROWID;

-- 使った量。1日・操作の種類ごとに1行。
CREATE TABLE usage (
  day TEXT NOT NULL,
  op TEXT NOT NULL,
  rows_written INTEGER NOT NULL,
  PRIMARY KEY (day, op)
) STRICT, WITHOUT ROWID;
