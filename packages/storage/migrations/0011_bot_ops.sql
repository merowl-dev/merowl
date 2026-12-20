CREATE TABLE bot_templates(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL REFERENCES workspaces,
 actor_id uuid NOT NULL REFERENCES users,name text NOT NULL,body jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(workspace_id,name)
);
--> statement-breakpoint
CREATE TABLE bot_events(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL,repo_id uuid NOT NULL,
 bot_id uuid NOT NULL,version integer NOT NULL, kind text NOT NULL CHECK(kind IN ('simulation','github')),
 delivery text NOT NULL,event text NOT NULL,plan jsonb NOT NULL,actor_id uuid REFERENCES users,
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(workspace_id,repo_id) REFERENCES repositories,FOREIGN KEY(workspace_id,bot_id) REFERENCES bots,
 UNIQUE(workspace_id,bot_id,kind,delivery)
);
--> statement-breakpoint
CREATE INDEX bot_events_recent ON bot_events(workspace_id,bot_id,created_at DESC);
--> statement-breakpoint
CREATE TABLE github_grants(
 workspace_id uuid NOT NULL,repo_id uuid NOT NULL,bot_id uuid NOT NULL,app_id text NOT NULL,
 installation text NOT NULL,remote_id text NOT NULL,full_name text NOT NULL,
 account_id text NOT NULL,actor_id uuid NOT NULL REFERENCES users,permissions jsonb NOT NULL,
 checked_at timestamptz NOT NULL DEFAULT now(),id uuid NOT NULL DEFAULT gen_random_uuid(),
 PRIMARY KEY(workspace_id,repo_id),UNIQUE(app_id,remote_id),
 FOREIGN KEY(workspace_id,repo_id) REFERENCES repositories,FOREIGN KEY(workspace_id,bot_id) REFERENCES bots
);
--> statement-breakpoint
CREATE TABLE github_challenges(
 digest text PRIMARY KEY,session_hash text NOT NULL,workspace_id uuid NOT NULL,actor_id uuid NOT NULL REFERENCES users,
 repo_id uuid NOT NULL,bot_id uuid NOT NULL,version integer NOT NULL,app_id text NOT NULL,
 installation text NOT NULL,full_name text NOT NULL,expires timestamptz NOT NULL DEFAULT now()+interval '10 minutes',
 FOREIGN KEY(workspace_id,repo_id) REFERENCES repositories,FOREIGN KEY(workspace_id,bot_id) REFERENCES bots
);
