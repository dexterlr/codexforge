"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AssetRef } from "../domain";
import type { BlenderExecution, BlenderProgress, BlenderSourceDescriptor } from "../blender-source-contract";
import type { BlenderEditExecution, BlenderMaterialInspection } from "../blender-edit-contract";
import type { StudioChatSelection } from "../studio-chat-contract";
import styles from "./BlenderSourcePanel.module.css";

const ENDPOINT="/api/codexforge/animation-studio/blender";
const HEADERS={"X-CodexForge-Animation-Studio":"local-operator-v1"};
const EDIT_ACTIONS=["inspect-edit","prepare-edit","apply-edit","reconcile-edit","ai-prepare"];
type JobView={jobId:string;state:string;execution:BlenderExecution;progress:BlenderProgress|null;active:boolean;interrupted:boolean;outputs:AssetRef[];error:{code:string;message:string}|null};
type EditJobView={jobId:string;state:string;execution:BlenderEditExecution;active:boolean;interrupted:boolean;outputs:AssetRef[];error:{code:string;message:string}|null};
type MaterialReview={source:AssetRef;inspectionDigest:string;inspection:BlenderMaterialInspection};
export type MaterialAiStatus={configured:boolean;available:boolean;model:string|null;modelDigest?:string|null;reason:string|null;policy:{state:"unconfigured"|"ready"|"busy"|"exhausted"|"recovery-required"|"unavailable";maximum:number|null;used:number|null;remaining:number|null;reason:string|null}};
type State={projectId:string;shotId:string;projectRevision:number;enabled:boolean;unavailable:string|null;inspectionRecovery:boolean;editEnabled?:boolean;editUnavailable?:string|null;materialAi?:MaterialAiStatus;catalogue:{sourceId:string;label:string;version:number;lineage:string}[];sources:{assetId:string;version:number;descriptor:BlenderSourceDescriptor}[];jobs:JobView[];editJobs?:EditJobView[];previewMode:string};
type Pending={key:string;body:Record<string,unknown>;reviewedColourSrgb?:string};
function retainedRequest(raw:string,projectId:string):Pending{
  if(new TextEncoder().encode(raw).length>32768)throw Error("Native recovery record exceeds its bound.");
  const value=JSON.parse(raw) as Pending;
  if(!value||typeof value!=="object"||!["body,key","body,key,reviewedColourSrgb"].includes(Object.keys(value).sort().join())||typeof value.key!=="string"||!/^[a-zA-Z0-9_-]{8,128}$/u.test(value.key)||!value.body||typeof value.body!=="object"||Array.isArray(value.body)||value.body.projectId!==projectId||!["register","prepare","start","cancel","reconcile","reconcile-inspection","use-take","inspect-edit","prepare-edit","apply-edit","reconcile-edit","ai-prepare"].includes(String(value.body.action))||typeof value.body.requestedAt!=="string"||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value.body.requestedAt)||!Number.isFinite(Date.parse(value.body.requestedAt))||(value.body.action==="ai-prepare"?!/^#[0-9A-F]{6}$/u.test(value.reviewedColourSrgb??""):value.reviewedColourSrgb!==undefined))throw Error("Native recovery record is invalid.");
  return value;
}
function validTakeReceipt(value:unknown):boolean{
  if(!value||typeof value!=="object")return false;
  const receipt=value as Record<string,unknown>;
  return Number.isSafeInteger(receipt.revision)&&Number(receipt.revision)>0&&typeof receipt.headDigest==="string"&&/^[a-f0-9]{64}$/u.test(receipt.headDigest)&&typeof receipt.takeId==="string"&&/^take_blender_[a-f0-9]{24}$/u.test(receipt.takeId);
}
export type StudioNativeChatContext={projectId:string;shotId:string;material:StudioChatSelection["material"];sourceName:string|null;materialName:string|null};
type Props={projectId:string;shotId:string;compositionId:string;revision:number;headDigest:string;disabled:boolean;onBusyChange:(busy:boolean)=>void;onTakeUsed:()=>void;onChatContext?:(context:StudioNativeChatContext)=>void;chatRefreshToken?:number;chatOpenToken?:number;chatCompletedSource?:{assetId:string;version:number;token:number}|null};
type AiSelection={projectId:string;shotId:string;assetId:string;version:number;sourceSha256:string;materialName:string;expectedProjectRevision:number;inspectionDigest:string;targetId:string};
type AiReview={proposalId:string;proposalDigest:string;requestId:string;outcome:"proposal"|"clarification"|"unsupported";colourSrgb:string|null;explanation:string;source:{assetId:string;version:number;sha256:string};material:{targetId:string;name:string};currentColourSrgb:string;currentLinear:number[];state:"ready"|"clarification"|"unsupported"|"rejected"|"stale"|"submitted";provenance:{model:string;modelDigest:string;adapterId:string;requestDigest:string;responseDigest:string}};
type AiProps={id:string;status?:MaterialAiStatus;disabled:boolean;selection:AiSelection|null;onBusyChange:(busy:boolean)=>void;onInvalidate:()=>void;onPrepare:(body:Record<string,unknown>,reviewedColourSrgb:string)=>boolean;onRefreshStatus?:()=>Promise<MaterialAiStatus|undefined>;request?:typeof fetch};
const AI_HASH=/^[a-f0-9]{64}$/u,AI_COLOUR=/^#[0-9A-F]{6}$/u;
function validMaterialAiStatus(value:MaterialAiStatus|undefined):value is MaterialAiStatus{
  if(!value||typeof value.configured!=="boolean"||typeof value.available!=="boolean"||(value.model!==null&&(typeof value.model!=="string"||value.model.length>128))||(value.available&&!value.model)||(value.reason!==null&&(typeof value.reason!=="string"||value.reason.length>512))||!value.policy)return false;
  const p=value.policy;
  if(!["unconfigured","ready","busy","exhausted","recovery-required","unavailable"].includes(p.state)||(p.reason!==null&&(typeof p.reason!=="string"||p.reason.length>512)))return false;
  if(!value.configured)return !value.available&&p.state==="unconfigured"&&p.maximum===null&&p.used===null&&p.remaining===null;
  if(p.state==="unconfigured")return false;
  if(p.used===null||p.remaining===null)return ["unavailable","recovery-required"].includes(p.state)&&p.used===null&&p.remaining===null&&(p.maximum===null||Number.isSafeInteger(p.maximum)&&Number(p.maximum)>=1&&Number(p.maximum)<=20);
  return Number.isSafeInteger(p.maximum)&&Number(p.maximum)>=1&&Number(p.maximum)<=20&&Number.isSafeInteger(p.used)&&p.used>=0&&p.used<=Number(p.maximum)&&Number.isSafeInteger(p.remaining)&&p.remaining===Number(p.maximum)-p.used&&(p.state!=="ready"||p.remaining>0)&&(p.state!=="exhausted"||p.remaining===0);
}
function materialPolicyReason(status:MaterialAiStatus|undefined):string{
  if(!validMaterialAiStatus(status))return "Planning allowance status is unavailable. Refresh status before requesting a new proposal; no allowance has been assumed.";
  const p=status.policy;
  if(p.state==="unconfigured")return "Local AI planning is not configured. Manual editing and rendering are unchanged.";
  if(p.state==="busy")return "A planning request is in progress for this policy, possibly in another tab or project. No second request will be queued.";
  if(p.state==="exhausted")return "The planning allowance is exhausted. No automatic renewal. Existing valid proposals, manual editing and rendering remain separate.";
  if(p.state==="recovery-required")return "Planning recovery is required before another request. The admitted attempt remains counted; no automatic replay or reset will occur.";
  if(p.state==="unavailable")return "The planning ledger is unavailable or could not be verified. New requests are blocked; no unused allowance has been assumed.";
  return "";
}
function exactAiReview(value:unknown,selection:AiSelection,model:string|null):AiReview{
  const v=value as AiReview;
  if(!v||typeof v!=="object"||!AI_HASH.test(v.proposalId)||!AI_HASH.test(v.proposalDigest)||!AI_HASH.test(v.requestId)||v.source?.assetId!==selection.assetId||v.source.version!==selection.version||v.source.sha256!==selection.sourceSha256||v.material?.targetId!==selection.targetId||v.material.name!==selection.materialName||!AI_COLOUR.test(v.currentColourSrgb)||!Array.isArray(v.currentLinear)||v.currentLinear.length!==4||v.currentLinear.some(n=>typeof n!=="number"||!Number.isFinite(n)||n<0||n>1)||typeof v.explanation!=="string"||v.explanation.length>600||v.provenance?.model!==model||!AI_HASH.test(v.provenance.modelDigest)||!AI_HASH.test(v.provenance.requestDigest)||!AI_HASH.test(v.provenance.responseDigest)||typeof v.provenance.adapterId!=="string"||v.provenance.adapterId.length>96||!["proposal","clarification","unsupported"].includes(v.outcome)||(v.outcome==="proposal"?v.state!=="ready"||typeof v.colourSrgb!=="string"||!AI_COLOUR.test(v.colourSrgb):v.state!==v.outcome||v.colourSrgb!==null))throw Error("The response did not confirm this exact selected material. No approval is available.");
  return v;
}
/** Planning only: no retained transcript, restored approval or automatic request. */
export function MaterialProposalPanel({id,status,disabled,selection,onBusyChange,onInvalidate,onPrepare,onRefreshStatus,request=fetch}:AiProps){
  const [instruction,setInstruction]=useState(""),[review,setReview]=useState<AiReview|null>(null),[approved,setApproved]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
  const operation=useRef<AbortController|null>(null),generation=useRef(0),alive=useRef(true),busyRef=useRef(false);
  const [statusRead,setStatusRead]=useState<{basis:MaterialAiStatus|undefined;value:MaterialAiStatus|undefined}|null>(null),[readingPolicy,setReadingPolicy]=useState(false);
  const statusGeneration=useRef(0),readingPolicyRef=useRef(false);
  const observedStatus=statusRead&&statusRead.basis===status?statusRead.value:status;
  const currentStatus=validMaterialAiStatus(observedStatus)?observedStatus:undefined;
  const policyReason=materialPolicyReason(currentStatus);
  const policySummary=!currentStatus?"Local AI planning: allowance unavailable; usage and remaining attempts are unknown.":!currentStatus.configured?"Local AI planning: not configured.":currentStatus.policy.used===null?`Local AI planning: usage and remaining attempts unavailable.${currentStatus.policy.maximum===null?"":` Authorised maximum: ${currentStatus.policy.maximum}.`} No automatic renewal.`:`Local AI planning: ${currentStatus.policy.used} of ${currentStatus.policy.maximum} attempts used. ${currentStatus.policy.remaining} remaining. No automatic renewal.`;
  useEffect(()=>{const requestGeneration=generation;alive.current=true;return()=>{alive.current=false;requestGeneration.current++;operation.current?.abort();};},[]);
  useEffect(()=>{onBusyChange(busy);return()=>onBusyChange(false);},[busy,onBusyChange]);
  const blockedReason=disabled?"Resolve the current editor or native operation first.":busy?"A proposal request is in progress. Wait for its response or cancel it before another proposal action.":"";
  const proposalBlocked=readingPolicy||!!policyReason||currentStatus?.available!==true;
  const reason=blockedReason||(readingPolicy?"Reading the saved planning allowance. No inference or allowance consumption is performed.":policyReason)||(!selection?"Choose an inspected, eligible material from an exact registered source version.":currentStatus?.available!==true?currentStatus?.reason||"Local AI unavailable on this runtime. Manual native editing is unchanged.":!instruction.trim()?"Describe one base-colour change for the selected material.":"Only the selected material's base colour can be proposed. Nothing is applied automatically.");
  const reviewReason=blockedReason||"Review the exact proposed colour before approving preparation, or reject the proposal. Neither choice applies an edit.";
  const prepareReason=blockedReason||(!approved?"Tick the approval checkbox for this exact proposed colour before preparing the native edit.":"Ready to prepare this exact approved colour. Applying the edit remains a separate action.");
  async function refreshStatus(){
    if(!onRefreshStatus)return;
    const token=++statusGeneration.current;readingPolicyRef.current=true;setReadingPolicy(true);
    try{const next=await onRefreshStatus();if(!validMaterialAiStatus(next))throw Error("Invalid planning status");if(alive.current&&statusGeneration.current===token)setStatusRead({basis:status,value:next});}
    catch{if(alive.current&&statusGeneration.current===token)setStatusRead({basis:status,value:undefined});}
    finally{if(alive.current&&statusGeneration.current===token){readingPolicyRef.current=false;setReadingPolicy(false);}}
  }
  function invalidate(){const interrupted=operation.current!==null;generation.current++;operation.current?.abort();operation.current=null;busyRef.current=false;setBusy(false);setReview(null);setApproved(false);setMessage("");onInvalidate();if(interrupted)void refreshStatus();}
  function requestBody(action:string){if(!selection)return null;const {sourceSha256,materialName,...binding}=selection;void sourceSha256;void materialName;return {...binding,action,instruction,requestedAt:new Date().toISOString()};}
  async function propose(){
    if(disabled||busyRef.current||readingPolicyRef.current||proposalBlocked||!selection||!instruction.trim()||instruction.length>1000)return;
    invalidate();const token=++generation.current,controller=new AbortController();operation.current=controller;busyRef.current=true;setBusy(true);setMessage("Requesting a local proposal. No native change, render or Take replacement has started.");
    try{
      const response=await request(ENDPOINT,{method:"POST",cache:"no-store",credentials:"same-origin",headers:{...HEADERS,"Content-Type":"application/json","Idempotency-Key":crypto.randomUUID()},body:JSON.stringify(requestBody("ai-propose")),signal:controller.signal});
      const text=await response.text();if(new TextEncoder().encode(text).length>32768)throw Error("The proposal response exceeded its limit. Nothing was changed.");
      const data=JSON.parse(text);if(!response.ok||data.ok!==true)throw Error(data.error?.message??"Local proposal failed. Nothing was changed and no retry was made.");
      const next=exactAiReview(data.result,selection,currentStatus?.model??null);
      if(!alive.current||generation.current!==token||controller.signal.aborted)return;
      setReview(next);setMessage(next.outcome==="proposal"?"Proposal ready — not prepared or applied.":next.outcome==="clarification"?"Clarification needed — revise the instruction and request explicitly.":"Unsupported request — nothing was changed.");
    }catch(cause){if(alive.current&&generation.current===token){setReview(null);setMessage(controller.signal.aborted?"Request cancelled. No approval is available; no retry will occur.":`Stale or invalid proposal: ${cause instanceof Error?cause.message:"No result has been assumed."}`);}}
    finally{if(alive.current&&generation.current===token){operation.current=null;busyRef.current=false;setBusy(false);void refreshStatus();}}
  }
  async function reject(){
    if(disabled||busyRef.current||!review||review.state!=="ready"||!selection)return;
    const previous=review,token=++generation.current,controller=new AbortController();operation.current=controller;busyRef.current=true;setBusy(true);setApproved(false);setReview({...previous,state:"rejected"});onInvalidate();
    try{
      const response=await request(ENDPOINT,{method:"POST",cache:"no-store",credentials:"same-origin",headers:{...HEADERS,"Content-Type":"application/json","Idempotency-Key":crypto.randomUUID()},body:JSON.stringify({...requestBody("ai-reject"),proposalId:previous.proposalId,proposalDigest:previous.proposalDigest}),signal:controller.signal});
      const text=await response.text();if(new TextEncoder().encode(text).length>32768)throw Error("Response limit exceeded.");const data=JSON.parse(text);
      if(!response.ok||data.ok!==true||data.result?.proposalId!==previous.proposalId||data.result.proposalDigest!==previous.proposalDigest||data.result.state!=="rejected")throw Error(data.error?.message??"The saved rejection could not be confirmed.");
      if(alive.current&&generation.current===token)setMessage("Rejected. No native operation or version was created. Existing versions and Takes are unchanged.");
    }catch(cause){if(alive.current&&generation.current===token)setMessage(`Proposal discarded here; server rejection unconfirmed. No approval remains in this panel. ${cause instanceof Error?cause.message:"No automatic retry."}`);}
    finally{if(alive.current&&generation.current===token){operation.current=null;busyRef.current=false;setBusy(false);void refreshStatus();}}
  }
  function prepare(){if(disabled||busyRef.current||!approved||review?.state!=="ready"||review.outcome!=="proposal"||!review.colourSrgb||!selection)return;const body={...requestBody("ai-prepare"),proposalId:review.proposalId,proposalDigest:review.proposalDigest,approved:true};setApproved(false);if(onPrepare(body,review.colourSrgb)){setReview({...review,state:"submitted"});setMessage("Approval submitted for canonical preparation. Check the saved native-change receipt below; Apply remains separate.");}else setMessage("Preparation was not queued. Nothing was sent; review the native-action explanation and approve again only after it is resolved.");}
  return <section className={styles.card} aria-labelledby={`${id}-heading`}>
    <h4 id={`${id}-heading`}>Describe a material change</h4>
    <p id={`${id}-policy`} role="status" aria-live="polite">{policySummary} {policyReason}</p>
    <p id={`${id}-readiness`} className={styles.muted}>Model readiness: {currentStatus?.available?"ready":currentStatus?.configured?"unavailable":"not configured or not yet verified"}.{currentStatus?.configured&&currentStatus.available===false&&currentStatus.reason?` ${currentStatus.reason}`:""} Eligible native source/material: {selection?"selected":"not selected; choose and inspect a registered source separately"}.</p>
    {onRefreshStatus&&<><button type="button" disabled={readingPolicy} aria-describedby={`${id}-policy-refresh`} onClick={()=>void refreshStatus()}>Refresh planning status</button><p id={`${id}-policy-refresh`}>{readingPolicy?"Reading saved policy status; no inference or allowance is consumed.":"Read the saved planning allowance and model readiness. This does not initialize, reset or renew the policy."}</p></>}
    <p className={styles.muted}>Local planning model: {currentStatus?.model??"unavailable"}. Only the selected source reference, eligible material, current colour and your instruction leave this page for the local model on this machine. No .blend, textures, private paths or other project content are sent. No cloud fallback.</p>
    <p id={`${id}-scope`}>One supported operation: selected material base colour. No geometry, animation, camera, screen, textures, shader changes or rendering. Suggested colours are choices for review, not verified Emerald brand colours.</p>
    {selection&&<p className={styles.identity}>Selected: {selection.assetId} · version {selection.version} · {selection.materialName} · SHA-256 {selection.sourceSha256}</p>}
    <label className={styles.field}>Material change instruction<textarea rows={3} maxLength={1000} value={instruction} disabled={disabled} aria-describedby={`${id}-scope ${id}-reason`} placeholder="Set this selected material to #2D6A4F." onChange={event=>{invalidate();setInstruction(event.target.value);}}/></label>
    <p id={`${id}-reason`}>{reason}</p>
    <div className={styles.actions}><button type="button" disabled={disabled||busy||proposalBlocked||!selection||!instruction.trim()} aria-describedby={`${id}-reason ${id}-policy ${id}-readiness`} onClick={()=>void propose()}>Request local colour proposal</button>{busy&&<button type="button" onClick={()=>{invalidate();setMessage("Request cancelled. Any admitted attempt remains counted. No approval remains and no request will retry automatically.");}}>Cancel proposal request</button>}</div>
    {message&&<p role="status" aria-live="polite">{message}</p>}
    {review&&<div className={styles.target}>
      <p>{review.explanation}</p>
      {review.colourSrgb&&<><div className={styles.swatches}><p><span className={styles.swatch} style={{backgroundColor:review.currentColourSrgb}} aria-hidden="true"/>Current: {review.currentColourSrgb}</p><p><span className={styles.swatch} style={{backgroundColor:review.colourSrgb}} aria-hidden="true"/>Proposed: {review.colourSrgb}</p></div><p>The original native version is preserved. {review.state==="ready"?"Approval below only prepares the existing native edit.":review.state==="submitted"?"Preparation was requested; check its saved receipt. No further proposal approval is available here.":review.state==="rejected"?"No approval is available for this rejected proposal.":"No approval is available for this proposal."} A separate Apply action creates a validated new version. Rendering and timeline replacement remain separate.</p></>}
      <p className={styles.identity}>Proposal {review.proposalId} · model {review.provenance.model} · state {review.state}</p>
      {review.state==="ready"&&<><p id={`${id}-review-reason`}>{reviewReason}</p><label className={styles.check}><input type="checkbox" checked={approved} disabled={disabled||busy} aria-describedby={`${id}-scope ${id}-review-reason`} onChange={event=>{setApproved(event.target.checked);onInvalidate();}}/>I approve this exact proposed colour for native-edit preparation.</label><p id={`${id}-prepare-reason`}>{prepareReason}</p><div className={styles.actions}><button type="button" disabled={disabled||busy||!approved} aria-describedby={`${id}-scope ${id}-prepare-reason`} onClick={prepare}>Prepare approved AI colour proposal</button><button type="button" disabled={disabled||busy} aria-describedby={`${id}-review-reason`} onClick={()=>void reject()}>Reject colour proposal</button></div></>}
    </div>}
  </section>;
}
export function BlenderSourcePanel({projectId,shotId,compositionId,revision,headDigest,disabled,onBusyChange,onTakeUsed,onChatContext,chatRefreshToken=0,chatOpenToken=0,chatCompletedSource=null}:Props){
  const [state,setState]=useState<State|null>(null),[error,setError]=useState(""),[notice,setNotice]=useState(""),[working,setWorking]=useState(false),[pending,setPending]=useState<Pending|null>(null);
  const [ready,setReady]=useState(false),[recoveryIssue,setRecoveryIssue]=useState("");
  const [sourceId,setSourceId]=useState(""),[assetKey,setAssetKey]=useState(""),[scene,setScene]=useState(""),[camera,setCamera]=useState(""),[start,setStart]=useState(76),[end,setEnd]=useState(150),[approval,setApproval]=useState("");
  const [preview,setPreview]=useState<AssetRef|null>(null);
  const [materialReview,setMaterialReview]=useState<MaterialReview|null>(null),[targetId,setTargetId]=useState(""),[colourSrgb,setColourSrgb]=useState("#D05030"),[editApproval,setEditApproval]=useState("");
  const [comparisonA,setComparisonA]=useState(""),[comparisonB,setComparisonB]=useState(""),[previewJobId,setPreviewJobId]=useState("");
  const [aiBusy,setAiBusy]=useState(false);
  const active=useRef(false),mounted=useRef(false),pendingRef=useRef<Pending|null>(null);
  const dialogRef=useRef<HTMLDialogElement|null>(null),triggerRef=useRef<HTMLButtonElement|null>(null);
  const dialogId=`studio-native-plan-${projectId}`,boundaryId=`${dialogId}-boundary`,lockId=`${dialogId}-lock`;
  const storageKey=`codexforge.studio.blender.pending.v1.${projectId}`;
  const editReady=state?.enabled===true&&state.editEnabled===true;
  const editUnavailableReason=editReady?"":state?.editUnavailable||"Typed material editing is unavailable on this runtime. Native preview rendering remains a separate capability.";
  const pendingEditUnavailable=!!pending&&EDIT_ACTIONS.includes(String(pending.body.action))&&!editReady;
  const running=!!(state?.jobs.some(job=>job.active)||state?.editJobs?.some(job=>job.active));
  const chosen=state?.sources.find(item=>`${item.assetId}:${item.version}`===assetKey);
  const scenes=(chosen?.descriptor.inspection.scenes??[]) as {name:string;cameras:string[];activeCamera?:string;frameStart:number;frameEnd:number;fps:number;fpsBase:number}[];
  const selectedScene=scenes.find(item=>item.name===scene);
  const refresh=useCallback(async()=>{
    const response=await fetch(`${ENDPOINT}?${new URLSearchParams({projectId,shotId})}`,{cache:"no-store",credentials:"same-origin",headers:HEADERS});
    const data=await response.json();if(!response.ok||data.ok!==true)throw Error(data.error?.message??"Native status is unavailable. No result has been assumed.");
    const next=data.result as State;if(next.projectId!==projectId||next.shotId!==shotId||!Array.isArray(next.sources)||!Array.isArray(next.jobs)||!Array.isArray(next.catalogue)||next.editJobs!==undefined&&!Array.isArray(next.editJobs))throw Error("Native status did not match this saved shot.");
    if(mounted.current)setState(next);return next;
  },[projectId,shotId]);
  useEffect(()=>{mounted.current=true;const timer=window.setTimeout(()=>{
    try{const raw=sessionStorage.getItem(storageKey);if(raw){const saved=retainedRequest(raw,projectId);pendingRef.current=saved;setPending(saved);}setReady(true);}
    catch{setRecoveryIssue("Native-request recovery could not be read. Nothing was submitted automatically. Keep the tab and resolve its retained browser storage.");setReady(true);}
    void refresh().catch(cause=>setError(cause instanceof Error?cause.message:"Native status unavailable."));
  },0);return()=>{mounted.current=false;window.clearTimeout(timer);};},[refresh,storageKey,projectId]);
  useEffect(()=>{onBusyChange(!ready||!!recoveryIssue||working||running||!!pending||aiBusy);return()=>onBusyChange(false);},[ready,recoveryIssue,working,running,pending,aiBusy,onBusyChange]);
  useEffect(()=>{if(!running)return;const timer=window.setInterval(()=>{if(!active.current)void refresh().catch(cause=>setError(cause instanceof Error?cause.message:"Status polling failed; no completion is assumed."));},2000);return()=>window.clearInterval(timer);},[running,refresh]);
  useEffect(()=>{if(!chatRefreshToken)return;const timer=window.setTimeout(()=>{if(!active.current)void refresh().catch(cause=>setError(cause instanceof Error?cause.message:"Chat operation status could not be read."));},0);return()=>window.clearTimeout(timer);},[chatRefreshToken,refresh]);
  useEffect(()=>{if(!chatOpenToken)return;const timer=window.setTimeout(()=>{if(dialogRef.current&&!dialogRef.current.open)dialogRef.current.showModal();},0);return()=>window.clearTimeout(timer);},[chatOpenToken]);
  const completedSourceSeen=useRef(0);
  useEffect(()=>{if(!chatCompletedSource||completedSourceSeen.current===chatCompletedSource.token)return;completedSourceSeen.current=chatCompletedSource.token;if(assetKey!==`${chatCompletedSource.assetId}:${chatCompletedSource.version}`)return;const timer=window.setTimeout(()=>{setMaterialReview(null);setTargetId("");setEditApproval("");setNotice("The chat's native edit saved a new version. The old material inspection is cleared. Choose and inspect the desired native version explicitly before another change; no source was silently retargeted.");},0);return()=>window.clearTimeout(timer);},[chatCompletedSource,assetKey]);
  const send=async(operation:Pending)=>{
    if(!ready||recoveryIssue||disabled||active.current||pendingRef.current&&pendingRef.current!==operation||EDIT_ACTIONS.includes(String(operation.body.action))&&!editReady)return;active.current=true;setWorking(true);setError("");setNotice("");
    try{
      const response=await fetch(ENDPOINT,{method:"POST",cache:"no-store",credentials:"same-origin",headers:{...HEADERS,"Content-Type":"application/json","Idempotency-Key":operation.key},body:JSON.stringify(operation.body)});
      const data=await response.json();
      if(!response.ok||data.ok!==true){
        if(data.ok===false&&response.status>=400&&response.status<500&&![408,429].includes(response.status)){sessionStorage.removeItem(storageKey);pendingRef.current=null;setPending(null);}
        throw Error(`${data.error?.code??"NATIVE_REQUEST_FAILED"}: ${data.error?.message??"No outcome has been assumed. Reload status before another explicit action."}`);
      }
      if(operation.body.action==="use-take"&&!validTakeReceipt(data.result))throw Error("The native admission receipt did not confirm a saved Take. Its exact request remains retained.");
      if(operation.body.action==="inspect-edit"){
        const result=data.result as MaterialReview;
        const exactSource=state?.sources.find(item=>item.assetId===operation.body.assetId&&item.version===operation.body.version);
        if(!exactSource||result?.source?.assetId!==operation.body.assetId||result?.source?.version!==operation.body.version||!/^[a-f0-9]{64}$/u.test(result?.inspectionDigest??"")||result?.inspection?.sourceSha256!==exactSource.descriptor.source.sha256||result.inspection.format!=="studio-blender-material-inspection-v1"||!Array.isArray(result.inspection.targets)||result.inspection.targets.length>256||result.inspection.targets.some(target=>!/^[a-f0-9]{64}$/u.test(target.targetId)||typeof target.eligible!=="boolean"||typeof target.materialName!=="string"||typeof target.nodeName!=="string"||typeof target.socketIdentifier!=="string"||(target.eligible?target.reason!==null:typeof target.reason!=="string")||((target.eligible||target.originalLinear!==null)&&(!Array.isArray(target.originalLinear)||target.originalLinear.length!==4||target.originalLinear.some(value=>typeof value!=="number"||!Number.isFinite(value)||value<0||value>1)))||!Array.isArray(target.users)||target.users.some(value=>typeof value!=="string")))throw Error("Material inspection did not confirm the exact source. Its request remains retained.");
        setMaterialReview(result);setTargetId("");
      }
      if(operation.body.action==="prepare-edit"||operation.body.action==="ai-prepare"){
        // Preparation returns the canonical StudioResult, not an unwrapped Job.
        // Keep the exact retry token unless both the saved receipt and its job agree.
        const receipt=data.result,job=receipt?.value,execution=job?.checkpoint?.blenderEdit as BlenderEditExecution|undefined;
        if(receipt?.status!=="APPLIED"||receipt.code!=="BLENDER_EDIT_PREPARED"||!Number.isSafeInteger(receipt.revision)||receipt.revision!==Number(operation.body.expectedProjectRevision)+1||job?.type!=="EDIT"||job.projectId!==projectId||job.shotId!==operation.body.shotId||!/^(?:job_blender_edit_)[a-f0-9]{24}$/u.test(job.jobId??"")||job.state!=="QUEUED"||job.attempt!==0||execution?.format!=="studio-blender-material-execution-v1"||execution.phase!=="PREPARED"||execution.preparedRevision!==receipt.revision||!/^[a-f0-9]{64}$/u.test(execution.proposalDigest)||execution.proposal?.source?.assetId!==operation.body.assetId||execution.proposal.source.version!==operation.body.version||execution.proposal.inspectionDigest!==operation.body.inspectionDigest||execution.proposal.target?.targetId!==operation.body.targetId||(operation.body.action==="prepare-edit"?execution.proposal.colourSrgb!==operation.body.colourSrgb:execution.proposal.colourSrgb!==operation.reviewedColourSrgb||execution.proposal.aiProvenance?.proposalId!==operation.body.proposalId||execution.proposal.aiProvenance?.proposalDigest!==operation.body.proposalDigest||execution.proposal.aiProvenance?.validation!=="VALIDATED_SELECTED_BASE_COLOUR"))throw Error("The response did not confirm the exact prepared native change. Its request remains retained.");
      }
      if(operation.body.action==="apply-edit"&&(data.result?.jobId!==operation.body.jobId||typeof data.result?.started!=="boolean"))throw Error("The response did not confirm this native-edit job. Its request remains retained.");
      const nativeEditAction=EDIT_ACTIONS.includes(String(operation.body.action));
      const releaseRequest=()=>{sessionStorage.removeItem(storageKey);pendingRef.current=null;setPending(null);setApproval("");setEditApproval("");};
      // A successful start receipt without readable saved status is still an
      // unknown native-edit outcome. Keep its exact retry token and parent lock.
      if(!nativeEditAction)releaseRequest();
      // Admission changes the v2 head. Invalidate it immediately after a valid
      // receipt; an unrelated status GET must not leave the parent on stale data.
      if(operation.body.action==="use-take"){onTakeUsed();return;}
      const next=await refresh();
      if(nativeEditAction)releaseRequest();
      if(operation.body.action==="register"){
        const item=next.sources.find(row=>row.descriptor.catalogueId===operation.body.sourceId);
        if(item){setAssetKey(`${item.assetId}:${item.version}`);const first=(item.descriptor.inspection.scenes as {name:string;cameras:string[];activeCamera?:string}[])[0];setScene(first.name);setCamera(first.activeCamera??first.cameras[0]??"");}
      }
      setNotice(operation.body.action==="inspect-edit"?"Exact material inspection received. Choose an eligible target; no material has been changed.":["prepare-edit","ai-prepare"].includes(String(operation.body.action))?"Native change prepared, not applied. Review the exact colour conversion and approve the new version separately.":operation.body.action==="apply-edit"?"Native edit started. A new source is available only after save, reopen and semantic verification; no render or timeline replacement was requested.":operation.body.action==="start"?"Exact Start recorded. Progress comes from the owned local process; no provider is contacted.":operation.body.action==="use-take"?"The validated result is now an alternative Take. Add it as a layer with the existing Add a layer controls; that placement supports Undo/Redo. No existing selection was replaced.":operation.body.action==="prepare"?"Exact plan saved. Blender has not started. Review it and explicitly approve Start below.":"Saved native state confirmed.");
    }catch(cause){setError(cause instanceof Error?cause.message:"Request interrupted. Its exact token is retained; nothing will retry automatically.");}
    finally{active.current=false;if(mounted.current)setWorking(false);}
  };
  function act(body:Record<string,unknown>,reviewedColourSrgb?:string):boolean{
    if(!ready||recoveryIssue||active.current||pendingRef.current||disabled||aiBusy||EDIT_ACTIONS.includes(String(body.action))&&!editReady||running&&!["cancel","reconcile","reconcile-edit"].includes(String(body.action))||(body.action==="ai-prepare"&&!AI_COLOUR.test(reviewedColourSrgb??"")))return false;
    try{const operation={key:crypto.randomUUID(),body:{...body,projectId,requestedAt:new Date().toISOString()},...(body.action==="ai-prepare"?{reviewedColourSrgb}:{})};sessionStorage.setItem(storageKey,JSON.stringify(operation));pendingRef.current=operation;setPending(operation);void send(operation);return true;}
    catch{setError("The browser could not retain an exact request token. Nothing was sent.");return false;}
  }
  const locked=disabled||!ready||!!recoveryIssue||working||!!pending||aiBusy;
  const blockedReason=disabled?"Finish or resolve the editor/export activity before a native action.":!ready?"Reading retained native-request state before enabling actions.":recoveryIssue?recoveryIssue:working?"A native request is being confirmed. Wait for its saved response.":pending?"Resolve the retained exact request before another native action.":running?"An owned Blender operation is active. Wait for its confirmed outcome; rendering has a separate explicit cancel action.":!state?.enabled?state?.unavailable??"Reading native readiness…":"";
  const prepareReason=blockedReason||(!chosen?"Choose a registered source before preparing a preview.":!selectedScene||!camera?"Choose a recorded scene and camera.":!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||end<start||end-start>=75||start<selectedScene.frameStart||end>selectedScene.frameEnd?"Choose an inclusive range of 1–75 whole frames within the recorded scene range.":"");
  const selectSource=(value:string)=>{setAssetKey(value);const source=state?.sources.find(item=>`${item.assetId}:${item.version}`===value),first=(source?.descriptor.inspection.scenes as typeof scenes|undefined)?.[0];setScene(first?.name??"");setCamera(first?.activeCamera??first?.cameras[0]??"");setApproval("");setEditApproval("");setMaterialReview(null);setTargetId("");};
  const currentInspection=materialReview&&chosen&&materialReview.source.assetId===chosen.assetId&&materialReview.source.version===chosen.version&&materialReview.inspection.sourceSha256===chosen.descriptor.source.sha256?materialReview:null;
  const selectedTarget=currentInspection?.inspection.targets.find(target=>target.targetId===targetId);
  const chatContext=JSON.stringify({projectId,shotId,material:state&&chosen&&currentInspection&&selectedTarget?.eligible?{assetId:chosen.assetId,version:chosen.version,expectedProjectRevision:state.projectRevision,inspectionDigest:currentInspection.inspectionDigest,targetId:selectedTarget.targetId}:null,sourceName:chosen?.descriptor.label??null,materialName:selectedTarget?.materialName??null});
  useEffect(()=>{onChatContext?.(JSON.parse(chatContext) as StudioNativeChatContext);},[chatContext,onChatContext]);
  const editReason=blockedReason||editUnavailableReason||(!chosen?"Choose a registered source version to inspect.":!currentInspection?"Inspect this exact source before choosing a material.":!selectedTarget?"Select an inspected material.":!selectedTarget.eligible?selectedTarget.reason??"This target is not supported.":!/^#[0-9a-fA-F]{6}$/u.test(colourSrgb)?"Enter a six-digit display-sRGB colour, such as #D05030.":"");
  const completedJobs=state?.jobs.filter(job=>job.execution.phase==="COMPLETED"&&job.outputs[0])??[];
  const previewJob=completedJobs.find(job=>job.jobId===previewJobId);
  function reviewJob(job:JobView){if(locked||!job.outputs[0])return;setPreview(job.outputs[0]);setPreviewJobId(job.jobId);}
  const latestJob=state?.jobs.at(-1);
  const latestEdit=state?.editJobs?.at(-1);
  return <section className={styles.summary} aria-label="Native Blender source to Take">
    <h4>Native Blender preview</h4>
    <p>{!state?"Reading status…":latestEdit?.active?"Native version save/reopen running":latestJob?.active?"Preview running":latestEdit?.execution.phase==="PREPARED"?"Native change ready for review":latestJob?.execution.phase==="PREPARED"?"Plan ready for review":latestJob?.execution.phase==="COMPLETED"?"Validated result available":`${state.sources.length} registered source${state.sources.length===1?"":"s"}`}</p>
    {(error||recoveryIssue||pending)&&<p role="status">Native action needs attention. Open the plan for details.</p>}
    <button ref={triggerRef} type="button" aria-haspopup="dialog" aria-controls={dialogId} onClick={()=>{if(dialogRef.current&&!dialogRef.current.open)dialogRef.current.showModal();}}>Open Blender plan</button>
    <dialog ref={dialogRef} id={dialogId} className={styles.dialog} aria-labelledby={`${dialogId}-heading`} onClose={()=>triggerRef.current?.focus({preventScroll:true})}>
      <header className={styles.header}><h2 id={`${dialogId}-heading`}>Native Blender preview plan</h2><button type="button" onClick={()=>dialogRef.current?.close()}>Close Blender plan</button></header>
      <div className={styles.body}>
    <p>Preview an approved local .blend, or prepare one supported material base-colour edit as a new native version. Saving a version, rendering it and using its video as a Take are separate explicit actions. Native rig and animation remain editable; unrestricted Blender editing is not available.</p>
    <p className={styles.muted}>Local execution only · maximum 75 preview frames · 1280×720 at 25 fps · video only. Optional local AI proposes one material colour; it cannot generate media or start Blender. No cloud fallback. Opening or closing this plan does not start, cancel or retry work.</p>
    {error&&<p role="alert" className={styles.error}>{error}</p>}{recoveryIssue&&<p role="alert" className={styles.error}>{recoveryIssue}</p>}{notice&&<p role="status">{notice}</p>}
    {pending&&<div className={styles.warning}><p>An exact native request is retained. No automatic retry will occur.</p>{pendingEditUnavailable&&<p id={`${dialogId}-pending-edit`}>{editUnavailableReason} The exact request remains retained; refresh status after the runtime capability is restored.</p>}<button disabled={!ready||!!recoveryIssue||working||disabled||pendingEditUnavailable} aria-describedby={pendingEditUnavailable?`${dialogId}-pending-edit`:undefined} onClick={()=>void send(pending)}>Check by retrying exact native request</button></div>}
    <button type="button" disabled={working} onClick={()=>void refresh().catch(cause=>setError(String(cause)))}>Refresh native status</button>
    <p id={lockId} className={styles.muted}>{blockedReason||"Native actions are available. Start still requires approval of one exact saved plan."}</p>
    {!state?.enabled&&<p className={styles.warning}>{state?.unavailable??"Reading native readiness…"}</p>}
    {state?.inspectionRecovery&&<div className={styles.warning}><p>A previous native inspection was interrupted. No source registration or render completion has been assumed.</p><button disabled={locked} onClick={()=>act({action:"reconcile-inspection"})}>Release verified stopped inspection — no retry</button></div>}
    {state?.jobs.slice().reverse().map(job=>{
      const spec=job.execution.spec,settings=spec.settings,source=state.sources.find(item=>item.assetId===spec.source.assetId&&item.version===spec.source.version);
      const startReason=blockedReason||(!source?"The exact registered source is unavailable. Refresh status before Start.":approval!==job.execution.specDigest?"Tick the exact-plan approval below to enable Start.":"Ready for explicit Start. The server will revalidate the saved source, dependencies, settings and destination.");
      const startDisabled=locked||running||!state.enabled||!source||approval!==job.execution.specDigest;
      return <article key={job.jobId} className={styles.card}>
      <h3>{job.execution.phase==="COMPLETED"?"Validated local Blender result":job.execution.phase==="PREPARED"?"Prepared — awaiting explicit Start":job.interrupted?"Interrupted — completion not assumed":job.execution.phase}</h3>
      <dl className={styles.plan}>
        <div><dt>Native source</dt><dd className={styles.identity}>{source?.descriptor.label??"Exact source unavailable"}</dd><dd className={styles.identity}>{source?.descriptor.source.relativeName??spec.source.assetId} · version {spec.source.version}</dd></div>
        <div><dt>Registered identity</dt><dd className={styles.identity}>{spec.source.assetId} · v{spec.source.version}</dd><dd className={styles.identity}>.blend SHA-256: {spec.blendSha256}</dd></div>
        <div><dt>Scene</dt><dd className={styles.identity}>{settings.scene}</dd></div>
        <div><dt>Camera</dt><dd className={styles.identity}>{settings.camera}</dd></div>
        <div><dt>Exact source range</dt><dd>Frames {settings.frameStart}–{settings.frameEnd} inclusive · {settings.frameEnd-settings.frameStart+1} frames</dd></div>
        <div><dt>Duration and output</dt><dd>{(settings.frameEnd-settings.frameStart+1)/settings.fps} seconds · {settings.width}×{settings.height} · {settings.fps} fps · video only</dd></div>
        <div><dt>Readiness and dependencies</dt><dd>{!state.enabled?state.unavailable??"Native readiness unavailable":!source?"Registered source unavailable":`Registered inspection recorded; ${source.descriptor.dependencies.length} external dependencies. Start rechecks exact source and tool identities.`}</dd></div>
        <div><dt>Destination shot</dt><dd className={styles.identity}>{spec.shotId}</dd><dd>Result becomes a derived video. Use as Take and layer placement remain separate explicit actions.</dd></div>
      </dl>
      {job.progress&&<p role="status">{job.progress.phase} · {job.progress.completedFrames}/{job.progress.totalFrames} actual frames reported</p>}
      {job.error&&<p className={styles.warning}>{job.error.code}: {job.error.message}</p>}
      {job.execution.phase==="PREPARED"&&<><p>Start approves only this hash-bound local preview. It does not approve the character, asset rights or a commercial film. Staging stays on C:; originals are read-only.</p><p id={`${dialogId}-${job.jobId}-start`} className={styles.muted}>{startReason}</p><label className={styles.check}><input type="checkbox" disabled={locked||running||!state.enabled||!source} aria-describedby={`${lockId} ${dialogId}-${job.jobId}-start`} checked={approval===job.execution.specDigest} onChange={event=>setApproval(event.target.checked?job.execution.specDigest:"")}/>I approve this exact bounded local Blender preview.</label><button disabled={startDisabled} aria-describedby={`${dialogId}-${job.jobId}-start`} onClick={()=>act({action:"start",jobId:job.jobId,specDigest:job.execution.specDigest})}>Start approved Blender preview</button></>}
      {job.active&&<button disabled={locked} aria-describedby={lockId} onClick={()=>act({action:"cancel",jobId:job.jobId,specDigest:job.execution.specDigest})}>Cancel owned Blender preview</button>}
      {job.interrupted&&<button disabled={locked} aria-describedby={lockId} onClick={()=>act({action:"reconcile",jobId:job.jobId,specDigest:job.execution.specDigest})}>Record interrupted job — no retry</button>}
      {job.execution.phase==="COMPLETED"&&job.outputs[0]&&<><p>Server-generated local render · technically validated · creative review still needed. Existing Takes and layers are unchanged.</p><div className={styles.actions}><button disabled={locked} aria-describedby={lockId} onClick={()=>reviewJob(job)}>Review Blender result</button><button disabled={locked||running} aria-describedby={lockId} onClick={()=>act({action:"use-take",jobId:job.jobId,compositionId,expectedRevision:revision,expectedHeadDigest:headDigest})}>Use as Take</button></div></>}
      <details><summary>Exact plan, source binding and job provenance</summary><pre>{JSON.stringify(job,null,2)}</pre></details>
    </article>;})}
    {completedJobs.length>=2&&<fieldset className={styles.fields} disabled={locked} aria-describedby={`${dialogId}-comparison`}>
      <legend>A/B output review</legend>
      <p id={`${dialogId}-comparison`} className={styles.wide}>View-only comparison through one player. Choosing A or B does not edit a layer, admit a Take, start a render or replace anything.</p>
      <label className={styles.field}>Output A<select value={comparisonA} onChange={event=>setComparisonA(event.target.value)}><option value="">Choose baseline output</option>{completedJobs.map(job=><option key={job.jobId} value={job.jobId}>Source v{job.execution.spec.source.version} · {job.jobId}</option>)}</select></label>
      <label className={styles.field}>Output B<select value={comparisonB} onChange={event=>setComparisonB(event.target.value)}><option value="">Choose changed output</option>{completedJobs.map(job=><option key={job.jobId} value={job.jobId}>Source v{job.execution.spec.source.version} · {job.jobId}</option>)}</select></label>
      <button type="button" disabled={!completedJobs.some(job=>job.jobId===comparisonA)} aria-pressed={!!comparisonA&&previewJobId===comparisonA} onClick={()=>{const job=completedJobs.find(item=>item.jobId===comparisonA);if(job)reviewJob(job);}}>View A</button>
      <button type="button" disabled={!completedJobs.some(job=>job.jobId===comparisonB)||comparisonA===comparisonB} aria-pressed={!!comparisonB&&previewJobId===comparisonB} onClick={()=>{const job=completedJobs.find(item=>item.jobId===comparisonB);if(job)reviewJob(job);}}>View B</button>
    </fieldset>}
    {preview&&<div className={styles.card}>{previewJob&&<p className={styles.identity}>Reviewing {previewJobId===comparisonA?"A":previewJobId===comparisonB?"B":"output"} · source {previewJob.execution.spec.source.assetId} v{previewJob.execution.spec.source.version} · .blend SHA-256 {previewJob.execution.spec.blendSha256} · render job {previewJob.jobId} · derived video {preview.assetId} v{preview.version}</p>}<video key={`${preview.assetId}:${preview.version}`} aria-label="Validated native Blender result" controls preload="metadata" className={styles.video} src={`/api/codexforge/animation-studio/footage?${new URLSearchParams({projectId,assetId:preview.assetId,version:String(preview.version)})}`}/><button onClick={()=>{setPreview(null);setPreviewJobId("");}}>Close native result</button></div>}
    <section className={styles.card} aria-labelledby={`${dialogId}-material-heading`}>
      <h3 id={`${dialogId}-material-heading`}>Versioned native material edit</h3>
      <p>Only an inspected, independently assigned supported material base colour is editable. The original .blend, scene animation, camera and protected laptop/display remain unchanged. Unsupported targets explain why; no graph, driver or shader is silently replaced.</p>
      <p id={`${dialogId}-edit-capability`} className={editReady?styles.muted:styles.warning}>{editUnavailableReason||"Typed material editing is enabled with pinned application scripts. Inspection, preparation and application remain separate explicit actions."}</p>
      <fieldset className={styles.fields} disabled={locked||running||!editReady} aria-describedby={`${lockId} ${dialogId}-colour ${dialogId}-edit-capability`}>
        <legend>Inspect an exact source version</legend>
        <label className={styles.field}>Native source to edit<select value={assetKey} onChange={event=>selectSource(event.target.value)}><option value="">Choose a registered version</option>{state?.sources.map(item=><option key={`${item.assetId}:${item.version}`} value={`${item.assetId}:${item.version}`}>{item.descriptor.label} · v{item.version} · {item.descriptor.source.sha256.slice(0,12)}</option>)}</select></label>
        <button type="button" disabled={!chosen} onClick={()=>chosen&&act({action:"inspect-edit",shotId,assetId:chosen.assetId,version:chosen.version})}>Inspect material edit targets</button>
        {chosen&&<p className={`${styles.wide} ${styles.identity}`}>Exact source: {chosen.assetId} · v{chosen.version} · SHA-256 {chosen.descriptor.source.sha256}</p>}
        {currentInspection&&<><label className={styles.field}>Inspected material<select value={targetId} onChange={event=>{setTargetId(event.target.value);setEditApproval("");}}><option value="">Choose a material</option>{currentInspection.inspection.targets.map(target=><option key={target.targetId} value={target.targetId}>{target.materialName} · {target.eligible?"eligible":"unsupported"}</option>)}</select></label><p className={styles.wide}>{currentInspection.inspection.targets.length===0?"No eligible material data was returned. No change is available.":`${currentInspection.inspection.targets.filter(target=>target.eligible).length} eligible target(s). Select any entry to review eligibility and affected objects.`}</p></>}
        {selectedTarget&&<div className={`${styles.wide} ${styles.target}`}><p>Material: {selectedTarget.materialName} · {selectedTarget.nodeName} / {selectedTarget.socketIdentifier}</p><p>Affected objects: {selectedTarget.users.join(", ")||"No assigned objects"}</p><p>Existing native scene-linear RGBA: {JSON.stringify(selectedTarget.originalLinear)}</p><p className={selectedTarget.eligible?styles.muted:styles.warning}>{selectedTarget.eligible?"Eligible for this single base-colour operation.":`Unsupported: ${selectedTarget.reason}`}</p></div>}
        <label className={styles.field}>New display-sRGB colour<input type="text" value={colourSrgb} maxLength={7} pattern="#[0-9a-fA-F]{6}" spellCheck={false} aria-describedby={`${dialogId}-colour`} onChange={event=>{setColourSrgb(event.target.value);setEditApproval("");}}/></label>
        <p id={`${dialogId}-colour`} className={styles.wide}>Enter #RRGGBB in display sRGB. Studio converts RGB to scene-linear sRGB for Blender and preserves alpha. The saved proposal below shows the exact original and requested native values before approval.</p>
        <p id={`${dialogId}-edit-reason`} className={styles.wide}>{editReason||"Preparing records a source-bound change summary only. It does not apply the edit or render."}</p>
        <button type="button" disabled={!!editReason} aria-describedby={`${dialogId}-edit-reason`} onClick={()=>state&&chosen&&currentInspection&&selectedTarget?.eligible&&act({action:"prepare-edit",shotId,assetId:chosen.assetId,version:chosen.version,expectedProjectRevision:state.projectRevision,inspectionDigest:currentInspection.inspectionDigest,targetId:selectedTarget.targetId,colourSrgb:colourSrgb.toUpperCase()})}>Prepare native colour change</button>
      </fieldset>
      <MaterialProposalPanel key={`${projectId}:${shotId}:${assetKey}:${targetId}:${currentInspection?.inspectionDigest??""}:${state?.projectRevision??0}`} id={`${dialogId}-ai`} status={state?.materialAi} disabled={disabled||!ready||!!recoveryIssue||working||!!pending||running||!editReady} selection={state&&chosen&&currentInspection&&selectedTarget?.eligible?{projectId,shotId,assetId:chosen.assetId,version:chosen.version,sourceSha256:chosen.descriptor.source.sha256,materialName:selectedTarget.materialName,expectedProjectRevision:state.projectRevision,inspectionDigest:currentInspection.inspectionDigest,targetId:selectedTarget.targetId}:null} onBusyChange={setAiBusy} onInvalidate={()=>setEditApproval("")} onPrepare={(body,reviewedColour)=>act(body,reviewedColour)} onRefreshStatus={async()=>{const next=await refresh();return next.materialAi;}}/>
      {state?.editJobs?.slice().reverse().map(job=>{
        const execution=job.execution,proposal=execution.proposal,source=state.sources.find(item=>item.assetId===proposal.source.assetId&&item.version===proposal.source.version),newSource=state.sources.find(item=>item.assetId===execution.source?.assetId&&item.version===execution.source?.version);
        const applyReason=blockedReason||editUnavailableReason||(!source?"The proposal's exact source is unavailable.":editApproval!==execution.proposalDigest?"Tick approval for this exact saved native change.":"Ready to create a new native version. The original and older versions are retained.");
        const verified=execution.phase==="COMPLETED"&&execution.verification?.reopened===true&&execution.verification?.onlyIntendedChange===true&&!!newSource&&execution.verification.outputSha256===newSource.descriptor.source.sha256;
        return <article key={job.jobId} className={styles.card}>
          <h4>{verified?"New native version verified":job.interrupted?"Native edit interrupted — no success assumed":execution.phase==="PREPARED"?"Prepared native change — awaiting approval":`Native edit: ${execution.phase}`}</h4>
          <dl className={styles.plan}>
            <div><dt>Source version</dt><dd className={styles.identity}>{proposal.source.assetId} · v{proposal.source.version}</dd><dd className={styles.identity}>SHA-256 {proposal.blendSha256}</dd></div>
            <div><dt>Exact target and affected objects</dt><dd>{proposal.target.materialName} · {proposal.target.nodeName} / {proposal.target.socketIdentifier}</dd><dd className={styles.identity}>{proposal.target.users.join(", ")}</dd></div>
            <div><dt>Requested display-sRGB</dt><dd>{proposal.colourSrgb}</dd></div>
            <div><dt>Native scene-linear RGBA</dt><dd>Original: {JSON.stringify(proposal.originalLinear)}</dd><dd>New: {JSON.stringify(proposal.requestedLinear)}</dd></div>
            <div><dt>Protected elements</dt><dd className={styles.identity}>{proposal.policy.protectedObjects.join(", ")}</dd><dd className={styles.identity}>Materials: {proposal.policy.protectedMaterials.join(", ")}</dd></div>
            <div><dt>Native edit job</dt><dd className={styles.identity}>{job.jobId}</dd><dd className={styles.identity}>Proposal {execution.proposalDigest}</dd></div>
          </dl>
          {job.error&&<p className={styles.warning}>{job.error.code}: {job.error.message}</p>}
          {execution.phase==="PREPARED"&&<><p id={`${dialogId}-${job.jobId}-apply`}>{applyReason}</p><label className={styles.check}><input type="checkbox" checked={editApproval===execution.proposalDigest} disabled={locked||running||!editReady||!source} aria-describedby={`${dialogId}-${job.jobId}-apply`} onChange={event=>setEditApproval(event.target.checked?execution.proposalDigest:"")}/>I approve this exact native colour change and creation of a new editable version.</label><button type="button" disabled={locked||running||!editReady||!source||editApproval!==execution.proposalDigest} aria-describedby={`${dialogId}-${job.jobId}-apply`} onClick={()=>act({action:"apply-edit",jobId:job.jobId,proposalDigest:execution.proposalDigest,approved:true})}>Apply approved native change</button></>}
          {job.active&&<p role="status">Owned native edit is running. Save and reopen verification must complete before publication. No render or timeline replacement is implied.</p>}
          {job.interrupted&&<button type="button" disabled={locked||running||!editReady} aria-describedby={`${lockId} ${dialogId}-edit-capability`} onClick={()=>act({action:"reconcile-edit",jobId:job.jobId,proposalDigest:execution.proposalDigest})}>Record interrupted native edit — no retry</button>}
          {verified&&newSource&&<><p className={styles.identity}>Saved and reopened: {newSource.assetId} v{newSource.version} · SHA-256 {newSource.descriptor.source.sha256}. Semantic comparison confirms only the intended property changed. Rendering and creative review are still separate.</p><button type="button" disabled={locked||running} aria-describedby={lockId} onClick={()=>{selectSource(`${newSource.assetId}:${newSource.version}`);setNotice("The new native source is selected. Open Prepare a short preview below, review its exact source/range, then prepare and explicitly Start a new render.");}}>Select edited source for a separate preview</button></>}
          {execution.phase==="COMPLETED"&&!verified&&<p className={styles.warning}>The new source and reopen verification are not both available. No native-version success is assumed.</p>}
          <details><summary>Exact native change and verification provenance</summary><pre>{JSON.stringify(job,null,2)}</pre></details>
        </article>;
      })}
    </section>
    <details className={styles.setup} open={state?.jobs.length===0}><summary>Register a source or prepare another preview</summary>
    <fieldset disabled={locked||running||!state?.enabled} className={styles.fields} aria-describedby={`${boundaryId} ${lockId}`}>
      <legend>Register a server-approved source</legend>
      <label className={styles.field}>Approved native source<select value={sourceId} onChange={event=>setSourceId(event.target.value)}><option value="">Choose a designated source</option>{state?.catalogue.map(item=><option key={item.sourceId} value={item.sourceId}>{item.label}</option>)}</select></label>
      <button type="button" disabled={!sourceId||state?.sources.some(item=>item.descriptor.catalogueId===sourceId)} onClick={()=>state&&act({action:"register",shotId,expectedProjectRevision:state.projectRevision,sourceId})}>Inspect and register native source</button>
      <p id={boundaryId} className={styles.wide}>Only explicitly configured source IDs are accepted. Embedded automatic scripts are disabled; that is not a complete security sandbox. The initial profile requires self-contained files without unsupported drivers, simulations or external dependencies. Rights and final character quality are not approved by technical admission.</p>
    </fieldset>
    <fieldset disabled={locked||running||!state?.enabled} className={styles.fields} aria-describedby={lockId}>
      <legend>Prepare a short preview</legend>
      <label className={styles.field}>Registered Blender source<select value={assetKey} onChange={event=>selectSource(event.target.value)}><option value="">Choose a registered source</option>{state?.sources.map(item=><option key={`${item.assetId}:${item.version}`} value={`${item.assetId}:${item.version}`}>{item.descriptor.label} · v{item.version} · {item.descriptor.source.sha256.slice(0,12)}</option>)}</select></label>
      {chosen&&<><p className={`${styles.wide} ${styles.identity}`}>{chosen.descriptor.label} · {chosen.descriptor.source.relativeName} · Native source registered · dependencies verified · Blender {String(chosen.descriptor.inspection.blenderVersion)}</p><details className={styles.wide}><summary>Native source, dependencies and provenance</summary><pre>{JSON.stringify(chosen,null,2)}</pre></details></>}
      <label className={styles.field}>Scene<select value={scene} onChange={event=>{setScene(event.target.value);setCamera(scenes.find(row=>row.name===event.target.value)?.cameras[0]??"");}}><option value="">Choose scene</option>{scenes.map(item=><option key={item.name}>{item.name}</option>)}</select></label>
      <label className={styles.field}>Camera<select value={camera} onChange={event=>setCamera(event.target.value)}><option value="">Choose camera</option>{selectedScene?.cameras.map(item=><option key={item}>{item}</option>)}</select></label>
      <label className={styles.field}>First source frame<input type="number" min={selectedScene?.frameStart??1} max={selectedScene?.frameEnd??1000000} value={Number.isNaN(start)?"":start} onChange={event=>setStart(event.target.valueAsNumber)}/></label>
      <label className={styles.field}>Last source frame (inclusive)<input type="number" min={start} max={Math.min(start+74,selectedScene?.frameEnd??1000000)} value={Number.isNaN(end)?"":end} onChange={event=>setEnd(event.target.valueAsNumber)}/></label>
      <p id={`${dialogId}-prepare`} className={styles.wide}>{prepareReason||"Preparing saves the exact plan for review. It does not start Blender."}</p>
      <button type="button" disabled={!!prepareReason} aria-describedby={`${dialogId}-prepare`} onClick={()=>state&&chosen&&act({action:"prepare",shotId,expectedProjectRevision:state.projectRevision,assetId:chosen.assetId,version:chosen.version,scene,camera,frameStart:start,frameEnd:end})}>Prepare preview plan</button>
    </fieldset>
    </details>
    <p className={styles.muted}>{state?.previewMode}</p>
      </div>
    </dialog>
  </section>;
}
