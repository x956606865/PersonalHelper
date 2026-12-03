CREATE TABLE project_document_versions (
  document_id TEXT NOT NULL REFERENCES project_documents(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('legacy','workbench','mcp')),
  restored_from INTEGER,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  module TEXT NOT NULL,
  markdown TEXT NOT NULL,
  PRIMARY KEY(document_id, revision)
) STRICT;
INSERT INTO project_document_versions(document_id, revision, updated_at, source, title, category, module, markdown)
  SELECT id, revision, updated_at, 'legacy', title, category, module, markdown FROM project_documents;

CREATE TABLE project_document_version_assets (
  document_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE RESTRICT,
  PRIMARY KEY(document_id, revision, asset_id),
  FOREIGN KEY(document_id, revision) REFERENCES project_document_versions(document_id, revision) ON DELETE CASCADE
) STRICT;
CREATE INDEX project_document_version_asset_id ON project_document_version_assets(asset_id);
INSERT INTO project_document_version_assets(document_id, revision, asset_id)
  SELECT d.id, d.revision, a.asset_id FROM project_documents d JOIN document_attachments a ON a.document_id = d.id;
