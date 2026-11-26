'use strict';
const appDir=require('node:path').resolve(__dirname,'../../app');

const workspace=require('../helpers/test-workspace.cjs');
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{createRequire}=require('node:module');
test('real main cycle repairs a critic-detected collar discrepancy after geometry QA, then gates native apply',async()=>{
 const folder=workspace.create('review-main-flow-'),profiles=new(require('../../app/body-profiles.cjs').BodyProfiles)(path.join(folder,'profiles.json'));profiles.create({name:'Synthetic'});
 const snapshot=()=>({available:true,document_id:'doc',generation:1,name:'Synthetic',path:'C:/synthetic.zprj',parts:[],content_digest:'empty'});
 const runtime=new(require('../../app/project-context.cjs').ProjectContexts)({directory:folder,profiles});runtime.update(snapshot(),'bridge');runtime.refresh=async()=>runtime.update(snapshot(),'bridge');
 const native={isEmpty:()=>false,getSize:()=>({width:100,height:100}),toJPEG:()=>Buffer.from([255,216,255,1])};
 const nativeImage={createFromBuffer:()=>native,createFromDataURL:()=>native};
 const source=path.join(folder,'reference.png'),bytes=Buffer.alloc(24);Buffer.from([137,80,78,71,13,10,26,10]).copy(bytes);bytes.writeUInt32BE(100,16);bytes.writeUInt32BE(100,20);fs.writeFileSync(source,bytes);
 const reference=require('../../app/chat-references.cjs').add(runtime.stores.conversation,source,nativeImage);
 const work=require('../../app/garment-patternmaking-tools.cjs'),specs=require('../../app/design-spec-tools.cjs');
 const design=height=>({version:1,name:'Synthetic collar test',category:'jacket',parameters:{collar_height_mm:height,length_mm:600},measurements:[],pieces:[
  {role:'front',name:'Перед',primitive:{type:'rectangle',width:300,height:'p_length_mm'}},
  {role:'collar',name:'Воротник',primitive:{type:'rectangle',width:250,height:'p_collar_height_mm'},translate:[400,0]}],assembly_groups:[['front'],['collar']]});
 let handler,round=0,reviews=0;const reviewedHeights=[],generatorPrompts=[];
 const client={getSession:async()=>({sharing:true}),streamResponse:async options=>{
  if(options.designReview){
   reviews++;assert.equal(options.webSearch,false);assert.equal(options.input.length,1);assert.equal(options.input[0].content.filter(p=>p.type==='input_image').length,2);
   const text=options.input[0].content[0].text,payload=JSON.parse(text.slice(text.indexOf('{'))),height=payload.measurements.pieces.find(p=>p.role==='collar').seam_bounds_mm.height;reviewedHeights.push(height);
   return {text:JSON.stringify({requirements:[{id:'collar',status:height===40?'passed':'failed',basis:'2d',evidence:{roles:['collar'],metrics:['collar.seam_bounds_mm.height'],reference_ids:[reference.id]},message:height===40?'Высота воротника соответствует40мм.':'Воротник высотой100мм вместо40мм.',...(height!==40?{suggested_parameters:{collar_height_mm:40}}:{})}]})};
  }
  generatorPrompts.push(structuredClone({input:options.input}));let response;
  if(round++===0)response={tools:[{action:'save_pattern_work_order',args:{name:'Куртка',brief:'Воротник-стойка40мм по референсу; перед600мм',required_roles:['front','collar']}}]};
  else if(round===2){const order=work.orders({stores:runtime.stores,runtime}).active();response={tools:[{action:'save_design_spec',args:{order_id:order.id,expected_order_revision:1,requirements:[{id:'collar',kind:'collar',description:'Воротник-стойка40мм по референсу',required:true,origin:'observed',reference_ids:[reference.id]}]}}]};}
  else if(round===3){const spec=specs.current({stores:runtime.stores,runtime}).spec;response={tools:[{action:'save_design_bindings',args:{spec_id:spec.id,spec_fingerprint:spec.fingerprint,expected_revision:0,bindings:[{requirement_id:'collar',state:'mapped',roles:['collar'],parameters:['collar_height_mm']}]}}]};}
  else response={tools:[{action:'create_pattern_design',args:{design:design(round===4?100:40)}}]};
  return {text:JSON.stringify(response)};
 }};
 const context=vm.createContext({require:createRequire(path.join(appDir,'main.cjs')),...runtime.stores,projectRuntime:runtime,client,nativeImage,BrowserWindow:require('../helpers/test-preview-renderer.cjs').PreviewWindow,commandValidation:require('../../app/command-validation.cjs'),fs,path,os:{tmpdir:()=>folder},profileInstructions:()=>'',semanticJobs:new Map(),pendingJob:null,creatingChat:false,bridgeState:()=>({connected:true,session:'bridge',version:3}),ipcMain:{handle:(_,fn)=>handler=fn}});
 const script=fs.readFileSync(path.join(appDir,'main.cjs'),'utf8');vm.runInContext(script.slice(script.indexOf(' async function prepareJob('),script.indexOf(' const win=new BrowserWindow')),context);
 const before=fs.readFileSync(profiles.file,'utf8');
 const job=await handler({},'create',{text:'Создай по референсу воротник-стойку40мм и перед600мм',references:[reference.id],model:'synthetic',project_session:runtime.state.session_id});
 assert(job.garment,JSON.stringify(job));assert.deepEqual(reviewedHeights,[100,40]);assert.equal(reviews,2);
 assert.equal(job.garment.parameters.collar_height_mm,40);assert.equal(job.garment.parameters.length_mm,600);
 assert.equal(job.garment.design_review.status,'model_assessed');assert.equal(job.garment.design_review.report[0].status,'passed');
 assert(generatorPrompts.at(-1).input.some(row=>String(row.content).includes('design_mismatch')&&String(row.content).includes('collar_height_mm')));
 assert.equal(fs.readFileSync(profiles.file,'utf8'),before);assert.equal(runtime.stores.garments.data.garments.length,0);
 const queued=fs.readFileSync(path.join(folder,'clo_ai_job.json'),'utf8');
 await assert.rejects(context.prepareJob({text:'Создай воротник'},generatorPrompts[0].input,{stores:runtime.stores,ticket:runtime.ticket(),current_user_text:'Создай воротник',design_reference_ids:[reference.id],operation_id:'direct',authorizedSpec:{tools:[{action:'create_pattern_design',args:{design:design(100)}}]},ensureCurrent:async()=>{}}),error=>error.code==='design_review_failed');
 assert.equal(reviews,3);
 assert.equal(fs.readFileSync(path.join(folder,'clo_ai_job.json'),'utf8'),queued,'A direct command without a current successful review cannot replace queued work');
});
