-- GIT-R1: local repositories registered to a project. Only the registration lives here; git state is always read live.
CREATE TABLE git_repositories (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80 AND name = trim(name)),
  -- The repository's top-level directory, resolved by main; one registration per repository in the whole workspace.
  root TEXT NOT NULL UNIQUE CHECK (length(root) >= 2 AND substr(root, 1, 1) = '/' AND instr(root, char(0)) = 0),
  revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991)
) STRICT;
CREATE INDEX git_repositories_project ON git_repositories(project_id, name, id);
