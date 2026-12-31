import {digest} from "./professor-ai.mjs";
export function sample(rows){
  const chosen=rows.filter(x=>x.scope==="indexOnly").slice(0,40);
  if(digest(chosen.map(x=>x.number))!=="a6e6ff7d2f6ffe10e161926f04818c274fc73694645dfb594185d5d3c002a43a")
    throw Error("scope");
  return chosen;
}
export function gate(chosen,checks){
  const completed=chosen.filter(r=>checks.has(r.id));
  const found=completed.filter(r=>checks.get(r.id).teaching);
  // Two inconclusive human controls cannot contribute to the threshold.
  const controls=found.filter(r=>[chosen[0],chosen[2]].includes(r)).length;
  const recovered=found.length-controls;
  return {sample:chosen.length,checked:completed.length,recovered,controls,
    passed:chosen.length===40&&completed.length===40&&recovered>=35,
    ...metrics(completed.map(r=>checks.get(r.id))),written:0};
}
export function metrics(rows){
  const count=fn=>rows.filter(fn).length;
  const unavailable={};
  for(const x of rows)if(!x.pages&&x.issue)unavailable[x.issue]=(unavailable[x.issue]||0)+1;
  return {unavailable,assessed:rows.length,officialRead:count(x=>x.pages>0),nameOnCampus:count(x=>x.official?.length||x.teaching),
    teaching:count(x=>x.teaching),cachedTeaching:count(x=>x.teaching?.cached),pdfRead:count(x=>x.pdf),pdfTeaching:count(x=>x.teaching?.kind==="timetable"),
    dynamicRead:count(x=>x.dynamic),webResults:count(x=>x.web==="ok"),webFailed:count(x=>x.web==="failed"),
    webCampus:count(x=>x.webLinks),jglobal:count(x=>x.jglobal?.length),aiChecked:count(x=>x.ai),
    aiSupported:count(x=>x.ai==="supported"),aiConflict:count(x=>x.ai==="contradicted"),
    needsReview:count(x=>x.candidate&&!x.teaching),noTarget:count(x=>x.skip),errors:count(x=>x.error)};
}
