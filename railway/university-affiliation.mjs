// Parse only a current affiliation on one person's profile. Never award identity points.
const clean = s => String(s ?? "").normalize("NFKC").replace(/\s+/gu,"").trim();
const label = /^(?:所属|現所属|所属・職名|所属機関|所属研究科):?$/u;
const history = /^(?:経歴|学歴|略歴|職歴|学位|過去の所属|所属学協会|所属学会|受賞|研究分野|論文|研究業績|教育歴|career|education|publications):?$/iu;
const row = /^(?:(?<school>[\p{L}・ー]{1,30}大学)(?!院))?[/、]?(?:大学院)?(?<faculty>[\p{L}・ー]{1,36}研究科)[/、]?(?<major>[\p{L}・ー]{2,35}専攻)(?:[/、]?(?:特任|特命|客員|特定|専任|招聘)?(?:准教授|教授|助教|講師))?$/u;

export function currentAffiliation(raw,expected={}){
  const value=clean(raw);
  if(!value||value.length>130||/修了|名誉|卒業|退職|前任|元教授|兼任|以前|旧所属|歴代|退任|出身|過去|博士課程|修士課程/.test(value))return null;
  const m=row.exec(value);
  if(!m)return null;
  const {school="",faculty,major}=m.groups;
  if(/大学|研究科|専攻/.test(faculty.slice(0,-3)+major.slice(0,-2))||/大学|研究科|専攻/.test(school.slice(0,-2)))return null;
  if(school&&expected.school&&clean(expected.school)!==school)return null;
  if(expected.faculty&&clean(expected.faculty).replace(/^大学院/,"")!==faculty)return null;
  if(expected.major&&clean(expected.major)!==major)return null;
  return {school,faculty,major};
}

export function profileAffiliation(lines,expected){
  const values=[];
  for(let i=0;i<lines.length;i++){
    const s=clean(lines[i]);
    if(history.test(s))break;
    if(label.test(s)){
      let raw="";
      for(const next of lines.slice(i+1,i+6)){
        if(label.test(clean(next))||history.test(clean(next)))break;
        raw+=clean(next);
        if(raw.includes("専攻"))break;
      }
      values.push(raw);
    }else if(/^(?:所属|現所属|所属・職名|所属機関|所属研究科):/.test(s)){
      values.push(s.slice(s.indexOf(":")+1));
    }
  }
  return values.length===1 ? currentAffiliation(values[0],expected) : null;
}
