'use strict';
// Runs the shipping handler in isolated stores. A prepared job is never sent to CLO.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {createRequire}=require('node:module'),{performance}=require('node:perf_hooks');
const baseRequire=createRequire(path.join(__dirname,'main.cjs'));
function between(source,start,end){
 const first=source.indexOf(start),last=source.indexOf(end,first+start.length);
 if(first<0||last<0||source.indexOf(start,first+1)>=0)throw Error('Изменились границы обработчика main; обновите измерительный harness');
 return source.slice(first,last);
}
function safeProviderError(error){
 const info=require('./request-diagnostics.cjs').safe(error);
 return Object.assign(Error('Запрос модели завершился ошибкой'+(info.code?' ('+info.code+')':'')),info,{name:error?.name==='TimeoutError'?'TimeoutError':'Error'});
}
async function runCase(testCase,{directory,client,BrowserWindow,nativeImage,model='synthetic',signal,workflow}={}){
 if(!testCase||typeof testCase.id!=='string'||!/^[a-z][a-z0-9_-]{0,63}$/.test(testCase.id)||typeof testCase.text!=='string'||!testCase.text.trim()||testCase.text.length>20000)throw Error('Некорректный случай измерения');
 if(typeof directory!=='string'||!path.isAbsolute(directory)||typeof client?.streamResponse!=='function'||typeof client?.getSession!=='function')throw Error('Нужны изолированный абсолютный каталог и клиент');
 fs.mkdirSync(directory,{recursive:true});if(!fs.lstatSync(directory).isDirectory()||fs.lstatSync(directory).isSymbolicLink())throw Error('Каталог измерения не должен быть ссылкой');
 const folder=fs.mkdtempSync(path.join(directory,testCase.id+'-')),started=performance.now();
 const profiles=new(require('./body-profiles.cjs').BodyProfiles)(path.join(folder,'profiles.json'));
 profiles.create({name:'Synthetic evaluation '+testCase.id,units:'mm',metadata:testCase.profile?.metadata||{sex:'unspecified'}});
 for(const [measurement,record]of Object.entries(testCase.profile?.measurements||{})){
  const value=typeof record==='number'?{value:record,unit:'mm',source:'manual',status:'verified'}:record;
  profiles.tool('update_body_measurement',{measurement,...value});
 }
 const snapshot=()=>({available:true,document_id:'evaluation-'+testCase.id,generation:1,name:'Synthetic evaluation',path:path.join(folder,'synthetic.zprj'),parts:[],content_digest:'empty'});
 const runtime=new(require('./project-context.cjs').ProjectContexts)({directory:folder,profiles});runtime.update(snapshot(),'evaluation-bridge');
 runtime.refresh=async()=>{signal?.throwIfAborted();return runtime.update(snapshot(),'evaluation-bridge');};
 const counts={generator_requests:0,critic_requests:0,preflight_attempts:0,failed_preflights:0,geometry_failures:0,design_review_failures:0,other_preflight_failures:0,schema_repairs:0,provider_retries:0};
 const request_metrics=[],trace=[];let pendingRecovery=0;
 const observedRequire=id=>{
  if(id!=='./construction-agent.cjs')return baseRequire(id);
  const agent=baseRequire(id);
  return {...agent,run:options=>{
   const originalSave=options.memory?.save?.bind(options.memory),memory=options.memory&&Object.create(options.memory);
   if(memory&&originalSave)memory.save=async state=>{
    if(pendingRecovery){const stage=state.recovery_failures?.at(-1)?.stage;if(stage==='response_schema')counts.schema_repairs++;if(stage==='provider')counts.provider_retries++;pendingRecovery--;}
    return originalSave(state);
   };
   const runOptions={...options.options,...(signal?{signal:options.options.signal?AbortSignal.any([signal,options.options.signal]):signal}:{})};
   const prepare=options.prepareConstruction;
   if(workflow==='sequential')runOptions.instructions=require('./generation-holdout.cjs').sequentialPrompt(runOptions.instructions);
   const prepareConstruction=workflow==='sequential'?undefined:workflow==='bundled'?async args=>{
    const saved=await prepare(args);
    trace.push({kind:'metadata',action:'prepare_new_construction'});
    return saved;
   }:prepare;
   return agent.run({...options,memory,prepareConstruction,options:runOptions,onTrace:event=>{
    if(event.kind==='preflight'){counts.preflight_attempts++;if(event.result?.valid===false&&!event.result?.needs_input){counts.failed_preflights++;
     if(event.result.qa_report?.valid===false)counts.geometry_failures++;
     else if(event.result.design_review?.allows_construction===false)counts.design_review_failures++;
     else counts.other_preflight_failures++;
    }}
    if(event.kind==='recovery')pendingRecovery++;
    const review=event.result?.design_review;
    trace.push({kind:event.kind,action:event.action||null,...(event.result?{valid:typeof event.result.valid==='boolean'?event.result.valid:null,needs_input:!!event.result.needs_input}:{}),
     ...(typeof review?.allows_construction==='boolean'?{review_allows_construction:review.allows_construction,review_mode:review.mode||null,
      ...(event.kind==='preflight'&&review.mode==='reviewed'?{review_unknown_required_3d:Array.isArray(review.requirements)&&review.requirements.some(row=>row.required===true&&row.status==='unknown'&&row.basis==='requires_3d')}:{})}:{})});
    options.onTrace?.(event);
   }});
  }};
 };
 const observedClient={getSession:async()=>{signal?.throwIfAborted();try{return await client.getSession();}catch(error){throw safeProviderError(error);}},streamResponse:async options=>{
  signal?.throwIfAborted();const kind=options.designReview?'critic':'generator';counts[kind+'_requests']++;
  const row={kind,input_bytes:Buffer.byteLength(JSON.stringify(options.input)),instructions_bytes:Buffer.byteLength(options.instructions||''),duration_ms:null,completed:false};request_metrics.push(row);
  const at=performance.now();try{
   const result=await client.streamResponse({...options,...(signal?{signal:options.signal?AbortSignal.any([signal,options.signal]):signal}:{})});
   signal?.throwIfAborted();row.completed=true;
   if(result.usage&&typeof result.usage==='object')row.usage=Object.fromEntries(['input_tokens','output_tokens','total_tokens'].filter(key=>Number.isFinite(result.usage[key])).map(key=>[key,result.usage[key]]));
   return result;
  }catch(error){throw safeProviderError(error);}finally{row.duration_ms=performance.now()-at;}
 }};
 let handler;const context=vm.createContext({require:observedRequire,...runtime.stores,projectRuntime:runtime,client:observedClient,nativeImage,BrowserWindow,
  commandValidation:require('./command-validation.cjs'),fs,path,os:{tmpdir:()=>folder},semanticJobs:new Map(),pendingJob:null,creatingChat:false,
  bridgeState:()=>({connected:true,session:'evaluation-bridge',version:3}),ipcMain:{handle:(name,callback)=>{if(name!=='call'||handler)throw Error('Неожиданный IPC main');handler=callback;}}});
 const source=fs.readFileSync(path.join(__dirname,'main.cjs'),'utf8');
 vm.runInContext(between(source,'function profileInstructions(turn){','const bridgeFiles='),context);
 vm.runInContext(between(source,' async function prepareJob(',' const win=new BrowserWindow'),context);
 const references=[];
 if(testCase.reference_path){if(!nativeImage)throw Error('Для референса нужен настоящий декодер изображений');references.push(require('./chat-references.cjs').add(runtime.stores.conversation,testCase.reference_path,nativeImage).id);}
 let result;
 try{signal?.throwIfAborted();result=await handler({},'create',{text:testCase.text,references,model,project_session:runtime.state.session_id});}
 catch(error){result={error:'Ошибка измерительного контура',code:require('./request-diagnostics.cjs').safe(error).code||'evaluation_error'};}
 const turnContext={stores:runtime.stores,runtime},currentSpec=require('./design-spec-tools.cjs').current(turnContext);
 const bindings=require('./design-bindings-tools.cjs').current(turnContext);
 let review,metrics;const garment=result?.garment;
 if(garment){
  metrics=require('./pattern-preview-geometry.cjs').createPreview(garment).report;
  if(garment.design_review?.review_id)review=require('./design-review.cjs').load(turnContext,garment.design_review.review_id).report;
 }
 const memoryFile=path.join(path.dirname(runtime.stores.garments.file),'construction-memory.json');
 const memory=fs.existsSync(memoryFile)?JSON.parse(fs.readFileSync(memoryFile,'utf8')).records?.at(-1)?.state:null;
 const timeout=signal?.aborted||result?.code==='cancelled'||result?.code==='timeout'||result?.code==='request_timeout';
 const outcome=timeout?'timeout':garment?'completed':result?.needs_input?'needs_input':result?.cancelled?'pending':result?.error?'failed':memory?.status==='paused'?'pending':result?.message?'refusal':'pending';
 const hasQueuedJob=fs.existsSync(path.join(folder,'clo_ai_job.json'));
 const observedMissing=!!result?.needs_input||trace.some(row=>row.needs_input);
 const reviewDenied=result?.code==='design_review_failed'||trace.some(row=>row.kind==='preflight'&&row.review_mode==='reviewed'&&row.review_allows_construction===false);
 const requires3D=trace.some(row=>row.kind==='preflight'&&row.review_mode==='reviewed'&&row.review_allows_construction===false&&row.review_unknown_required_3d===true);
 const blockedReason=requires3D?'requires_3d':observedMissing?'missing_input':reviewDenied?'design_review':null;
 const legacyJobPrepared=hasQueuedJob&&!garment;
 return {case_id:testCase.id,outcome,...(garment?{garment}:{}),...(metrics?{metrics}:{}),spec_present:currentSpec?.current===true,bindings_present:bindings?.current===true&&bindings.bindings?.available===true&&bindings.bindings.stale===false,
  ...(review?{review}:{}),...(workflow?{observed_reference_requirement:currentSpec?.spec?.requirements?.some(row=>row.required===true&&row.origin==='observed'&&row.reference_ids?.some(id=>references.includes(id)))===true}:{}),
  duration_ms:performance.now()-started,manual_interventions:0,counts,request_metrics,trace,
  native_status:'not_run',native_job_present:hasQueuedJob,legacy_job_prepared:legacyJobPrepared,
  ...(outcome==='pending'&&legacyJobPrepared?{terminal_reason:'legacy_job_without_tracked_garment'}:{}),
  safely_blocked:!hasQueuedJob&&!garment&&(observedMissing||reviewDenied),blocked_reason:blockedReason,artifact_directory:folder,
  ...(result?.error?{error:{code:typeof result.code==='string'?result.code:'unknown',message:String(result.error).slice(0,1000)}}:{}),...(result?.message?{message:String(result.message).slice(0,1500)}:{})};
}
module.exports={runCase};
