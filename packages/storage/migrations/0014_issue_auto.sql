CREATE TABLE issue_auto(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL,repo_id uuid NOT NULL,number integer NOT NULL,issue_time timestamptz NOT NULL,
 actor_id uuid NOT NULL REFERENCES users,bot_id uuid NOT NULL,version integer NOT NULL,grant_id uuid NOT NULL,analysis_id uuid,
 status text NOT NULL DEFAULT 'queued',created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(workspace_id,repo_id) REFERENCES repositories,UNIQUE(workspace_id,repo_id,number,issue_time)
);
--> statement-breakpoint
CREATE UNIQUE INDEX issue_publication_once ON issue_cases(workspace_id,repo_id,number,issue_digest) WHERE status IN ('publishing','unknown','published');
