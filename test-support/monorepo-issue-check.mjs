// 試験用モノレポの apps/web を作業ディレクトリにして Node 24 で実行。
// node --import tsx <このファイルへのパス>  （両アプリの依存導入・Prisma Client 生成後）
// 外部通信と chrome.storage はメモリー上の代替。利用者のブラウザーや DB は使わない。
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {runInNewContext} from 'node:vm';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
const mod=async file=>{const m=await import(pathToFileURL(resolve(file)));return m.default??m};
const {parseJsonBody}=await mod('src/server/http/validation.ts');
const {toErrorPayload}=await mod('src/server/http/errors.ts');
const {extensionSyncBodySchema}=await mod('src/server/schemas/extension.schema.ts');
const {playlistIdParamSchema}=await mod('src/server/schemas/playlists.schema.ts');
for (const id of ['abc','0','-1','1']) assert.equal(playlistIdParamSchema.safeParse({playlistId:id}).success,id==='1');
console.log('PASS Web #69 schema');
let db={}, writes=0, listeners=[], invoke;
const noop={addListener(){}};
globalThis.chrome={runtime:{onMessage:{addListener:f=>listeners.push(f)},onStartup:noop,onInstalled:noop,onConnect:noop},
 alarms:{onAlarm:noop,create(){}},scripting:{executeScript:async()=>{}},
 storage:{local:{get:(_,cb)=>cb(structuredClone(db)),set:(items,cb)=>{writes++;Object.assign(db,structuredClone(items));cb?.()},remove:(keys,cb)=>{keys.forEach(k=>delete db[k]);cb?.()}}}};
globalThis.fetch=async()=>{throw Error('No network')};
await mod('../extension/src/background/background.js');
await new Promise(done=>setTimeout(done,20));
let replies=[];
const handled=listeners.map(fn=>fn({type:'seek',sec:5},{tab:{id:3,url:'https://www.netflix.com/watch/1'}},r=>replies.push(r)));
assert.equal(handled.filter(x=>x===true).length,1);
await new Promise(done=>setTimeout(done,10));
assert.equal(replies.length,1);assert.equal(replies[0].ok,true);
console.log('PASS Extension #101 return true + 1 reply');
const win={location:{origin:'http://localhost:3000'},addEventListener:(k,f)=>{if(k==='message')invoke=f}};
const initial=writes;
runInNewContext(readFileSync('../extension/src/content/getClipData.js','utf8'),{window:win,chrome,localStorage:{getItem:()=>'{broken'},console:{warn(){}}});
await invoke({origin:win.location.origin,source:win,data:{type:'PLAY_PLAYLIST_START'}});
assert.equal(writes,initial);assert.equal(win.location.href,undefined);
console.log('PASS Extension #102 invalid queue ignored');
// 任意の第1引数は比較用に展開した拡張のルート。差し替えるのは同期処理とその依存だけ。
const {syncPendingQueue}=await mod(resolve(process.argv[2]??'../extension','src/background/sync.js'));
let risks=0;
for (const [scenario,expected] of [['unlinked','AB'],['offline','AB'],['500','AB'],['401','AB'],['403','AB'],['empty','AB'],['partial','B'],['all',''],['mixed400','A'],['bad200','AB']]){
  const items=['A','B'].map(title=>({clientItemId:randomUUID(),url:'https://example.test/'+title,service:'Netflix',title,startTime:1,endTime:4}));
  if(scenario==='mixed400')items[1].endTime=0;
  db={extensionInstanceId:randomUUID(),pendingClips:items,extensionAuthToken:scenario==='unlinked'?null:'fixture'};
  let calls=0,status=0;
  globalThis.fetch=async(url,options)=>{
    calls++;
    if(scenario==='offline')throw Error('offline');
    if(scenario==='mixed400'){
      const request=new Request(url,options);
      assert.equal(extensionSyncBodySchema.safeParse({...JSON.parse(options.body),items:JSON.parse(options.body).items.slice(0,1)}).success,true);
      try{await parseJsonBody(request,extensionSyncBodySchema)}catch(e){
        const error=toErrorPayload(e,{exposeDetails:false});status=error.status;
        return Response.json(error.body,{status});
      }
      throw Error('Expected validation error');
    }
    if(scenario==='bad200')return new Response('broken',{status:200});
    if(['500','401','403'].includes(scenario))return Response.json({},{status:Number(scenario)});
    return Response.json({ok:true,acceptedItemIds:items.slice(0,({empty:0,partial:1,all:2})[scenario]).map(x=>x.clientItemId)});
  };
  await syncPendingQueue();
  assert.equal(calls,scenario==='unlinked'?0:1);
  if(scenario==='mixed400')assert.equal(status,400);
  const kept=db.pendingClips.map(x=>x.title).join('');
  // 混在ケースでは A が残ることを必須とし、B の扱いは問わない。
  const ok=scenario==='mixed400'?kept.includes('A'):kept===expected;
  console.log(ok?'PASS':'RISK',scenario,'kept='+ (kept||'none'));
  if(!ok)risks++;
}
console.log('Queue risks:',risks,'/ 10');
if(risks)process.exitCode=1;
