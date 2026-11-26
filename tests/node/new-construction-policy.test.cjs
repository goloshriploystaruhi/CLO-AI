'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const workspace=require('../helpers/test-workspace.cjs'),policy=require('../../app/new-construction-policy.cjs');
async function fixture(){
 const base=workspace.create('creation-policy-'),profiles=new(require('../../app/body-profiles.cjs').BodyProfiles)(path.join(base,'profiles.json'));profiles.create({name:'Synthetic'});
 const garments=new(require('../../app/garment-store.cjs').GarmentStore)(path.join(base,'garments.json'));
 const context={stores:{profiles,garments},runtime:{state:{project_id:'p'}},turn:{current_user_text:'Создай прямоугольник100на200мм',design_reference_ids:[],construction_context_writable:true}};
 const result=await require('../../app/construction-candidate.cjs').build({action:'create_pattern_design',args:{design:{version:1,name:'Панель',category:'custom',parameters:{width_mm:100},measurements:[],pieces:[{role:'front',name:'Перед',primitive:{type:'rectangle',width:'p_width_mm',height:200}}]}}},context);
 return {context,g:result.garment};
}
test('new candidates require saved intent and bindings while planning and reads remain available',async()=>{
 const {context,g}=await fixture();assert.equal(policy.guardCandidate(g,context).allows_construction,false);
 const order=require('../../app/garment-patternmaking-tools.cjs').orders(context).save({name:'Панель',brief:context.turn.current_user_text,required_roles:['front']}).order;
 assert.equal(policy.guardCandidate(g,context).workflow_required,true);
 const spec=(await require('../../app/design-spec-tools.cjs').read({action:'save_design_spec',args:{order_id:order.id,expected_order_revision:1,requirements:[{id:'outline',kind:'silhouette',description:'Прямоугольник100на200мм',required:true,origin:'user_specified'}]}},context)).spec;
 assert.equal(policy.guardCandidate(g,context).allows_construction,false);
 await require('../../app/design-bindings-tools.cjs').read({action:'save_design_bindings',args:{spec_id:spec.id,spec_fingerprint:spec.fingerprint,expected_revision:0,bindings:[{requirement_id:'outline',state:'mapped',roles:['front'],parameters:['width_mm']}]}},context);
 assert.equal(policy.guardCandidate(g,context).allows_construction,true);
 for(const action of ['plan_garment','get_body_profile','trial_pattern_design','create_garment'])assert.equal(policy.checkTool({action},context),null);
});
test('existing registered garments retain explicit legacy compatibility; changing ID cannot create a legacy exemption',async()=>{
 const {context,g}=await fixture();context.stores.garments.data.garments.push(g);
 assert.equal(policy.guardCandidate(g,context).mode,'legacy_existing');assert.equal(policy.guardCandidate(g,context).allows_construction,true);
 assert.equal(policy.guardCandidate({...g,id:'new-id'},context).allows_construction,false);
});
test('all legacy new-create envelopes are rejected and expose a concrete tracked workflow',()=>{
 for(const tool of [{action:'create_parametric_piece'},{action:'create_linked_set'},{action:'create_draft_piece'},{action:'legacy_pattern_output'},{patterns:[]}]){
  const result=policy.checkTool(tool);assert.equal(result.allows_construction,false);assert.equal(result.workflow_required,true);assert(result.next_actions.includes('save_design_spec'));
 }
});
test('an unnamed approximate profile remains serializable without inventing a person name',()=>{
 const value=require('../../app/profile-context.cjs').context({id:'reference-draft',measurements:{}});
 assert.equal(Object.hasOwn(value,'name'),false);assert.deepEqual(value,JSON.parse(JSON.stringify(value)));assert.equal(value.sex,'unspecified');
});
