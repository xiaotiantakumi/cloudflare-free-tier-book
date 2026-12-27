-- 失敗だけを数える。1日・種類ごとに1行。中身の文は持たない。
CREATE TABLE failures (
  day TEXT NOT NULL,
  kind TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (day, kind)
) STRICT, WITHOUT ROWID;
