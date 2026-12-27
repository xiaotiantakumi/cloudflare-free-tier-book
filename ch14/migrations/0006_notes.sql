-- 枠を何回使ったか。1日・1種類につき1行。日付は、枠が戻る UTC で区切る。
CREATE TABLE quota_usage (
  day TEXT NOT NULL,
  kind TEXT NOT NULL,
  used INTEGER NOT NULL,
  PRIMARY KEY (day, kind)
) STRICT, WITHOUT ROWID;

-- 会員がどのノートを読んだか。読んだ印と、読んだ人数の両方をこの表で兼ねる。
CREATE TABLE note_reads (
  slug TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users (id),
  PRIMARY KEY (user_id, slug)
) STRICT, WITHOUT ROWID;
