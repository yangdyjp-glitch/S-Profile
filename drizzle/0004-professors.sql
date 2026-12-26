-- Shared business data. No message bodies, workbooks, private notes or mail credentials.
CREATE TABLE professor_people(id text PRIMARY KEY, data text NOT NULL);
--> statement-breakpoint
CREATE TABLE professor_files(id text PRIMARY KEY, data text NOT NULL);
--> statement-breakpoint
CREATE TABLE professor_sources(id text PRIMARY KEY, professor text NOT NULL REFERENCES professor_people(id),
  file_id text NOT NULL REFERENCES professor_files(id), data text NOT NULL);
--> statement-breakpoint
CREATE INDEX professor_by_file ON professor_sources(file_id);
--> statement-breakpoint
CREATE INDEX professor_by_person ON professor_sources(professor);
--> statement-breakpoint
CREATE TABLE professor_choices(id text PRIMARY KEY, data text NOT NULL);
--> statement-breakpoint
CREATE TABLE professor_events(seq bigint PRIMARY KEY, batch text NOT NULL, actor text NOT NULL, at bigint NOT NULL,
  action text NOT NULL, reason text NOT NULL, changes text NOT NULL);
--> statement-breakpoint
CREATE INDEX professor_event_batch ON professor_events(batch);
--> statement-breakpoint
CREATE TABLE professor_runs(id text PRIMARY KEY, started bigint NOT NULL, data text NOT NULL);
