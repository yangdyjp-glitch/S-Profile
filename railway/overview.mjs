// Rewind admissions in reverse revision order. An effective admission takes
// precedence over the phase, including a closed service, just as on the board.
const phases = {progress:'进行中',paused:'暂停中',applying:'出愿中',completed:'已结单'};
const admitted = a => Number(!!a?.admitted && !a.voided);
const group = (service,count) => service?.serviceType==='teaching'
  ? (service.phase==='completed'?'结束授课':'正在授课')
  : count>0?'已合格':phases[service?.phase];
const parse = raw => raw ? JSON.parse(raw) : null;
const clip = (v,n=200) => typeof v==='string'?v.slice(0,n):'';
const catalogNames={teacher:'教务',manager:'学管',project:'项目',channel:'渠道',school:'学校'};
const studentFields={name:'姓名',manager:'学管',location:'所在地',orderMonth:'签约月',declaration:'申报信息',
  pendingInstitution:'签约机构',jlpt:'JLPT',toefl:'托福',ielts:'雅思',toeic:'托业'};
const serviceFields={teacher:'教务',channel:'渠道',projects:'合同项目',major:'专业',original:'签约目标',
  targets:'当前目标',risk:'潜在风险',status:'学生状况',progress:'申请进度',collection:'材料收集',
  production:'材料制作',publication:'发表情况',special:'特殊情况',notes:'备注',tailPayment:'尾款',
  rewards:'奖励',performance:'绩效',teaching:'授课记录'};
const edits=(before,after,labels)=>Object.entries(labels).filter(([k])=>
  JSON.stringify(before[k])!==JSON.stringify(after[k])).map(([,label])=>label).join('、');
