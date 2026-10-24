-- SERVICE-R38—R41: background services (start/stop/status commands, not owned by reiPanel) and per-service environment.
-- Every existing row becomes a foreground service with no extra environment.
ALTER TABLE services ADD COLUMN kind TEXT NOT NULL DEFAULT 'foreground' CHECK (kind IN ('foreground', 'background'));
ALTER TABLE services ADD COLUMN status_command TEXT CHECK (status_command IS NULL OR (length(status_command) BETWEEN 1 AND 8000 AND length(trim(status_command)) > 0));
ALTER TABLE services ADD COLUMN env_json TEXT NOT NULL DEFAULT '{"variables":[],"path":[]}' CHECK (json_valid(env_json) AND json_type(env_json) = 'object');
-- Table CHECKs cannot be added by ALTER TABLE, so the cross-column rules live in triggers.
CREATE TRIGGER services_kind_insert BEFORE INSERT ON services
WHEN NOT (NEW.kind = 'foreground' AND NEW.status_command IS NULL
  OR NEW.kind = 'background' AND NEW.stop_command IS NOT NULL AND (NEW.status_command IS NOT NULL OR json_array_length(NEW.ports_json) > 0))
BEGIN SELECT RAISE(ABORT, 'CHECK constraint failed: service kind'); END;
CREATE TRIGGER services_kind_update BEFORE UPDATE OF kind, stop_command, status_command, ports_json ON services
WHEN NOT (NEW.kind = 'foreground' AND NEW.status_command IS NULL
  OR NEW.kind = 'background' AND NEW.stop_command IS NOT NULL AND (NEW.status_command IS NOT NULL OR json_array_length(NEW.ports_json) > 0))
BEGIN SELECT RAISE(ABORT, 'CHECK constraint failed: service kind'); END;
