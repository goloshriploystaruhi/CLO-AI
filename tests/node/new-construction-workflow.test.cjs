'use strict';
const appDir=require('node:path').resolve(__dirname,'../../app');

const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),{createRequire}=require('node:module');
const workspace=require('../helpers/test-workspace.cjs');
function fixture(){
 const folder=workspace.create('new-flow-main-'),profiles=new(require('../../app/body-profiles.cjs').BodyProfiles)(path.join(folder,'profiles.json'));profiles.create({name:'Synthetic'});
 const runtime=new(require('../../app/project-context.cjs').ProjectContexts)({directory:folder,profiles});
 let parts=[];const snapshot=()=>({available:true,document_id:'doc',generation:1,name:'Synthetic',path:'C:/synthetic.zprj',parts,content_digest:JSON.stringify(parts)});runtime.update(snapshot(),'bridge');runtime.refresh=async()=>runtime.update(snapshot(),'bridge');
 const client={getSession:async()=>{throw Error('Direct command must not bypass into an unrequested model call');},streamResponse:async()=>{throw Error('No critic before saved intent');}};
 const context=vm.createContext({require:createRequire(path.join(appDir,'main.cjs')),...runtime.stores,projectRuntime:runtime,client,BrowserWindow:require('../helpers/test-preview-renderer.cjs').PreviewWindow,commandValidation:require('../../app/command-validation.cjs'),fs,path,os:{tmpdir:()=>folder},profileInstructions:()=>'',semanticJobs:new Map(),pendingJob:null,creatingChat:false,bridgeState:()=>({connected:true,session:'bridge',version:3}),ipcMain:{handle(){}}});
 const source=fs.readFileSync(path.join(appDir,'main.cjs'),'utf8');vm.runInContext(source.slice(source.indexOf(' async function prepareJob('),source.indexOf(' const win=new BrowserWindow')),context);
 const file=path.join(folder,'clo_ai_job.json');fs.writeFileSync(file,'existing queued job');
 const run=spec=>context.prepareJob({text:'Создай панель100на200мм'},[{role:'user',content:'Создай панель100на200мм'}],{stores:runtime.stores,ticket:runtime.ticket(),current_user_text:'Создай панель100на200мм',authorizedSpec:spec,operation_id:'direct',ensureCurrent:async()=>{}});
 return {folder,runtime,context,file,run,setParts(value){parts=value;runtime.update(snapshot(),'bridge');}};
}
test('final main gate rejects direct new primitives and raw patterns without replacing a queued job',async()=>{
 const h=fixture();for(const command of [
  {tools:[{action:'create_parametric_piece',args:{pattern:{type:'rectangle',width_mm:100,height_mm:200}}}]},
  {tools:[{action:'create_linked_set',args:{patterns:[{type:'rectangle',width_mm:100,height_mm:200}],relations:[]}}]},
  {patterns:[{type:'rectangle',width_mm:100,height_mm:200}]}
 ])await assert.rejects(h.run(command),error=>error.code==='NEW_CONSTRUCTION_WORKFLOW_REQUIRED');
 assert.equal(fs.readFileSync(h.file,'utf8'),'existing queued job');assert.equal(h.context.semanticJobs.size,0);assert.equal(h.runtime.stores.garments.data.garments.length,0);
});
test('direct new parametric garment cannot use missing intent as legacy compatibility',async()=>{
 const h=fixture(),design={version:1,name:'Панель',category:'custom',parameters:{},measurements:[],pieces:[{role:'front',name:'Перед',primitive:{type:'rectangle',width:100,height:200}}]};
 await assert.rejects(h.run({tools:[{action:'create_pattern_design',args:{design}}]}),error=>error.code==='NEW_CONSTRUCTION_WORKFLOW_REQUIRED');
 assert.equal(fs.readFileSync(h.file,'utf8'),'existing queued job');assert.equal(h.context.semanticJobs.size,0);
});
test('confirmed legacy pieces can still be revised without pretending to have a new DesignSpec review',async()=>{
 const h=fixture(),piece={id:'legacy-piece',name:'Старая деталь',type:'rectangle',role:'front',version:1,recipe:{type:'rectangle',width_mm:100,height_mm:200},geometry:{parameters:{width_mm:100,height_mm:200},contour:[]},relations:[],clo:{pattern_id:7,fingerprint:'old-shape'}};
 h.runtime.stores.semantics.data.pieces.push(piece);h.runtime.stores.semantics.data.selected=piece.id;h.runtime.stores.semantics.save();h.setParts([{pattern_id:7,name:piece.name,fingerprint:'old-shape'}]);
 const job=await h.run({tools:[{action:'change_pattern_parameter',args:{query:piece.id,parameter:'width_mm',value_mm:150,expected_version:1}}]});
 assert.equal(job.patterns[0].width_mm,150);assert.equal(job.patterns[0].semantic.id,piece.id);assert.equal(job.garment,undefined);assert.equal(h.context.semanticJobs.size,1);assert.equal(piece.recipe.width_mm,100,'The registered original remains unchanged before native confirmation');
});
