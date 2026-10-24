-- PROJECT-R41: quick links and short notes per project, edited as one ordered list. Existing projects start empty.
ALTER TABLE projects ADD COLUMN links_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(links_json) AND json_type(links_json) = 'array');
