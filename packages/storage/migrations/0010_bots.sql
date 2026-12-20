CREATE TABLE bots(
 workspace_id uuid NOT NULL REFERENCES workspaces,id uuid NOT NULL DEFAULT gen_random_uuid(),
 name text NOT NULL,model_id uuid NOT NULL,budget numeric(18,4) NOT NULL CHECK(budget>=0),
 enabled boolean NOT NULL,config jsonb NOT NULL,version integer NOT NULL DEFAULT 1,
 updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(workspace_id,id),
 FOREIGN KEY(workspace_id,model_id) REFERENCES ai_models
);
--> statement-breakpoint
CREATE UNIQUE INDEX bot_name ON bots(workspace_id,lower(name));
--> statement-breakpoint
CREATE TABLE bot_repositories(
 workspace_id uuid NOT NULL,repo_id uuid NOT NULL,bot_id uuid NOT NULL,
 PRIMARY KEY(workspace_id,repo_id),
 FOREIGN KEY(workspace_id,repo_id) REFERENCES repositories,
 FOREIGN KEY(workspace_id,bot_id) REFERENCES bots
);
--> statement-breakpoint
CREATE TABLE bot_revisions(
 workspace_id uuid NOT NULL,bot_id uuid NOT NULL,version integer NOT NULL,
 actor_id uuid NOT NULL REFERENCES users,config jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,bot_id,version),FOREIGN KEY(workspace_id,bot_id) REFERENCES bots
);
--> statement-breakpoint
ALTER TABLE code_questions ADD COLUMN bot jsonb;
--> statement-breakpoint
ALTER TABLE ai_attempts ADD COLUMN bot_id uuid, ADD COLUMN bot_version integer, ADD FOREIGN KEY(workspace_id,bot_id) REFERENCES bots;
--> statement-breakpoint
CREATE INDEX bot_usage ON ai_attempts(workspace_id,bot_id) WHERE bot_id IS NOT NULL;
