import {keyOf} from "./professor-email-type.mjs";
import {compact,digest} from "./professor-ai.mjs";

export const binding=p=>digest([p.name,p.school,p.faculty].map(compact));

// Confidence in the use of an address is separate from its function (emailType).
// Keep existing records without a structured identity check distinguishable.
export function verification(p,person){
  const check=person.identityCheck;
  const current=check&&check.binding===binding(p);
  const mail=keyOf(p.email);
  p.identityState=current?check.state:check?"pending":person.academicReview?.url?"legacy":"pending";
  if(current){
    p.identityBasis=check.basis;
    p.identityUrl=check.url;
    p.identityDate=check.date;
    if(check.state==="confirmed"&&check.originalEmail===mail&&check.publicEmail&&check.publicEmailUrl&&(!p.email||["lab","office","pending"].includes(p.emailType)&&check.contact!=="conflict")){
      p.publicEmail=check.publicEmail;
      p.publicEmailUrl=check.publicEmailUrl;
    }
  }else if(check)p.identityBasis="姓名、学校或研究科已变化，需重新核对";
  const contact=current&&check.address&&mail&&check.address===mail?check.contact:null;
  const directory=person.facultyContact;
  const corrected=directory?.next===p.email&&directory.name===p.name&&directory.school===p.school;
  if(!p.email)p.emailState="missing";
  else if(contact==="conflict"){
    p.emailState="conflict";
    p.emailType="pending";
    p.emailBasis="校方页面出现不同或多个地址，请核对归属";
  }else if(p.emailType==="office"||p.emailType==="lab")p.emailState=p.emailType;
  else if(p.emailType==="personal"&&(contact==="verified"||corrected)){
    p.emailState="verified";
    p.emailBasis=corrected&&directory.batch?.startsWith("faculty-individual-")
      ?"已核对公开署名与邮箱，未验证投递或招生用途":"校方资料与个人邮箱一致，未验证投递";
    p.emailProof=corrected?directory.url:check.contactUrl;
  }else if(p.emailType==="personal"&&p.emailBasis?.includes("已核对公开署名及校方联系资料"))p.emailState="verified";
  else p.emailState=p.emailType==="personal"?"unverified":"pending";
  if(p.emailState==="conflict"&&p.status==="可联系")p.status="待核实";
  return p;
}
