-- One complete annual source snapshot; missing years may retain failed-check metadata.
CREATE TABLE holiday_years (
  year INTEGER PRIMARY KEY CHECK (year BETWEEN 1 AND 9999),
  data_json TEXT CHECK (data_json IS NULL OR json_valid(data_json)),
  origin TEXT CHECK (origin IN ('bundled', 'remote')),
  version TEXT CHECK (version IS NULL OR (length(version) = 64 AND version NOT GLOB '*[^0-9a-f]*')),
  updated_at TEXT,
  last_checked_at TEXT,
  last_error TEXT CHECK (last_error IN ('network', 'not-found', 'invalid-data')),
  CHECK ((data_json IS NULL AND origin IS NULL AND version IS NULL AND updated_at IS NULL)
    OR (data_json IS NOT NULL AND origin IS NOT NULL AND version IS NOT NULL AND updated_at IS NOT NULL)),
  CHECK (data_json IS NULL OR coalesce(json_type(data_json) = 'object' AND json_extract(data_json, '$.year') = year, 0)),
  CHECK (last_error IS NULL OR last_checked_at IS NOT NULL),
  CHECK (updated_at IS NULL OR (length(updated_at) = 24 AND substr(updated_at, 1, 4) BETWEEN '0001' AND '9999'
    AND coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 seconds'), '') = updated_at)),
  CHECK (last_checked_at IS NULL OR (length(last_checked_at) = 24 AND substr(last_checked_at, 1, 4) BETWEEN '0001' AND '9999'
    AND coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', last_checked_at, '+0 seconds'), '') = last_checked_at))
) STRICT;
