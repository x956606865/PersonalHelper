-- One-level child steps. Parent revision guards the entire checklist.
CREATE TABLE subtasks (
  id TEXT PRIMARY KEY NOT NULL CHECK (
    length(id) = 36 AND length(replace(id, '-', '')) = 32
    AND substr(id, 9, 1) = '-' AND substr(id, 14, 1) = '-'
    AND substr(id, 19, 1) = '-' AND substr(id, 24, 1) = '-'
    AND substr(id, 15, 1) = '4' AND substr(id, 20, 1) IN ('8', '9', 'a', 'b')
    AND replace(id, '-', '') NOT GLOB '*[^0-9a-f]*'
  ),
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 500 AND title = trim(title) AND instr(title, char(0)) = 0),
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 9007199254740991),
  created_at TEXT NOT NULL CHECK (length(created_at) = 24 AND substr(created_at, 1, 4) BETWEEN '0001' AND '9999' AND coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 seconds'), '') = created_at),
  updated_at TEXT NOT NULL CHECK (length(updated_at) = 24 AND substr(updated_at, 1, 4) BETWEEN '0001' AND '9999' AND coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 seconds'), '') = updated_at),
  completed_at TEXT CHECK (completed_at IS NULL OR (length(completed_at) = 24 AND substr(completed_at, 1, 4) BETWEEN '0001' AND '9999' AND coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', completed_at, '+0 seconds'), '') = completed_at)),
  UNIQUE (task_id, position),
  CHECK (id <> task_id)
) STRICT;

CREATE TRIGGER subtask_parent_immutable BEFORE UPDATE OF task_id ON subtasks
WHEN OLD.task_id IS NOT NEW.task_id
BEGIN SELECT RAISE(ABORT, 'SUBTASK_PARENT_IMMUTABLE'); END;
