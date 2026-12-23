DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'ospa_app') THEN
    CREATE ROLE ospa_app NOLOGIN;
  ELSIF EXISTS (SELECT FROM pg_roles WHERE rolname = 'ospa_app' AND (rolcanlogin OR rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'ospa_app 角色不得登录、拥有超级用户权限或绕过行级安全策略';
  END IF;
  IF NOT pg_has_role('ospa_app', 'SET') THEN
    GRANT ospa_app TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
  END IF;
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO ospa_app', current_schema());
END $$;

ALTER TABLE users
  ADD COLUMN role text NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'manager')),
  ADD COLUMN active boolean NOT NULL DEFAULT true,
  ADD COLUMN last_active_at timestamptz,
  ADD UNIQUE (org, id);

-- Bootstrap one manager in each existing company without changing any ids.
UPDATE users SET last_active_at = last_login_at;
UPDATE users SET role = 'manager'
WHERE id IN (SELECT DISTINCT ON (org) id FROM users ORDER BY org, created_at, id);
CREATE INDEX users_directory ON users (org, name, id);
CREATE INDEX users_managers ON users (org) WHERE active AND role = 'manager';

ALTER TABLE sessions ADD COLUMN org text;
UPDATE sessions s SET org = u.org FROM users u WHERE s.user_id = u.id;
ALTER TABLE sessions
  ALTER COLUMN org SET NOT NULL,
  DROP CONSTRAINT sessions_user_id_fkey,
  ADD FOREIGN KEY (org, user_id) REFERENCES users (org, id) ON DELETE CASCADE;
ALTER TABLE feishu_tokens ADD COLUMN org text;
UPDATE feishu_tokens t SET org = u.org FROM users u WHERE t.user_id = u.id;
ALTER TABLE feishu_tokens
  ALTER COLUMN org SET NOT NULL,
  DROP CONSTRAINT feishu_tokens_user_id_fkey,
  ADD FOREIGN KEY (org, user_id) REFERENCES users (org, id) ON DELETE CASCADE;
ALTER TABLE login_attempts
  DROP CONSTRAINT login_attempts_user_id_fkey,
  ADD FOREIGN KEY (org, user_id) REFERENCES users (org, id) ON DELETE CASCADE;

CREATE TABLE ref_counters (
  org text NOT NULL,
  prefix text NOT NULL,
  value integer NOT NULL DEFAULT 0,
  PRIMARY KEY (org, prefix)
);

