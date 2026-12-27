-- AI に聞いた回数。だれが（会員の ID か、全体の 'all'）1日に何回使ったか。質問の文は残さない。
CREATE TABLE ai_usage (
  day TEXT NOT NULL,
  who TEXT NOT NULL,
  used INTEGER NOT NULL,
  PRIMARY KEY (day, who)
) STRICT, WITHOUT ROWID;
