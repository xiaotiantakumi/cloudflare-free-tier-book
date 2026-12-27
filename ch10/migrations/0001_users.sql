-- 利用者の表。認証基盤が出した ID だけを持ち、メールアドレスや氏名は置かない。
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'deleting')),
  created_at INTEGER NOT NULL
) STRICT;
