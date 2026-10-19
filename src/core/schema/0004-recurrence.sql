-- One current series and at most one undo snapshot per task; no occurrence history.
CREATE TABLE task_recurrences (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE RESTRICT,
  state_json TEXT NOT NULL CHECK (
    json_valid(state_json) AND json_type(state_json) = 'object'
    AND json_type(state_json, '$.rule') IS 'object'
    AND json_type(state_json, '$.anchorDate') IS 'text'
    AND json_type(state_json, '$.scheduledDate') IS 'text'
    AND json_type(state_json, '$.completedCount') IS 'integer'
    AND json_extract(state_json, '$.completedCount') BETWEEN 0 AND 9007199254740991
    AND (json_type(state_json, '$.ended') IS 'true' OR json_type(state_json, '$.ended') IS 'false')
  ),
  undo_json TEXT CHECK (undo_json IS NULL OR (json_valid(undo_json) AND json_type(undo_json) = 'object'
    AND json_extract(undo_json, '$.id') IS task_id
    AND json_type(undo_json, '$.revision') IS 'integer'
    AND json_extract(undo_json, '$.revision') BETWEEN 1 AND 9007199254740991
    AND json_type(undo_json, '$.canUndoRecurrence') IS 'false'))
) STRICT;

-- Every actual task edit invalidates old undo, including organization/list deletion.
-- A recurrence completion writes its fresh snapshot later in the same transaction.
CREATE TRIGGER task_edit_invalidates_recurrence_undo AFTER UPDATE ON tasks
BEGIN
  UPDATE task_recurrences SET undo_json = NULL WHERE task_id = NEW.id AND undo_json IS NOT NULL;
END;
