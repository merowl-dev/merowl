-- PostgreSQL 17 设计验证稿，仅在空白测试库执行。未接入部署或 Drizzle 迁移。
BEGIN;
CREATE SCHEMA merowl_review;
SET LOCAL search_path = merowl_review, pg_catalog;

-- identity / access
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  login text NOT NULL CHECK (btrim(login) <> ''),
  email text, password_hash text NOT NULL, disabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_login ON users (lower(login));
CREATE UNIQUE INDEX users_email ON users (lower(email)) WHERE email IS NOT NULL;
CREATE TABLE initialization (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  admin_id uuid NOT NULL REFERENCES users, initialized_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sessions (
  token_digest text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users,
  expires_at timestamptz NOT NULL, revoked_at timestamptz
);
CREATE INDEX sessions_by_user ON sessions(user_id) WHERE revoked_at IS NULL;
CREATE TABLE workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE members (
  workspace_id uuid REFERENCES workspaces, user_id uuid REFERENCES users,
  role text NOT NULL CHECK (role IN ('owner','admin','maintainer','developer','viewer')),
  revoked_at timestamptz, PRIMARY KEY (workspace_id,user_id)
);
CREATE UNIQUE INDEX one_owner ON members(workspace_id) WHERE role='owner' AND revoked_at IS NULL;
CREATE INDEX member_spaces ON members(user_id,workspace_id) WHERE revoked_at IS NULL;

-- projects
CREATE TABLE projects (
  workspace_id uuid REFERENCES workspaces, id uuid DEFAULT gen_random_uuid(),
  name text NOT NULL, PRIMARY KEY (workspace_id,id)
);
CREATE TABLE installations (
  workspace_id uuid REFERENCES workspaces, id uuid DEFAULT gen_random_uuid(),
  provider text NOT NULL, host text NOT NULL, app_key text NOT NULL,
  remote_id text NOT NULL, secret_ref text NOT NULL, revoked_at timestamptz,
  PRIMARY KEY (workspace_id,id)
);
CREATE UNIQUE INDEX live_install ON installations(provider,host,app_key,remote_id)
  WHERE revoked_at IS NULL;
CREATE TABLE repositories (
  workspace_id uuid, id uuid DEFAULT gen_random_uuid(), project_id uuid NOT NULL,
  mount_key text, installation_id uuid, remote_id text,
  generation bigint NOT NULL DEFAULT 1 CHECK (generation > 0),
  status text NOT NULL CHECK (status IN ('pending','active','revoked')),
  PRIMARY KEY (workspace_id,id),
  FOREIGN KEY (workspace_id,project_id) REFERENCES projects,
  FOREIGN KEY (workspace_id,installation_id) REFERENCES installations,
  CHECK ((mount_key IS NOT NULL AND installation_id IS NULL AND remote_id IS NULL)
      OR (mount_key IS NULL AND installation_id IS NOT NULL AND remote_id IS NOT NULL))
);
CREATE INDEX repos_by_project ON repositories(workspace_id,project_id);
CREATE UNIQUE INDEX live_mount ON repositories(workspace_id,mount_key) WHERE status <> 'revoked';
CREATE UNIQUE INDEX live_remote ON repositories(workspace_id,installation_id,remote_id) WHERE status <> 'revoked';
CREATE TABLE snapshots (
  workspace_id uuid, repo_id uuid, id uuid DEFAULT gen_random_uuid(),
  generation bigint NOT NULL CHECK (generation > 0), commit_oid text NOT NULL,
  indexed_at timestamptz, PRIMARY KEY (workspace_id,repo_id,id),
  FOREIGN KEY (workspace_id,repo_id) REFERENCES repositories,
  UNIQUE (workspace_id,repo_id,generation,commit_oid),
  UNIQUE (workspace_id,repo_id,id,generation)
);

-- automation
CREATE TABLE bots (
  workspace_id uuid REFERENCES workspaces, id uuid DEFAULT gen_random_uuid(),
  name text NOT NULL, PRIMARY KEY (workspace_id,id)
);
CREATE TABLE policies (
  workspace_id uuid, repo_id uuid, id uuid DEFAULT gen_random_uuid(), bot_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  mode text NOT NULL DEFAULT 'observe' CHECK (mode IN ('observe','assist','auto')),
  config jsonb NOT NULL, retired_at timestamptz,
  PRIMARY KEY (workspace_id,repo_id,id), UNIQUE (workspace_id,repo_id,version),
  FOREIGN KEY (workspace_id,repo_id) REFERENCES repositories,
  FOREIGN KEY (workspace_id,bot_id) REFERENCES bots
);
CREATE UNIQUE INDEX one_active_policy ON policies(workspace_id,repo_id) WHERE retired_at IS NULL;

-- work
CREATE TABLE work_items (
  workspace_id uuid, repo_id uuid, id uuid DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('manual','issue','pr')), remote_number bigint,
  workflow_state text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,repo_id,id),
  FOREIGN KEY (workspace_id,repo_id) REFERENCES repositories,
  CHECK ((kind='manual') = (remote_number IS NULL)),
  UNIQUE (workspace_id,repo_id,kind,remote_number)
);
CREATE TABLE revisions (
  workspace_id uuid, repo_id uuid, item_id uuid, version integer CHECK (version > 0),
  input_ref text NOT NULL, input_digest text NOT NULL, received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,repo_id,item_id,version),
  FOREIGN KEY (workspace_id,repo_id,item_id) REFERENCES work_items
);
CREATE TABLE item_links (
  workspace_id uuid, repo_id uuid, source_id uuid, target_id uuid, relation text,
  confirmed boolean NOT NULL DEFAULT false,
  PRIMARY KEY (workspace_id,repo_id,source_id,target_id,relation),
  FOREIGN KEY (workspace_id,repo_id,source_id) REFERENCES work_items,
  FOREIGN KEY (workspace_id,repo_id,target_id) REFERENCES work_items,
  CHECK (source_id <> target_id)
);
CREATE INDEX links_reverse ON item_links(workspace_id,repo_id,target_id);

