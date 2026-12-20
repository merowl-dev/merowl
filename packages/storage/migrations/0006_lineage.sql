ALTER TABLE project_knowledge
 ADD COLUMN origin jsonb,
 ADD COLUMN review_reason text,
 ADD CONSTRAINT pending_inactive CHECK (review_reason IS NULL OR NOT active);
--> statement-breakpoint
CREATE INDEX knowledge_review ON project_knowledge(workspace_id,repo_id,snapshot_id) WHERE review_reason IS NOT NULL;
