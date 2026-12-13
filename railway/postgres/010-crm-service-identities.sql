-- Extend the existing CRM projection without exposing notes or inactive records.
CREATE OR REPLACE VIEW crm_service_directory AS
SELECT s.id AS service_id,s.student_id,st.data::jsonb->>'name' AS student_name,
 coalesce(s.data::jsonb->>'serviceType','application') AS service_type,
 CASE WHEN s.data::jsonb->>'serviceType'='teaching' THEN '授课'
 ELSE coalesce((SELECT string_agg(p.data::jsonb->>'name','、' ORDER BY j.n)
 FROM jsonb_array_elements_text(s.data::jsonb->'projects') WITH ORDINALITY j(id,n)
 JOIN catalogs p ON p.id=j.id),'') END AS project,
 coalesce(c.data::jsonb->>'name','') AS channel,st.data::jsonb->>'orderMonth' AS first_month,
 CASE WHEN s.data::jsonb->>'serviceType'='teaching' THEN
   CASE WHEN s.data::jsonb->>'phase'='completed' THEN '结束授课' ELSE '正在授课' END
 ELSE CASE s.data::jsonb->>'phase' WHEN 'progress' THEN '进行中' WHEN 'applying' THEN '出愿中'
 WHEN 'paused' THEN '暂停中' WHEN 'completed' THEN '已完成' END END AS phase,
 t.data::jsonb->>'name' AS teacher_name,
 CASE WHEN s.data::jsonb->>'serviceType'='teaching'
 THEN ((s.data::jsonb #>> '{teaching,totalMinutes}')::numeric / 60)::float8::text || ' 课时'
 ELSE (SELECT string_agg(value,'、') FROM jsonb_array_elements_text(s.data::jsonb->'targets')) END AS goal
FROM services s JOIN students st ON st.id=s.student_id LEFT JOIN catalogs c ON c.id=s.data::jsonb->>'channel'
LEFT JOIN catalogs t ON t.id=s.data::jsonb->>'teacher'
WHERE NOT EXISTS (SELECT 1 FROM deleted_services d WHERE d.service_id=s.id)
  AND NOT EXISTS (SELECT 1 FROM deleted_students d WHERE d.student_id=s.student_id);
