import "server-only";
import { randomBytes } from "node:crypto";
import { hashJarvisChatCanonicalJson as digest } from "../jarvis-chat/jarvis-chat-crypto";
import { openStudioOperatorRepository } from "./operator-repository.server";
import type { StudioRepository } from "./store.server";
import type { StudioId } from "./domain";
import { VIDEO_ENGINE_ID, VIDEO_MODELS, VIDEO_WORKFLOW_DIGEST, VIDEO_TEMPLATE_ID, VIDEO_SETTINGS, validateVideoGenerationProposal } from "./video-generation-contract";
import { videoGenerationAvailability, readVideoGenerationConfiguration, type VideoGenerationConfig } from "./video-generation-config.server";
import { createVideoGenerationEngine } from "./video-generation-engine.server";
import { qualifyImageGenerationPng } from "./image-generation-engine.server";
import { qualifyVideoGenerationOutput } from "./video-generation-media.server";
import { readStudioRenderConfiguration } from "./editorial-v2-render-config.server";
import { acquireStudioVideoAdmission, finishStudioVideoAdmission, studioVideoAdmissionStatus, type VideoAdmissionConfig } from "./video-generation-admission.server";
import { videoRecordFail, isStudioVideoJob, readStudioVideoJob, isStudioVideoAsset } from "./video-generation-record.server";

