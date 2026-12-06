UPDATE entries SET data = json_set(data, '$.serviceId', (
  SELECT min(s.id) FROM services s WHERE s.student_id=entries.student_id
    AND coalesce(json_extract(s.data,'$.serviceType'),'application')='application'
)) WHERE nullif(json_extract(data,'$.serviceId'),'') IS NULL
AND 1=(SELECT count(*) FROM services s WHERE s.student_id=entries.student_id
  AND coalesce(json_extract(s.data,'$.serviceType'),'application')='application');