CREATE TABLE objectives (
  org text NOT NULL,
  id uuid DEFAULT gen_random_uuid(),
  ref text NOT NULL CHECK (ref ~ '^O-[1-9][0-9]*$'),
  owner_id uuid NOT NULL,
  title text NOT NULL,
  note text NOT NULL DEFAULT '',
  period text NOT NULL,
  parent_objective_id uuid,
  parent_key_result_id uuid,
  visibility text NOT NULL DEFAULT 'org' CHECK (visibility IN ('private','managers','project','org')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','done','dropped')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  PRIMARY KEY (org, id),
  UNIQUE (org, ref),
  FOREIGN KEY (org, owner_id) REFERENCES users (org, id),
  FOREIGN KEY (org, parent_objective_id) REFERENCES objectives,
  CHECK (parent_objective_id IS NULL OR parent_key_result_id IS NULL)
);
CREATE INDEX objectives_period ON objectives (org, period, owner_id, status) WHERE deleted_at IS NULL;
CREATE INDEX objectives_parent ON objectives (org, parent_objective_id) WHERE parent_objective_id IS NOT NULL;
CREATE INDEX objectives_parent_kr ON objectives (org, parent_key_result_id) WHERE parent_key_result_id IS NOT NULL;

CREATE TABLE key_results (
  org text NOT NULL,
  id uuid DEFAULT gen_random_uuid(),
  ref text NOT NULL CHECK (ref ~ '^K-[1-9][0-9]*$'),
  objective_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  title text NOT NULL,
  metric text NOT NULL CHECK (metric IN ('number','done','tasks')),
  start_value double precision NOT NULL DEFAULT 0,
  target_value double precision NOT NULL DEFAULT 1,
  current_value double precision NOT NULL DEFAULT 0,
  unit text NOT NULL DEFAULT '',
  confidence text NOT NULL DEFAULT 'on_track' CHECK (confidence IN ('on_track','at_risk','off_track')),
  due_date date,
  last_checkin_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  PRIMARY KEY (org, id),
  UNIQUE (org, ref),
  FOREIGN KEY (org, objective_id) REFERENCES objectives,
  FOREIGN KEY (org, owner_id) REFERENCES users (org, id),
  CHECK (metric <> 'number' OR start_value <> target_value)
);
ALTER TABLE objectives ADD FOREIGN KEY (org, parent_key_result_id) REFERENCES key_results;
CREATE INDEX key_results_objective ON key_results (org, objective_id, owner_id) WHERE deleted_at IS NULL;
CREATE INDEX key_results_owner ON key_results (org, owner_id, last_checkin_at) WHERE deleted_at IS NULL;

CREATE TABLE checkins (
  org text NOT NULL,
  id uuid DEFAULT gen_random_uuid(),
  key_result_id uuid NOT NULL,
  user_id uuid NOT NULL,
  value double precision,
  confidence text NOT NULL CHECK (confidence IN ('on_track','at_risk','off_track')),
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org, id),
  FOREIGN KEY (org, key_result_id) REFERENCES key_results,
  FOREIGN KEY (org, user_id) REFERENCES users (org, id)
);
CREATE INDEX checkins_recent ON checkins (org, key_result_id, created_at DESC, id DESC);

CREATE TABLE projects (
  org text NOT NULL,
  id uuid DEFAULT gen_random_uuid(),
  ref text NOT NULL CHECK (ref ~ '^P-[1-9][0-9]*$'),
  owner_id uuid NOT NULL,
  title text NOT NULL,
  outcome text NOT NULL DEFAULT '',
  lifecycle text NOT NULL DEFAULT 'not_started' CHECK (lifecycle IN ('not_started','active','done','cancelled')),
  attention text NOT NULL DEFAULT 'active' CHECK (attention IN ('active','watch','parked','archived')),
  due_date date,
  importance integer NOT NULL DEFAULT 50 CHECK (importance BETWEEN 0 AND 100),
  urgency integer NOT NULL DEFAULT 35 CHECK (urgency BETWEEN 0 AND 100),
  importance_reason text,
  urgency_reason text,
  next_review date,
  review_cadence_days integer CHECK (review_cadence_days BETWEEN 1 AND 365),
  pinned_quadrant text,
  pinned_tier text,
  pin_reason text,
  visibility text NOT NULL DEFAULT 'project' CHECK (visibility IN ('private','managers','project','org')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  PRIMARY KEY (org, id),
  UNIQUE (org, ref),
  FOREIGN KEY (org, owner_id) REFERENCES users (org, id)
);
CREATE INDEX projects_owner ON projects (org, owner_id, lifecycle) WHERE deleted_at IS NULL;
CREATE INDEX projects_review ON projects (org, next_review) WHERE deleted_at IS NULL;

CREATE TABLE project_members (
  org text NOT NULL,
  project_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (org, project_id, user_id),
  FOREIGN KEY (org, project_id) REFERENCES projects,
  FOREIGN KEY (org, user_id) REFERENCES users (org, id)
);
CREATE INDEX project_members_user ON project_members (org, user_id, project_id);

CREATE TABLE stakeholders (
  org text NOT NULL,
  id uuid DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  label text NOT NULL,
  influence integer NOT NULL DEFAULT 50 CHECK (influence BETWEEN 0 AND 100),
  sentiment text CHECK (sentiment IN ('supportive','neutral','blocked')),
  next_touchpoint date,
  PRIMARY KEY (org, id),
  FOREIGN KEY (org, project_id) REFERENCES projects
);
CREATE INDEX stakeholders_project ON stakeholders (org, project_id);

CREATE TABLE reviews (
  org text NOT NULL,
  id uuid DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  user_id uuid NOT NULL,
  conclusion text NOT NULL,
  next_review date,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org, id),
  FOREIGN KEY (org, project_id) REFERENCES projects,
  FOREIGN KEY (org, user_id) REFERENCES users (org, id)
);
CREATE INDEX reviews_recent ON reviews (org, project_id, created_at DESC, id DESC);

