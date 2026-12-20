ALTER TABLE repositories ADD COLUMN github jsonb;
--> statement-breakpoint
CREATE TABLE github_work (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL,repo_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES users,grant_id uuid,bot_id uuid,version integer,
 kind text NOT NULL CHECK(kind IN ('issues','event')),delivery uuid NOT NULL,event text,
 sample jsonb,status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','done','failed','cancelled')),
 attempts integer NOT NULL DEFAULT 0,lease uuid,ready_at timestamptz NOT NULL DEFAULT now(),
 created_at timestamptz NOT NULL DEFAULT now(),finished_at timestamptz,failure text,
 result_count integer,remaining integer,token_expires timestamptz,
 FOREIGN KEY(workspace_id,repo_id) REFERENCES repositories,UNIQUE(workspace_id,repo_id,kind,delivery)
);
--> statement-breakpoint
CREATE INDEX github_ready ON github_work(ready_at) WHERE status IN ('queued','running');
--> statement-breakpoint
CREATE UNIQUE INDEX github_issue_sync ON github_work(workspace_id,repo_id) WHERE kind='issues' AND status IN ('queued','running');
--> statement-breakpoint
CREATE TABLE github_issues(
 workspace_id uuid NOT NULL,repo_id uuid NOT NULL,number integer NOT NULL,
 title text NOT NULL,state text NOT NULL,labels jsonb NOT NULL,author text,body text NOT NULL,updated_at timestamptz NOT NULL,
 FOREIGN KEY(workspace_id,repo_id) REFERENCES repositories,PRIMARY KEY(workspace_id,repo_id,number)
);
