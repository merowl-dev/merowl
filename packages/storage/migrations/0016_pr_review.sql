ALTER TABLE github_work DROP CONSTRAINT github_work_kind_check,
 ADD CONSTRAINT github_work_kind_check CHECK(kind IN ('issues','event','pulls'));
--> statement-breakpoint
CREATE UNIQUE INDEX github_pull_sync ON github_work(workspace_id,repo_id) WHERE kind='pulls' AND status IN ('queued','running');
--> statement-breakpoint
CREATE TABLE github_pulls(
 workspace_id uuid NOT NULL,repo_id uuid NOT NULL,number integer NOT NULL,title text NOT NULL,body text NOT NULL DEFAULT '',
 state text NOT NULL CHECK(state IN ('open','closed')),merged boolean NOT NULL DEFAULT false,draft boolean NOT NULL DEFAULT false,author text,
 base_ref text NOT NULL,head_ref text NOT NULL,base_sha text NOT NULL,head_sha text NOT NULL,merge_base_sha text,
 compare_error text,files_truncated boolean NOT NULL DEFAULT false,total_files integer NOT NULL DEFAULT 0,
 updated_at timestamptz NOT NULL,fetched_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(workspace_id,repo_id) REFERENCES repositories,PRIMARY KEY(workspace_id,repo_id,number)
);
--> statement-breakpoint
CREATE TABLE github_pull_links(
 workspace_id uuid NOT NULL,repo_id uuid NOT NULL,pull_number integer NOT NULL,issue_number integer NOT NULL,
 relation text NOT NULL CHECK(relation IN ('fixes','refs')),source text NOT NULL CHECK(source IN ('title','body')),
 PRIMARY KEY(workspace_id,repo_id,pull_number,issue_number),
 FOREIGN KEY(workspace_id,repo_id,pull_number) REFERENCES github_pulls ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX pull_links_issue ON github_pull_links(workspace_id,repo_id,issue_number);
--> statement-breakpoint
CREATE TABLE github_pull_files(
 workspace_id uuid NOT NULL,repo_id uuid NOT NULL,pull_number integer NOT NULL,path text NOT NULL,previous_path text,
 status text NOT NULL,additions integer NOT NULL DEFAULT 0,deletions integer NOT NULL DEFAULT 0,changes integer NOT NULL DEFAULT 0,
 patch text,truncated boolean NOT NULL DEFAULT false,
 PRIMARY KEY(workspace_id,repo_id,pull_number,path),
 FOREIGN KEY(workspace_id,repo_id,pull_number) REFERENCES github_pulls ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE pull_reviews(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL,repo_id uuid NOT NULL,pull_number integer NOT NULL,
 actor_id uuid NOT NULL REFERENCES users,model_id uuid NOT NULL,version integer CHECK(version>0),
 status text NOT NULL CHECK(status IN ('preview','queued','sending','done','failed','unknown')),
 head_sha text NOT NULL,base_sha text NOT NULL,merge_base_sha text NOT NULL,snapshot_id uuid NOT NULL,snapshot_commit text NOT NULL,
 issue_number integer,issue_digest text,issue_updated_at timestamptz,focus text NOT NULL DEFAULT '',
 evidence jsonb NOT NULL,context jsonb NOT NULL,report jsonb,
 estimate integer NOT NULL,ceiling integer NOT NULL,reserved numeric(20,8) NOT NULL,credential_version integer NOT NULL DEFAULT 1,
 request_key uuid,input_tokens integer,output_tokens integer,cost numeric(20,8),failure text,
 expires timestamptz NOT NULL DEFAULT now()+interval '10 minutes',ready_at timestamptz NOT NULL DEFAULT now(),
 sent_at timestamptz,finished_at timestamptz,created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(workspace_id,model_id) REFERENCES ai_models,
 FOREIGN KEY(workspace_id,actor_id) REFERENCES members,
 FOREIGN KEY(workspace_id,repo_id,pull_number) REFERENCES github_pulls ON DELETE CASCADE,
 FOREIGN KEY(workspace_id,repo_id,snapshot_id) REFERENCES snapshots(workspace_id,repo_id,id),
 UNIQUE(workspace_id,actor_id,request_key)
);
--> statement-breakpoint
CREATE UNIQUE INDEX pull_review_version ON pull_reviews(workspace_id,repo_id,pull_number,version) WHERE version IS NOT NULL;
--> statement-breakpoint
CREATE INDEX pull_review_history ON pull_reviews(workspace_id,repo_id,pull_number,created_at DESC);
--> statement-breakpoint
CREATE INDEX pull_review_ready ON pull_reviews(ready_at) WHERE status='queued';
