CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org text NOT NULL,
  open_id text NOT NULL,
  union_id text,
  name text NOT NULL,
  avatar_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz NOT NULL,
  UNIQUE (org, open_id)
);

CREATE TABLE login_attempts (
  state_hash bytea PRIMARY KEY,
  org text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('login', 'calendar')),
  code_verifier text NOT NULL,
  user_id uuid REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  CHECK ((purpose = 'calendar') = (user_id IS NOT NULL))
);

CREATE TABLE sessions (
  token_hash bytea PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE TABLE feishu_tokens (
  user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  access_token_enc bytea NOT NULL,
  refresh_token_enc bytea,
  scopes text[] NOT NULL,
  access_expires_at timestamptz NOT NULL,
  refresh_expires_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE probe_events (
  id bigserial PRIMARY KEY,
  org text NOT NULL,
  event_type text NOT NULL,
  change_type text,
  open_id text,
  has_event_id boolean NOT NULL,
  feishu_created_at timestamptz,
  received_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX probe_events_recent ON probe_events (org, open_id, received_at DESC, id DESC);
