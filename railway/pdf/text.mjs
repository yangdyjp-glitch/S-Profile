import {workerData,parentPort} from "node:worker_threads";
import {getDocumentProxy} from "unpdf";
const doc=await getDocumentProxy(new Uint8Array(workerData),{isEvalSupported:false,disableFontFace:true,verbosity:0});
const pages=[];
for(let i=1;i<=Math.min(60,doc.numPages);i++){
  const page=await doc.getPage(i);
  const content=await page.getTextContent();
  pages.push(content.items.map(x=>(x.str||"")+(x.hasEOL?"\n":" ")).join("").slice(0,12000));
  page.cleanup();
}
await doc.cleanup();
parentPort.postMessage(pages);

