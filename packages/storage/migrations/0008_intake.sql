CREATE TABLE knowledge_materials(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,repo_id uuid NOT NULL,snapshot_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES users, name text NOT NULL, content text NOT NULL,digest text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(workspace_id,repo_id,snapshot_id) REFERENCES snapshots ON DELETE CASCADE,
 UNIQUE(workspace_id,repo_id,snapshot_id,digest)
);
--> statement-breakpoint
ALTER TABLE project_knowledge ADD COLUMN material_id uuid REFERENCES knowledge_materials ON DELETE SET NULL;
--> statement-breakpoint
CREATE TABLE knowledge_batches(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,repo_id uuid NOT NULL,snapshot_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES users, model_id uuid NOT NULL, status text NOT NULL DEFAULT 'preview'
 CHECK(status IN ('preview','running','paused','cancelled')), version integer NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT now(),expires timestamptz NOT NULL DEFAULT now()+interval '10 minutes',
 FOREIGN KEY(workspace_id,repo_id,snapshot_id) REFERENCES snapshots ON DELETE CASCADE,
 FOREIGN KEY(workspace_id,model_id) REFERENCES ai_models
);
--> statement-breakpoint
ALTER TABLE code_questions ADD COLUMN batch_id uuid REFERENCES knowledge_batches ON DELETE CASCADE,
 ADD COLUMN position_in_batch integer, ADD COLUMN draft_reviews jsonb NOT NULL DEFAULT '{}',
 ADD CONSTRAINT batch_position UNIQUE(batch_id,position_in_batch);
--> statement-breakpoint
CREATE INDEX intake_history ON knowledge_batches(workspace_id,repo_id,snapshot_id,actor_id,created_at DESC);
