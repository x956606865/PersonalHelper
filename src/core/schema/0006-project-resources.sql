-- Explicit owners preserve foreign keys and the existing asset lifecycle.
CREATE TABLE project_notes (
  project_id TEXT PRIMARY KEY NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  markdown TEXT NOT NULL CHECK (length(markdown) <= 1000000 AND instr(markdown, char(0)) = 0)
) STRICT;
CREATE TABLE project_documents (
  id TEXT PRIMARY KEY NOT NULL CHECK (
    length(id) = 36 AND length(replace(id, '-', '')) = 32
    AND substr(id, 9, 1) = '-' AND substr(id, 14, 1) = '-'
    AND substr(id, 19, 1) = '-' AND substr(id, 24, 1) = '-'
    AND substr(id, 15, 1) = '4' AND substr(id, 20, 1) IN ('8', '9', 'a', 'b')
    AND replace(id, '-', '') NOT GLOB '*[^0-9a-f]*'
  ),
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200 AND title = trim(title) AND instr(title, char(0)) = 0),
  title_search TEXT NOT NULL,
  markdown TEXT NOT NULL CHECK (length(markdown) <= 1000000 AND instr(markdown, char(0)) = 0),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 9007199254740991),
  created_at TEXT NOT NULL CHECK (length(created_at) = 24 AND substr(created_at, 1, 4) BETWEEN '0001' AND '9999' AND coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 seconds'), '') = created_at),
  updated_at TEXT NOT NULL CHECK (length(updated_at) = 24 AND substr(updated_at, 1, 4) BETWEEN '0001' AND '9999' AND coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 seconds'), '') = updated_at)
) STRICT;
CREATE INDEX project_documents_updated ON project_documents(project_id, updated_at DESC, id DESC);
CREATE TRIGGER document_project_immutable BEFORE UPDATE OF project_id ON project_documents
WHEN OLD.project_id IS NOT NEW.project_id
BEGIN SELECT RAISE(ABORT, 'DOCUMENT_PROJECT_IMMUTABLE'); END;

CREATE TABLE milestones (
  id TEXT PRIMARY KEY NOT NULL CHECK (
    length(id) = 36 AND length(replace(id, '-', '')) = 32
    AND substr(id, 9, 1) = '-' AND substr(id, 14, 1) = '-'
    AND substr(id, 19, 1) = '-' AND substr(id, 24, 1) = '-'
    AND substr(id, 15, 1) = '4' AND substr(id, 20, 1) IN ('8', '9', 'a', 'b')
    AND replace(id, '-', '') NOT GLOB '*[^0-9a-f]*'
  ),
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200 AND title = trim(title) AND instr(title, char(0)) = 0),
  target_date TEXT CHECK (target_date IS NULL OR (length(target_date) = 10 AND substr(target_date, 1, 4) BETWEEN '0001' AND '9999'
    AND coalesce(date(target_date, '+0 days'), '') = target_date)),
  achieved_at TEXT CHECK (achieved_at IS NULL OR (length(achieved_at) = 24 AND substr(achieved_at, 1, 4) BETWEEN '0001' AND '9999' AND coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', achieved_at, '+0 seconds'), '') = achieved_at)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 9007199254740991),
  created_at TEXT NOT NULL CHECK (length(created_at) = 24 AND substr(created_at, 1, 4) BETWEEN '0001' AND '9999' AND coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 seconds'), '') = created_at),
  updated_at TEXT NOT NULL CHECK (length(updated_at) = 24 AND substr(updated_at, 1, 4) BETWEEN '0001' AND '9999' AND coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 seconds'), '') = updated_at)
) STRICT;
CREATE INDEX milestones_project_created ON milestones(project_id, created_at DESC, id DESC);
CREATE TABLE milestone_tasks (
  milestone_id TEXT NOT NULL REFERENCES milestones(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  PRIMARY KEY (milestone_id, task_id)
) STRICT;
CREATE INDEX milestone_tasks_task ON milestone_tasks(task_id, milestone_id);
CREATE TRIGGER milestone_task_same_project BEFORE INSERT ON milestone_tasks
WHEN (SELECT project_id FROM milestones WHERE id = NEW.milestone_id) IS NOT (SELECT project_id FROM tasks WHERE id = NEW.task_id)
BEGIN SELECT RAISE(ABORT, 'MILESTONE_PROJECT_MISMATCH'); END;
CREATE TRIGGER milestone_task_immutable BEFORE UPDATE ON milestone_tasks
BEGIN SELECT RAISE(ABORT, 'MILESTONE_TASK_IMMUTABLE'); END;
CREATE TRIGGER milestone_project_immutable BEFORE UPDATE OF project_id ON milestones
WHEN OLD.project_id IS NOT NEW.project_id
BEGIN SELECT RAISE(ABORT, 'MILESTONE_PROJECT_IMMUTABLE'); END;
CREATE TRIGGER milestone_task_project_guard BEFORE UPDATE OF project_id ON tasks
WHEN EXISTS (SELECT 1 FROM milestone_tasks mt JOIN milestones m ON m.id = mt.milestone_id
  WHERE mt.task_id = OLD.id AND m.project_id IS NOT NEW.project_id)
BEGIN SELECT RAISE(ABORT, 'MILESTONE_PROJECT_MISMATCH'); END;

CREATE TABLE project_note_attachments (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  asset_id TEXT PRIMARY KEY NOT NULL REFERENCES assets(id) ON DELETE RESTRICT
) STRICT;
CREATE INDEX project_note_attachments_owner ON project_note_attachments(project_id, asset_id);
CREATE TRIGGER project_note_attachments_ready BEFORE INSERT ON project_note_attachments
WHEN (SELECT state FROM assets WHERE id = NEW.asset_id) IS NOT 'ready'
BEGIN SELECT RAISE(ABORT, 'ATTACHMENT_NOT_READY'); END;
CREATE TRIGGER project_note_attachments_limit BEFORE INSERT ON project_note_attachments
WHEN (SELECT count(*) FROM project_note_attachments WHERE project_id = NEW.project_id) >= 50
BEGIN SELECT RAISE(ABORT, 'ATTACHMENT_LIMIT'); END;
CREATE TRIGGER project_note_attachments_immutable BEFORE UPDATE ON project_note_attachments
BEGIN SELECT RAISE(ABORT, 'ATTACHMENT_OWNER_IMMUTABLE'); END;

CREATE TABLE document_attachments (
  document_id TEXT NOT NULL REFERENCES project_documents(id) ON DELETE RESTRICT,
  asset_id TEXT PRIMARY KEY NOT NULL REFERENCES assets(id) ON DELETE RESTRICT
) STRICT;
CREATE INDEX document_attachments_owner ON document_attachments(document_id, asset_id);
CREATE TRIGGER document_attachments_ready BEFORE INSERT ON document_attachments
WHEN (SELECT state FROM assets WHERE id = NEW.asset_id) IS NOT 'ready'
BEGIN SELECT RAISE(ABORT, 'ATTACHMENT_NOT_READY'); END;
CREATE TRIGGER document_attachments_limit BEFORE INSERT ON document_attachments
WHEN (SELECT count(*) FROM document_attachments WHERE document_id = NEW.document_id) >= 50
BEGIN SELECT RAISE(ABORT, 'ATTACHMENT_LIMIT'); END;
CREATE TRIGGER document_attachments_immutable BEFORE UPDATE ON document_attachments
BEGIN SELECT RAISE(ABORT, 'ATTACHMENT_OWNER_IMMUTABLE'); END;

CREATE TRIGGER task_attachments_exclusive BEFORE INSERT ON task_attachments
WHEN EXISTS (SELECT 1 FROM project_note_attachments WHERE asset_id = NEW.asset_id) OR EXISTS (SELECT 1 FROM document_attachments WHERE asset_id = NEW.asset_id)
BEGIN SELECT RAISE(ABORT, 'ATTACHMENT_ALREADY_OWNED'); END;

CREATE TRIGGER project_note_attachments_exclusive BEFORE INSERT ON project_note_attachments
WHEN EXISTS (SELECT 1 FROM task_attachments WHERE asset_id = NEW.asset_id) OR EXISTS (SELECT 1 FROM document_attachments WHERE asset_id = NEW.asset_id)
BEGIN SELECT RAISE(ABORT, 'ATTACHMENT_ALREADY_OWNED'); END;

CREATE TRIGGER document_attachments_exclusive BEFORE INSERT ON document_attachments
WHEN EXISTS (SELECT 1 FROM task_attachments WHERE asset_id = NEW.asset_id) OR EXISTS (SELECT 1 FROM project_note_attachments WHERE asset_id = NEW.asset_id)
BEGIN SELECT RAISE(ABORT, 'ATTACHMENT_ALREADY_OWNED'); END;

DROP TRIGGER referenced_asset_remains_ready;
CREATE TRIGGER referenced_asset_remains_ready BEFORE UPDATE OF state ON assets
WHEN NEW.state <> 'ready' AND (EXISTS (SELECT 1 FROM task_attachments WHERE asset_id = OLD.id) OR EXISTS (SELECT 1 FROM project_note_attachments WHERE asset_id = OLD.id) OR EXISTS (SELECT 1 FROM document_attachments WHERE asset_id = OLD.id))
BEGIN SELECT RAISE(ABORT, 'ATTACHMENT_REFERENCED'); END;
