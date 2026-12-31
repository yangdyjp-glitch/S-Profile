import assert from "node:assert/strict";
import {reviewGroups} from "../railway/professor-name-distance.mjs";
function audit(...names){
 const rows=names.map((name,id)=>({profile:{id,name},sources:[{file:"f",sheet:"s",name}]}));
 return reviewGroups([{reason:"different",rows}],{people:new Map()});
}
assert.equal(audit("山田 太郎","佐藤 幸二").groupTypes.disjoint,1);
assert.equal(audit("山田 太郎","山田 次郎").pairTypes.one,1);
assert.equal(audit("山田 太郎","山田 次郎","佐藤 春子").groupTypes.mixed,1);
assert.equal(audit("佐々木 一郎","佐佐木 一郎").groupTypes.variants,1);
assert.equal(audit("斎藤 一郎","斉藤 一郎").pairTypes.possibleGlyph,1);
assert.equal(audit("山田 太郎","山田").pairTypes.short,1);
assert.equal(audit("山田 太郎","太郎 山田").pairTypes.reordered,1);
assert.equal(audit("山田 太郎","佐藤 直也").farInOneSheet,1);
console.log("Read-only group comparison passed");
