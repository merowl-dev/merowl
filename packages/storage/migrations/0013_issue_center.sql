ALTER TABLE repository_jobs ADD COLUMN grant_id uuid;
--> statement-breakpoint
CREATE TABLE issue_cases(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL,repo_id uuid NOT NULL,number integer NOT NULL,
 actor_id uuid NOT NULL REFERENCES users, snapshot_id uuid NOT NULL,issue_digest text NOT NULL,analysis_id uuid NOT NULL UNIQUE,
 kind text NOT NULL,priority text NOT NULL,labels jsonb NOT NULL,reply text NOT NULL DEFAULT '',
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','review','approved','rejected','publishing','published','unknown')),
 version integer NOT NULL DEFAULT 1,updated_at timestamptz NOT NULL DEFAULT now(),created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(workspace_id,repo_id,snapshot_id) REFERENCES snapshots ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX cases_recent ON issue_cases(workspace_id,repo_id,number,actor_id,created_at DESC);
--> statement-breakpoint
CREATE TABLE issue_decisions(
 case_id uuid REFERENCES issue_cases ON DELETE CASCADE,version integer NOT NULL,actor_id uuid NOT NULL REFERENCES users,
 action text NOT NULL,note text NOT NULL,content jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(case_id,version)
);
