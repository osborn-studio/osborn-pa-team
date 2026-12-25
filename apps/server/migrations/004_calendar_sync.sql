ALTER TABLE blocks
  DROP CONSTRAINT blocks_check,
  ADD CHECK (end_at > start_at),
  DROP CONSTRAINT blocks_source_check,
  ADD CHECK (source IN ('app','feishu','google')),
  ADD COLUMN all_day boolean NOT NULL DEFAULT false,
  ADD COLUMN url text,
  ADD COLUMN remote_id text,
  ADD UNIQUE (org, owner_id, source, remote_id),
  ADD UNIQUE (org, owner_id, id);

CREATE TABLE calendar_connections (
  org text NOT NULL,
  user_id uuid PRIMARY KEY,
  can_write boolean NOT NULL,
  status text NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','expired')),
  calendar_id text,
  subscribed_at timestamptz,
  requested_at timestamptz,
  next_run_at timestamptz NOT NULL DEFAULT now(),
  failures integer NOT NULL DEFAULT 0,
  last_error text,
  last_sync_at timestamptz,
  FOREIGN KEY (org, user_id) REFERENCES users (org, id) ON DELETE CASCADE
);

INSERT INTO calendar_connections (org, user_id, can_write)
  SELECT org, user_id, 'calendar:calendar' = ANY(scopes) FROM feishu_tokens;

CREATE TABLE block_events (
  org text NOT NULL,
  block_id uuid NOT NULL,
  user_id uuid NOT NULL,
  key uuid NOT NULL DEFAULT gen_random_uuid(),
  remote_id text,
  agreed jsonb,
  PRIMARY KEY (org, block_id),
  UNIQUE (org, user_id, remote_id),
  FOREIGN KEY (org, user_id, block_id) REFERENCES blocks (org, owner_id, id)
);

ALTER TABLE calendar_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_connections FORCE ROW LEVEL SECURITY;
CREATE POLICY company ON calendar_connections USING (org = nullif(current_setting('app.org', true), ''));
DO $$
BEGIN
  EXECUTE format('CREATE POLICY bootstrap ON calendar_connections TO %I USING (current_user = %L)',
    current_user, current_user);
END $$;
GRANT SELECT, UPDATE (requested_at, next_run_at) ON calendar_connections TO ospa_app;

ALTER TABLE block_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE block_events FORCE ROW LEVEL SECURITY;
CREATE POLICY company ON block_events USING (org = nullif(current_setting('app.org', true), ''));
