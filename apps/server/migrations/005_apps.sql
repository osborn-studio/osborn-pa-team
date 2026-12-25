ALTER TABLE users ADD COLUMN app_access text CHECK (app_access IN ('read', 'write'));
