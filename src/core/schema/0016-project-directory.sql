-- PROJECT-R31: an optional home directory per project. Main resolves it from the native dialog; the renderer never
-- supplies a path. Existing projects keep NULL.
ALTER TABLE projects ADD COLUMN directory TEXT CHECK (directory IS NULL OR (length(directory) >= 2 AND substr(directory, 1, 1) = '/' AND instr(directory, char(0)) = 0));
