CREATE INDEX tasks_recent ON tasks (org, updated_at DESC, id DESC) WHERE deleted_at IS NULL;