CREATE TABLE goals (
  org text NOT NULL,
  id uuid DEFAULT gen_random_uuid(),
  ref text NOT NULL CHECK (ref ~ '^G-[1-9][0-9]*$'),
  owner_id uuid NOT NULL,
  title text NOT NULL,
  note text NOT NULL DEFAULT '',
  bucket text NOT NULL DEFAULT 'inbox' CHECK (bucket IN
    ('inbox','today','tomorrow','this_week','next_week','this_month','next_month','this_year','lifetime')),
  last_shift_date date,
  importance integer NOT NULL DEFAULT 50 CHECK (importance BETWEEN 0 AND 100),
  urgency integer NOT NULL DEFAULT 35 CHECK (urgency BETWEEN 0 AND 100),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','cancelled')),
  done_at timestamptz,
  due_date date,
  project_id uuid,
  key_result_id uuid,
  parent_id uuid,
  visibility text NOT NULL DEFAULT 'managers' CHECK (visibility IN ('private','managers','project','org')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  PRIMARY KEY (org, id),
  UNIQUE (org, ref),
  FOREIGN KEY (org, owner_id) REFERENCES users (org, id),
  FOREIGN KEY (org, project_id) REFERENCES projects,
  FOREIGN KEY (org, key_result_id) REFERENCES key_results,
  FOREIGN KEY (org, parent_id) REFERENCES goals,
  CHECK (visibility <> 'project' OR project_id IS NOT NULL),
  CHECK (id <> parent_id)
);
CREATE INDEX goals_owner ON goals (org, owner_id, status, updated_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX goals_shift ON goals (org, last_shift_date) WHERE deleted_at IS NULL AND status = 'open';
CREATE INDEX goals_parent ON goals (org, parent_id) WHERE deleted_at IS NULL;
CREATE INDEX goals_project ON goals (org, project_id) WHERE deleted_at IS NULL;
CREATE INDEX goals_kr ON goals (org, key_result_id) WHERE deleted_at IS NULL;

CREATE TABLE tasks (
  org text NOT NULL,
  id uuid DEFAULT gen_random_uuid(),
  ref text NOT NULL CHECK (ref ~ '^T-[1-9][0-9]*$'),
  creator_id uuid NOT NULL,
  assignee_id uuid NOT NULL,
  title text NOT NULL,
  note text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','doing','done','cancelled')),
  done_at timestamptz,
  due_date date,
  goal_id uuid,
  project_id uuid,
  key_result_id uuid,
  parent_id uuid,
  visibility text NOT NULL DEFAULT 'managers' CHECK (visibility IN ('private','managers','project','org')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  PRIMARY KEY (org, id),
  UNIQUE (org, ref),
  FOREIGN KEY (org, creator_id) REFERENCES users (org, id),
  FOREIGN KEY (org, assignee_id) REFERENCES users (org, id),
  FOREIGN KEY (org, goal_id) REFERENCES goals,
  FOREIGN KEY (org, project_id) REFERENCES projects,
  FOREIGN KEY (org, key_result_id) REFERENCES key_results,
  FOREIGN KEY (org, parent_id) REFERENCES tasks,
  CHECK (visibility <> 'project' OR project_id IS NOT NULL),
  CHECK (visibility <> 'private' OR creator_id = assignee_id),
  CHECK (id <> parent_id)
);
CREATE INDEX tasks_assignee ON tasks (org, assignee_id, status, updated_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX tasks_due ON tasks (org, assignee_id, due_date) WHERE deleted_at IS NULL;
CREATE INDEX tasks_creator ON tasks (org, creator_id) WHERE deleted_at IS NULL;
CREATE INDEX tasks_parent ON tasks (org, parent_id) WHERE deleted_at IS NULL;
CREATE INDEX tasks_goal ON tasks (org, goal_id) WHERE deleted_at IS NULL;
CREATE INDEX tasks_project ON tasks (org, project_id) WHERE deleted_at IS NULL;
CREATE INDEX tasks_kr ON tasks (org, key_result_id) WHERE deleted_at IS NULL;

CREATE TABLE blocks (
  org text NOT NULL,
  id uuid DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  title text,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','done','cancelled')),
  goal_id uuid,
  task_id uuid,
  visibility text NOT NULL DEFAULT 'managers' CHECK (visibility IN ('private','managers','project','org')),
  source text NOT NULL DEFAULT 'app' CHECK (source IN ('app','feishu')),
  sync text NOT NULL DEFAULT 'none' CHECK (sync IN ('none','pending','synced','failed')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  PRIMARY KEY (org, id),
  FOREIGN KEY (org, owner_id) REFERENCES users (org, id),
  FOREIGN KEY (org, goal_id) REFERENCES goals,
  FOREIGN KEY (org, task_id) REFERENCES tasks,
  CHECK (end_at > start_at AND end_at - start_at <= interval '24 hours')
);
CREATE INDEX blocks_owner ON blocks (org, owner_id, start_at, id) WHERE deleted_at IS NULL;
CREATE INDEX blocks_team ON blocks (org, start_at, id) WHERE deleted_at IS NULL;
CREATE INDEX blocks_goal ON blocks (org, goal_id, start_at) WHERE deleted_at IS NULL;
CREATE INDEX blocks_task ON blocks (org, task_id, start_at) WHERE deleted_at IS NULL;

CREATE TABLE activity (
  org text NOT NULL,
  id uuid DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL,
  record_type text NOT NULL CHECK (record_type IN
    ('member','objective','keyResult','checkin','project','review','goal','task','block')),
  record_id uuid NOT NULL,
  -- A polymorphic target still needs a company-scoped foreign key.
  member_id uuid GENERATED ALWAYS AS (CASE WHEN record_type = 'member' THEN record_id END) STORED,
  objective_id uuid GENERATED ALWAYS AS (CASE WHEN record_type = 'objective' THEN record_id END) STORED,
  key_result_id uuid GENERATED ALWAYS AS (CASE WHEN record_type = 'keyResult' THEN record_id END) STORED,
  checkin_id uuid GENERATED ALWAYS AS (CASE WHEN record_type = 'checkin' THEN record_id END) STORED,
  project_id uuid GENERATED ALWAYS AS (CASE WHEN record_type = 'project' THEN record_id END) STORED,
  review_id uuid GENERATED ALWAYS AS (CASE WHEN record_type = 'review' THEN record_id END) STORED,
  goal_id uuid GENERATED ALWAYS AS (CASE WHEN record_type = 'goal' THEN record_id END) STORED,
  task_id uuid GENERATED ALWAYS AS (CASE WHEN record_type = 'task' THEN record_id END) STORED,
  block_id uuid GENERATED ALWAYS AS (CASE WHEN record_type = 'block' THEN record_id END) STORED,
  action text NOT NULL,
  changes jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org, id),
  FOREIGN KEY (org, member_id) REFERENCES users (org, id),
  FOREIGN KEY (org, objective_id) REFERENCES objectives,
  FOREIGN KEY (org, key_result_id) REFERENCES key_results,
  FOREIGN KEY (org, checkin_id) REFERENCES checkins,
  FOREIGN KEY (org, project_id) REFERENCES projects,
  FOREIGN KEY (org, review_id) REFERENCES reviews,
  FOREIGN KEY (org, goal_id) REFERENCES goals,
  FOREIGN KEY (org, task_id) REFERENCES tasks,
  FOREIGN KEY (org, block_id) REFERENCES blocks,
  FOREIGN KEY (org, actor_id) REFERENCES users (org, id)
);
CREATE INDEX activity_recent ON activity (org, created_at DESC, id DESC);
CREATE INDEX activity_record ON activity (org, record_id, created_at DESC, id DESC);

CREATE TABLE operations (
  org text NOT NULL,
  user_id uuid NOT NULL,
  key text NOT NULL,
  request_hash bytea NOT NULL,
  status integer,
  body jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org, user_id, key),
  FOREIGN KEY (org, user_id) REFERENCES users (org, id)
);
CREATE INDEX operations_expiry ON operations (org, created_at);

CREATE TABLE import_sources (
  org text NOT NULL,
  owner_id uuid NOT NULL,
  source text NOT NULL,
  source_id text NOT NULL,
  goal_id uuid,
  block_id uuid,
  imported_version integer NOT NULL,
  parent_source_id text,
  source_updated_at timestamptz,
  imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org, owner_id, source, source_id),
  FOREIGN KEY (org, owner_id) REFERENCES users (org, id),
  FOREIGN KEY (org, goal_id) REFERENCES goals,
  FOREIGN KEY (org, block_id) REFERENCES blocks,
  CHECK ((goal_id IS NULL) <> (block_id IS NULL))
);
CREATE INDEX import_sources_pending ON import_sources (org, owner_id, parent_source_id)
  WHERE parent_source_id IS NOT NULL;

-- Pending device codes only acquire a company when a user decides.
CREATE TABLE cli_logins (
  device_hash bytea PRIMARY KEY,
  user_code text NOT NULL UNIQUE,
  name text NOT NULL,
  ip text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','denied','consumed')),
  org text,
  user_id uuid,
  FOREIGN KEY (org, user_id) REFERENCES users (org, id) MATCH FULL
);
CREATE INDEX cli_logins_pending ON cli_logins (ip, expires_at) WHERE status = 'pending';

CREATE TABLE cli_login_attempts (
  org text NOT NULL,
  user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org, user_id) REFERENCES users (org, id)
);
CREATE INDEX cli_login_attempts_user ON cli_login_attempts (org, user_id, created_at);

CREATE TABLE cli_tokens (
  org text NOT NULL,
  id uuid DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  name text NOT NULL,
  token_hash bytea NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  last_used_at timestamptz,
  PRIMARY KEY (org, id),
  FOREIGN KEY (org, user_id) REFERENCES users (org, id)
);
CREATE INDEX cli_tokens_user ON cli_tokens (org, user_id, created_at DESC) WHERE revoked_at IS NULL;

DO $$
DECLARE
  t text;
  auth_tables text[] := ARRAY['users','login_attempts','sessions','feishu_tokens','probe_events',
    'cli_logins','cli_login_attempts','cli_tokens'];
BEGIN
  FOREACH t IN ARRAY auth_tables || ARRAY['ref_counters','objectives','key_results','checkins','projects',
      'project_members','stakeholders','reviews','goals','tasks','blocks','activity','operations','import_sources']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($policy$
      CREATE POLICY company ON %I USING (org = nullif(current_setting('app.org', true), ''))
    $policy$, t);
    -- Authentication resolves the company before SET LOCAL ROLE ospa_app.
    IF t = ANY(auth_tables) THEN
      EXECUTE format('CREATE POLICY bootstrap ON %I TO %I USING (current_user = %L)', t, current_user, current_user);
    END IF;
  END LOOP;
END $$;

GRANT SELECT ON users, probe_events TO ospa_app;
GRANT UPDATE (role, active, last_active_at) ON users TO ospa_app;
GRANT SELECT, INSERT ON activity, checkins, reviews TO ospa_app;
GRANT SELECT, INSERT, UPDATE ON ref_counters, objectives, key_results, projects, goals, tasks, blocks,
  project_members, stakeholders, operations, import_sources TO ospa_app;
GRANT DELETE ON project_members, stakeholders, operations TO ospa_app;
