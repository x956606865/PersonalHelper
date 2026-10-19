-- One stable root owns revision and image files; segments and exceptions live in its state.
CREATE TABLE calendar_event_recurrences (
  event_id TEXT PRIMARY KEY NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
  state_json TEXT NOT NULL CHECK (json_valid(state_json) AND json_type(state_json) = 'object')
) STRICT;
CREATE TABLE calendar_event_recurrence_projects (
  event_id TEXT NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  PRIMARY KEY (event_id, project_id)
) STRICT;
CREATE INDEX calendar_event_recurrence_projects_project ON calendar_event_recurrence_projects(project_id);
