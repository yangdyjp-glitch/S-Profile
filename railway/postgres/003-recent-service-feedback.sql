CREATE OR REPLACE VIEW crm_service_feedback AS
SELECT d.service_id, jsonb_build_object(
  'serviceId', d.service_id, 'studentId', d.student_id, 'studentName', d.student_name,
  'serviceType', d.service_type, 'project', d.project, 'phase', d.phase, 'channel', d.channel,
  'latest', recent.notes->0,
  'recentFollowUps', coalesce(recent.notes, '[]'::jsonb),
  'lessons', coalesce((
    SELECT jsonb_agg(l.value ORDER BY l.value->>'date' DESC, l.n DESC)
    FROM jsonb_array_elements(s.data::jsonb#>'{teaching,lessons}') WITH ORDINALITY l(value,n)
    WHERE NOT coalesce((l.value->>'voided')::boolean,false)
  ), '[]'::jsonb)
) AS feedback
FROM crm_service_directory d
JOIN services s ON s.id=d.service_id
LEFT JOIN LATERAL (
  SELECT jsonb_agg(q.note ORDER BY q.business_date DESC, q.recorded DESC, q.id DESC) AS notes
  FROM (
    SELECT e.id, coalesce(e.data::jsonb->>'date','') AS business_date,
      coalesce(e.data::jsonb->>'recorded','') AS recorded,
      jsonb_build_object('id',e.id,'date',coalesce(nullif(e.data::jsonb->>'date',''),e.data::jsonb->>'rawDate'),
                         'body',e.data::jsonb->>'body') AS note
    FROM entries e
    WHERE d.service_type='application' AND e.student_id=d.student_id
      AND e.data::jsonb->>'serviceId'=d.service_id
      AND e.data::jsonb->>'kind'=CASE WHEN s.data::jsonb->>'phase'='applying' THEN 'application' ELSE 'progress' END
      AND NOT coalesce((e.data::jsonb->>'voided')::boolean,false)
      AND nullif(btrim(e.data::jsonb->>'body'),'') IS NOT NULL
    ORDER BY business_date DESC, recorded DESC, e.id DESC
    LIMIT 5
  ) q
) recent ON true;
