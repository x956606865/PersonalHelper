-- Manual calendar events have independent revisions and inclusive all-day ranges.
CREATE TABLE calendar_events (
  id TEXT PRIMARY KEY NOT NULL CHECK (
    length(id) = 36 AND length(replace(id, '-', '')) = 32
    AND substr(id, 9, 1) = '-' AND substr(id, 14, 1) = '-'
    AND substr(id, 19, 1) = '-' AND substr(id, 24, 1) = '-'
    AND substr(id, 15, 1) = '4' AND substr(id, 20, 1) IN ('8', '9', 'a', 'b')
    AND replace(id, '-', '') NOT GLOB '*[^0-9a-f]*'
  ),
  project_id TEXT REFERENCES projects(id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200 AND title = trim(title) AND instr(title, char(0)) = 0),
  markdown TEXT NOT NULL CHECK (length(markdown) <= 1000000 AND instr(markdown, char(0)) = 0),
  time_kind TEXT NOT NULL CHECK (time_kind IN ('all-day', 'timed')),
  start_date TEXT,
  end_date TEXT,
  start_instant TEXT,
  end_instant TEXT,
  time_zone TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 9007199254740991),
  created_at TEXT NOT NULL CHECK (length(created_at) = 24 AND substr(created_at, 1, 4) BETWEEN '0001' AND '9999' AND coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 seconds'), '') = created_at),
  updated_at TEXT NOT NULL CHECK (length(updated_at) = 24 AND substr(updated_at, 1, 4) BETWEEN '0001' AND '9999' AND coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 seconds'), '') = updated_at),
  CHECK (
    (time_kind = 'all-day' AND start_date IS NOT NULL AND end_date IS NOT NULL
      AND length(start_date) = 10 AND substr(start_date, 1, 4) BETWEEN '0001' AND '9999' AND coalesce(date(start_date, '+0 days'), '') = start_date
      AND length(end_date) = 10 AND substr(end_date, 1, 4) BETWEEN '0001' AND '9999' AND coalesce(date(end_date, '+0 days'), '') = end_date
      AND end_date >= start_date AND start_instant IS NULL AND end_instant IS NULL AND time_zone IS NULL)
    OR
    (time_kind = 'timed' AND start_date IS NULL AND end_date IS NULL
      AND start_instant IS NOT NULL AND end_instant IS NOT NULL AND time_zone IS NOT NULL
      AND length(start_instant) = 24 AND substr(start_instant, 1, 4) BETWEEN '0001' AND '9999' AND coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', start_instant, '+0 seconds'), '') = start_instant
      AND length(end_instant) = 24 AND substr(end_instant, 1, 4) BETWEEN '0001' AND '9999' AND coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', end_instant, '+0 seconds'), '') = end_instant
      AND end_instant > start_instant AND length(time_zone) BETWEEN 1 AND 100 AND instr(time_zone, char(0)) = 0)
  )
) STRICT;
CREATE INDEX calendar_events_updated ON calendar_events(updated_at DESC, id DESC);
CREATE INDEX calendar_events_project_updated ON calendar_events(project_id, updated_at DESC, id DESC);

CREATE TABLE calendar_event_images (
  event_id TEXT NOT NULL REFERENCES calendar_events(id) ON DELETE RESTRICT,
  asset_id TEXT PRIMARY KEY NOT NULL REFERENCES assets(id) ON DELETE RESTRICT
) STRICT;
CREATE INDEX calendar_event_images_owner ON calendar_event_images(event_id, asset_id);
CREATE TRIGGER calendar_event_images_ready BEFORE INSERT ON calendar_event_images
WHEN (SELECT state FROM assets WHERE id = NEW.asset_id) IS NOT 'ready'
BEGIN SELECT RAISE(ABORT, 'ATTACHMENT_NOT_READY'); END;
CREATE TRIGGER calendar_event_images_type BEFORE INSERT ON calendar_event_images
WHEN (SELECT media_type FROM assets WHERE id = NEW.asset_id) NOT IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp')
BEGIN SELECT RAISE(ABORT, 'CALENDAR_IMAGE_TYPE'); END;
CREATE TRIGGER calendar_event_images_limit BEFORE INSERT ON calendar_event_images
WHEN (SELECT count(*) FROM calendar_event_images WHERE event_id = NEW.event_id) >= 50
BEGIN SELECT RAISE(ABORT, 'ATTACHMENT_LIMIT'); END;
CREATE TRIGGER calendar_event_images_immutable BEFORE UPDATE ON calendar_event_images
BEGIN SELECT RAISE(ABORT, 'ATTACHMENT_OWNER_IMMUTABLE'); END;
CREATE TRIGGER calendar_image_remains_image BEFORE UPDATE OF media_type ON assets
WHEN NEW.media_type NOT IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp')
  AND EXISTS (SELECT 1 FROM calendar_event_images WHERE asset_id = OLD.id)
BEGIN SELECT RAISE(ABORT, 'CALENDAR_IMAGE_TYPE'); END;

DROP TRIGGER task_attachments_exclusive;
CREATE TRIGGER task_attachments_exclusive BEFORE INSERT ON task_attachments
WHEN EXISTS (SELECT 1 FROM project_note_attachments WHERE asset_id = NEW.asset_id) OR EXISTS (SELECT 1 FROM document_attachments WHERE asset_id = NEW.asset_id) OR EXISTS (SELECT 1 FROM calendar_event_images WHERE asset_id = NEW.asset_id)
BEGIN SELECT RAISE(ABORT, 'ATTACHMENT_ALREADY_OWNED'); END;

DROP TRIGGER project_note_attachments_exclusive;
CREATE TRIGGER project_note_attachments_exclusive BEFORE INSERT ON project_note_attachments
WHEN EXISTS (SELECT 1 FROM task_attachments WHERE asset_id = NEW.asset_id) OR EXISTS (SELECT 1 FROM document_attachments WHERE asset_id = NEW.asset_id) OR EXISTS (SELECT 1 FROM calendar_event_images WHERE asset_id = NEW.asset_id)
BEGIN SELECT RAISE(ABORT, 'ATTACHMENT_ALREADY_OWNED'); END;

DROP TRIGGER document_attachments_exclusive;
CREATE TRIGGER document_attachments_exclusive BEFORE INSERT ON document_attachments
WHEN EXISTS (SELECT 1 FROM task_attachments WHERE asset_id = NEW.asset_id) OR EXISTS (SELECT 1 FROM project_note_attachments WHERE asset_id = NEW.asset_id) OR EXISTS (SELECT 1 FROM calendar_event_images WHERE asset_id = NEW.asset_id)
BEGIN SELECT RAISE(ABORT, 'ATTACHMENT_ALREADY_OWNED'); END;

CREATE TRIGGER calendar_event_images_exclusive BEFORE INSERT ON calendar_event_images
WHEN EXISTS (SELECT 1 FROM task_attachments WHERE asset_id = NEW.asset_id) OR EXISTS (SELECT 1 FROM project_note_attachments WHERE asset_id = NEW.asset_id) OR EXISTS (SELECT 1 FROM document_attachments WHERE asset_id = NEW.asset_id)
BEGIN SELECT RAISE(ABORT, 'ATTACHMENT_ALREADY_OWNED'); END;

DROP TRIGGER referenced_asset_remains_ready;
CREATE TRIGGER referenced_asset_remains_ready BEFORE UPDATE OF state ON assets
WHEN NEW.state <> 'ready' AND (EXISTS (SELECT 1 FROM task_attachments WHERE asset_id = OLD.id) OR EXISTS (SELECT 1 FROM project_note_attachments WHERE asset_id = OLD.id) OR EXISTS (SELECT 1 FROM document_attachments WHERE asset_id = OLD.id) OR EXISTS (SELECT 1 FROM calendar_event_images WHERE asset_id = OLD.id))
BEGIN SELECT RAISE(ABORT, 'ATTACHMENT_REFERENCED'); END;
