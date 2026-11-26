const testWorkspace = require('../helpers/test-workspace.cjs');
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const tools=require('../../app/tailoring-tools.cjs'),policy=require('../../app/command-validation.cjs'),knowledge=require('../../app/tailor-knowledge.cjs');
const noop=()=>{};
async function setup(){const folder=testWorkspace.create('tailoring-tools-'),{GarmentStore}=require('../../app/garment-store.cjs'),{BodyProfiles}=require('../../app/body-profiles.cjs'),profiles=new BodyProfiles(path.join(folder,'profiles.json'));profiles.create({name:'Проверка',metadata:{sex:'female'}});const garments=new GarmentStore(path.join(folder,'garments.json'));
 const design={version:1,name:'Проверка локальной правки',category:'test',parameters:{back_height_mm:300,front_width_mm:200,global_height_mm:400,curve_mm:20},measurements:[],pieces:[{role:'back',name:'Спинка',primitive:{type:'rectangle',width:200,height:'p_back_height_mm+p_global_height_mm-400'}},{role:'front',name:'Перед',points:{a:[0,0],b:['p_front_width_mm',0],c:['p_front_width_mm','p_global_height_mm'],d:[0,'p_global_height_mm'],cp_one:[50,'p_curve_mm'],cp_two:[150,'p_curve_mm']},segments:[{name:'top',type:'cubic',from:'a',to:'b',controls:['cp_one','cp_two']},{name:'right',type:'line',from:'b',to:'c'},{name:'bottom',type:'line',from:'c',to:'d'},{name:'left',type:'line',from:'d',to:'a'}],seams:{bottom:[2]},translate:['500+p_back_height_mm',0]}],relations:[{a:{piece:'back',seam:'bottom'},b:{piece:'front',seam:'bottom'}}]};
 const job=await garments.buildDesign({design},profiles);garments.commit(job,{patterns:job.patterns.map((p,i)=>({clo_pattern_id:i+1,pattern_index:i,fingerprint:'native-'+i}))});return {folder,stores:{garments,profiles},runtime:{assertGarment:q=>garments.find(q)}};
}
test('combined retrieval actually finds tailoring material and preserves both providers and read tools',()=>{
 const result=require('../../app/construction-references.cjs').search('На спинке тянет, перед подходит',{limit:4});assert.equal(result.action,'search_construction_references');assert(result.results.some(r=>r.provider==='tailor-dressmaker'&&r.read_tool==='read_tailoring_knowledge'));assert(result.results.some(r=>r.provider==='pattern-making'&&r.read_tool==='read_patternmaking_knowledge'));assert.equal(result.fit_verified,false);assert.equal(result.sewing_ready,false);
});
test('reference retrieval degrades to the other source without disabling construction',()=>{
 const before=knowledge.search;knowledge.search=()=>{throw Error('Источник недоступен');};try{const r=require('../../app/construction-references.cjs').search('юбка',{limit:4});assert(r.results.length>0);assert(r.results.some(x=>x.provider==='pattern-making'));assert(r.results.every(x=>x.provider!=='tailor-dressmaker'));assert(r.warnings.some(w=>w.provider==='tailor-dressmaker'));}finally{knowledge.search=before;}
});
test('strict expert tools reject paths, code, extra flags and destructive commands',()=>{
 for(const tool of [{action:'read_tailoring_knowledge',args:{id:'../../secret'}},{action:'search_tailoring_knowledge',args:{query:'ткань',limit:0}},{action:'assess_garment_fit',args:{query:'selected',execute:true}},{action:'assess_alteration_feasibility',args:{required_increase_mm:20,edges:[],execute:true}},{action:'preview_local_pattern_change',args:{query:'selected',parameter:'width_mm',delta_mm:10,value_mm:20}},{action:'preview_local_pattern_change',args:{query:'selected',parameter:'width_mm',delta_mm:10,target_roles:['front','front']}}])assert.throws(()=>policy.tool(tool));
 policy.tool({action:'assess_garment_fit',args:{query:'selected',observations:[{kind:'pull',region:'back',source:'image'}]}});let ran=false;assert.throws(()=>policy.tool({action:'search_tailoring_knowledge',get args(){ran=true;return {};}}));assert.equal(ran,false);
});
test('assessment and physical edge calculation are inert data and do not change a project',async()=>{
 const context=await setup(),g=context.stores.garments.find('selected'),before=fs.readFileSync(context.stores.garments.file,'utf8'),profile=fs.readFileSync(context.stores.profiles.file,'utf8');
 const r=await tools.read({action:'assess_garment_fit',args:{query:g.id,observations:[{kind:'pull',region:'back',source:'image'}],fabric:{type:'knit',source:'unknown'}}},context);assert.equal(r.fit_verified,false);assert.equal(r.sewing_ready,false);assert.equal(r.needs_input,undefined);assert(!JSON.stringify(r).includes('9.525'));
 const a=await tools.read({action:'assess_alteration_feasibility',args:{required_increase_mm:38.1,edges:['left_front','left_back','right_front','right_back'].map(id=>({id,available_mm:15.875,retain_mm:6}))}},context);assert.equal(a.measured_release_capacity_mm,39.5);assert.equal(a.apply_authorized,false);assert.equal(fs.readFileSync(context.stores.garments.file,'utf8'),before);assert.equal(fs.readFileSync(context.stores.profiles.file,'utf8'),profile);
});
test('preview verifies a local change while ignoring layout translation and preserving named parameters',async()=>{
 const context=await setup(),before=fs.readFileSync(context.stores.garments.file,'utf8');const r=await tools.read({action:'preview_local_pattern_change',args:{query:'selected',parameter:'back_height_mm',delta_mm:50,preserve_parameters:['front_width_mm','global_height_mm'],target_roles:['back']}},context);assert.equal(r.valid,true,JSON.stringify(r));assert.deepEqual(r.changed_roles,['back']);assert.equal(r.clo_changed,false);assert.equal(r.proposed_command.action,'revise_pattern_design');assert.equal(fs.readFileSync(context.stores.garments.file,'utf8'),before);
});
test('preview rejects coupled changes and protected values instead of silently resizing other pieces',async()=>{
 const context=await setup();for(const args of [{parameter:'global_height_mm',delta_mm:50,target_roles:['back']},{parameter:'curve_mm',delta_mm:5,target_roles:['back']},{parameter:'back_height_mm',delta_mm:50,preserve_parameters:['back_height_mm']}]){const r=await tools.read({action:'preview_local_pattern_change',args:{query:'selected',...args}},context);assert.equal(r.valid,false,JSON.stringify(r));assert.equal(r.proposed_command,null);assert(r.outside_target_roles.length||r.violated_parameters.length);}
});
test('2D target and stored requirements protect the exact revision offered by the local preview',async()=>{
 const context=await setup(),store=context.stores.garments,g=store.find('selected');
 context.turn={ticket:{project_id:'fit-project'}};
 const target_check={id:'back-length',role:'back',kind:'height',target_mm:350,tolerance_mm:.2};
 const args={query:g.id,parameter:'back_height_mm',delta_mm:50,target_roles:['back'],target_check};
 const r=await tools.preview(args,context);
 assert.equal(r.valid,true);assert.equal(r.target_check.basis,'computed_2d');
 assert.equal(r.target_check.before_mm,300);assert.equal(r.target_check.after_mm,350);
 const candidate=await store.buildDesign(r.proposed_command.args,context.stores.profiles,true);
 assert.equal(tools.guardLocalChange(candidate.garment,context).allows_construction,true);
 const differentFormula=structuredClone(candidate.garment);
 differentFormula.pattern_design.pieces[0].primitive.height='350';
 assert.equal(tools.guardLocalChange(differentFormula,context).allows_construction,false);
 const other=await store.buildDesign({query:g.id,parameters:{back_height_mm:350,curve_mm:21}},context.stores.profiles,true);
 assert.equal(tools.guardLocalChange(other.garment,context).allows_construction,false);
 const missed=await tools.preview({...args,delta_mm:40},context);
 assert.equal(missed.target_check.status,'failed');assert.equal(missed.proposed_command,null);
 assert.equal(tools.guardLocalChange(candidate.garment,context).allows_construction,false);
 const orders=require('../../app/garment-patternmaking-tools.cjs').orders(context);
 const order=orders.save({name:'Длина спинки',brief:'Сохранить длину спинки',required_roles:['back','front'],
  finished_checks:[{...target_check,target_mm:300}]}).order;
 orders.bind({id:order.id,garment:g,native_confirmed:true});
 const blocked=await tools.preview(args,context);
 assert.equal(blocked.target_check.status,'passed');assert.equal(blocked.valid,false);
 assert.deepEqual(blocked.requirements.work_order.failed_checks,['back-length']);
});
test('before and after fitting measurements use two committed versions and one matching scene',async()=>{
 const context=await setup(),store=context.stores.garments,g=store.find('selected');
 const fit_scene={material_id:'swatch-1',avatar_id:'figure-1',pose_id:'standing'};
 const readFit=(version,kind='physical_fit')=>tools.read({action:'assess_garment_fit',args:{query:g.id,fit_scene,version,kind,
  observations:[{kind:'pull',region:'back',side:'center',source:'measurement',measurement:{value:9,uncertainty:1,unit:'mm',method:'same marked section',reference:'sample measurement A'}}]}},context);
 const baseline=(await readFit(1)).fit_scope;assert.match(baseline.fingerprint,/^[a-f0-9]{64}$/);
 const job=await store.buildDesign({query:g.id,parameters:{back_height_mm:350}},context.stores.profiles,true);
 store.commit(job,{patterns:job.patterns.map((p,i)=>({clo_pattern_id:i+1,pattern_index:i,fingerprint:'revised-'+i}))});
 assert.equal((await readFit(1)).fit_scope.fingerprint,baseline.fingerprint);
 const followup=(await readFit(2)).fit_scope;
 const samples={query:g.id,fit_scene,kind:'physical_fit',
  metric:{id:'back-release',region:'back',side:'center',unit:'mm',method:'same marked section with sample closed',target:0,tolerance:2},
  before:{version:1,fingerprint:baseline.fingerprint,value:9,uncertainty:1,reference:'sample measurement A'},
  after:{version:2,fingerprint:followup.fingerprint,value:1,uncertainty:.5,reference:'sample measurement B'}};
 const compare=args=>tools.read({action:'compare_garment_fit',args},context);
 const bytes=fs.readFileSync(store.file,'utf8');
 const result=await compare(samples);
 assert.equal(result.kind,'physical_fit');assert.equal(result.trend,'improved');assert.equal(result.target_status,'within_tolerance');
 assert.equal(result.fit_verified,false);assert.equal(result.apply_authorized,false);
 assert.equal((await compare({...samples,after:{...samples.after,value:15}})).trend,'worsened');
 assert.equal((await compare({...samples,kind:'synthetic_drape'})).status,'stale');
 const synthetic1=(await readFit(1,'synthetic_drape')).fit_scope,synthetic2=(await readFit(2,'synthetic_drape')).fit_scope;
 assert.equal((await compare({...samples,kind:'synthetic_drape',
  before:{...samples.before,fingerprint:synthetic1.fingerprint,reference:'simulation A'},
  after:{...samples.after,fingerprint:synthetic2.fingerprint,value:8,uncertainty:2,reference:'simulation B'}})).trend,'indeterminate');
 for(const field of Object.keys(fit_scene))assert.equal((await compare({...samples,fit_scene:{...fit_scene,[field]:'different'}})).status,'stale');
 assert.equal((await compare({...samples,after:{...samples.after,version:3}})).reason,'current_version_changed');
 assert.equal(fs.readFileSync(store.file,'utf8'),bytes);
 const material={properties:{source:{kind:'measured',reference:'swatch-2'},thickness_mm:.9}};
 const cloth=await store.build({query:g.id,material},context.stores.profiles,true);
 store.commit(cloth,{patterns:cloth.patterns.map((p,i)=>({clo_pattern_id:i+1,pattern_index:i,fingerprint:'cloth-'+i}))});
 assert.equal((await compare({...samples,after:{...samples.after,version:3,fingerprint:(await readFit(3)).fit_scope.fingerprint}})).reason,'material_changed');
});
