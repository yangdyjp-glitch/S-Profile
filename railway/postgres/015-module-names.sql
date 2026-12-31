CREATE TABLE IF NOT EXISTS module_names (
  user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  name text NOT NULL, changed_by text NOT NULL, changed_at bigint NOT NULL
);
