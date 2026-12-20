CREATE TABLE knowledge_decisions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL, repo_id uuid NOT NULL, snapshot_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES users, created_at timestamptz NOT NULL DEFAULT now(),
 first_id uuid NOT NULL, first_version integer NOT NULL,
 second_id uuid NOT NULL, second_version integer NOT NULL,
 outcome text NOT NULL CHECK(outcome IN ('first','second','both','neither')),
 note text NOT NULL CHECK(length(note) BETWEEN 4 AND 500),
 pair jsonb NOT NULL, CHECK(first_id<second_id),
 UNIQUE(workspace_id,repo_id,snapshot_id,first_id,first_version,second_id,second_version),
 FOREIGN KEY(workspace_id,repo_id,snapshot_id) REFERENCES snapshots ON DELETE CASCADE
);
