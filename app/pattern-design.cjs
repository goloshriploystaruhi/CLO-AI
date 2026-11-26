const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawn}=require('node:child_process'),{isDeepStrictEqual}=require('node:util'),{validateDesign}=require('./pattern-design-schema.cjs');
const clone=x=>JSON.parse(JSON.stringify(x));
const recipes=require('../engine/engineering/individual-foundations.json').recipes;
const isIndividual=design=>typeof design?.recipe==='string'&&Object.hasOwn(recipes,design.recipe);
function worker(request,{signal}={}){return new Promise((resolve,reject)=>{
 if(signal?.aborted){reject(signal.reason);return;}
 const executable=require('./python-runtime.cjs').executable(),child=spawn(executable,[path.join(__dirname,'../engine/parametric_design.py')],{windowsHide:true,env:{...process.env,PYTHONIOENCODING:'utf-8'},stdio:['pipe','pipe','pipe']});let out='',err='',settled=false;
 const abort=()=>{child.kill();finish(signal.reason||Error('Расчёт остановлен'));};
 const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);error?reject(error):resolve(value);};
 const timer=setTimeout(()=>{child.kill();finish(Object.assign(Error('Превышено время расчёта новой конструкции'),request.component_cache?{code:'component_calculation_interrupted'}:{}));},45000);
 signal?.addEventListener('abort',abort,{once:true});
 child.stdout.on('data',d=>{out+=d;if(out.length>16000000){child.kill();finish(Error('Конструкция слишком велика'));}});child.stderr.on('data',d=>{err=(err+d).slice(-2000);});child.on('error',finish);child.on('close',()=>{if(settled)return;try{const value=JSON.parse(out);if(value.error)finish(Error(value.error));else finish(null,value);}catch{finish(Error('Не удалось проверить новую конструкцию: '+err));}});child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(request));
});}
async function build(store,{design,query,parameters,_restore=false,approximateConsent=false,signal},profiles,editing=false){
 let previous,profile,assumptions=[];
 if(editing){previous=store.find(query);if(previous.method!=='parametric_design_v1')throw Error('Это изделие использует зарегистрированную основу; измените его обычной командой');
  if(_restore){const last=previous.history.at(-1);if(!last)throw Error('Нет предыдущей версии конструкции');const old=JSON.parse(fs.readFileSync(path.join(path.dirname(store.file),'garments',previous.id,'v'+last.version+'.json'),'utf8'));design=old.pattern_design;profile={id:old.profile_id,name:old.profile_context?.name,metadata:old.profile_context?.metadata||{},measurements:{...old.profile_general_measurements,...old.measurement_snapshot}};}
  else{design=clone(design||previous.pattern_design);if(parameters){for(const key of Object.keys(parameters))if(!Object.hasOwn(design.parameters||{},key)&&key!=='seam_allowance_mm')throw Error('Нет такого параметра конструкции: '+key);if(Object.hasOwn(parameters,'seam_allowance_mm')){design.seam_allowance_mm=parameters.seam_allowance_mm;parameters={...parameters};if(!Object.hasOwn(design.parameters||{},'seam_allowance_mm'))delete parameters.seam_allowance_mm;}design.parameters={...design.parameters,...parameters};}profile={id:previous.profile_id,name:previous.profile_context?.name,metadata:previous.profile_context?.metadata||{},measurements:{...previous.profile_general_measurements,...previous.measurement_snapshot}};}
 }else{validateDesign(design);store.data.draft=null;try{profile=profiles.profile();}catch(error){if((design.measurements||[]).length&&(!approximateConsent||isIndividual(design))){store.data.design_draft={design:clone(design),profile_id:null};store.save();return {needs_input:{missing_profile:true,missing_measurements:design.measurements},message:'Для этой конструкции нужен профиль с указанными мерками. Описание сохранено; продолжим после заполнения.'};}profile={id:(design.measurements||[]).length?'reference-design-draft':'geometry-only',name:'Без антропометрических мерок',metadata:{sex:'unspecified'},measurements:{}};}}
 profile=clone(profile);profile.measurements=profile.measurements||{};
 if(previous&&!_restore){const current=profiles.data.profiles.find(p=>p.id===previous.profile_id);for(const key of design.measurements||[])if(!Object.hasOwn(previous.measurement_snapshot,key)&&current?.measurements?.[key])profile.measurements[key]=clone(current.measurements[key]);}
 if(!isIndividual(design)){
  if(approximateConsent&&!previous){const draft=require('./draft-defaults.cjs').prepareDesign(profile,design);profile=draft.profile;assumptions=draft.assumptions;}
  else assumptions=previous?.assumptions||[];
 }
 validateDesign(design);const definitions=profiles.definitions();for(const id of design.measurements||[]){const d=definitions.find(d=>d.id===id);if(!d||d.hidden_reason==='ambiguous_legacy')throw Error('Нужна однозначная известная мерка: '+id);}
 const prior=previous&&Object.fromEntries(['method','id','version','profile_id','pieces','parameters','history','created_at','components'].map(key=>[key,previous[key]]));
 if(prior)prior.pattern_design=previous.pattern_design&&Object.hasOwn(previous.pattern_design,'production')?{production:true}:{};
 const component_cache=design.components?path.join(path.dirname(store.file),'component-calculations'):undefined;
 const result=await worker({profile,design,previous:prior,component_cache},{signal});
 if(result.needs_input){store.data.design_draft={design:clone(design),profile_id:profile.id,...(editing?{query:previous.id,editing:true}:{})};store.save();const r=result.needs_input,ids=[...(r.missing_measurements||[]),...(r.unverified_measurements||[])];return {...result,message:'Конструкция сохранена. Заполните или проверьте мерки: '+ids.map(id=>definitions.find(d=>d.id===id)?.name||id).join(', ')+'. Значения тела не подставлены автоматически.'};}
 if(result.qa_blocked)return {...result,message:result.message||'Проверка новой конструкции обнаружила ошибки.'};
 if(!result.garment||!result.patterns?.length||result.qa_report?.valid!==true)throw Error('Новая конструкция не получила подтверждения геометрии и сопряжений');
 const g=result.garment;g.pattern_design=clone(design);g.profile_context=require('./profile-context.cjs').context(profile);g.profile_general_measurements=clone(Object.fromEntries(['age','height','weight'].filter(k=>profile.measurements[k]).map(k=>[k,profile.measurements[k]])));result.semantic_edit=true;result.body_snapshot=clone(profile);
 if(assumptions.length){g.approximate=true;g.assumptions=clone(assumptions);result.approximate=true;result.assumptions=clone(assumptions);}
 if(previous){result.replace_targets=previous.bindings.map(b=>({pattern_id:b.pattern_id,fingerprint:b.fingerprint}));result.previous_pieces=clone(previous.pieces);const comparable=p=>{const q=clone(p);delete q.construction_version;q.fabric_index=q.material?.fabric_index;delete q.material;q.notches=q.notches.map(({sewing_id,...n})=>n);return q;},old=new Map(previous.pieces.map(p=>[p.id,p])),ids=new Set(g.pieces.map(p=>p.id)),states=g.pieces.map(p=>!old.has(p.id)?'added':isDeepStrictEqual(comparable(p),comparable(old.get(p.id)))?'reused':'replaced');result.update_preview={replaced:states.filter(s=>s==='replaced').length,reused:states.filter(s=>s==='reused').length,added:states.filter(s=>s==='added').length,removed:previous.pieces.filter(p=>!ids.has(p.id)).length,impact:require('./ui-format.js').changeImpact(g,result.previous_pieces,states)};}
 if(g.components)result.component_summary=require('./component-schema.cjs').summary(g);
 result.preview=g.name+', '+g.pieces.length+' деталей. Геометрия и длины соединений проверены. Новая конструкция требует макета и проверки посадки.';return result;
}
function profileSnapshot(profiles,garments){const s=profiles.snapshot(),needed=new Set([...(garments.data.design_draft?.design?.measurements||[]),...garments.data.garments.flatMap(g=>g.pattern_design?.measurements||[])]);for(const d of s.catalog)if(needed.has(d.id)&&d.hidden_reason!=='ambiguous_legacy'){d.profile_visible=true;delete d.hidden_reason;}return s;}
module.exports={worker,build,profileSnapshot};
