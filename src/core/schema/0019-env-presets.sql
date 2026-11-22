CREATE TABLE env_presets (
  id TEXT PRIMARY KEY NOT NULL,
  target_id TEXT NOT NULL REFERENCES env_targets(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  config_ids TEXT NOT NULL CHECK (json_type(config_ids) = 'array'),
  sources TEXT NOT NULL CHECK (json_type(sources) = 'array'),
  revision INTEGER NOT NULL CHECK (revision > 0),
  UNIQUE (target_id, name)
) STRICT;
