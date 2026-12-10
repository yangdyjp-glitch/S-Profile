CREATE TABLE deleted_students (
  student_id text PRIMARY KEY REFERENCES students(id),
  deleted_at text NOT NULL,
  deleted_by text NOT NULL
);
