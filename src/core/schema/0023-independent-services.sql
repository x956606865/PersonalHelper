-- A NULL owner is the independent background-service collection. The optional
-- project link is metadata and never puts the service into a project collection.
ALTER TABLE services ALTER COLUMN project_id DROP NOT NULL;
ALTER TABLE services ADD COLUMN linked_project_id TEXT REFERENCES projects(id) ON DELETE SET NULL
  CHECK (linked_project_id IS NULL OR project_id IS NULL);
