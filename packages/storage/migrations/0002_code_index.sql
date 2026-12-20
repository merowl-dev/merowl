-- 为已有只读清单保留快照，源码需要显式重建才会写入。
ALTER TABLE repositories ADD COLUMN current_snapshot_id uuid;
--> statement-breakpoint
UPDATE repositories r SET current_snapshot_id=s.id FROM snapshots s
 WHERE r.workspace_id=s.workspace_id AND r.id=s.repo_id AND r.generation=s.generation;
--> statement-breakpoint
ALTER TABLE snapshots DROP CONSTRAINT snapshots_workspace_id_repo_id_generation_commit_oid_key,
 ADD COLUMN index_version text NOT NULL DEFAULT 'manifest',
 ADD COLUMN ref text,
 ADD COLUMN stats jsonb;
--> statement-breakpoint
UPDATE snapshots s SET ref=r.ref FROM repositories r WHERE s.workspace_id=r.workspace_id AND s.repo_id=r.id;
--> statement-breakpoint
CREATE INDEX snapshot_history ON snapshots(workspace_id,repo_id,generation,indexed_at DESC);
--> statement-breakpoint
ALTER TABLE repositories ADD CONSTRAINT current_snapshot_fk FOREIGN KEY (workspace_id,id,current_snapshot_id) REFERENCES snapshots(workspace_id,repo_id,id);
--> statement-breakpoint
ALTER TABLE repository_jobs DROP CONSTRAINT repository_jobs_workspace_id_repo_id_key,
 ADD COLUMN requested_ref text, ADD COLUMN pinned_commit text;
--> statement-breakpoint
CREATE UNIQUE INDEX one_pending_job ON repository_jobs(workspace_id,repo_id) WHERE status IN ('queued','running');
--> statement-breakpoint
CREATE INDEX job_history ON repository_jobs(workspace_id,repo_id,created_at DESC);
--> statement-breakpoint
CREATE TABLE code_artifacts (
 workspace_id uuid NOT NULL,repo_id uuid NOT NULL,id uuid NOT NULL DEFAULT gen_random_uuid(),
 blob_oid text NOT NULL,language text NOT NULL,index_version text NOT NULL,
 content text, symbols jsonb NOT NULL, status text NOT NULL CHECK(status IN ('parsed','text','partial','binary','oversize','unsupported')),
 PRIMARY KEY(workspace_id,repo_id,id),
 FOREIGN KEY(workspace_id,repo_id) REFERENCES repositories,
 UNIQUE(workspace_id,repo_id,blob_oid,language,index_version)
);
--> statement-breakpoint
ALTER TABLE snapshot_files ADD COLUMN file_id uuid DEFAULT gen_random_uuid() NOT NULL,
 ADD COLUMN artifact_id uuid,
 ADD CONSTRAINT snapshot_file_identifier UNIQUE(workspace_id,repo_id,snapshot_id,file_id),
 ADD CONSTRAINT file_artifact_fk FOREIGN KEY(workspace_id,repo_id,artifact_id) REFERENCES code_artifacts(workspace_id,repo_id,id);
