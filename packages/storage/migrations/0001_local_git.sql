-- 首个本地来源，目录只在 Worker 端解析
CREATE TABLE repositories (
 workspace_id uuid NOT NULL, id uuid NOT NULL, project_id uuid NOT NULL,
 mount_key text NOT NULL CHECK(mount_key ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$'),
 ref text NOT NULL, generation integer NOT NULL DEFAULT 1 CHECK(generation>0),
 status text NOT NULL CHECK(status IN ('pending','active','failed','revoked')),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,id),
 FOREIGN KEY(workspace_id,project_id) REFERENCES projects
);
--> statement-breakpoint
CREATE UNIQUE INDEX active_mount ON repositories(workspace_id,lower(mount_key)) WHERE status<>'revoked';
--> statement-breakpoint
CREATE TABLE repository_jobs (
 id uuid PRIMARY KEY, workspace_id uuid NOT NULL, repo_id uuid NOT NULL,
 actor_id uuid NOT NULL, request_key uuid NOT NULL, generation integer NOT NULL,
 status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','succeeded','failed','cancelled')),
 ready_at timestamptz NOT NULL DEFAULT now(), lease_id uuid, lease_until timestamptz, attempts int NOT NULL DEFAULT 0,
 failure_code text, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(workspace_id,actor_id) REFERENCES members,
 FOREIGN KEY(workspace_id,repo_id) REFERENCES repositories,
 UNIQUE(workspace_id,repo_id), UNIQUE(workspace_id,actor_id,request_key),
 CHECK((status='running')=(lease_id IS NOT NULL AND lease_until IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX connect_pending ON repository_jobs(ready_at) WHERE status IN ('queued','running');
--> statement-breakpoint
CREATE TABLE snapshots (
 workspace_id uuid NOT NULL, repo_id uuid NOT NULL, id uuid NOT NULL,
 generation integer NOT NULL, commit_oid text NOT NULL, indexed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,repo_id,id),
 UNIQUE(workspace_id,repo_id,generation,commit_oid),
 FOREIGN KEY(workspace_id,repo_id) REFERENCES repositories
);
--> statement-breakpoint
CREATE TABLE snapshot_files (
 workspace_id uuid NOT NULL, repo_id uuid NOT NULL, snapshot_id uuid NOT NULL,
 path text NOT NULL, blob_oid text NOT NULL,
 PRIMARY KEY(workspace_id,repo_id,snapshot_id,path),
 FOREIGN KEY(workspace_id,repo_id,snapshot_id) REFERENCES snapshots ON DELETE CASCADE
);