-- jobs
CREATE TABLE tasks (
  workspace_id uuid, repo_id uuid, id uuid DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('connect','index','analyze','review','ask','cleanup')),
  origin text NOT NULL CHECK (origin IN ('local','live','simulation')),
  actor_id uuid, request_key text NOT NULL, request_digest text NOT NULL,
  generation bigint NOT NULL CHECK (generation > 0), snapshot_id uuid, policy_id uuid,
  item_id uuid, revision integer, cutoff_at timestamptz,
  status text NOT NULL CHECK (status IN ('pending','queued','running','succeeded','partial','failed','cancelled')),
  lease_id uuid, lease_until timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,repo_id,id), UNIQUE(id),
  UNIQUE (workspace_id,repo_id,request_key),
  FOREIGN KEY (workspace_id,repo_id) REFERENCES repositories,
  FOREIGN KEY (workspace_id,actor_id) REFERENCES members,
  FOREIGN KEY (workspace_id,repo_id,snapshot_id,generation) REFERENCES snapshots(workspace_id,repo_id,id,generation),
  FOREIGN KEY (workspace_id,repo_id,policy_id) REFERENCES policies,
  FOREIGN KEY (workspace_id,repo_id,item_id,revision) REFERENCES revisions,
  CHECK ((item_id IS NULL) = (revision IS NULL)),
  CHECK (kind NOT IN ('analyze','review','ask') OR
    (snapshot_id IS NOT NULL AND policy_id IS NOT NULL AND item_id IS NOT NULL)),
  CHECK ((origin='simulation') = (cutoff_at IS NOT NULL)),
  CHECK ((status='running' AND lease_id IS NOT NULL AND lease_until IS NOT NULL)
    OR (status <> 'running' AND lease_id IS NULL AND lease_until IS NULL))
);
CREATE INDEX task_history ON tasks(workspace_id,repo_id,created_at DESC,id);
CREATE INDEX expired_leases ON tasks(lease_until) WHERE status='running';
CREATE TABLE outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, repo_id uuid NOT NULL,
  task_id uuid NOT NULL, event_key text NOT NULL, ready_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz, attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  FOREIGN KEY (workspace_id,repo_id,task_id) REFERENCES tasks,
  UNIQUE (workspace_id,repo_id,task_id,event_key)
);
CREATE INDEX outbox_pending ON outbox(ready_at,id) WHERE sent_at IS NULL;
CREATE TABLE deliveries (
  workspace_id uuid, installation_id uuid, delivery_id text, received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,installation_id,delivery_id),
  FOREIGN KEY (workspace_id,installation_id) REFERENCES installations
);

