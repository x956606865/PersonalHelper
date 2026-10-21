CREATE TABLE services (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80 AND name = trim(name)),
  start_command TEXT NOT NULL CHECK (length(start_command) BETWEEN 1 AND 8000 AND length(trim(start_command)) > 0),
  stop_command TEXT CHECK (stop_command IS NULL OR (length(stop_command) BETWEEN 1 AND 8000 AND length(trim(stop_command)) > 0)),
  directory TEXT NOT NULL CHECK (length(directory) >= 2 AND substr(directory, 1, 1) = '/'),
  ports_json TEXT NOT NULL CHECK (json_valid(ports_json) AND json_type(ports_json) = 'array'),
  position INTEGER NOT NULL CHECK (position >= 0),
  revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991)
) STRICT;
CREATE INDEX services_project ON services(project_id, position, id);

CREATE TABLE service_actions (
  id TEXT PRIMARY KEY NOT NULL,
  service_id TEXT NOT NULL REFERENCES services(id) ON DELETE RESTRICT,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80 AND name = trim(name)),
  command TEXT NOT NULL CHECK (length(command) BETWEEN 1 AND 8000 AND length(trim(command)) > 0),
  position INTEGER NOT NULL CHECK (position >= 0)
) STRICT;
CREATE INDEX service_actions_service ON service_actions(service_id, position, id);

-- Identity of each process group reiPanel spawned, kept only so a crash leaves recognizable orphans.
-- Runtime state itself is never persisted.
CREATE TABLE service_runs (
  run_id TEXT PRIMARY KEY NOT NULL,
  service_id TEXT NOT NULL REFERENCES services(id) ON DELETE RESTRICT,
  action_id TEXT REFERENCES service_actions(id) ON DELETE RESTRICT,
  session_id TEXT NOT NULL,
  pid INTEGER NOT NULL CHECK (pid >= 1),
  pgid INTEGER NOT NULL CHECK (pgid = pid),
  start_marker TEXT NOT NULL CHECK (length(trim(start_marker)) > 0),
  stop_command TEXT CHECK (stop_command IS NULL OR length(stop_command) BETWEEN 1 AND 8000),
  started_at TEXT NOT NULL CHECK (length(started_at) = 24),
  CHECK (action_id IS NULL OR stop_command IS NULL)
) STRICT;
CREATE INDEX service_runs_service ON service_runs(service_id);
