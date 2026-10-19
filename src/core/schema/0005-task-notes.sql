-- Notes are loaded separately, but edits share the owning task's revision.
CREATE TABLE task_notes (
  task_id TEXT PRIMARY KEY NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  markdown TEXT NOT NULL CHECK (length(markdown) <= 1000000 AND instr(markdown, char(0)) = 0)
) STRICT;

CREATE TABLE assets (
  id TEXT PRIMARY KEY NOT NULL CHECK (
    length(id) = 36 AND length(replace(id, '-', '')) = 32
    AND substr(id, 9, 1) = '-' AND substr(id, 14, 1) = '-'
    AND substr(id, 19, 1) = '-' AND substr(id, 24, 1) = '-'
    AND substr(id, 15, 1) = '4' AND substr(id, 20, 1) IN ('8', '9', 'a', 'b')
    AND replace(id, '-', '') NOT GLOB '*[^0-9a-f]*'
  ),
  original_name TEXT NOT NULL CHECK (length(original_name) BETWEEN 1 AND 1024 AND instr(original_name, char(0)) = 0 AND instr(original_name, '/') = 0),
  byte_length INTEGER NOT NULL CHECK (byte_length BETWEEN 0 AND 104857600),
  media_type TEXT NOT NULL CHECK (media_type IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/octet-stream')),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  created_at TEXT NOT NULL CHECK (length(created_at) = 24 AND substr(created_at, 1, 4) BETWEEN '0001' AND '9999' AND coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 seconds'), '') = created_at),
  state TEXT NOT NULL CHECK (state IN ('staging', 'ready', 'deleting'))
) STRICT;

CREATE INDEX assets_pending_cleanup ON assets(state) WHERE state = 'deleting';

CREATE TABLE task_attachments (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  asset_id TEXT PRIMARY KEY NOT NULL REFERENCES assets(id) ON DELETE RESTRICT
) STRICT;
CREATE INDEX task_attachments_by_task ON task_attachments(task_id, asset_id);

CREATE TRIGGER task_attachment_ready BEFORE INSERT ON task_attachments
WHEN (SELECT state FROM assets WHERE id = NEW.asset_id) IS NOT 'ready'
BEGIN SELECT RAISE(ABORT, 'ATTACHMENT_NOT_READY'); END;
CREATE TRIGGER task_attachment_limit BEFORE INSERT ON task_attachments
WHEN (SELECT count(*) FROM task_attachments WHERE task_id = NEW.task_id) >= 50
BEGIN SELECT RAISE(ABORT, 'ATTACHMENT_LIMIT'); END;
CREATE TRIGGER task_attachment_immutable BEFORE UPDATE ON task_attachments
BEGIN SELECT RAISE(ABORT, 'ATTACHMENT_OWNER_IMMUTABLE'); END;
CREATE TRIGGER referenced_asset_remains_ready BEFORE UPDATE OF state ON assets
WHEN NEW.state <> 'ready' AND EXISTS (SELECT 1 FROM task_attachments WHERE asset_id = OLD.id)
BEGIN SELECT RAISE(ABORT, 'ATTACHMENT_REFERENCED'); END;
