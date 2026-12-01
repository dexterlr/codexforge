import "server-only";
import { randomBytes } from "node:crypto";
import { hashJarvisChatCanonicalJson as digest } from "../jarvis-chat/jarvis-chat-crypto";
import { openStudioOperatorRepository } from "./operator-repository.server";
import type { StudioRepository } from "./store.server";
import type { StudioId } from "./domain";
import { IMAGE_ENGINE_ID, IMAGE_MODEL_SHA256, validateImageGenerationProposal, type ImageGenerationProposal } from "./image-generation-contract";
import { imageGenerationAvailability, readImageGenerationConfiguration, type ImageGenerationConfig } from "./image-generation-config.server";
import { createImageGenerationEngine,qualifyImageGenerationPng } from "./image-generation-engine.server";
import { acquireStudioImageAdmission, finishStudioImageAdmission, studioImageAdmissionStatus } from "./image-generation-admission.server";
import { imageRecordFail, isStudioImageJob, readStudioImageJob, isStudioImageAsset } from "./image-generation-record.server";

const ACTOR="local-studio-image-operator";
type Scope={projectId:StudioId<"project">;shotId:StudioId<"shot">};
export type StudioImageProposalInput=Scope&{prompt:string;negativePrompt?:string;width?:number;height?:number;seed?:number;steps?:number;cfg?:number;denoise?:number;inputImage?:{assetId:string;version:number;contentHash:string}|null};
export type StudioImageOperation={proposalId:string;jobId:string;proposalDigest:string;state:"QUEUED"|"RUNNING"|"COMPLETED"|"FAILED"|"INTERRUPTED"|"CANCELLED";engineJobId:string|null;error:string|null;inputImage:{assetId:string;version:number;contentHash:string}|null;workflowArtifactHash:string;output:{assetId:string;version:number;contentHash:string;label:string;width:number;height:number;takeId:string|null}|null};
type Selection=Scope&{proposalDigest:string;proposalId?:string};
const now=()=>new Date().toISOString();
function repository<T>(action:(repo:StudioRepository)=>T):T{const repo=openStudioOperatorRepository();try{return action(repo);}finally{repo.close();}}
function allowed(config:ImageGenerationConfig,projectId:string){if(config.allowedProjectId!==null&&config.allowedProjectId!==projectId)imageRecordFail("IMAGE_PROJECT_NOT_ALLOWED");}
function selected(input:Selection){return repository(repo=>{
  const candidates=repo.loadManifest(input.projectId).jobs.filter(job=>job.shotId===input.shotId&&isStudioImageJob(job)&&readStudioImageJob(job).proposalDigest===input.proposalDigest&&(!input.proposalId||readStudioImageJob(job).proposalId===input.proposalId));
  if(candidates.length!==1)return imageRecordFail("IMAGE_PROPOSAL_AMBIGUOUS");return repo.readImageGeneration(input.projectId,candidates[0].jobId);
});}
export function getStudioImageAvailability(projectId?:string){
  const available=imageGenerationAvailability();
  if(!available.available)return {...available,used:0,remaining:0};
  try{const config=readImageGenerationConfiguration();if(projectId&&config.allowedProjectId!==null&&config.allowedProjectId!==projectId)return {...available,available:false,reason:"Local image generation is qualified only for the explicitly isolated project, not this project.",used:null,remaining:null};const status=studioImageAdmissionStatus(config);return {...available,...status};}catch{return {...available,available:false,reason:"The retained image allowance could not be verified. No job was submitted.",used:null,remaining:null};}
}
export async function prepareStudioImageProposal(input:StudioImageProposalInput,key:string,at:string){
  const config=readImageGenerationConfiguration();allowed(config,input.projectId);
  const image=input.inputImage??null;
  if(image)await qualifyImageGenerationPng(repository(repo=>repo.readImageGenerationInput(input.projectId,{assetId:image.assetId,version:image.version,sha256:image.contentHash})));
  const plan=validateImageGenerationProposal({projectId:input.projectId,shotId:input.shotId,templateId:image?"studio-sd15-img2img-v1":"studio-sd15-txt2img-v1",engineId:IMAGE_ENGINE_ID,engineConfigDigest:config.identityDigest,modelSha256:IMAGE_MODEL_SHA256,prompt:input.prompt,negativePrompt:input.negativePrompt??"",settings:{width:input.width??512,height:input.height??512,outputCount:1,steps:input.steps??20,cfg:input.cfg??7,denoise:image?(input.denoise??0.55):1,sampler:"euler",scheduler:"normal",seed:input.seed??randomBytes(4).readUInt32BE()},input:image?{assetId:image.assetId,version:image.version,sha256:image.contentHash}:null});
  return repository(repo=>{const result=repo.prepareImageGeneration(plan,config.identityDigest,key,ACTOR,at),value=result.value as {jobId:StudioId<"job">;proposalId:string;proposalDigest:string};return {...value,plan:repo.readImageGeneration(input.projectId,value.jobId).proposal};});
}
function operation(projectId:StudioId<"project">,jobId:StudioId<"job">):StudioImageOperation{return repository(repo=>{
  const saved=repo.readImageGeneration(projectId,jobId),e=saved.execution,p=saved.proposal,snapshot=repo.loadManifest(projectId);
  const asset=e.phase==="COMPLETED"?snapshot.assets.find(a=>isStudioImageAsset(a)&&a.assetId===saved.job.outputs[0]?.assetId&&a.version===saved.job.outputs[0]?.version):null;
  let takeId:string|null=null;
  if(asset){try{const catalogue=repo.inspectEditorialV2WorkingCopy(projectId);const id="take_image_"+digest({projectId,assetId:asset.assetId,version:asset.version}).slice(0,24);if(catalogue.takeCatalogue.some(t=>t.takeId===id))takeId=id;}catch{/* Chat image review does not imply editorial availability. */}}
  return {proposalId:e.proposalId,jobId,proposalDigest:e.proposalDigest,state:e.phase==="COMPLETED"?"COMPLETED":["PREPARED","UNCERTAIN"].includes(e.phase)?"INTERRUPTED":e.phase==="FAILED"?"FAILED":e.phase==="CANCELLED"?"CANCELLED":e.phase==="RUNNING"?"RUNNING":"QUEUED",engineJobId:e.engineJobId,error:saved.job.error?.message??(e.phase==="PREPARED"?"No engine submission was recorded. This saved plan was not retried or regenerated.":null),inputImage:p.input?{assetId:p.input.assetId,version:p.input.version,contentHash:p.input.sha256}:null,workflowArtifactHash:e.artifactHash,output:asset?{assetId:asset.assetId,version:asset.version,contentHash:asset.contentHash,label:p.input?"Generated variation":"Generated image",width:p.settings.width,height:p.settings.height,takeId}:null};
});}
function observe(projectId:StudioId<"project">,jobId:StudioId<"job">,input:{phase:"QUEUED"|"RUNNING"|"UNCERTAIN"|"FAILED"|"CANCELLED";engineJobId:string|null;errorCode:string|null}){
  repository(repo=>{const saved=repo.readImageGeneration(projectId,jobId),observationDigest=digest(input);if(saved.execution.observationDigest===observationDigest)return;repo.observeImageGeneration(projectId,jobId,saved.job.dispatch!.token,{...input,observationDigest},`image_observe_${jobId}_${randomBytes(8).toString("hex")}`,ACTOR,now());});
}
function release(config:ImageGenerationConfig,projectId:StudioId<"project">,jobId:StudioId<"job">){
  const saved=repository(repo=>repo.readImageGeneration(projectId,jobId));
  if(saved.job.attempt===1&&saved.execution.claimHash&&["COMPLETED","FAILED","CANCELLED"].includes(saved.execution.phase))finishStudioImageAdmission(config,{projectId,jobId,promptId:saved.execution.promptId,claimHash:saved.execution.claimHash},saved.execution.phase as "COMPLETED"|"FAILED"|"CANCELLED");
}
const reconciling=new Map<string,Promise<void>>();
async function reconcile(projectId:StudioId<"project">,jobId:StudioId<"job">){
  const id=`${projectId}:${jobId}`,old=reconciling.get(id);if(old)return old;
  const work=(async()=>{
    const saved=repository(repo=>repo.readImageGeneration(projectId,jobId));if(saved.job.attempt===0)return;
    let config:ImageGenerationConfig;
    try{config=readImageGenerationConfiguration();allowed(config,projectId);if(config.identityDigest!==saved.execution.configDigest)imageRecordFail("IMAGE_CONFIGURATION_CHANGED");}catch{return;}
    if(["COMPLETED","FAILED","CANCELLED"].includes(saved.execution.phase)){try{release(config,projectId,jobId);}catch{/* Terminal result is retained; allowance remains blocked if ownership cannot be confirmed. */}return;}
    const engine=createImageGenerationEngine(config);
    try{
      const observed=await engine.observe({proposal:saved.proposal,promptId:saved.execution.promptId});
      if(observed.phase==="succeeded"){
        const output=await engine.readOutput({proposal:saved.proposal,promptId:saved.execution.promptId});
        if(readImageGenerationConfiguration().identityDigest!==saved.execution.configDigest)imageRecordFail("IMAGE_CONFIGURATION_CHANGED");
        repository(repo=>repo.publishImageGeneration(projectId,jobId,saved.job.dispatch!.token,output,`image_publish_${jobId}`,ACTOR,now()));release(config,projectId,jobId);
      }else if(observed.phase==="failed"){
        observe(projectId,jobId,{phase:"FAILED",engineJobId:observed.promptId,errorCode:observed.errorCode??"IMAGE_ENGINE_FAILED"});release(config,projectId,jobId);
      }else observe(projectId,jobId,{phase:observed.phase==="running"?"RUNNING":observed.phase==="pending"?"QUEUED":"UNCERTAIN",engineJobId:observed.phase==="not-found"?null:observed.promptId,errorCode:observed.phase==="not-found"?"IMAGE_SUBMISSION_UNCERTAIN":null});
    }catch{try{observe(projectId,jobId,{phase:"UNCERTAIN",engineJobId:saved.execution.engineJobId,errorCode:"IMAGE_OBSERVATION_UNCERTAIN"});}catch{/* Never infer failure or repeat submission after a persistence/network uncertainty. */}}
  })();reconciling.set(id,work);try{await work;}finally{reconciling.delete(id);}
}
export async function approveStudioImageProposal(input:Selection&{approved:true},key:string,at:string):Promise<StudioImageOperation>{
  if(input.approved!==true)return imageRecordFail("IMAGE_APPROVAL_REQUIRED");
  const config=readImageGenerationConfiguration();allowed(config,input.projectId);const saved=selected(input),jobId=saved.job.jobId;
  // Repeated approval is observation only, even after uncertain submission or restart.
  if(saved.job.attempt>0){await reconcile(input.projectId,jobId);return operation(input.projectId,jobId);}
  repository(repo=>repo.checkImageGenerationApproval(input.projectId,jobId,input.proposalDigest,config.identityDigest));
  const claim=acquireStudioImageAdmission(config,{projectId:input.projectId,jobId,proposalDigest:input.proposalDigest,promptId:saved.execution.promptId,at});
  const admitted=repository(repo=>repo.acquireImageGeneration(input.projectId,jobId,input.proposalDigest,config.identityDigest,digest(claim),key,ACTOR,at));
  if(!admitted.acquired)return operation(input.projectId,jobId);
  try{
    const inputPng=saved.proposal.input?repository(repo=>repo.readImageGenerationInput(input.projectId,saved.proposal.input!)):undefined;
    const result=await createImageGenerationEngine(config).submit({proposal:saved.proposal,promptId:saved.execution.promptId,...(inputPng?{inputPng}:{})});
    observe(input.projectId,jobId,{phase:"QUEUED",engineJobId:result.promptId,errorCode:null});
  }catch{observe(input.projectId,jobId,{phase:"UNCERTAIN",engineJobId:null,errorCode:"IMAGE_SUBMISSION_UNCERTAIN"});}
  return operation(input.projectId,jobId);
}
export function rejectStudioImageProposal(input:Selection,key:string,at:string){const saved=selected(input);repository(repo=>repo.rejectImageGeneration(input.projectId,saved.job.jobId,input.proposalDigest,key,ACTOR,at));return operation(input.projectId,saved.job.jobId);}
export async function inspectStudioImageOperations(projectId:StudioId<"project">,shotId:StudioId<"shot">):Promise<StudioImageOperation[]>{
  const jobs=repository(repo=>repo.loadManifest(projectId).jobs.filter(j=>j.shotId===shotId&&isStudioImageJob(j)));
  for(const job of jobs)if(job.attempt>0)await reconcile(projectId,job.jobId);
  return jobs.map(job=>operation(projectId,job.jobId));
}
export function admitStudioImageTake(input:Selection&{compositionId:string},key:string,at:string){
  const saved=selected(input);if(saved.execution.phase!=="COMPLETED"||saved.job.outputs.length!==1)return imageRecordFail("IMAGE_OUTPUT_UNAVAILABLE");
  return repository(repo=>{const current=repo.reviewEditorialV2Composition(input.projectId,input.compositionId);if(current.composition.shotId!==input.shotId)return imageRecordFail("IMAGE_COMPOSITION_BINDING");return repo.admitEditorialV2DerivedTake({operation:"ADMIT_DERIVED_TAKE",projectId:input.projectId,compositionId:input.compositionId,expectedRevision:current.revision,expectedHeadDigest:current.headDigest,...saved.job.outputs[0],requestedAt:at},key,ACTOR);});
}
export async function cancelStudioImageProposal(input:Selection,key:string,at:string){
  const saved=selected(input);if(saved.job.attempt===0)return rejectStudioImageProposal(input,key,at);
  const config=readImageGenerationConfiguration();allowed(config,input.projectId);if(config.identityDigest!==saved.execution.configDigest)return imageRecordFail("IMAGE_CONFIGURATION_CHANGED");
  // Only queue deletion of this exact verified pending UUID is supported. Never global interrupt/clear.
  const result=await createImageGenerationEngine(config).cancelPending({proposal:saved.proposal,promptId:saved.execution.promptId});
  if(result.cancelled){observe(input.projectId,saved.job.jobId,{phase:"CANCELLED",engineJobId:saved.execution.promptId,errorCode:null});release(config,input.projectId,saved.job.jobId);}else await reconcile(input.projectId,saved.job.jobId);
  return operation(input.projectId,saved.job.jobId);
}
