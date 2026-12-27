CREATE TABLE application_plans (
  id text PRIMARY KEY, data text NOT NULL, version integer NOT NULL, updated_at text NOT NULL,
  service_id text NOT NULL REFERENCES services(id)
);
--> statement-breakpoint
CREATE INDEX plans_by_service ON application_plans(service_id);
--> statement-breakpoint
CREATE TABLE application_plan_links (
  plan_id text PRIMARY KEY REFERENCES application_plans(id),
  application_id text NOT NULL UNIQUE REFERENCES applications(id)
);
