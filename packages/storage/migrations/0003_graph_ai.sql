ALTER TABLE snapshots ADD COLUMN graph jsonb;
--> statement-breakpoint
CREATE TABLE ai_models (
 workspace_id uuid REFERENCES workspaces,id uuid DEFAULT gen_random_uuid(), endpoint text NOT NULL, model text NOT NULL,
 secret text, input numeric(14,4) NOT NULL CHECK(input>=0),output numeric(14,4) NOT NULL CHECK(output>=0),
 budget numeric(14,4) NOT NULL CHECK(budget>=0),spent numeric(20,8) NOT NULL DEFAULT 0 CHECK(spent>=0),
 held numeric(20,8) NOT NULL DEFAULT 0 CHECK(held>=0), enabled boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz,
 PRIMARY KEY(workspace_id,id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX ai_current ON ai_models(workspace_id,endpoint,model) WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE TABLE code_questions(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,repo_id uuid NOT NULL,snapshot_id uuid NOT NULL,
 actor_id uuid NOT NULL, model_id uuid NOT NULL, question text NOT NULL, evidence jsonb NOT NULL,
 estimate integer NOT NULL, ceiling integer NOT NULL, reserved numeric(20,8) NOT NULL,
 status text NOT NULL DEFAULT 'preview' CHECK(status IN ('preview','queued','sending','done','failed','unknown')),
 created_at timestamptz NOT NULL DEFAULT now(), expires timestamptz NOT NULL DEFAULT now()+interval '10 minutes',
 ready_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz, request_key uuid,
 answer text, citations jsonb NOT NULL DEFAULT '[]', input_tokens integer,output_tokens integer,cost numeric(20,8),failure text,
 FOREIGN KEY(workspace_id,model_id) REFERENCES ai_models,
 FOREIGN KEY(workspace_id,actor_id) REFERENCES members,
 FOREIGN KEY(workspace_id,repo_id,snapshot_id) REFERENCES snapshots ON DELETE CASCADE,
 UNIQUE(workspace_id,actor_id,request_key)
);
--> statement-breakpoint
CREATE INDEX code_questions_ready ON code_questions(ready_at) WHERE status='queued';
--> statement-breakpoint
CREATE TABLE ai_attempts(
 id uuid PRIMARY KEY,workspace_id uuid NOT NULL,model_id uuid NOT NULL,
 held numeric(20,8) NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz,
 status text NOT NULL CHECK(status IN ('reserved','sending','settled','released','unknown')),
 cost numeric(20,8),input_tokens integer,output_tokens integer, FOREIGN KEY(workspace_id,model_id) REFERENCES ai_models
);
--> statement-breakpoint
CREATE INDEX model_usage ON ai_attempts(workspace_id,model_id);
--> statement-breakpoint
CREATE INDEX question_history ON code_questions(workspace_id,repo_id,snapshot_id,actor_id,created_at DESC);
--> statement-breakpoint
CREATE INDEX attempts_pending ON ai_attempts(created_at) WHERE status IN ('reserved','sending');