-- knowledge
CREATE TABLE symbols (
  workspace_id uuid, repo_id uuid, snapshot_id uuid, index_version text,
  path text, start_line integer CHECK (start_line > 0), end_line integer NOT NULL,
  name text, language text NOT NULL, kind text NOT NULL,
  PRIMARY KEY (workspace_id,repo_id,snapshot_id,index_version,path,start_line,name),
  FOREIGN KEY (workspace_id,repo_id,snapshot_id) REFERENCES snapshots,
  CHECK (end_line >= start_line)
);
CREATE INDEX symbol_lookup ON symbols(workspace_id,repo_id,snapshot_id,index_version,name);
CREATE TABLE knowledge_versions (
  workspace_id uuid, repo_id uuid, entry_id uuid, version integer CHECK (version > 0),
  kind text NOT NULL, body_ref text NOT NULL, source_ref text NOT NULL, snapshot_id uuid,
  status text NOT NULL CHECK (status IN ('candidate','confirmed','recheck','rejected','expired','disabled')),
  decided_by uuid, recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,repo_id,entry_id,version),
  FOREIGN KEY (workspace_id,repo_id) REFERENCES repositories,
  FOREIGN KEY (workspace_id,repo_id,snapshot_id) REFERENCES snapshots,
  FOREIGN KEY (workspace_id,decided_by) REFERENCES members,
  CHECK (status <> 'confirmed' OR decided_by IS NOT NULL)
);
CREATE INDEX knowledge_asof ON knowledge_versions(workspace_id,repo_id,entry_id,recorded_at DESC,version DESC);

-- inference
CREATE TABLE providers (
  workspace_id uuid REFERENCES workspaces, id uuid DEFAULT gen_random_uuid(),
  protocol text NOT NULL, endpoint text NOT NULL, data_scope text NOT NULL,
  PRIMARY KEY (workspace_id,id)
);
CREATE TABLE credentials (
  workspace_id uuid, provider_id uuid, id uuid DEFAULT gen_random_uuid(),
  secret_ref text NOT NULL, disabled_at timestamptz,
  PRIMARY KEY (workspace_id,provider_id,id),
  FOREIGN KEY (workspace_id,provider_id) REFERENCES providers
);
CREATE TABLE model_bindings (
  workspace_id uuid, repo_id uuid, id uuid DEFAULT gen_random_uuid(),
  provider_id uuid NOT NULL, credential_id uuid, model_key text NOT NULL,
  capabilities jsonb NOT NULL, disabled_at timestamptz,
  PRIMARY KEY (workspace_id,repo_id,id),
  FOREIGN KEY (workspace_id,repo_id) REFERENCES repositories,
  FOREIGN KEY (workspace_id,provider_id) REFERENCES providers,
  FOREIGN KEY (workspace_id,provider_id,credential_id) REFERENCES credentials
);
CREATE TABLE model_calls (
  workspace_id uuid, repo_id uuid, id uuid DEFAULT gen_random_uuid(), task_id uuid NOT NULL,
  binding_id uuid NOT NULL, step_key text NOT NULL, attempt integer NOT NULL CHECK (attempt > 0),
  status text NOT NULL CHECK (status IN ('reserved','sent','settled','unknown','released')),
  pricing_version text, currency text NOT NULL, cost numeric(20,8) CHECK (cost >= 0),
  usage_info jsonb, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,repo_id,id),
  FOREIGN KEY (workspace_id,repo_id,task_id) REFERENCES tasks,
  FOREIGN KEY (workspace_id,repo_id,binding_id) REFERENCES model_bindings,
  UNIQUE (workspace_id,repo_id,task_id,step_key,attempt),
  CHECK (status <> 'settled' OR cost IS NOT NULL)
);
CREATE TABLE budgets (
  workspace_id uuid REFERENCES workspaces, id uuid DEFAULT gen_random_uuid(),
  scope_key text NOT NULL, period_start timestamptz NOT NULL, period_end timestamptz NOT NULL,
  currency text NOT NULL, ceiling numeric(20,8) NOT NULL CHECK (ceiling >= 0),
  held numeric(20,8) NOT NULL DEFAULT 0 CHECK (held >= 0),
  spent numeric(20,8) NOT NULL DEFAULT 0 CHECK (spent >= 0),
  PRIMARY KEY (workspace_id,id), UNIQUE (workspace_id,scope_key,period_start,currency),
  CHECK (period_end > period_start)
);
CREATE TABLE reservations (
  workspace_id uuid, repo_id uuid, call_id uuid, budget_id uuid,
  amount numeric(20,8) NOT NULL CHECK (amount >= 0), closed_at timestamptz,
  PRIMARY KEY (workspace_id,repo_id,call_id,budget_id),
  FOREIGN KEY (workspace_id,repo_id,call_id) REFERENCES model_calls,
  FOREIGN KEY (workspace_id,budget_id) REFERENCES budgets
);
CREATE INDEX open_holds ON reservations(workspace_id,budget_id) WHERE closed_at IS NULL;

