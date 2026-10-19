-- Initial schema for the first ordinary-task slice. Not applied by the app yet.
-- Runtime validation additionally checks named time zones and Unicode trimming.
CREATE TABLE tasks (
  id TEXT PRIMARY KEY NOT NULL CHECK (
    length(id) = 36 AND length(replace(id, '-', '')) = 32
    AND substr(id, 9, 1) = '-' AND substr(id, 14, 1) = '-'
    AND substr(id, 19, 1) = '-' AND substr(id, 24, 1) = '-'
    AND substr(id, 15, 1) = '4' AND substr(id, 20, 1) IN ('8', '9', 'a', 'b')
    AND replace(id, '-', '') NOT GLOB '*[^0-9a-f]*'
  ),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 500 AND title = trim(title) AND instr(title, char(0)) = 0),
  planned_kind TEXT NOT NULL DEFAULT 'none' CHECK (planned_kind IN ('none', 'date', 'datetime')),
  planned_date TEXT,
  planned_instant TEXT,
  planned_time_zone TEXT,
  due_kind TEXT NOT NULL DEFAULT 'none' CHECK (due_kind IN ('none', 'date', 'datetime')),
  due_date TEXT,
  due_instant TEXT,
  due_time_zone TEXT,
  completed_at TEXT CHECK (completed_at IS NULL OR (
    length(completed_at) = 24 AND substr(completed_at, 1, 4) BETWEEN '0001' AND '9999'
    AND coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', completed_at, '+0 seconds'), '') = completed_at
  )),
  created_at TEXT NOT NULL CHECK (
    length(created_at) = 24 AND substr(created_at, 1, 4) BETWEEN '0001' AND '9999'
    AND coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 seconds'), '') = created_at
  ),
  updated_at TEXT NOT NULL CHECK (
    length(updated_at) = 24 AND substr(updated_at, 1, 4) BETWEEN '0001' AND '9999'
    AND coalesce(strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 seconds'), '') = updated_at
  ),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 9007199254740991),
  CHECK (coalesce(
    (planned_kind = 'none' AND planned_date IS NULL AND planned_instant IS NULL AND planned_time_zone IS NULL)
    OR (planned_kind = 'date' AND planned_date IS NOT NULL AND planned_instant IS NULL AND planned_time_zone IS NULL
      AND length(planned_date) = 10 AND substr(planned_date, 1, 4) BETWEEN '0001' AND '9999'
      AND date(planned_date, '+0 days') = planned_date)
    OR (planned_kind = 'datetime' AND planned_date IS NULL AND planned_instant IS NOT NULL AND planned_time_zone IS NOT NULL
      AND length(planned_time_zone) BETWEEN 1 AND 100 AND length(planned_instant) = 24
      AND substr(planned_instant, 1, 4) BETWEEN '0001' AND '9999'
      AND strftime('%Y-%m-%dT%H:%M:%fZ', planned_instant, '+0 seconds') = planned_instant), 0)),
  CHECK (coalesce(
    (due_kind = 'none' AND due_date IS NULL AND due_instant IS NULL AND due_time_zone IS NULL)
    OR (due_kind = 'date' AND due_date IS NOT NULL AND due_instant IS NULL AND due_time_zone IS NULL
      AND length(due_date) = 10 AND substr(due_date, 1, 4) BETWEEN '0001' AND '9999'
      AND date(due_date, '+0 days') = due_date)
    OR (due_kind = 'datetime' AND due_date IS NULL AND due_instant IS NOT NULL AND due_time_zone IS NOT NULL
      AND length(due_time_zone) BETWEEN 1 AND 100 AND length(due_instant) = 24
      AND substr(due_instant, 1, 4) BETWEEN '0001' AND '9999'
      AND strftime('%Y-%m-%dT%H:%M:%fZ', due_instant, '+0 seconds') = due_instant), 0))
) STRICT;

CREATE INDEX tasks_created ON tasks(created_at DESC, id DESC);
CREATE INDEX tasks_open_created ON tasks(created_at DESC, id DESC) WHERE completed_at IS NULL;
CREATE INDEX tasks_completed_created ON tasks(created_at DESC, id DESC) WHERE completed_at IS NOT NULL;
