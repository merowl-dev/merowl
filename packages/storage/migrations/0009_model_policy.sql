CREATE TABLE ai_credentials (
 workspace_id uuid NOT NULL REFERENCES workspaces,id uuid NOT NULL,name text NOT NULL,endpoint text NOT NULL,
 secret text NOT NULL, enabled boolean NOT NULL DEFAULT true, version int NOT NULL DEFAULT 1,
 PRIMARY KEY(workspace_id,id),UNIQUE(workspace_id,endpoint,name),UNIQUE(workspace_id,id,endpoint)
);
--> statement-breakpoint
INSERT INTO ai_credentials(workspace_id,id,name,endpoint,secret,enabled)
 SELECT workspace_id,id,'迁移凭证 '||id::text,endpoint,secret,enabled FROM ai_models WHERE secret IS NOT NULL AND deleted_at IS NULL;
--> statement-breakpoint
ALTER TABLE ai_models ADD COLUMN credential_id uuid, ADD FOREIGN KEY(workspace_id,credential_id,endpoint) REFERENCES ai_credentials(workspace_id,id,endpoint);
--> statement-breakpoint
UPDATE ai_models SET credential_id=id,secret=NULL WHERE secret IS NOT NULL AND deleted_at IS NULL;
--> statement-breakpoint
DROP INDEX ai_current;
--> statement-breakpoint
CREATE UNIQUE INDEX ai_current ON ai_models(workspace_id,endpoint,model,credential_id) NULLS NOT DISTINCT WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE TABLE ai_routes (
 workspace_id uuid NOT NULL,repo_id uuid NOT NULL,task text NOT NULL,model_id uuid,version int NOT NULL DEFAULT 1,
 PRIMARY KEY(workspace_id,repo_id,task),FOREIGN KEY(workspace_id,repo_id) REFERENCES repositories, FOREIGN KEY(workspace_id,model_id) REFERENCES ai_models
);
--> statement-breakpoint
CREATE TABLE ai_limits (
 workspace_id uuid NOT NULL REFERENCES workspaces,scope text NOT NULL,target text NOT NULL,amount numeric(18,4) CHECK(amount>=0),version int NOT NULL DEFAULT 1,PRIMARY KEY(workspace_id,scope,target)
);
--> statement-breakpoint
ALTER TABLE code_questions ADD COLUMN credential_version int NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE ai_attempts ADD COLUMN repo_id uuid, ADD COLUMN project_id uuid,ADD COLUMN actor_id uuid,ADD COLUMN task text NOT NULL DEFAULT 'legacy',
 ADD COLUMN credential_id uuid, ADD COLUMN credential_version int,ADD COLUMN finished_at timestamptz,ADD COLUMN failure text,ADD COLUMN reconciled boolean NOT NULL DEFAULT false;
--> statement-breakpoint
UPDATE ai_attempts a SET credential_id=m.credential_id,credential_version=1 FROM ai_models m WHERE m.workspace_id=a.workspace_id AND m.id=a.model_id;
--> statement-breakpoint
UPDATE ai_attempts a SET repo_id=q.repo_id,actor_id=q.actor_id,project_id=r.project_id,failure=q.failure,task=CASE WHEN q.batch_id IS NOT NULL THEN 'batch' WHEN q.phase IS NOT NULL THEN 'analysis' WHEN q.context->>'mode'='extract' THEN 'extract' ELSE 'ask' END FROM code_questions q JOIN repositories r ON r.workspace_id=q.workspace_id AND r.id=q.repo_id WHERE a.id=q.id AND a.workspace_id=q.workspace_id;
--> statement-breakpoint
CREATE INDEX ai_history ON ai_attempts(workspace_id,created_at DESC);