const ACTOR="local-studio-video-operator";
type Scope={projectId:StudioId<"project">;shotId:StudioId<"shot">};
export type StudioVideoProposalInput=Scope&{prompt:string;cameraInstruction:string;seed?:number;inputImage:{assetId:string;version:number;contentHash:string}};
export type StudioVideoOperation={proposalId:string;jobId:string;proposalDigest:string;state:"QUEUED"|"RUNNING"|"COMPLETED"|"FAILED"|"INTERRUPTED"|"CANCELLED";engineJobId:string|null;error:string|null;inputImage:{assetId:string;version:number;contentHash:string};workflowArtifactHash:string;output:{assetId:string;version:2;contentHash:string;label:string;width:512;height:512;takeId:string|null;native:{assetId:string;version:1;contentHash:string};duration:{numerator:84;denominator:25};frames:84;fps:25;audio:false}|null};
type Selection=Scope&{proposalDigest:string;proposalId?:string};
const now=()=>new Date().toISOString();
function repository<T>(action:(repo:StudioRepository)=>T):T{const repo=openStudioOperatorRepository();try{return action(repo);}finally{repo.close();}}
function allowed(config:VideoGenerationConfig,projectId:string){if(config.allowedProjectId!==null&&config.allowedProjectId!==projectId)videoRecordFail("VIDEO_PROJECT_NOT_ALLOWED");}
/** Engine identity stays separate from the admission module's exact policy schema. */
function admissionConfiguration(config:VideoGenerationConfig):VideoAdmissionConfig{
  return {policyRoot:config.policyRoot,origin:config.origin,workflowDigest:config.workflowDigest,maximumJobs:config.maximumJobs,allowedProjectId:config.allowedProjectId};
}
function selected(input:Selection){return repository(repo=>{
  const candidates=repo.loadManifest(input.projectId).jobs.filter(job=>job.shotId===input.shotId&&isStudioVideoJob(job)&&readStudioVideoJob(job).proposalDigest===input.proposalDigest&&(!input.proposalId||readStudioVideoJob(job).proposalId===input.proposalId));
  if(candidates.length!==1)return videoRecordFail("VIDEO_PROPOSAL_AMBIGUOUS");return repo.readVideoGeneration(input.projectId,candidates[0].jobId);
});}
export function getStudioVideoAvailability(projectId?:string){
  const available=videoGenerationAvailability();
  if(!available.available)return {...available,maximumJobs:null,used:null,remaining:null,busy:false};
  try{const config=readVideoGenerationConfiguration();readStudioRenderConfiguration();if(projectId&&config.allowedProjectId!==null&&config.allowedProjectId!==projectId)return {...available,available:false,reason:"Local video generation is qualified only for the explicitly isolated project, not this project.",used:null,remaining:null,busy:false};const status=studioVideoAdmissionStatus(admissionConfiguration(config));return {...available,...status,available:status.remaining>0&&!status.busy,reason:status.remaining===0?"The total video allowance is exhausted. It does not renew; increasing it needs separate approval.":status.busy?"One admitted video job is already in flight or awaiting reconciliation. No new video proposal can start.":available.reason};}catch{return {...available,available:false,reason:"The retained video allowance or local media tools could not be verified. No job was submitted.",used:null,remaining:null,busy:false};}
}
export async function prepareStudioVideoProposal(input:StudioVideoProposalInput,key:string,at:string){
  const config=readVideoGenerationConfiguration();allowed(config,input.projectId);
  readStudioRenderConfiguration();
  const image=input.inputImage;
  if (!image) return videoRecordFail("VIDEO_INPUT_BINDING");
  await qualifyImageGenerationPng(repository(repo=>repo.readVideoGenerationInput(input.projectId,{assetId:image.assetId,version:image.version,sha256:image.contentHash})));
  const plan=validateVideoGenerationProposal({projectId:input.projectId,shotId:input.shotId,templateId:VIDEO_TEMPLATE_ID,engineId:VIDEO_ENGINE_ID,engineConfigDigest:config.identityDigest,workflowDigest:VIDEO_WORKFLOW_DIGEST,models:VIDEO_MODELS,prompt:input.prompt,negativePrompt:"text, watermark, new objects, severe distortion, flicker",cameraInstruction:input.cameraInstruction,settings:{...VIDEO_SETTINGS,seed:input.seed??randomBytes(4).readUInt32BE()},input:{assetId:image.assetId,version:image.version,sha256:image.contentHash}});
  return repository(repo=>{const result=repo.prepareVideoGeneration(plan,config.identityDigest,key,ACTOR,at),value=result.value as {jobId:StudioId<"job">;proposalId:string;proposalDigest:string};return {...value,plan:repo.readVideoGeneration(input.projectId,value.jobId).proposal};});
}
function operation(projectId:StudioId<"project">,jobId:StudioId<"job">):StudioVideoOperation{return repository(repo=>{
  const saved=repo.readVideoGeneration(projectId,jobId),e=saved.execution,p=saved.proposal,snapshot=repo.loadManifest(projectId);
  const asset=e.phase==="COMPLETED"?snapshot.assets.find(a=>isStudioVideoAsset(a)&&a.assetId===saved.job.outputs[0]?.assetId&&a.version===saved.job.outputs[0]?.version):null;
  let takeId:string|null=null;
  if(asset){try{const catalogue=repo.inspectEditorialV2WorkingCopy(projectId);const id="take_video_"+digest({projectId,assetId:asset.assetId,version:asset.version}).slice(0,24);if(catalogue.takeCatalogue.some(t=>t.takeId===id))takeId=id;}catch{/* Chat video review does not imply editorial availability. */}}
  return {proposalId:e.proposalId,jobId,proposalDigest:e.proposalDigest,state:e.phase==="COMPLETED"?"COMPLETED":["PREPARED","UNCERTAIN"].includes(e.phase)?"INTERRUPTED":e.phase==="FAILED"?"FAILED":e.phase==="CANCELLED"?"CANCELLED":e.phase==="RUNNING"?"RUNNING":"QUEUED",engineJobId:e.engineJobId,error:saved.job.error?.message??(e.phase==="PREPARED"?"No engine submission was recorded. This saved plan was not retried or regenerated.":null),inputImage:{assetId:p.input.assetId,version:p.input.version,contentHash:p.input.sha256},workflowArtifactHash:e.artifactHash,output:asset?{assetId:asset.assetId,version:2,contentHash:asset.contentHash,label:"Generated video — creative review required",width:512,height:512,takeId,native:{assetId:asset.assetId,version:1,contentHash:snapshot.assets.find(a=>a.assetId===asset.assetId&&a.version===1)?.contentHash??videoRecordFail("VIDEO_NATIVE_UNAVAILABLE")},duration:{numerator:84,denominator:25},frames:84,fps:25,audio:false}:null};
});}
function observe(projectId:StudioId<"project">,jobId:StudioId<"job">,input:{phase:"QUEUED"|"RUNNING"|"UNCERTAIN"|"FAILED"|"CANCELLED";engineJobId:string|null;errorCode:string|null}){
  repository(repo=>{const saved=repo.readVideoGeneration(projectId,jobId),observationDigest=digest(input);if(saved.execution.observationDigest===observationDigest)return;repo.observeVideoGeneration(projectId,jobId,saved.job.dispatch!.token,{...input,observationDigest},`video_observe_${jobId}_${randomBytes(8).toString("hex")}`,ACTOR,now());});
}
function release(config:VideoGenerationConfig,projectId:StudioId<"project">,jobId:StudioId<"job">){
  const saved=repository(repo=>repo.readVideoGeneration(projectId,jobId));
  if(saved.job.attempt===1&&saved.execution.claimHash&&["COMPLETED","FAILED","CANCELLED"].includes(saved.execution.phase))finishStudioVideoAdmission(admissionConfiguration(config),{projectId,jobId,promptId:saved.execution.promptId,claimHash:saved.execution.claimHash},saved.execution.phase as "COMPLETED"|"FAILED"|"CANCELLED");
}
const reconciling=new Map<string,Promise<void>>();
async function reconcile(projectId:StudioId<"project">,jobId:StudioId<"job">){
  const id=`${projectId}:${jobId}`,old=reconciling.get(id);if(old)return old;
  const work=(async()=>{
    const saved=repository(repo=>repo.readVideoGeneration(projectId,jobId));if(saved.job.attempt===0)return;
    let config:VideoGenerationConfig;
    try{config=readVideoGenerationConfiguration();allowed(config,projectId);if(config.identityDigest!==saved.execution.configDigest)videoRecordFail("VIDEO_CONFIGURATION_CHANGED");}catch{return;}
    if(["COMPLETED","FAILED","CANCELLED"].includes(saved.execution.phase)){try{release(config,projectId,jobId);}catch{/* Terminal result is retained; allowance remains blocked if ownership cannot be confirmed. */}return;}
    const engine=createVideoGenerationEngine(config);
    try{
      const observed=await engine.observe({proposal:saved.proposal,promptId:saved.execution.promptId});
      if(observed.phase==="succeeded"){
        const native=await engine.readOutput({proposal:saved.proposal,promptId:saved.execution.promptId});
        const output=await qualifyVideoGenerationOutput(native,saved.proposal);
        try {
          if(readVideoGenerationConfiguration().identityDigest!==saved.execution.configDigest)videoRecordFail("VIDEO_CONFIGURATION_CHANGED");
          repository(repo=>repo.publishVideoGeneration(projectId,jobId,saved.job.dispatch!.token,output,`video_publish_${jobId}`,ACTOR,now()));
        } finally { output.editorial.close(); } release(config,projectId,jobId);
      }else if(observed.phase==="failed"){
        observe(projectId,jobId,{phase:"FAILED",engineJobId:observed.promptId,errorCode:observed.errorCode??"VIDEO_ENGINE_FAILED"});release(config,projectId,jobId);
      }else observe(projectId,jobId,{phase:observed.phase==="running"?"RUNNING":observed.phase==="pending"?"QUEUED":"UNCERTAIN",engineJobId:observed.phase==="not-found"?null:observed.promptId,errorCode:observed.phase==="not-found"?"VIDEO_SUBMISSION_UNCERTAIN":null});
    }catch{try{observe(projectId,jobId,{phase:"UNCERTAIN",engineJobId:saved.execution.engineJobId,errorCode:"VIDEO_OBSERVATION_UNCERTAIN"});}catch{/* Never infer failure or repeat submission after a persistence/network uncertainty. */}}
  })();reconciling.set(id,work);try{await work;}finally{reconciling.delete(id);}
}
export async function approveStudioVideoProposal(input:Selection&{approved:true},key:string,at:string):Promise<StudioVideoOperation>{
  if(input.approved!==true)return videoRecordFail("VIDEO_APPROVAL_REQUIRED");
  const config=readVideoGenerationConfiguration();allowed(config,input.projectId);const saved=selected(input),jobId=saved.job.jobId;
  // Repeated approval is observation only, even after uncertain submission or restart.
  if(saved.job.attempt>0){await reconcile(input.projectId,jobId);return operation(input.projectId,jobId);}
  repository(repo=>repo.checkVideoGenerationApproval(input.projectId,jobId,input.proposalDigest,config.identityDigest));
  readStudioRenderConfiguration();
  const inputPng=repository(repo=>repo.readVideoGenerationInput(input.projectId,saved.proposal.input));
  await qualifyImageGenerationPng(inputPng);
  const claim=acquireStudioVideoAdmission(admissionConfiguration(config),{projectId:input.projectId,jobId,proposalDigest:input.proposalDigest,promptId:saved.execution.promptId,at});
  const admitted=repository(repo=>repo.acquireVideoGeneration(input.projectId,jobId,input.proposalDigest,config.identityDigest,digest(claim),key,ACTOR,at));
  if(!admitted.acquired)return operation(input.projectId,jobId);
  try{
    const result=await createVideoGenerationEngine(config).submit({proposal:saved.proposal,promptId:saved.execution.promptId,inputPng});
    observe(input.projectId,jobId,{phase:"QUEUED",engineJobId:result.promptId,errorCode:null});
  }catch{observe(input.projectId,jobId,{phase:"UNCERTAIN",engineJobId:null,errorCode:"VIDEO_SUBMISSION_UNCERTAIN"});}
  return operation(input.projectId,jobId);
}
export function rejectStudioVideoProposal(input:Selection,key:string,at:string){const saved=selected(input);repository(repo=>repo.rejectVideoGeneration(input.projectId,saved.job.jobId,input.proposalDigest,key,ACTOR,at));return operation(input.projectId,saved.job.jobId);}
export async function inspectStudioVideoOperations(projectId:StudioId<"project">,shotId:StudioId<"shot">):Promise<StudioVideoOperation[]>{
  const jobs=repository(repo=>repo.loadManifest(projectId).jobs.filter(j=>j.shotId===shotId&&isStudioVideoJob(j)));
  for(const job of jobs)if(job.attempt>0)await reconcile(projectId,job.jobId);
  return jobs.map(job=>operation(projectId,job.jobId));
}
export function admitStudioVideoTake(input:Selection&{compositionId:string},key:string,at:string){
  const saved=selected(input);if(saved.execution.phase!=="COMPLETED"||saved.job.outputs.length!==1)return videoRecordFail("VIDEO_OUTPUT_UNAVAILABLE");
  return repository(repo=>{const current=repo.reviewEditorialV2Composition(input.projectId,input.compositionId);if(current.composition.shotId!==input.shotId)return videoRecordFail("VIDEO_COMPOSITION_BINDING");return repo.admitEditorialV2DerivedTake({operation:"ADMIT_DERIVED_TAKE",projectId:input.projectId,compositionId:input.compositionId,expectedRevision:current.revision,expectedHeadDigest:current.headDigest,...saved.job.outputs[0],requestedAt:at},key,ACTOR);});
}
export async function cancelStudioVideoProposal(input:Selection,key:string,at:string){
  const saved=selected(input);if(saved.job.attempt===0)return rejectStudioVideoProposal(input,key,at);
  const config=readVideoGenerationConfiguration();allowed(config,input.projectId);if(config.identityDigest!==saved.execution.configDigest)return videoRecordFail("VIDEO_CONFIGURATION_CHANGED");
  // Only queue deletion of this exact verified pending UUID is supported. Never global interrupt/clear.
  const result=await createVideoGenerationEngine(config).cancelPending({proposal:saved.proposal,promptId:saved.execution.promptId});
  if(result.cancelled){observe(input.projectId,saved.job.jobId,{phase:"CANCELLED",engineJobId:saved.execution.promptId,errorCode:null});release(config,input.projectId,saved.job.jobId);}else await reconcile(input.projectId,saved.job.jobId);
  return operation(input.projectId,saved.job.jobId);
}
