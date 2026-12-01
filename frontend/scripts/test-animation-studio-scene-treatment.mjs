// Offline supervised-treatment contract/transport qualification. Network and
// subprocesses are not used. Ledger and remote envelopes are explicit doubles.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Module from 'node:module';
import crypto from 'node:crypto';
import {EventEmitter} from 'node:events';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';
import {createStudioTestLoader, blockStudioTestNetwork} from './animation-studio-test-loader.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),require=Module.createRequire(import.meta.url);
const loader=createStudioTestLoader(root),wire=require('./animation-studio-local-ai.cjs'),network=blockStudioTestNetwork();
const treatment=loader.load('@/lib/codexforge/animation-studio/scene-plan-treatment');
const contract=loader.load('@/lib/codexforge/animation-studio/scene-plan-contract');
const {hashJarvisChatCanonicalJson:digest}=loader.load('@/lib/codexforge/jarvis-chat/jarvis-chat-crypto');
const h=value=>crypto.createHash('sha256').update(value).digest('hex'),id=n=>h(String(n)),clone=structuredClone,checks=[];
async function check(name,fn){await fn();checks.push(name);}
const records=[
 {id:id(1),type:'heading',text:'INT. RAIL CABIN - NIGHT\n',groupId:id(1),speakerId:null,dialogueId:null,reason:null},
 {id:id(2),type:'action',text:'Mina closes the case before moving away from the glass. Do not open it.\n',groupId:id(2),speakerId:null,dialogueId:null,reason:null},
 {id:id(3),type:'character',text:'MINA\n',groupId:id(3),speakerId:null,dialogueId:null,reason:null},
 {id:id(4),type:'parenthetical',text:'(quietly)\n',groupId:id(3),speakerId:id(3),dialogueId:id(5),reason:null},
 {id:id(5),type:'dialogue',text:'Keep the case here.\n',groupId:id(3),speakerId:id(3),dialogueId:null,reason:null},
];
const input={format:'studio-scene-plan-input-v1',scene:{title:'INT. RAIL CABIN - NIGHT',records},continuity:[{id:'C1',category:'costume',name:'Mina',text:'Mina keeps the green scarf.',origin:{kind:'user-supplied',revision:1,turnId:null,proposalDigest:null}}],assets:[{id:'asset_case',kind:'prop',label:'Unreviewed case source',version:1,contentHash:id(9)}],capabilities:[],instruction:'Application-owned baseline.',previousProposal:null};
const binding={format:'studio-scene-plan-binding-v1',projectId:'project_treatment',sourceVersion:1,sourceSha256:id(10),layoutVersion:1,layoutId:id(11),layoutBinding:id(12),parserVersion:'fountain-v1',mode:'fountain',sceneId:id(1),recordIds:records.map(r=>r.id),continuityVersion:1,continuityDigest:id(13),assetsDigest:digest(input.assets),capabilitiesDigest:digest(input.capabilities),approvedChoicesDigest:digest([])};
const response={format:'studio-scene-baseline-plan-v1',summary:'Application-owned baseline. Treatment needs review.',shots:[],assets:[],suggestions:[],unresolved:[]};
const args={input,binding,response},schema=treatment.sceneTreatmentResponseSchema();
const config={enabled:true,origin:'http://127.0.0.1:56732',model:wire.SCENE_TREATMENT_MODEL,modelDigest:wire.SCENE_TREATMENT_MODEL_DIGEST,profile:wire.SCENE_TREATMENT_PROFILE,treatmentSchemaSha256:h(JSON.stringify(schema)),requestBudgetRoot:path.resolve('C:/synthetic-only/supervised/ledger'),maximumRequests:2,policyId:id(90),policyBindingPath:path.resolve('C:/synthetic-only/supervised/anchor.json')};
const model={treatments:[{purpose:'Keep the exact spoken instruction.',description:'Mina quietly says Keep the case here.',sourceLabels:['W3']}],suggestions:[{kind:'camera',text:'Consider a steady medium shot for the quiet instruction.',sourceLabels:['W3'],treatmentIndexes:[0]}],unresolved:[]};
await check('all exact source passages and dialogue relationships reach the model',()=>{
 const p=treatment.prepareSceneTreatment(args,digest),groups=p.projection.scene.groups;
 assert.deepEqual(groups.flatMap(g=>g.records.map(r=>r.text)),records.map(r=>r.text));
 assert.deepEqual(groups.map(g=>g.workLabel),['W1','W2','W3']);
 assert.equal(groups[2].records[1].speaker,'R3');assert.equal(groups[2].records[1].dialogue,'R5');
 assert.equal(groups[2].records[2].speaker,'R3');assert.equal(p.baseline.coverageItems.length,3);
 assert.equal(p.projection.approvedContinuity[0].text,input.continuity[0].text);
 assert.equal(p.projection.catalogue[0].name,input.assets[0].label);
});
await check('partial treatment retains all baseline work and grants no authority',()=>{
 const before=clone(args),parsed=treatment.parseSceneTreatmentResponse(JSON.stringify(model),args,digest);
 assert.deepEqual(parsed.shots[0].sourceIds,[id(3),id(4),id(5)]);
 assert.deepEqual(contract.scenePlanCoverage(parsed,input).unassignedIds,[id(1),id(2)]);
 assert.deepEqual(args,before);assert.equal(treatment.prepareSceneTreatment(args,digest).baseline.coverageItems.length,3);
 assert.equal(parsed.format,'studio-scene-baseline-plan-v1');assert.equal(parsed.summary,'Optional AI treatment — review required.');
 assert.equal('approved' in parsed,false);assert.equal('execute' in parsed,false);
});
await check('invalid and duplicate work labels, fields and indexes stay rejected',()=>{
 for(const change of [r=>r.treatments[0].sourceLabels=['W99'],r=>r.treatments[0].sourceLabels=['W3','W3'],r=>r.suggestions[0].treatmentIndexes=[1],r=>r.treatments[0].description='',r=>r.treatments[0].description='x'.repeat(601),r=>r.assets=[],r=>r.approved=true,r=>r.treatments=[]]){const m=clone(model);change(m);assert.throws(()=>treatment.parseSceneTreatmentResponse(JSON.stringify(m),args,digest));}
 assert.throws(()=>treatment.parseSceneTreatmentResponse(JSON.stringify(model).replace('"treatments":','"treatments":[],"treatments":'),args,digest));
});
await check('retained assets and unresolved operator decisions are not overwritten',()=>{
 const a=clone(args);a.response.assets=[{kind:'prop',name:'Case',requirement:'Review the case source for this scene.',sourceIds:[id(2)],continuityRefs:[],availability:'existing',existingAssetRef:'asset_case'}];
 a.response.unresolved=[{question:'Confirm rights for the case source.',sourceIds:[id(2)],blocking:true}];
 const result=treatment.parseSceneTreatmentResponse(JSON.stringify(model),a,digest);
 assert.deepEqual(result.assets,a.response.assets);assert.deepEqual(result.unresolved,a.response.unresolved);assert.deepEqual(result.shots[0].assetIndexes,[]);
 a.response.unresolved=Array.from({length:12},(_,n)=>({question:`Review decision ${n+1}.`,sourceIds:[id(2)],blocking:false}));
 const m=clone(model);m.unresolved=[{question:'Choose framing.',sourceLabels:['W3'],blocking:false}];
 assert.throws(()=>treatment.parseSceneTreatmentResponse(JSON.stringify(m),a,digest),/exceed 12/);
});
await check('mismatched binding or legacy nonbaseline request is rejected before transport',()=>{
 const a=clone(args);a.binding.recordIds.reverse();assert.throws(()=>treatment.prepareSceneTreatment(a,digest));
 const b=clone(args);b.response={...b.response,format:'studio-scene-production-plan-v1',shots:[{purpose:'A',description:'B',sourceIds:[id(1)],assetIndexes:[]}]};assert.throws(()=>treatment.prepareSceneTreatment(b,digest));
});
const projection=treatment.prepareSceneTreatment(args,digest).projection,body=wire.makeSceneTreatmentBody(projection,schema);
await check('exact Qwen settings, separate origin/model/policy and unchanged limits',()=>{
 assert.equal(wire.validateConfiguration(config).profile,wire.SCENE_TREATMENT_PROFILE);
 const b=JSON.parse(body);assert.equal(b.model,'qwen3.5:35b-a3b-q4_K_M');assert.equal(b.think,false);assert.equal(b.stream,false);
 assert.deepEqual(b.options,{temperature:0,num_ctx:16384,num_predict:4096});assert.equal(b.keep_alive,'5m');
 wire.validateSceneTreatmentBody(body,config);const m=wire.measureSceneTreatmentRequest(projection,schema);assert.ok(m.estimatedInputTokens+4096<=16384);assert.ok(m.httpBytes<=65536);
 assert.equal(wire.policyBindingRecord(config).treatmentSchemaSha256,config.treatmentSchemaSha256);
 for(const patch of [{origin:'http://127.0.0.1:11434'},{origin:'http://127.0.0.1:3379'},{origin:'http://localhost:56732'},{origin:'https://127.0.0.1:56732'},{origin:'http://127.0.0.1:56732/'},{model:'gpt-oss:20b'},{maximumRequests:12},{modelDigest:id(91)}])assert.throws(()=>wire.validateConfiguration({...config,...patch}));
 for(const change of [v=>v.think=true,v=>v.options.num_ctx=32768,v=>v.options.num_predict=8192,v=>v.tools=[],v=>v.model='other',v=>v.messages[0].content+=' More']){const b=JSON.parse(body);change(b);assert.throws(()=>wire.validateSceneTreatmentBody(JSON.stringify(b),config));}
 assert.throws(()=>wire.makeSceneTreatmentBody({...projection,instruction:'x'.repeat(20000)},schema));
});
const transportPath=path.join(root,'src/lib/codexforge/animation-studio/material-proposal-transport.server.ts'),item=new Module(transportPath);
let state,events,reply,tagDigest,mode;
class PolicyError extends Error{constructor(code){super(code);this.code=code;}}
const envelope=()=>({model:config.model,done:true,done_reason:'stop',prompt_eval_count:1800,eval_count:400,message:{role:'assistant',content:JSON.stringify(model)}});
const ledger={MaterialProposalPolicyError:PolicyError,
 readMaterialProposalPolicyStatus:c=>{assert.deepEqual(c,config);return {state:state.owner?'busy':state.status,maximum:2,used:state.used,remaining:2-state.used,reason:null};},
 admitMaterialProposalRequest:(c,requestId,requestDigest)=>{assert.deepEqual(c,config);if(state.owner)throw new PolicyError('busy');const lease={requestId,sequence:++state.used,requestDigest};state.owner=lease;events.push('admit');return lease;},
 markMaterialProposalDispatch:lease=>{assert.equal(state.owner,lease);state.dispatches++;events.push('dispatch');},
 completeMaterialProposalRequest:(lease,outcome)=>{assert.equal(state.owner,lease);state.outcomes.push(outcome);state.owner=null;},
 retainMaterialProposalUnresolved:(lease,outcome)=>{assert.equal(state.owner,lease);state.outcomes.push('unresolved:'+outcome);},
};
item.filename=transportPath;item.paths=Module._nodeModulePaths(path.dirname(transportPath));item.require=specifier=>{
 if(specifier==='server-only')return{};if(specifier==='./material-proposal-ledger.server')return ledger;if(specifier.endsWith('animation-studio-local-ai.cjs'))return wire;
 if(specifier.startsWith('.'))return loader.load(path.resolve(path.dirname(transportPath),specifier));assert.ok(Module.isBuiltin(specifier));return require(specifier);
};
item._compile(ts.transpileModule(fs.readFileSync(transportPath,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText,transportPath);
const api=item.exports,selected={configuration:config,request:async({operation,body:requestBody,signal})=>{
 events.push(operation);signal?.throwIfAborted();
 if(operation==='tags')return {statusCode:200,body:JSON.stringify({models:[{name:config.model,digest:tagDigest}]}),responseBytes:170};
 assert.equal(operation,'scene-treatment');wire.validateSceneTreatmentBody(requestBody,config);
 if(mode==='timeout')throw Object.assign(Error('synthetic timeout'),{code:'LOCAL_AI_TIMEOUT'});
 const raw=JSON.stringify(reply);return {statusCode:mode==='redirect'?302:200,body:raw,responseBytes:Buffer.byteLength(raw)};
}};
function reset(){state={used:0,outcomes:[],owner:null,dispatches:0,status:'ready'};events=[];reply=envelope();tagDigest=config.modelDigest;mode='normal';}
reset();const request=()=>api.requestSceneTreatment({...args,requestId:id(100)});
await check('default-off treatment does not consult personal policy or readiness',async()=>{const s=await api.getSceneTreatmentAvailability();assert.equal(s.configured,false);assert.equal(s.available,false);assert.deepEqual(events,[]);await assert.rejects(request());assert.deepEqual(events,[]);});
Object.defineProperty(process,wire.SCENE_TREATMENT_CAPABILITY,{value:selected,configurable:true});
await check('one explicit request checks pin then counts once and returns an unapproved partial treatment',async()=>{reset();const r=await request();assert.equal(state.used,1);assert.equal(state.dispatches,1);assert.deepEqual(state.outcomes,['completed']);assert.equal(state.owner,null);assert.equal(r.provenance.model,config.model);assert.deepEqual(r.usage,{promptTokens:1800,outputTokens:400,contextTokens:16384,outputLimit:4096});assert.deepEqual(events,['tags','admit','dispatch','scene-treatment']);});
await check('pin mismatch and exhausted allowance dispatch nothing',async()=>{reset();tagDigest=id(91);await assert.rejects(request());assert.equal(state.used,0);assert.equal(state.dispatches,0);reset();state.status='exhausted';state.used=2;await assert.rejects(request());assert.deepEqual(events,[]);assert.equal(state.used,2);});
await check('completed invalid output remains counted but no approved result is fabricated',async()=>{reset();reply.message.content=JSON.stringify({...model,approved:true});await assert.rejects(request());assert.equal(state.used,1);assert.deepEqual(state.outcomes,['failed']);assert.equal(state.owner,null);});
await check('tool calls, invalid token counts and terminal ambiguity remain rejected',async()=>{
 for(const change of [r=>r.message.tool_calls=[{name:'execute'}],r=>r.eval_count=4097,r=>r.prompt_eval_count=16000]){reset();change(reply);await assert.rejects(request());assert.equal(state.used,1);assert.deepEqual(state.outcomes,['failed']);}
 reset();reply.done_reason='length';await assert.rejects(request());assert.equal(state.used,1);assert.ok(state.owner);assert.deepEqual(state.outcomes,['unresolved:transport-unresolved']);
});
await check('timeout and redirects never retry or release uncertain ownership',async()=>{for(const next of ['timeout','redirect']){reset();mode=next;await assert.rejects(request());assert.equal(state.used,1);assert.equal(state.dispatches,1);assert.equal(events.filter(v=>v==='scene-treatment').length,1);assert.ok(state.owner);}});
delete process[wire.SCENE_TREATMENT_CAPABILITY];
await check('treatment profile cannot replace the personal capability or install during build',()=>{
 assert.throws(()=>wire.installCapability(config,{}));
 const before=process.env.STUDIO_VALIDATION_STAGE;process.env.STUDIO_VALIDATION_STAGE='build';
 try{assert.throws(()=>wire.installSceneTreatmentCapability(config,{}));}finally{if(before===undefined)delete process.env.STUDIO_VALIDATION_STAGE;else process.env.STUDIO_VALIDATION_STAGE=before;}
});
let httpCalls=[],connectCalls=[],syntheticPayload='{}';
wire.installSceneTreatmentCapability(config,{
 connect:function(options){connectCalls.push(options);},
 request:function(options,callback){
  httpCalls.push(options);const socket=options.agent.createConnection({host:options.hostname,port:options.port});socket.destroy();
  const req=new EventEmitter();req.destroy=error=>{if(error)req.emit('error',error);};
  req.end=()=>queueMicrotask(()=>{const res=new EventEmitter();res.statusCode=200;res.complete=true;res.destroy=()=>{};callback(res);res.emit('data',Buffer.from(syntheticPayload));res.emit('end');});return req;
 },
});
const capability=process[wire.SCENE_TREATMENT_CAPABILITY];
await check('private production requester contacts only the exact configured loopback endpoint',async()=>{
 await capability.request({operation:'tags',body:null,signal:undefined});await capability.request({operation:'scene-treatment',body,signal:undefined});
 assert.deepEqual(httpCalls.map(c=>[c.hostname,c.port,c.path,c.method]),[['127.0.0.1',56732,'/api/tags','GET'],['127.0.0.1',56732,'/api/chat','POST']]);
 assert.deepEqual(connectCalls,[{host:'127.0.0.1',port:56732},{host:'127.0.0.1',port:56732}]);
 assert.equal(Object.getOwnPropertyDescriptor(process,wire.SCENE_TREATMENT_CAPABILITY).writable,false);
});
await check('private capability blocks other operations and caller headers before connecting',async()=>{
 const before=httpCalls.length;
 for(const operation of ['proposal','scene-plan','conversation','production-plan','show','pull','generate'])await assert.rejects(capability.request({operation,body,signal:undefined}));
 await assert.rejects(capability.request({operation:'scene-treatment',body,signal:undefined,headers:{Authorization:'forbidden'}}));
 assert.equal(httpCalls.length,before);
});
await check('private response remains bounded without retry',async()=>{
 const before=httpCalls.length;syntheticPayload='x'.repeat(65537);
 await assert.rejects(capability.request({operation:'tags',body:null,signal:undefined}),e=>e.code==='LOCAL_AI_OVERSIZED');assert.equal(httpCalls.length,before+1);
});
assert.deepEqual(network,[]);
console.log(JSON.stringify({format:'studio-scene-treatment-offline-v1',passed:checks.length,failed:0,checks,measurement:wire.measureSceneTreatmentRequest(projection,schema),networkAttempts:network.length,realModelRequests:0,realLedgerWrites:0},null,2));
