CREATE UNIQUE INDEX catalogs_crm_acquisition_id ON catalogs ((data::jsonb->>'crmAcquisitionId'))
  WHERE kind='channel' AND name_key NOT LIKE 'DELETED:%';

-- Keep attach-time backfill atomic. Manual selections and multi-order exceptions
-- must not be changed before the worker has a chance to review them.
CREATE OR REPLACE FUNCTION apply_order_channel(p_no text, p_service text, p_actor text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $sync$
DECLARE
  mapped text;
  prior sprofile.services%ROWTYPE;
  body jsonb;
  changed_at text;
BEGIN
  SELECT c.id INTO mapped
    FROM crm.profile_sync_orders o JOIN sprofile.catalogs c ON
      (c.data::jsonb->>'crmChannelNo'=o.channel_no OR c.data::jsonb->>'crmAcquisitionId'=to_jsonb(o)->>'acquisition_id')
    WHERE o.order_no=p_no AND p_service=ANY(o.service_ids)
      AND to_jsonb(o)->>'channel_issue' IS NULL
      AND coalesce(to_jsonb(o)->>'order_status','') NOT IN ('REFUNDED','CANCELLED')
      AND NOT EXISTS (SELECT 1 FROM crm.profile_sync_orders sibling
        WHERE p_service=ANY(sibling.service_ids) AND sibling.order_no<>p_no)
      AND c.kind='channel' AND c.name_key NOT LIKE 'DELETED:%'
      AND c.data::jsonb->>'active'='true' AND c.data::jsonb->>'deleted' IS DISTINCT FROM 'true'
    FOR SHARE OF c;
  IF mapped IS NULL THEN RETURN; END IF;

  SELECT s.* INTO prior FROM sprofile.services s
    JOIN sprofile.crm_service_directory d ON d.service_id=s.id
    WHERE s.id=p_service FOR UPDATE OF s;
  IF NOT FOUND THEN RAISE EXCEPTION 'PROFILE_LINK: 服务已变更，请刷新后重试'; END IF;
  body := prior.data::jsonb;
  IF body->>'channelMode'='manual' OR body->>'channel'=mapped THEN RETURN; END IF;
  IF coalesce(body->>'channel','')<>'' THEN
    RAISE EXCEPTION 'PROFILE_LINK: 学管签约机构与 CRM 渠道不一致，请核对后再关联';
  END IF;

  body := body || jsonb_build_object('channel',mapped);
  IF jsonb_typeof(body->'missing')='array' THEN
    body := jsonb_set(body,'{missing}',(body->'missing')-'channel');
  END IF;
  changed_at := to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  UPDATE sprofile.services SET data=body::text,version=prior.version+1,updated_at=changed_at WHERE id=p_service;
  INSERT INTO sprofile.revisions(entity,entity_id,student_id,service_id,version,action,actor,actor_id,at,before,after)
    VALUES('services',p_service,prior.student_id,p_service,prior.version+1,'关联订单补全签约机构 · ' || p_no,
      coalesce(nullif(p_actor,''),'CRM'),'crm-order-link',changed_at,
      (prior.data::jsonb || jsonb_build_object('id',p_service,'version',prior.version,'updatedAt',prior.updated_at))::text,
      (body || jsonb_build_object('id',p_service,'version',prior.version+1,'updatedAt',changed_at))::text);
END
$sync$;