export function profileEvents(rows,applications,catalog,end) {
  const names = new Map(catalog.map(c=>[c.id,parse(c.data)?.name]));
  const name = key => names.get(key)||'';
  const counts = new Map(), current = new Map(), paused = new Set();
  for(const a of applications) counts.set(a.service_id,(counts.get(a.service_id)||0)+admitted(parse(a.data)));
  const events=[];
  function add(r,change,subject,action,info,extra={}){
    events.push({id:String(r.seq),at:r.at,k:'edit',action,subject,who:r.actor||'未记录',info,
      change,alert:[action+' · '+subject,info],...extra});
  }
  let child=null;
  for(const r of rows){
    const before=parse(r.before),after=parse(r.after),serviceId=r.service_id;
    const latest=parse(r.service),service=current.has(serviceId)?current.get(serviceId):latest;
    const student=parse(r.student);
    if(!after)continue;
    if(r.entity==='catalogs'){
      if(r.at<end&&r.action!=='初始化名册')add(r,'studentChange',after.name||before?.name||'名册',
        r.action,(catalogNames[after.kind||before?.kind]||'业务')+'名册');
      continue;
    }
    if(!student)continue;
    const change=r.entity==='students'||(r.entity==='entries'&&!serviceId)?'studentChange':'serviceChange';
    // Archive and restore only change visibility. A restored row is not a new
    // service and should not replay lessons or count as a status transition.
    if(['删除学生档案','恢复学生档案','申请服务移入回收站','恢复申请服务','授课服务移入回收站','恢复授课服务'].includes(r.action)){
      if(r.entity==='services')current.set(serviceId,before?.phase?before:after);
      if(r.at<end)add(r,change,student.name,r.action,r.entity==='students'?'学生档案':'服务回收站');
      continue;
    }
    let action=r.action,k='edit',info='',fields=[],extra={},note='';
    const count=counts.get(serviceId)||0;
    let from,to;
    if(r.entity==='services'){
      current.set(serviceId,before);
      const duplicate=child&&child.service_id===serviceId&&child.actor===r.actor&&child.action===r.action&&Number(child.seq)===Number(r.seq)+1;
      child=null;
      if(duplicate&&before)continue;
      from=before?group(before,count):'新建服务';
      to=group(after,count);
    }else if(r.entity==='applications'){
      const previous=count-admitted(after)+admitted(before);
      counts.set(serviceId,previous);
      from=group(service,previous);to=group(service,count);
      child=r;
      info=[name(after.school),after.project,after.intake].filter(Boolean).join(' · ');
      if(info)fields.push(['学校申请',info]);
    }
    // Include later revisions for state reconstruction, not in yesterday's feed.
    if(r.at>=end)continue;
    if(before&&(r.entity==='students'||r.entity==='services')){
      const changed=edits(before,after,r.entity==='students'?studentFields:serviceFields);
      if(changed){
        fields.push(['变更字段',changed]);
        if(r.entity==='students')info=changed;
      }
    }
    const svc=r.entity==='services'?after:service;
    if(serviceId&&svc){
      const projects=(svc.projects||[]).map(name).filter(Boolean).join('、');
      const label=projects||(svc.serviceType==='teaching'?'授课服务':'申请服务');
      info=info||label;
      fields.push(['服务项目',label],['负责教务',name(svc.teacher)||'未指定']);
      if(from&&to&&from!==to){
        k='status';
        if(before||r.entity!=='services')action=svc.serviceType==='teaching'?'授课状态变更':'申请状态变更';
        info=from+' → '+to;
        extra={unique:r.student_id,from,to};
        if(to==='暂停中'){
          note=clip(svc.pauses?.at(-1)?.reason);
          if(latest?.phase==='paused'&&!paused.has(serviceId)){
            paused.add(serviceId);
            extra.alert=['申请服务暂停',student.name+' · '+label];
          }
        }
      }else if(r.entity==='services'&&svc.serviceType==='teaching'){
        const oldIds=new Set((before?.teaching?.lessons||[]).map(l=>l.id));
        const lessons=(svc.teaching?.lessons||[]).filter(l=>!l.voided&&!oldIds.has(l.id));
        if(lessons.length){
          k='lesson';action='登记授课';
          const hours=lessons.reduce((n,l)=>n+Math.round(l.minutes/30)/2,0);
          info=hours+' 小时 · '+label;
          note=clip(lessons[0].body);
        }
      }else if(r.entity==='services'&&before){
        const changes=[];
        for(const [key,title] of [['status','学生状况'],['progress','申请进度'],['risk','潜在风险'],['collection','材料收集'],['production','材料制作']]){
          if(before[key]!==after[key])changes.push([title,(before[key]||'未填写')+' → '+(after[key]||'未填写')]);
        }
        if(changes.length){fields.push(...changes);info=changes[0].join(' · ')}
      }
    }
    if(r.entity==='entries'){
      const entry=parse(r.entry);
      if(after.voided){
        add(r,change,student.name,'作废跟进',after.date?'跟进日期 · '+after.date:'跟进记录');
        continue;
      }
      if(!entry||entry.voided)continue;
      if(!before&&!after.voided){k='follow';action='新增跟进'}
      else action='修改跟进';
      info=clip(after.body,64);note=clip(after.body,400);
      if(after.date)fields.push(['跟进日期',after.date]);
    }
    add(r,change,student.name,action,info||'学生档案',{k,fields,note,...extra});
  }
  return {events,partial:rows.length>4000};
}
export async function managementEvents(db,{start,end}){
  const [rows,apps,catalog]=await Promise.all([
    db.prepare(`SELECT r.seq,r.entity,r.action,r.student_id,r.service_id,r.actor,r.at,r.before,r.after,
      s.data AS student,v.data AS service,e.data AS entry
      FROM revisions r LEFT JOIN students s ON s.id=r.student_id
      LEFT JOIN services v ON v.id=r.service_id
      LEFT JOIN entries e ON r.entity='entries' AND e.id=r.entity_id
      WHERE r.at>=? AND (r.at<? OR r.entity IN ('services','applications'))
      AND (r.entity='catalogs' AND r.action<>'初始化名册'
        OR r.action IN ('删除学生档案','恢复学生档案','申请服务移入回收站','恢复申请服务','授课服务移入回收站','恢复授课服务')
        OR (s.id IS NOT NULL AND (r.service_id='' OR v.id IS NOT NULL)
          AND NOT EXISTS(SELECT 1 FROM deleted_students d WHERE d.student_id=r.student_id)
          AND NOT EXISTS(SELECT 1 FROM deleted_services d WHERE d.service_id=r.service_id)))
      ORDER BY r.seq DESC LIMIT 4001`).bind(start,end).all(),
    db.prepare(`SELECT service_id,data FROM applications WHERE service_id IN
      (SELECT service_id FROM revisions WHERE at>=? AND entity IN ('services','applications'))`).bind(start).all(),
    db.prepare("SELECT id,data FROM catalogs WHERE kind IN ('teacher','project','school')").all(),
  ]);
  return profileEvents(rows.results,apps.results,catalog.results,end);
}
