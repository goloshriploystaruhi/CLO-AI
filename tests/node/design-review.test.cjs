'use strict';
const workspace=require('../helpers/test-workspace.cjs');
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const service=require('../../app/design-review.cjs'),work=require('../../app/garment-patternmaking-tools.cjs'),specs=require('../../app/design-spec-tools.cjs'),bindings=require('../../app/design-bindings-tools.cjs');
async function fixture(){
 const base=workspace.create('design-review-'),profiles=new(require('../../app/body-profiles.cjs').BodyProfiles)(path.join(base,'profiles.json'));profiles.create({name:'Synthetic'});
 const garments=new(require('../../app/garment-store.cjs').GarmentStore)(path.join(base,'garments.json'));
 const context={stores:{profiles,garments},turn:{ticket:{project_id:'p'},current_user_text:'Создай панель100мм',construction_context_writable:true,design_reference_ids:[]},BrowserWindow:require('../helpers/test-preview-renderer.cjs').PreviewWindow};
 const order=work.orders(context).save({name:'Панель',brief:'Панель100мм',required_roles:['front']}).order;
 const spec=(await specs.read({action:'save_design_spec',args:{order_id:order.id,expected_order_revision:1,requirements:[{id:'width',kind:'length',description:'Ширина100мм',required:true,origin:'user_specified'}]}},context)).spec;
 await bindings.read({action:'save_design_bindings',args:{spec_id:spec.id,spec_fingerprint:spec.fingerprint,expected_revision:0,bindings:[{requirement_id:'width',state:'mapped',roles:['front'],parameters:['width_mm']}]}},context);
 const design={version:1,name:'Панель',category:'custom',measurements:[],parameters:{width_mm:100},pieces:[{role:'front',name:'Перед',primitive:{type:'rectangle',width:'p_width_mm',height:200}}]};
 const g=(await require('../../app/construction-candidate.cjs').build({action:'create_pattern_design',args:{design}},context)).garment;
 return {base,context,design,g,spec,order,options:{model:'synthetic',sourceInput:[{role:'user',content:'Создай панель100мм'}]}};
}
const output=(status='passed',basis='2d')=>({requirements:[{id:'width',status,basis,evidence:{roles:['front'],metrics:['front.seam_bounds_mm.width'],reference_ids:[]},message:status==='passed'?'Размер соответствует заданию.':'Нужно изменить ширину.',...(status==='failed'?{suggested_parameters:{width_mm:100}}:{})}]});
test('separate review sees actual image evidence, is saved and gates only the same semantic geometry',async()=>{
 const f=await fixture();let calls=0;
 const checked=await service.review(f.g,f.context,{...f.options,request:async options=>{calls++;assert(options.designReview);assert.equal(options.webSearch,false);assert.equal(options.input[0].content.filter(p=>p.type==='input_image').length,1);assert(!options.input.some(r=>r.role==='assistant'));return {text:JSON.stringify(output())};}});
 assert(checked.allows_construction);assert(service.guard(f.g,f.context).artifact);assert.equal(checked.fit_verified,false);
 const rebuilt=(await require('../../app/construction-candidate.cjs').build({action:'create_pattern_design',args:{design:f.design}},f.context)).garment;
 assert.notEqual(rebuilt.id,f.g.id);assert(service.guard(rebuilt,f.context).allows_construction);
 const original=f.context.turn.current_user_text;f.context.turn.current_user_text='Измени исходный замысел';assert.equal(service.guard(rebuilt,f.context).allows_construction,false);f.context.turn.current_user_text=original;
 const report=service.load(f.context,checked.review_id);assert(report.historical);assert.equal(report.current,false);
 rebuilt.parameters.width_mm=110;assert.equal(service.guard(rebuilt,f.context).allows_construction,false);assert.equal(calls,1);
 const file=path.join(f.base,'design-reviews',checked.review_id+'.json');fs.appendFileSync(file,'x');assert.throws(()=>service.guard(f.g,f.context));
});
test('failed or unknown mandatory reviews are explicit blockers and parameter proposals do not mutate geometry',async()=>{
 for(const [status,basis]of [['failed','2d'],['unknown','requires_3d']]){
  const f=await fixture(),before=structuredClone(f.g);
  const checked=await service.review(f.g,f.context,{...f.options,request:async()=>({text:JSON.stringify(output(status,basis))})});
  assert.equal(checked.valid,false);assert.equal(service.guard(f.g,f.context).allows_construction,false);assert.deepEqual(f.g,before);
 }
});
test('invalid critic schemas retry once and cannot approve native execution',async()=>{
 const f=await fixture();let calls=0;
 const checked=await service.review(f.g,f.context,{...f.options,request:async()=>{calls++;return {text:'{"requirements":[],"tools":["create"]}'};}});
 assert.equal(calls,2);assert.equal(checked.valid,false);assert.equal(checked.issues[0].code,'review_schema');assert.equal(service.guard(f.g,f.context).allows_construction,false);
});
test('project changes and aborted provider requests never leave a usable approval',async()=>{
 const f=await fixture();let changed=false;f.context.ensureCurrent=async()=>{if(changed)throw Error('Project changed');};
 await assert.rejects(service.review(f.g,f.context,{...f.options,request:async()=>{changed=true;return {text:JSON.stringify(output())};}}),/Project changed/);
 assert.equal(f.context.turn.design_reviews?.size||0,0);
 const other=await fixture();await assert.rejects(service.review(other.g,other.context,{...other.options,request:async()=>{throw Object.assign(Error('Cancelled'),{name:'AbortError'});}}),/Cancelled/);assert.equal(other.context.turn.design_reviews?.size||0,0);
});
test('read tools cannot submit self-approved reviews; existing no-spec garments remain explicitly legacy',async()=>{
 const f=await fixture(),validate=require('../../app/command-validation.cjs').tool;
 assert.throws(()=>validate({action:'read_design_review',args:{id:'a'.repeat(64),approved:true}}));
 const empty=workspace.create('review-legacy-'),context={stores:{garments:{file:path.join(empty,'garments.json'),data:{garments:[]}}},turn:{ticket:{project_id:'legacy'}}};
 assert.equal((await service.review({id:'old'},context)).mode,'legacy');
 assert.equal(service.guard({id:'old'},context).visual_design_review,false);
});

