'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {fingerprint,validateReview,describe,sewingEvidence}=require('../../app/design-review-contract.cjs');
const clone=value=>structuredClone(value);
const rectangle=(w,h)=>[[[0,0],[w,0]],[[w,0],[w,h]],[[w,h],[0,h]],[[0,h],[0,0]]].map(([start,end])=>({start,end}));
function fixture(){
 const spec={id:'spec',fingerprint:'a'.repeat(64),requirements:[{id:'collar',kind:'collar',description:'Воротник-стойка',required:true,origin:'observed',reference_ids:['original']},{id:'lining',kind:'layers',description:'Подкладка неизвестна',required:false,origin:'unknown'}]};
 const manifest={spec_id:spec.id,spec_fingerprint:spec.fingerprint,fingerprint:'b'.repeat(64),bindings:[{requirement_id:'collar',state:'mapped',roles:['collar'],parameters:['height_mm']}]};
 const piece=(role,w,h)=>({id:role+'-random',role,name:role,seam_contour:rectangle(w,h),cut_contour:rectangle(w+10,h+10),seams:{top:[0]},grainline:[[w/2,1],[w/2,h-1]],notches:[{segment:0,t:.5,sewing_id:'random-sew'}],internal_lines:[],cut_quantity:1,allowance_mm:5,construction_version:1});
 const garment={id:'random-garment',name:'Куртка',category:'jacket',method:'parametric_design_v1',version:1,parameters:{height_mm:40,length_mm:600},material:{fabric_index:0},measurement_snapshot:{chest:{value:1000,unit:'mm'}},pieces:[piece('front',300,600),piece('collar',250,40)],sewing_graph:[{id:'random-sew',a:{piece:0,segments:[0]},b:{piece:1,segments:[0]},direction:'reverse',ease_mm:0,tolerance_mm:.2,type:'стачной',alignment:[0,.5,1]}]};
 const value={requirements:[{id:'collar',status:'passed',basis:'2d',evidence:{roles:['collar'],metrics:['collar.seam_bounds_mm.height','collar.seam_lengths_mm.top'],reference_ids:['original']},message:'Контур стойки присутствует и соответствует видимому референсу.'},{id:'lining',status:'unknown',basis:'insufficient',evidence:{roles:[],metrics:[],reference_ids:[]},message:'Подкладка на фото не видна.'}]};
 return {garment,spec,manifest,value,context:{garment,spec,manifest,reference_ids:['original'],preserve_parameters:['length_mm']}};
}
test('review fingerprint ignores random identity and QA metadata but preserves semantic topology',()=>{
 const f=fixture(),hash=fingerprint(f.garment,f.spec,f.manifest),g=clone(f.garment);
 g.id='new-random';g.created_at='later';g.qa_report={at:'later'};for(const p of g.pieces){p.id+='changed';p.construction_version=99;p.notches[0].sewing_id='another';}g.sewing_graph[0].id='another';
 assert.equal(fingerprint(g,f.spec,f.manifest),hash);
 g.pieces.reverse();for(const seam of g.sewing_graph){seam.a.piece=1-seam.a.piece;seam.b.piece=1-seam.b.piece;}
 assert.equal(fingerprint(g,f.spec,f.manifest),hash);
});
test('review fingerprint invalidates changed geometry, input, topology, specification and bindings',()=>{
 const f=fixture(),before=fingerprint(f.garment,f.spec,f.manifest);
 const changes=[g=>g.version++,g=>g.pieces[1].seam_contour[0].end[0]++,g=>g.parameters.height_mm++,g=>g.material.fabric_index++,g=>g.measurement_snapshot.chest.value++,g=>g.sewing_graph[0].direction='same',g=>g.sewing_graph[0].ease_mm=4,g=>g.pieces[1].grainline[0][0]++,g=>g.profile_context={sex:'female'}];
 for(const change of changes){const g=clone(f.garment);change(g);assert.notEqual(fingerprint(g,f.spec,f.manifest),before);}
 const spec=clone(f.spec);spec.fingerprint='c'.repeat(64);const m={...f.manifest,spec_fingerprint:spec.fingerprint};assert.notEqual(fingerprint(f.garment,spec,m),before);
 assert.notEqual(fingerprint(f.garment,f.spec,{...f.manifest,fingerprint:'d'.repeat(64)}),before);
});
test('review cites current sewing evidence and withholds QA measurements for stale endpoints',()=>{
 const f=fixture(),{garment:g}=f,[edge]=g.sewing_graph;
 g.pieces[1].seam_contour=rectangle(300,40);
 g.qa_report={valid:true,assembly:{links:[{id:edge.id,ends:[
  {role:'front',segment_ids:[g.pieces[0].id+'/s0'],length_mm:300},
  {role:'collar',segment_ids:[g.pieces[1].id+'/s0'],length_mm:300}
 ],residual_mm:0,tolerance_mm:.2,passed:true}]}};
 assert.equal(sewingEvidence(g)[0].residual_mm,0);
 assert.deepEqual(sewingEvidence(g)[0].a.seam_names,['top']);
 const value=clone(f.value);
 value.requirements[0].evidence.metrics=['sewing_graph.0.residual_mm'];
 assert.doesNotThrow(()=>validateReview(value,f.context));
 edge.a.segments=[1];
 assert.equal(sewingEvidence(g)[0].residual_mm,undefined);
 assert.throws(()=>validateReview(value,f.context),/отсутствующие данные/);
});
test('real registered and developed reference drafts fingerprint absent optional profile metadata consistently',async()=>{
 const path=require('node:path'),workspace=require('../helpers/test-workspace.cjs');
 const folder=workspace.create('review-registered-snapshot-');
 const profiles=new(require('../../app/body-profiles.cjs').BodyProfiles)(path.join(folder,'profiles.json'));
 const garments=new(require('../../app/garment-store.cjs').GarmentStore)(path.join(folder,'garments.json'));
 const context={stores:{profiles,garments},turn:{allowApproximate:true}};
 const commands=[{action:'create_garment',args:{method:'jacket_utility_v1',parameters:{length_mm:700,chest_ease_mm:160,hem_circumference_mm:1160,sleeve_length_mm:500,cuff_circumference_mm:300}}},
  {action:'develop_garment',args:{method:'workwear_zip_jacket_v1',parameters:{},features:[{type:'patch_pocket',host:'front_right',width_mm:80,height_mm:100,y_mm:330}]}}];
 const f=fixture();
 for(const command of commands){
  const first=(await require('../../app/construction-candidate.cjs').build(command,context)).garment;
  const second=(await require('../../app/construction-candidate.cjs').build(command,context)).garment;
  assert.equal(first.profile_context.name,undefined);
  assert.notEqual(first.id,second.id);const before=fingerprint(first,f.spec,f.manifest);
  first.profile_context.name=undefined;assert.equal(fingerprint(first,f.spec,f.manifest),before);
  assert.equal(fingerprint(second,f.spec,f.manifest),before);
  const serialized=JSON.parse(JSON.stringify(first));assert.equal(fingerprint(serialized,f.spec,f.manifest),before);
  const changed=clone(command);changed.args.parameters.length_mm=first.parameters.length_mm+10;
  const third=(await require('../../app/construction-candidate.cjs').build(changed,context)).garment;
  assert.notEqual(fingerprint(third,f.spec,f.manifest),before);
 }
});
test('undefined reviewer fields remain invalid while optional snapshot metadata is omitted',()=>{
 const f=fixture();
 f.garment.profile_context={name:undefined,metadata:{optional:undefined}};
 const absent=clone(f.garment);delete absent.profile_context.name;delete absent.profile_context.metadata.optional;
 assert.equal(fingerprint(f.garment,f.spec,f.manifest),fingerprint(absent,f.spec,f.manifest));
 const value=clone(f.value);value.requirements[0].suggested_parameters=undefined;
 assert.throws(()=>validateReview(value,f.context),/Недопустимые данные/);
 value.requirements[0].suggested_parameters={height_mm:undefined};assert.throws(()=>validateReview(value,f.context),/Недопустимые данные/);
});
test('complete passed 2D evidence allows construction while optional unknown does not certify fit',()=>{
 const f=fixture(),before=clone(f.value),report=validateReview(f.value,f.context);
 assert.equal(report.valid,true);assert.equal(report.allows_construction,true);assert.equal(report.visual_design_review,true);assert.equal(report.fit_verified,false);assert.equal(report.sewing_ready,false);assert.equal(report.requirements[1].status,'unknown');assert.deepEqual(f.value,before);
});
test('mandatory mismatch and unknown are actionable failures; 3D claims remain unknown',()=>{
 const f=fixture();f.value.requirements[0]={...f.value.requirements[0],status:'failed',message:'Вместо стойки построена другая форма',suggested_parameters:{height_mm:35}};
 const failed=validateReview(f.value,f.context);assert.equal(failed.valid,false);assert.equal(failed.issues[0].code,'design_mismatch');assert.equal(failed.issues[0].requirement_id,'collar');assert.deepEqual(failed.suggested_parameters,{height_mm:35});assert.equal(failed.proposal_only,true);
 f.value.requirements[0]={...f.value.requirements[0],status:'unknown',basis:'requires_3d'};
 const unknown=validateReview(f.value,f.context);assert.equal(unknown.valid,false);assert.equal(unknown.issues[0].code,'design_unassessed');
 f.value.requirements[0].status='passed';assert.throws(()=>validateReview(f.value,f.context),/unknown/);
});
test('missing rows, duplicate rows, invented evidence and empty positive anchors are rejected',()=>{
 const f=fixture();
 for(const mutate of [v=>v.requirements.pop(),v=>v.requirements[1]=clone(v.requirements[0]),v=>v.requirements[0].id='foreign',v=>v.requirements[0].evidence.roles=['missing'],v=>v.requirements[0].evidence.metrics=['collar.area_mm2'],v=>v.requirements[0].evidence.reference_ids=['foreign'],v=>v.requirements[0].evidence={roles:[],metrics:[],reference_ids:['original']},v=>v.native_approved=true,v=>v.requirements[0].status='done']){
  const value=clone(f.value);mutate(value);assert.throws(()=>validateReview(value,f.context));
 }
});
test('observed passes require the original supplied reference and unknown features cannot pass',()=>{
 const f=fixture();f.value.requirements[0].evidence.reference_ids=[];assert.throws(()=>validateReview(f.value,f.context),/исходного изображения/);
 f.value.requirements[0].evidence.reference_ids=['original'];assert.throws(()=>validateReview(f.value,{...f.context,reference_ids:[]}),/отсутствующие/);
 f.spec.requirements[0].origin='unknown';assert.throws(()=>validateReview(f.value,f.context),/2D/);
});
test('omitted original requests block approval even when every known requirement passed',()=>{
 const f=fixture();f.value.brief_issues=[{source:'user_text',message:'В исходном запросе нужны два кармана; спецификация и результат их пропустили.',reference_ids:[]}];
 const report=validateReview(f.value,f.context);assert.equal(report.valid,false);assert.equal(report.allows_construction,false);assert.equal(report.issues[0].code,'brief_mismatch');assert.equal(report.issues[0].field,'brief');assert.equal(report.issues[0].requirement_id,null);
 f.value.brief_issues=[{source:'reference',message:'На исходном фото есть карманы.',reference_ids:['original']}];assert.equal(validateReview(f.value,f.context).valid,false);
});
test('brief omissions require valid original sources and bounded complete issue records',()=>{
 const f=fixture();for(const issue of [
  {source:'reference',message:'Пропуск',reference_ids:['invented']},
  {source:'reference',message:'Пропуск',reference_ids:[]},
  {source:'user_text',message:'Пропуск',reference_ids:['original']},
  {source:'model',message:'Пропуск',reference_ids:[]},
  {source:'user_text',message:'x'.repeat(1001),reference_ids:[]},
  {source:'user_text',message:'Пропуск'},
 ]){const v=clone(f.value);v.brief_issues=[issue];assert.throws(()=>validateReview(v,f.context));}
 const v=clone(f.value);v.brief_issues=Array.from({length:17},()=>({source:'user_text',message:'Пропуск',reference_ids:[]}));assert.throws(()=>validateReview(v,f.context));
 for(const invalid of [null,false,0,'']){const value=clone(f.value);value.brief_issues=invalid;assert.throws(()=>validateReview(value,f.context));}
});
test('suggestions are limited to the requirement parameters and cannot alter protected inputs',()=>{
 const f=fixture();f.value.requirements[0].status='failed';
 for(const params of [{length_mm:700},{new_parameter:1},{height_mm:Infinity},{height_mm:10001},{height_mm:false}]){const value=clone(f.value);value.requirements[0].suggested_parameters=params;assert.throws(()=>validateReview(value,f.context));}
 const value=clone(f.value);value.requirements[0].suggested_parameters={height_mm:42};assert.throws(()=>validateReview(value,{...f.context,preserve_parameters:['height_mm']}),/защищённая/);
});
test('executable/getter/custom prototype payloads are rejected without execution',()=>{
 const f=fixture();let accessed=false;const value=clone(f.value);Object.defineProperty(value.requirements[0],'message',{get(){accessed=true;return 'bad';}});assert.throws(()=>validateReview(value,f.context));assert.equal(accessed,false);
 const inherited=clone(f.value);Object.setPrototypeOf(inherited.requirements,{extra:true});assert.throws(()=>validateReview(inherited,f.context));
 const unknown=clone(f.value);Object.defineProperty(unknown.requirements[0],'execute',{value:true});assert.throws(()=>validateReview(unknown,f.context));
 const g=clone(f.garment);Object.defineProperty(g.pieces[0],'seam_contour',{get(){accessed=true;return [];}});assert.throws(()=>fingerprint(g,f.spec,f.manifest));assert.equal(accessed,false);
 assert(describe().instructions.includes('never passed'));
});
