CREATE TABLE env_targets (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  canonical_path TEXT NOT NULL,
  location_key TEXT NOT NULL UNIQUE,
  parent_path TEXT NOT NULL,
  parent_identity TEXT NOT NULL,
  initialization TEXT NOT NULL CHECK (initialization IN ('pending','ready','fault')),
  revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  observation_revision INTEGER NOT NULL CHECK (observation_revision BETWEEN 1 AND 9007199254740991),
  observed_json TEXT NOT NULL CHECK (json_valid(observed_json)),
  accepted_json TEXT NOT NULL CHECK (json_valid(accepted_json)),
  initial_snapshot_json TEXT CHECK (initial_snapshot_json IS NULL OR json_valid(initial_snapshot_json)),
  original_staging_json TEXT CHECK (original_staging_json IS NULL OR json_valid(original_staging_json)),
  ignored_observation_revision INTEGER,
  observation_degraded INTEGER NOT NULL DEFAULT 0 CHECK (observation_degraded IN (0,1))
) STRICT;
CREATE INDEX env_targets_project ON env_targets(project_id,id);

CREATE TABLE env_originals (
  target_id TEXT PRIMARY KEY NOT NULL REFERENCES env_targets(id) ON DELETE RESTRICT,
  state TEXT NOT NULL CHECK (state IN ('present','absent-at-registration')),
  digest TEXT,
  bytes INTEGER,
  CHECK ((state='present' AND digest IS NOT NULL AND length(digest)=64 AND digest NOT GLOB '*[^a-f0-9]*' AND bytes IS NOT NULL AND bytes >= 0)
    OR (state='absent-at-registration' AND digest IS NULL AND bytes IS NULL))
) STRICT;
CREATE TRIGGER env_originals_no_update BEFORE UPDATE ON env_originals BEGIN
  SELECT RAISE(ABORT,'ENV_ORIGINAL_IMMUTABLE');
END;
CREATE TRIGGER env_originals_no_delete BEFORE DELETE ON env_originals BEGIN
  SELECT RAISE(ABORT,'ENV_ORIGINAL_IMMUTABLE');
END;

CREATE TABLE env_configs (
  id TEXT PRIMARY KEY NOT NULL,
  target_id TEXT NOT NULL REFERENCES env_targets(id) ON DELETE RESTRICT,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  text TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  UNIQUE (target_id,name)
) STRICT;
CREATE TABLE env_preferences (
  singleton INTEGER PRIMARY KEY CHECK (singleton=1),
  later_wins INTEGER NOT NULL CHECK (later_wins IN (0,1)),
  revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991)
) STRICT;
INSERT INTO env_preferences VALUES (1,0,1);

CREATE TABLE env_operations (
  id TEXT PRIMARY KEY NOT NULL,
  target_id TEXT NOT NULL REFERENCES env_targets(id) ON DELETE RESTRICT,
  preparation_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('apply','restore')),
  request_digest TEXT NOT NULL CHECK (length(request_digest)=64),
  before_json TEXT NOT NULL CHECK (json_valid(before_json)),
  intended_digest TEXT NOT NULL CHECK (length(intended_digest)=64),
  phase TEXT NOT NULL CHECK (phase IN ('intent','temporary','publishing','published','finished')),
  outcome TEXT NOT NULL CHECK (outcome IN ('pending','committed','not_committed','unknown')),
  changed INTEGER CHECK (changed IS NULL OR changed IN (0,1)),
  temp_json TEXT CHECK (temp_json IS NULL OR json_valid(temp_json)),
  CHECK ((outcome='committed' AND changed IS NOT NULL) OR (outcome!='committed' AND changed IS NULL))
) STRICT;
CREATE INDEX env_operations_target ON env_operations(target_id,id);

-- Keep request identity after config deletion, so an import retry cannot recreate it.
CREATE TABLE env_imports (
  config_id TEXT PRIMARY KEY NOT NULL,
  target_id TEXT NOT NULL REFERENCES env_targets(id) ON DELETE RESTRICT,
  observation_revision INTEGER NOT NULL CHECK (observation_revision BETWEEN 1 AND 9007199254740991)
) STRICT;