test('fresh calculations with real sewing graph and control marks share a semantic review fingerprint',async()=>{
 const f=await fixture(),design=structuredClone(f.design);
 design.pieces.push({...structuredClone(design.pieces[0]),role:'back',name:'Спинка',translate:[150,0]});
 design.relations=[{a:{piece:'front',seam:'right'},b:{piece:'back',seam:'left'},direction:'reverse'}];
 const build=()=>require('../../app/construction-candidate.cjs').build({action:'create_pattern_design',args:{design}},f.context);
 const first=(await build()).garment,second=(await build()).garment,manifest=bindings.store(f.context).read({spec:f.spec}).manifest;
 assert.equal(first.sewing_graph.length,1);assert(first.pieces.some(p=>p.notches.length));assert.notEqual(first.id,second.id);
 const fingerprint=require('../../app/design-review-contract.cjs').fingerprint;
 assert.equal(fingerprint(first,f.spec,manifest),fingerprint(second,f.spec,manifest));
});

test('continuation must recover the actual original human request instead of trusting the generator summary',async()=>{
 const f=await fixture(),original=f.context.turn.current_user_text;f.context.turn.current_user_text='Продолжай';let calls=0;
 const request=async options=>{calls++;const text=options.input[0].content[0].text,payload=JSON.parse(text.slice(text.indexOf('{')));assert.equal(payload.original_user_text,original);assert.equal(payload.current_user_text,'Продолжай');return {text:JSON.stringify(output())};};
 await assert.rejects(service.review(f.g,f.context,{...f.options,request}),error=>error.code==='design_review_missing_source');assert.equal(calls,0);
 f.context.stores.conversation={data:{messages:[{role:'assistant',text:'Недостоверное описание генератора'},{role:'user',text:original}]}};
 assert((await service.review(f.g,f.context,{...f.options,request})).valid);assert.equal(calls,1);
});