-- assessment / delivery / audit
CREATE TABLE reports (
  workspace_id uuid, repo_id uuid, id uuid DEFAULT gen_random_uuid(), task_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0), body_ref text NOT NULL,
  evidence_level smallint NOT NULL CHECK (evidence_level BETWEEN 0 AND 4),
  confirmed_by uuid, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,repo_id,id), UNIQUE (workspace_id,repo_id,task_id,version),
  FOREIGN KEY (workspace_id,repo_id,task_id) REFERENCES tasks,
  FOREIGN KEY (workspace_id,confirmed_by) REFERENCES members,
  CHECK (evidence_level < 4 OR confirmed_by IS NOT NULL)
);
CREATE TABLE citations (
  workspace_id uuid, repo_id uuid, report_id uuid, ordinal integer CHECK (ordinal > 0),
  snapshot_id uuid NOT NULL, path text NOT NULL, start_line integer NOT NULL CHECK (start_line > 0),
  end_line integer NOT NULL CHECK (end_line >= start_line), symbol text,
  PRIMARY KEY (workspace_id,repo_id,report_id,ordinal),
  FOREIGN KEY (workspace_id,repo_id,report_id) REFERENCES reports,
  FOREIGN KEY (workspace_id,repo_id,snapshot_id) REFERENCES snapshots
);
CREATE TABLE feedback (
  workspace_id uuid, repo_id uuid, report_id uuid, user_id uuid,
  rating text NOT NULL CHECK (rating IN ('correct','partial','incorrect')),
  correction_ref text, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,repo_id,report_id,user_id),
  FOREIGN KEY (workspace_id,repo_id,report_id) REFERENCES reports,
  FOREIGN KEY (workspace_id,user_id) REFERENCES members
);
CREATE TABLE exports (
  workspace_id uuid, repo_id uuid, id uuid DEFAULT gen_random_uuid(), report_id uuid NOT NULL,
  actor_id uuid NOT NULL, manifest_version integer NOT NULL, expires_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id,repo_id,id),
  FOREIGN KEY (workspace_id,repo_id,report_id) REFERENCES reports,
  FOREIGN KEY (workspace_id,actor_id) REFERENCES members
);
CREATE TABLE actions (
  workspace_id uuid, repo_id uuid, id uuid DEFAULT gen_random_uuid(), report_id uuid NOT NULL,
  action_key text NOT NULL, target_version text NOT NULL, approved_by uuid,
  status text NOT NULL CHECK (status IN ('pending','ready','sending','unknown','done','blocked')),
  remote_ref text, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,repo_id,id),
  FOREIGN KEY (workspace_id,repo_id,report_id) REFERENCES reports,
  FOREIGN KEY (workspace_id,approved_by) REFERENCES members,
  UNIQUE (workspace_id,repo_id,action_key,target_version)
);
CREATE INDEX pending_actions ON actions(created_at,id) WHERE status='ready';
CREATE TABLE audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES workspaces,
  actor_id uuid, operation text NOT NULL, target_ref text NOT NULL, outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id,actor_id) REFERENCES members
);
CREATE INDEX audit_history ON audit_events(workspace_id,created_at DESC,id);
COMMIT;
