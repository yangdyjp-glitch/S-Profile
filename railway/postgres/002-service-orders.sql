-- Assign historical notes only when exactly one application service can own them.
SELECT pg_advisory_xact_lock(hashtext('sprofile.writes'));
WITH sole AS (
  SELECT student_id, min(id) AS service_id FROM services
  WHERE coalesce(data::jsonb->>'serviceType','application') = 'application'
  GROUP BY student_id HAVING count(*) = 1
), candidates AS (
  SELECT e.*, sole.service_id AS owner, to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS stamp
  FROM entries e JOIN sole USING(student_id) WHERE nullif(e.data::jsonb->>'serviceId','') IS NULL
), changed AS (
  UPDATE entries e SET data=(c.data::jsonb || jsonb_build_object('serviceId',c.owner))::text,
    version=c.version+1, updated_at=c.stamp FROM candidates c WHERE e.id=c.id
  RETURNING e.id,e.student_id,e.version,e.updated_at,c.owner,
    c.data::jsonb || jsonb_build_object('id',c.id,'version',c.version,'updatedAt',c.updated_at) AS prior,
    e.data::jsonb || jsonb_build_object('id',e.id,'version',e.version,'updatedAt',e.updated_at) AS current
)
INSERT INTO revisions(entity,entity_id,student_id,service_id,version,action,actor,actor_id,at,before,after)
SELECT 'entries',id,student_id,owner,version,'确认历史跟进所属服务','S Profile','system:service-notes',updated_at,prior::text,current::text FROM changed;

CREATE INDEX entries_service_kind ON entries ((data::jsonb->>'serviceId'), (data::jsonb->>'kind'));

CREATE VIEW crm_service_directory AS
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
 WHEN 'paused' THEN '暂停中' WHEN 'completed' THEN '已完成' END END AS phase
FROM services s JOIN students st ON st.id=s.student_id LEFT JOIN catalogs c ON c.id=s.data::jsonb->>'channel';

CREATE VIEW crm_service_feedback AS
SELECT d.service_id, jsonb_build_object('serviceId',d.service_id,'studentId',d.student_id,
 'studentName',d.student_name,'serviceType',d.service_type,'project',d.project,'phase',d.phase,'channel',d.channel,
 'latest',CASE WHEN d.service_type='application' THEN (
   SELECT jsonb_build_object('id',e.id,'date',coalesce(nullif(e.data::jsonb->>'date',''),e.data::jsonb->>'rawDate'),
     'body',e.data::jsonb->>'body')
   FROM entries e WHERE e.data::jsonb->>'serviceId'=d.service_id AND e.student_id=d.student_id
    AND e.data::jsonb->>'kind'=CASE WHEN s.data::jsonb->>'phase'='applying' THEN 'application' ELSE 'progress' END
    AND NOT coalesce((e.data::jsonb->>'voided')::boolean,false)
   ORDER BY coalesce(e.data::jsonb->>'date','') DESC,coalesce(e.data::jsonb->>'recorded','') DESC,e.id DESC LIMIT 1
 ) END,
 'lessons',coalesce((SELECT jsonb_agg(l.value ORDER BY l.value->>'date' DESC,l.n DESC)
   FROM jsonb_array_elements(s.data::jsonb#>'{teaching,lessons}') WITH ORDINALITY l(value,n)
   WHERE NOT coalesce((l.value->>'voided')::boolean,false)),'[]'::jsonb)
) AS feedback
FROM crm_service_directory d JOIN services s ON s.id=d.service_id;

DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='tyai_crm') THEN
   GRANT USAGE ON SCHEMA sprofile TO tyai_crm;
   GRANT SELECT ON crm_service_directory,crm_service_feedback TO tyai_crm;
 END IF;
END $$;
