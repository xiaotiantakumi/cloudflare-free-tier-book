-- 会員がどの日にどの問題を開いたか。1日の回数と進み具合を、この1つの表で兼ねる。
CREATE TABLE plays (
  user_id TEXT NOT NULL REFERENCES users (id),
  day TEXT NOT NULL,
  question_id TEXT NOT NULL,
  correct INTEGER CHECK (correct IN (0, 1)),
  PRIMARY KEY (user_id, day, question_id)
) STRICT, WITHOUT ROWID;
