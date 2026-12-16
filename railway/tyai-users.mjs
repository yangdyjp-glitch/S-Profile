import { profileAccess, profileRoles } from '../lib/profile/account-access.mjs';
const fields='id,username AS login,name,role,banned';
const issue=(status,message)=>Object.assign(new Error(message),{status});
// Some old local accounts used the login as the display name. Only adopt
// a verified platform name for such placeholders, preserving local names.
function memberName(row,claim) {
  const current=row.name?.trim()||'';
  const login=row.login?.trim().toLowerCase();
  const supplied=typeof claim.name==='string'?claim.name.trim():'';
  if(current&&current.toLowerCase()!==login)return current;
  return supplied&&supplied.toLowerCase()!==claim.login?.toLowerCase()?supplied:current;
}
export async function profileIdentity(db,claim) {
  if(!claim)throw issue(403,'需要 TYAI 授权');
  if(claim.kind==='directory'){
    const rows=(await db.prepare('SELECT '+fields+' FROM "user" ORDER BY username').all()).results;
    return {accounts:rows.map(({banned,...row})=>({...row,active:!Number(banned)}))};
  }
  if(!profileRoles.includes(claim.role))throw issue(403,'站内角色无效');
  if(claim.kind==='provision'&&claim.phase==='disable'){
    const id=claim.local;
    if(typeof id!=='string'||!id.trim())throw issue(403,'缺少有效的绑定账号');
    await db.batch([
      db.prepare('UPDATE "user" SET banned=1,ban_expires=NULL,updated_at=? WHERE id=?').bind(Date.now(),id),
      db.prepare('DELETE FROM "session" WHERE user_id=? OR impersonated_by=?').bind(id,id),
    ]);
    return {id,disabled:true};
  }
  // Supervision on a TYAI request comes from its current grant, never a cached local role.
  const access=profileAccess(claim.role);
  const id=claim.local||('tyai-'+claim.sub);
  const get=()=>db.prepare('SELECT '+fields+' FROM "user" WHERE id=?').bind(id).first();
  let row=await get();
  if(claim.kind==='provision'){
    if(claim.local&&!row)throw issue(404,'所选旧账号不存在');
    if(row&&Number(row.banned))throw issue(409,'所选旧账号已停用');
    if(!row){
      const same=await db.prepare('SELECT id FROM "user" WHERE username=?').bind(claim.login).first();
      if(same&&same.id!==id)throw issue(409,'登录名已存在，请明确绑定旧账号');
      const at=Date.now();
      await db.prepare('INSERT INTO "user"(id,name,email,email_verified,username,display_username,role,banned,created_at,updated_at) VALUES(?,?,?,0,?,?,?,0,?,?) ON CONFLICT(id) DO NOTHING')
        .bind(id,claim.name,claim.sub+'@tyai.invalid',claim.login,claim.login,access.role,at,at).run();
    }
    if(claim.phase==='apply'){
      row??=await get();
      if(!row||Number(row.banned))throw issue(409,'站内账号不可用');
      await db.prepare('UPDATE "user" SET role=?,name=?,updated_at=? WHERE id=?')
        .bind(access.role,memberName(row,claim),Date.now(),id).run();
    }
    return {id};
  }
  if(claim.kind!=='user'||!row||Number(row.banned))throw issue(403,'站内账号不可用');
  return {id:row.id,name:memberName(row,claim),username:row.login,...access};
}
