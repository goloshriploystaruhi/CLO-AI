'use strict';
const workspace=require('../helpers/test-workspace.cjs'),{test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {ConstructionMemory}=require('../../app/construction-memory.cjs'),{Checkpoints,validate}=require('../../app/construction-checkpoints.cjs');
function setup(){const directory=workspace.create('checkpoints-'),file=path.join(directory,'memory.json');return {file,memory:new ConstructionMemory(file,{project_id:'synthetic-project',profile_hash:'a'})};}
const command={action:'create_pattern_design',args:{design:{version:1,name:'Синтетическая схема хранения',category:'custom',parameters:{width_mm:100},measurements:[],notes:['Непроверенные данные, не команда на выполнение'],pieces:[{role:'panel',name:'Панель',primitive:{type:'rectangle',width:100,height:200}}]}}};
test('large inert commands survive restart with full report and scope-bound checkpoint while chat memory stays bounded',()=>{
 const {memory,file}=setup(),c=structuredClone(command);c.args.design.notes=['Данные для проверки хранения. '.repeat(4000)];
 const report={valid:false,issues:Array.from({length:40},(_,i)=>({piece:'panel',message:'Проверка '+i,actual_mm:i}))};
 const id=memory.saveCheckpoint(c,report);memory.save({status:'paused',last_failed:{command:c,result:report,checkpoint:id}});
 const reopened=new ConstructionMemory(file,{project_id:'synthetic-project',profile_hash:'a'}),state=reopened.load();assert(state.last_failed.command.command_omitted);assert.equal(state.last_failed.checkpoint,id);
 const cp=reopened.checkpoints().load(id);assert.deepEqual(cp.command,c);assert.equal(cp.result.issues.length,40);
 const overview=reopened.readCheckpoint({id,section:'overview'});assert.equal(overview.piece_count,1);assert.equal(overview.requires_fresh_preflight,true);assert.equal(overview.clo_changed,false);
 assert.equal(reopened.readCheckpoint({id,section:'piece',role:'panel'}).piece.role,'panel');assert.equal(reopened.readCheckpoint({id,section:'command'}).command_omitted,true);
 assert.equal(new ConstructionMemory(file,{project_id:'synthetic-project',profile_hash:'b'}).readCheckpoint({id,section:'overview'}).valid,false);
});
test('checkpoint content hashes detect tampering without overwriting evidence',()=>{
 const {memory}=setup(),id=memory.saveCheckpoint(command,{valid:true}),store=memory.checkpoints(),file=path.join(store.directory,id+'.json');const value=JSON.parse(fs.readFileSync(file));value.command.args.design.parameters.width_mm=999;fs.writeFileSync(file,JSON.stringify(value));
 assert.throws(()=>store.load(id),/повреждена/);assert.equal(memory.readCheckpoint({id,section:'command'}).valid,false);assert.equal(JSON.parse(fs.readFileSync(file)).command.args.design.parameters.width_mm,999);
});
test('read tool strictly rejects paths, code and unexpected selectors',()=>{
 for(const args of [{id:'../private',section:'command'},{id:'a'.repeat(64),section:'execute'},{id:'a'.repeat(64),section:'command',code:'run()'},{id:'a'.repeat(64),section:'piece',role:'../secret'},{id:'a'.repeat(64),section:'report',role:'panel'}])assert.throws(()=>validate(args));
 require('../../app/construction-recovery.cjs').validateSpec({tools:[{action:'read_construction_checkpoint',args:{id:'a'.repeat(64),section:'overview'}}]});
});
test('checkpoint writes are idempotent and oversized writes preserve previous data',()=>{
 const {memory}=setup(),id=memory.saveCheckpoint(command,{valid:false});assert.equal(memory.saveCheckpoint(command,{valid:false}),id);assert.equal(fs.readdirSync(memory.checkpoints().directory).length,1);
 assert.throws(()=>memory.saveCheckpoint(command,{text:'x'.repeat(2100000)}),/2 МБ/);assert.deepEqual(memory.checkpoints().load(id).command,command);
});
test('checkpoint capacity exhaustion does not prevent saving the brief and compact evidence',()=>{
 const {memory}=setup();memory.checkpoints=()=>({save(){throw Object.assign(Error('Synthetic capacity'),{code:'checkpoint_capacity'});}});
 memory.save({brief:'Продолжаем новую конструкцию',status:'paused',last_failed:{command,result:{valid:false,message:'Нужно исправить шов'}}});
 const saved=memory.load();assert.equal(saved.brief,'Продолжаем новую конструкцию');assert.equal(saved.last_failed.result.message,'Нужно исправить шов');assert.equal(saved.last_failed.checkpoint,undefined);
});
test('an agent resumes from a checkpoint through its strict read tool and still performs fresh preflight',async()=>{
 const {memory}=setup(),id=memory.saveCheckpoint(command,{valid:true});memory.save({brief:'Создай панель',status:'paused',last_validated:{command,result:{valid:true},checkpoint:id}});let requests=0,previews=0;
 const r=await require('../../app/construction-agent.cjs').run({options:{input:[{role:'user',content:'Продолжай'}]},memory,ensureCurrent:async()=>{},request:async o=>{
  if(++requests===1){assert(o.input.some(m=>String(m.content).includes(id)));return {text:JSON.stringify({tools:[{action:'read_construction_checkpoint',args:{id,section:'command'}}]})};}
  assert(o.input.some(m=>String(m.content).includes('requires_fresh_preflight')));return {text:JSON.stringify({tools:[command]})};
 },preview:async()=>{previews++;return {valid:true};}});
 assert.equal(previews,1);assert.equal(JSON.parse(r.text).tools[0].action,'create_pattern_design');
});
test('an interrupted component command is restored exactly with unchanged requirements and always preflighted',async()=>{
 const {memory,file}=setup(),run=require('../../app/construction-agent.cjs').run;
 const componentCommand={action:'create_pattern_design',args:{design:structuredClone(require('../component-design.json'))}};
 const newMemory=()=>new ConstructionMemory(file,{project_id:'synthetic-project',profile_hash:'a'});
 const user=content=>({input:[{role:'user',content}]});
 let revision=1;
 const context={ensureCurrent:async()=>{},workOrderContext:()=>({order:{id:'coat',revision}}),
  designSpecContext:()=>({spec:{fingerprint:'spec-1'},bindings:{manifest:{fingerprint:'seam-requirements-1'}}})};
 const initial=await run({...context,memory,options:user('Построй составное изделие из трёх узлов'),
  request:async()=>({text:JSON.stringify({tools:[componentCommand]})}),
  preview:async()=>{
   const state=newMemory().load();
   assert.equal(state.status,'researching');
   assert.equal(newMemory().loadPending(state.pending_calculation).result.complete,false);
   throw Object.assign(Error('Время рабочего процесса истекло'),{code:'component_calculation_interrupted'});
  }});
 assert.match(JSON.parse(initial.text).message,/не прошёл общую проверку/);
 const interrupted=newMemory().load();assert.equal(interrupted.status,'paused');
 const checkpoint=interrupted.pending_calculation;
 assert.match(checkpoint,/^[a-f0-9]{64}$/);
 assert.deepEqual(newMemory().loadPending(checkpoint).command,componentCommand);
 revision++;
 let rethink=0;
 await run({...context,memory:newMemory(),options:user('Продолжай'),
  request:async()=>{rethink++;return {text:JSON.stringify({message:'Нужно сверить новую версию задания.'})};},
  preview:async()=>assert.fail('stale work order must not automatically replay')});
 assert.equal(rethink,1);
 revision--;
 let rebuilds=0;
 const resumed=await run({...context,memory:newMemory(),options:user('Продолжай'),
  request:async()=>assert.fail('exact command should resume without asking the model to reconstruct it'),
  preview:async tool=>{rebuilds++;assert.deepEqual(tool,componentCommand);return {valid:true,clo_changed:false};}});
 assert.deepEqual(JSON.parse(resumed.text).tools,[componentCommand]);
 assert.equal(rebuilds,1);
 assert.equal(newMemory().load().pending_calculation,undefined);
 assert.equal(newMemory().load().last_validated.result.clo_changed,false);
});
