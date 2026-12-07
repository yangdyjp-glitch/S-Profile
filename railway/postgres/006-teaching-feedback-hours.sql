CREATE OR REPLACE VIEW crm_service_feedback AS
SELECT d.service_id, jsonb_build_object(
  'serviceId', d.service_id, 'studentId', d.student_id, 'studentName', d.student_name,
  'serviceType', d.service_type, 'project', d.project, 'phase', d.phase, 'channel', d.channel,
  'latest', recent.notes->0,
  'recentFollowUps', coalesce(recent.notes, '[]'::jsonb),
  'lessons', coalesce((
    SELECT jsonb_agg(l.value || jsonb_build_object('updatedAt',
      coalesce(nullif(l.value->>'updatedAt', ''), (
        -- Older lessons have no timestamp of their own. Find when this version of
        -- the lesson appeared, even if other lessons in the service changed later.
        SELECT r.at FROM revisions r
        WHERE r.entity = 'services' AND r.entity_id = d.service_id
          AND (r.after::jsonb #> '{teaching,lessons}') @> jsonb_build_array(l.value)
          AND NOT coalesce((r.before::jsonb #> '{teaching,lessons}') @> jsonb_build_array(l.value), false)
        ORDER BY r.version DESC LIMIT 1
      ))) ORDER BY l.value->>'date' DESC, l.n DESC)
    FROM jsonb_array_elements(course.lessons) WITH ORDINALITY l(value, n)
    WHERE NOT coalesce((l.value->>'voided')::boolean, false)
  ), '[]'::jsonb)
) || CASE WHEN d.service_type = 'teaching' AND course.lessons IS NOT NULL THEN
  jsonb_build_object('teachingTime', jsonb_build_object(
    'totalMinutes', s.data::jsonb #> '{teaching,totalMinutes}',
    'openingMinutes', s.data::jsonb #> '{teaching,openingMinutes}'
  ))
  ELSE '{}'::jsonb END AS feedback
FROM crm_service_directory d
JOIN services s ON s.id = d.service_id
CROSS JOIN LATERAL (
  SELECT CASE WHEN jsonb_typeof(s.data::jsonb #> '{teaching,lessons}') = 'array'
    THEN s.data::jsonb #> '{teaching,lessons}' END AS lessons
) course
LEFT JOIN LATERAL (
  SELECT jsonb_agg(jsonb_build_object(
    'id', q.id, 'date', q.business_date, 'body', q.body,
    'updatedAt', coalesce(edit.at, CASE WHEN q.version = 1 THEN nullif(q.updated_at, '') END, nullif(q.recorded, '')),
    'updatedByImport', q.imported AND coalesce(edit.initial, true)
  ) ORDER BY q.business_date DESC, q.recorded DESC, q.id DESC) AS notes
  FROM (
    SELECT e.id, e.version, e.updated_at, coalesce(e.data::jsonb->>'date', '') AS business_date,
      coalesce(e.data::jsonb->>'recorded', '') AS recorded, e.data::jsonb->>'body' AS body,
      nullif(e.data::jsonb->>'source', '') IS NOT NULL AS imported
    FROM entries e
    WHERE d.service_type = 'application' AND e.student_id = d.student_id
      AND e.data::jsonb->>'serviceId' = d.service_id
      AND e.data::jsonb->>'kind' = CASE WHEN s.data::jsonb->>'phase' = 'applying' THEN 'application' ELSE 'progress' END
      AND NOT coalesce((e.data::jsonb->>'voided')::boolean, false)
      AND nullif(btrim(e.data::jsonb->>'body'), '') IS NOT NULL
    ORDER BY business_date DESC, recorded DESC, e.id DESC LIMIT 5
  ) q
  LEFT JOIN LATERAL (
    -- Assigning an existing entry to its service also bumps the row timestamp.
    -- Use the last revision that actually created or changed the feedback.
    SELECT r.at, r.before IS NULL AS initial
    FROM revisions r
    WHERE r.entity = 'entries' AND r.entity_id = q.id
      AND (r.before IS NULL OR
        (r.before::jsonb->>'body', r.before::jsonb->>'date') IS DISTINCT FROM
        (r.after::jsonb->>'body', r.after::jsonb->>'date'))
    ORDER BY r.version DESC LIMIT 1
  ) edit ON true
) recent ON true;
