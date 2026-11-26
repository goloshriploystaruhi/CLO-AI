'use strict';
const workspace=require('../helpers/test-workspace.cjs');
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const tools=require('../../app/design-bindings-tools.cjs'),specs=require('../../app/design-spec-tools.cjs'),work=require('../../app/garment-patternmaking-tools.cjs'),construction=require('../../app/construction-tools.cjs');
async function fixture(){
 const folder=workspace.create('intent-bindings-flow-'),profiles=new(require('../../app/body-profiles.cjs').BodyProfiles)(path.join(folder,'profiles.json'));
 profiles.create({name:'Synthetic'});
 const garments=new(require('../../app/garment-store.cjs').GarmentStore)(path.join(folder,'garments.json'));
 const context={stores:{profiles,garments},turn:{ticket:{project_id:'synthetic-project'},current_user_text:'Создай перед и два кармана',construction_context_writable:true},runtime:{state:{project_id:'synthetic-project'}}};
 const order=work.orders(context).save({name:'Synthetic pieces',brief:'Перед и два кармана',required_roles:['front'],finished_checks:[{id:'pocket-height',role:'pocket_left',kind:'height',target_mm:100,tolerance_mm:.1}]}).order;
 const spec=(await specs.read({action:'save_design_spec',args:{order_id:order.id,expected_order_revision:1,requirements:[{id:'pockets',kind:'pocket',description:'Два кармана',required:true,origin:'user_specified'}]}},context)).spec;
 const binding={spec_id:spec.id,spec_fingerprint:spec.fingerprint,expected_revision:0,bindings:[{requirement_id:'pockets',state:'mapped',roles:['pocket_left','pocket_right'],parameters:['pocket_width_mm'],checks:['pocket-height']}]};
 const design={version:1,name:'Synthetic panels',category:'custom',parameters:{pocket_width_mm:100},measurements:[],pieces:[
  {role:'front',name:'Front',primitive:{type:'rectangle',width:300,height:400}},
  ...['pocket_left','pocket_right'].map(role=>({role,name:role,primitive:{type:'rectangle',width:'p_pocket_width_mm',height:100}}))],assembly_groups:[['front'],['pocket_left'],['pocket_right']]};
 return {folder,profiles,garments,context,order,spec,binding,design,trial:d=>construction.trial({action:'create_pattern_design',args:{design:d}},context)};
}
test('real geometry trial blocks missing bindings and a missing second pocket even when mathematical QA passes',async()=>{
 const f=await fixture(),before=fs.readFileSync(f.profiles.file,'utf8');
 let report=await f.trial(f.design);assert.equal(report.valid,false);assert.equal(report.design_bindings.issues[0].code,'DESIGN_BINDINGS_MISSING');assert.equal(report.qa_report.valid,true);
 await tools.read({action:'save_design_bindings',args:f.binding},f.context);
 report=await f.trial(f.design);assert.equal(report.valid,true);assert.equal(report.design_bindings.design_verified,false);
 const partial=structuredClone(f.design);partial.pieces.pop();partial.assembly_groups.pop();
 report=await f.trial(partial);assert.equal(report.qa_report.valid,true);assert.equal(report.valid,false);assert(report.issues.some(i=>i.code==='missing_roles'&&i.requirement_id==='pockets'));
 assert.equal(fs.readFileSync(f.profiles.file,'utf8'),before);assert.equal(f.garments.data.garments.length,0);
});
test('applied requirements survive local changes, cannot weaken their mapping or fall back to legacy',async()=>{
 const f=await fixture();await tools.read({action:'save_design_bindings',args:f.binding},f.context);
 const g=(await f.garments.buildDesign({design:f.design},f.profiles)).garment;
 const report=tools.guard(f.context,g,work.guard(f.context,g));assert(report.valid);g.design_bindings=report.artifact;g.bindings=[];
 f.garments.data.garments=[g];
 const edit=await construction.trial({action:'revise_pattern_design',args:{query:g.id,parameters:{pocket_width_mm:120}}},f.context);assert.equal(edit.valid,true);assert.equal(edit.design_bindings.spec_id,f.spec.id);
 await tools.read({action:'save_design_bindings',args:{...f.binding,expected_revision:1,bindings:[{requirement_id:'pockets',state:'mapped',roles:['front']}]}},f.context);
 assert.equal(tools.guard(f.context,g,work.guard(f.context,g)).issues[0].code,'DESIGN_BINDING_WEAKENED');
 const next=work.orders(f.context).save({name:'Changed brief',brief:'Другая задача',required_roles:['front']}).order;f.context.turn.work_order_id=next.id;
 assert.equal(tools.guard(f.context,g,{order_id:next.id}).issues[0].code,'DESIGN_BRIEF_REVISION_REQUIRED');
 f.context.turn.work_order_quote=f.context.turn.current_user_text;
 assert.equal(tools.guard(f.context,g,{order_id:next.id}).issues[0].code,'DESIGN_SPEC_MISSING');
});
test('unsupported operations and stale specifications return actionable blockers; legacy remains explicit',async()=>{
 const f=await fixture();await tools.read({action:'save_design_bindings',args:{...f.binding,bindings:[{requirement_id:'pockets',state:'unsupported',reason:'Нет операции нужного кармана'}]}},f.context);
 const report=await f.trial(f.design);assert.equal(report.valid,false);assert(report.issues.some(i=>i.code==='unsupported_requirement'&&i.message.includes('операции')));
 work.orders(f.context).save({id:f.order.id,expected_revision:1,closure:'Без застёжки'});
 assert.equal((await f.trial(f.design)).design_bindings.issues[0].code,'DESIGN_SPEC_STALE');
 const folder=workspace.create('legacy-bindings-'),context={stores:{garments:{file:path.join(folder,'garments.json'),data:{garments:[]}}},turn:{ticket:{project_id:'legacy'}}};
 const legacy=tools.guard(context,{id:'old',pieces:[]},null);assert.equal(legacy.mode,'legacy');assert.equal(legacy.allows_construction,true);assert.equal(legacy.design_verified,false);
});
test('binding tools use normal strict command routes and preserve discussion, scope and version guards',async()=>{
 const f=await fixture(),validation=require('../../app/command-validation.cjs');
 validation.tool({action:'save_design_bindings',args:f.binding});
 for(const tool of [{action:'save_design_bindings',args:{...f.binding,approve:true}},{action:'read_design_bindings',args:{file:'other'}},{action:'check_design_bindings',args:{}}])assert.throws(()=>validation.tool(tool));
 f.context.turn.construction_context_writable=false;
 await assert.rejects(tools.read({action:'save_design_bindings',args:f.binding},f.context),/Обсуждение/);
 f.context.turn.construction_context_writable=true;
 await require('../../app/agent-tools.cjs').read({action:'save_design_bindings',args:f.binding},f.context);
 const loaded=await require('../../app/agent-tools.cjs').read({action:'read_design_bindings',args:{}},f.context);assert.equal(loaded.manifest.revision,1);assert.equal(loaded.spec_current,true);
 assert(require('../../app/construction-agent.cjs').readOnly.has('read_design_bindings'));
 await assert.rejects(tools.read({action:'save_design_bindings',args:f.binding},f.context),/Версия/);
 assert.equal(tools.current(f.context).bindings.manifest.spec_id,f.spec.id);
});
