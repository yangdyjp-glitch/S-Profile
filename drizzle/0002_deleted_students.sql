CREATE TABLE deleted_students (
  student_id TEXT PRIMARY KEY NOT NULL REFERENCES students(id),
  deleted_at TEXT NOT NULL,
  deleted_by TEXT NOT NULL
);
