'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const workspace=require('../helpers/test-workspace.cjs'),{BodyProfiles}=require('../../app/body-profiles.cjs'),{GarmentStore}=require('../../app/garment-store.cjs'),tools=require('../../app/construction-tools.cjs'),policy=require('../../app/pattern-design-schema.cjs');
const fixture=()=>structuredClone(require('../component-design.json'));
function setup(){const folder=workspace.create('component-design-'),profiles=new BodyProfiles(path.join(folder,'profiles.json')),garments=new GarmentStore(path.join(folder,'garments.json'),{libraryFile:path.join(folder,'library.json')});profiles.create({name:'Синтетический профиль',metadata:{sex:'female'}});return {profiles,garments};}
function commit(store,job){store.commit(job,{patterns:job.patterns.map((p,i)=>({pattern_index:i,clo_pattern_id:100+i,fingerprint:'test-native-'+i}))});}
test('strict component schema rejects cycles, multiple owners, unknown contracts and unsupported fields',()=>{
 policy.validateDesign(fixture());
 const mutations=[d=>d.components.nodes[0].depends_on.push('sleeve'),d=>d.components.nodes[1].roles.push('body'),d=>d.components.interfaces[0].node='sleeve',d=>d.components.connections[0].direction='unknown',d=>d.components.code='run()',d=>d.components.nodes[0].roles=['missing']];
 for(const change of mutations){const d=fixture();change(d);assert.throws(()=>policy.validateDesign(d));}
});
test('AI inspection and parameter editing keep unaffected native targets reusable through the real worker',async()=>{
 const stores=setup(),before=fs.readFileSync(stores.profiles.file,'utf8'),d=fixture();
 const trial=await tools.trial({action:'trial_pattern_design',args:{design:d}},{stores,turn:{}});assert(trial.valid);assert.equal(trial.components.nodes.length,3);assert(!fs.existsSync(stores.garments.file));
 const first=await stores.garments.buildDesign({design:d},stores.profiles);commit(stores.garments,first);
 const context={stores,runtime:{assertGarment:q=>stores.garments.find(q)},turn:{}};
 const info=await tools.read({action:'get_garment_components',args:{query:first.garment.id}},context);assert.equal(info.components.nodes.length,3);assert.equal(info.clo_changed,false);
 const second=await tools.execute({action:'revise_pattern_design',args:{query:first.garment.id,parameters:{pocket_width_mm:95}}},context);
 assert(second.qa_report.valid);assert.equal(second.update_preview.reused,2);assert.equal(second.update_preview.replaced,1);assert.deepEqual(second.garment.pieces.map(p=>p.id),first.garment.pieces.map(p=>p.id));assert.equal(second.garment.parameters.body_width_mm,300);
 assert.equal(fs.readFileSync(stores.profiles.file,'utf8'),before);commit(stores.garments,second);
 const reloaded=new GarmentStore(stores.garments.file);assert.equal(reloaded.find(first.garment.id).components.nodes.length,3);
 const undo=await reloaded.buildDesign({query:first.garment.id,_restore:true},stores.profiles,true);assert.equal(undo.garment.parameters.pocket_width_mm,80);assert(undo.qa_report.valid);
});
test('an incompatible named interface is rejected before any job can be applied',async()=>{
 const stores=setup(),d=fixture();d.pieces[1].primitive.height=100;
 await assert.rejects(stores.garments.buildDesign({design:d},stores.profiles));assert.equal(stores.garments.data.garments.length,0);
});
test('the agent reads component information as data and still preflights a concrete edit',async()=>{
 const stores=setup(),first=await stores.garments.buildDesign({design:fixture()},stores.profiles);commit(stores.garments,first);let calls=0,previews=0;
 const context={stores,runtime:{assertGarment:q=>stores.garments.find(q)},turn:{}};
 const result=await require('../../app/construction-agent.cjs').run({options:{input:[{role:'user',content:'Увеличь ширину дополнительной панели до 95 мм, остальные не меняй'}]},ensureCurrent:async()=>{},request:async o=>{calls++;if(calls===2)assert(o.input.some(m=>String(m.content).includes('pocket_width_mm')));return {text:JSON.stringify({tools:[calls===1?{action:'get_garment_components',args:{query:first.garment.id}}:{action:'revise_pattern_design',args:{query:first.garment.id,parameters:{pocket_width_mm:95}}}]})};},read:t=>tools.read(t,context),preview:t=>{previews++;return tools.trial(t,context);}});
 assert.equal(calls,2);assert.equal(previews,1);assert.equal(JSON.parse(result.text).tools[0].action,'revise_pattern_design');
});
