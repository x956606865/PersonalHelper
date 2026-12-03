ALTER TABLE project_documents ADD COLUMN category TEXT NOT NULL DEFAULT 'general'
  CHECK (category IN ('general', 'requirement', 'design', 'diagram', 'api_change', 'bugfix'));
ALTER TABLE project_documents ADD COLUMN module TEXT NOT NULL DEFAULT '' CHECK (length(module) <= 120);
CREATE INDEX project_documents_category ON project_documents(project_id, category, updated_at DESC, id DESC);

CREATE VIRTUAL TABLE project_document_search USING fts5(
  title_search, markdown, module, content='project_documents', content_rowid='rowid', tokenize='trigram'
);
INSERT INTO project_document_search(project_document_search) VALUES('rebuild');
CREATE TRIGGER project_document_search_insert AFTER INSERT ON project_documents BEGIN
  INSERT INTO project_document_search(rowid, title_search, markdown, module)
    VALUES(new.rowid, new.title_search, new.markdown, new.module);
END;
CREATE TRIGGER project_document_search_delete AFTER DELETE ON project_documents BEGIN
  INSERT INTO project_document_search(project_document_search, rowid, title_search, markdown, module)
    VALUES('delete', old.rowid, old.title_search, old.markdown, old.module);
END;
CREATE TRIGGER project_document_search_update AFTER UPDATE OF title_search, markdown, module ON project_documents BEGIN
  INSERT INTO project_document_search(project_document_search, rowid, title_search, markdown, module)
    VALUES('delete', old.rowid, old.title_search, old.markdown, old.module);
  INSERT INTO project_document_search(rowid, title_search, markdown, module)
    VALUES(new.rowid, new.title_search, new.markdown, new.module);
END;
