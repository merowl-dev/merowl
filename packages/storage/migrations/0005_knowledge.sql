CREATE TABLE project_knowledge (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL, repo_id uuid NOT NULL, snapshot_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('module','business','architecture','style')),
 body text NOT NULL CHECK(length(body) BETWEEN 4 AND 300),
 file_id uuid, path text, line integer, version integer NOT NULL DEFAULT 1,
 active boolean NOT NULL DEFAULT true, editor uuid NOT NULL REFERENCES users,
 history jsonb NOT NULL DEFAULT '[]', updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(workspace_id,repo_id,snapshot_id) REFERENCES snapshots ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX knowledge_unique ON project_knowledge(workspace_id,repo_id,snapshot_id,kind,coalesce(path,''),lower(body)) WHERE active;
--> statement-breakpoint
CREATE TABLE knowledge_inbox (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL,repo_id uuid NOT NULL,snapshot_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES users, report_id uuid NOT NULL REFERENCES code_questions ON DELETE CASCADE,
 question text NOT NULL, file_id uuid, path text, line integer,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','answered','dismissed')),
 entry_id uuid REFERENCES project_knowledge ON DELETE SET NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(workspace_id,repo_id,snapshot_id) REFERENCES snapshots ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX inbox_once ON knowledge_inbox(workspace_id,repo_id,snapshot_id,actor_id,lower(question),coalesce(path,''),coalesce(line,0));
