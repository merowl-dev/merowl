CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  login text NOT NULL CHECK (btrim(login) <> ''),
  email text, password_hash text NOT NULL, password_version integer NOT NULL DEFAULT 1, disabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX users_login ON users (lower(login));
--> statement-breakpoint
CREATE UNIQUE INDEX users_email ON users (lower(email)) WHERE email IS NOT NULL;
--> statement-breakpoint
CREATE TABLE initialization (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  admin_id uuid NOT NULL REFERENCES users, initialized_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE sessions (
  token_digest text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(), last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL, revoked_at timestamptz
);
--> statement-breakpoint
CREATE INDEX sessions_by_user ON sessions(user_id) WHERE revoked_at IS NULL;
--> statement-breakpoint
CREATE TABLE workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE members (
  workspace_id uuid REFERENCES workspaces, user_id uuid REFERENCES users,
  role text NOT NULL CHECK (role IN ('owner','admin','maintainer','developer','viewer')),
  revoked_at timestamptz, PRIMARY KEY (workspace_id,user_id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX one_owner ON members(workspace_id) WHERE role='owner' AND revoked_at IS NULL;
--> statement-breakpoint
CREATE INDEX member_spaces ON members(user_id,workspace_id) WHERE revoked_at IS NULL;
--> statement-breakpoint

-- projects
CREATE TABLE projects (
  workspace_id uuid REFERENCES workspaces, id uuid DEFAULT gen_random_uuid(),
  name text NOT NULL, PRIMARY KEY (workspace_id,id)
);
--> statement-breakpoint
CREATE TABLE audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES workspaces,
  actor_id uuid, operation text NOT NULL, target_ref text NOT NULL, outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id,actor_id) REFERENCES members
);
--> statement-breakpoint
CREATE INDEX audit_history ON audit_events(workspace_id,created_at DESC,id);
