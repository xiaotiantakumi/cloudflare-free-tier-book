-- R2 に置いたファイルの台帳。1つにつき1行。
CREATE TABLE r2_objects (
  key TEXT PRIMARY KEY,
  size INTEGER NOT NULL CHECK (size >= 0)
) STRICT, WITHOUT ROWID;

-- 合計と上限。上限を超える合計は、この表が受け付けない。
CREATE TABLE r2_total (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  bytes INTEGER NOT NULL,
  cap INTEGER NOT NULL,
  CHECK (bytes <= cap)
) STRICT;
INSERT INTO r2_total (id, bytes, cap) VALUES (1, 0, 9000000000);

-- 台帳の行が変わるたびに、合計を直す。
CREATE TRIGGER r2_objects_added AFTER INSERT ON r2_objects BEGIN
  UPDATE r2_total SET bytes = bytes + NEW.size;
END;
CREATE TRIGGER r2_objects_changed AFTER UPDATE OF size ON r2_objects BEGIN
  UPDATE r2_total SET bytes = bytes + NEW.size - OLD.size;
END;
CREATE TRIGGER r2_objects_removed AFTER DELETE ON r2_objects BEGIN
  UPDATE r2_total SET bytes = bytes - OLD.size;
END;
