-- Organization tables; preserve every existing task field and revision.
CREATE TABLE projects (
  id TEXT PRIMARY KEY NOT NULL CHECK (
    length(id) = 36 AND length(replace(id, '-', '')) = 32
    AND substr(id, 9, 1) = '-' AND substr(id, 14, 1) = '-'
    AND substr(id, 19, 1) = '-' AND substr(id, 24, 1) = '-'
    AND substr(id, 15, 1) = '4' AND substr(id, 20, 1) IN ('8', '9', 'a', 'b')
    AND replace(id, '-', '') NOT GLOB '*[^0-9a-f]*'
  ),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200 AND name = trim(name) AND instr(name, char(0)) = 0),
  created_at TEXT NOT NULL CHECK (length(created_at) = 24 AND substr(created_at, 1, 4) BETWEEN '0001' AND '9999' AND coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 seconds'), '') = created_at),
  updated_at TEXT NOT NULL CHECK (length(updated_at) = 24 AND substr(updated_at, 1, 4) BETWEEN '0001' AND '9999' AND coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 seconds'), '') = updated_at),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 9007199254740991),
  category TEXT NOT NULL DEFAULT 'other' CHECK (category IN ('software', 'study', 'travel', 'other')),
  archived_at TEXT CHECK (archived_at IS NULL OR (length(archived_at) = 24 AND substr(archived_at, 1, 4) BETWEEN '0001' AND '9999' AND coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', archived_at, '+0 seconds'), '') = archived_at))
) STRICT;

CREATE TABLE task_lists (
  id TEXT PRIMARY KEY NOT NULL CHECK (
    length(id) = 36 AND length(replace(id, '-', '')) = 32
    AND substr(id, 9, 1) = '-' AND substr(id, 14, 1) = '-'
    AND substr(id, 19, 1) = '-' AND substr(id, 24, 1) = '-'
    AND substr(id, 15, 1) = '4' AND substr(id, 20, 1) IN ('8', '9', 'a', 'b')
    AND replace(id, '-', '') NOT GLOB '*[^0-9a-f]*'
  ),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200 AND name = trim(name) AND instr(name, char(0)) = 0),
  created_at TEXT NOT NULL CHECK (length(created_at) = 24 AND substr(created_at, 1, 4) BETWEEN '0001' AND '9999' AND coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 seconds'), '') = created_at),
  updated_at TEXT NOT NULL CHECK (length(updated_at) = 24 AND substr(updated_at, 1, 4) BETWEEN '0001' AND '9999' AND coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 seconds'), '') = updated_at),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 9007199254740991),
  project_id TEXT REFERENCES projects(id) ON DELETE RESTRICT
) STRICT;

ALTER TABLE tasks ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE RESTRICT;

CREATE TABLE task_list_items (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  list_id TEXT NOT NULL REFERENCES task_lists(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, list_id)
) STRICT;

CREATE INDEX projects_created ON projects(created_at DESC, id DESC);
CREATE INDEX task_lists_project_created ON task_lists(project_id, created_at DESC, id DESC);
CREATE INDEX tasks_project_created ON tasks(project_id, created_at DESC, id DESC);
CREATE INDEX task_list_items_list ON task_list_items(list_id, task_id);

CREATE TRIGGER task_list_item_insert_project BEFORE INSERT ON task_list_items
WHEN EXISTS (SELECT 1 FROM task_lists l WHERE l.id = NEW.list_id AND l.project_id IS NOT NULL
  AND l.project_id IS NOT (SELECT project_id FROM tasks WHERE id = NEW.task_id))
BEGIN SELECT RAISE(ABORT, 'TASK_LIST_PROJECT_MISMATCH'); END;

CREATE TRIGGER task_list_item_update_project BEFORE UPDATE ON task_list_items
WHEN EXISTS (SELECT 1 FROM task_lists l WHERE l.id = NEW.list_id AND l.project_id IS NOT NULL
  AND l.project_id IS NOT (SELECT project_id FROM tasks WHERE id = NEW.task_id))
BEGIN SELECT RAISE(ABORT, 'TASK_LIST_PROJECT_MISMATCH'); END;

CREATE TRIGGER task_project_guard BEFORE UPDATE OF project_id ON tasks
WHEN EXISTS (SELECT 1 FROM task_list_items i JOIN task_lists l ON l.id = i.list_id
  WHERE i.task_id = OLD.id AND l.project_id IS NOT NULL AND l.project_id IS NOT NEW.project_id)
BEGIN SELECT RAISE(ABORT, 'TASK_LIST_PROJECT_MISMATCH'); END;

CREATE TRIGGER task_list_scope_immutable BEFORE UPDATE OF project_id ON task_lists
WHEN OLD.project_id IS NOT NEW.project_id
BEGIN SELECT RAISE(ABORT, 'TASK_LIST_SCOPE_IMMUTABLE'); END;
