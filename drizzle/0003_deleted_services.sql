CREATE TABLE deleted_services (
  service_id text PRIMARY KEY NOT NULL REFERENCES services(id),
  deleted_at text NOT NULL,
  deleted_by text NOT NULL
);
--> statement-breakpoint
CREATE VIEW deleted_service_entries AS
SELECT e.id FROM entries e JOIN deleted_services d ON d.service_id=json_extract(e.data,'$.serviceId');
