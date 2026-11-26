'use strict';
const {isDeepStrictEqual}=require('node:util');
const comparison=require('./fit-comparison.cjs');
const work=require('./pattern-work-order.cjs');
const actions=new Set(['search_construction_references','search_tailoring_knowledge','read_tailoring_knowledge','assess_garment_fit','assess_alteration_feasibility','preview_local_pattern_change','compare_garment_fit']);
const schemas={search_construction_references:['query','limit'],search_tailoring_knowledge:['query','limit'],read_tailoring_knowledge:['id'],assess_garment_fit:['query','observations','fabric','fit_scene','version','kind'],assess_alteration_feasibility:['required_increase_mm','edges'],preview_local_pattern_change:['query','parameter','delta_mm','value_mm','preserve_parameters','target_roles','target_check'],compare_garment_fit:['query','fit_scene','kind','metric','before','after']};
function object(value,keys){if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Ожидается объект параметров');for(const key of Reflect.ownKeys(value))if(typeof key!=='string'||!keys.includes(key)||!Object.hasOwn(Object.getOwnPropertyDescriptor(value,key),'value'))throw Error('Неизвестное или вычисляемое поле оценки');}
function name(value,max=120){return typeof value==='string'&&!!value.trim()&&value.length<=max&&!/[\x00-\x1f]/.test(value);}
function validateTool(tool){if(!actions.has(tool?.action))return false;object(tool,['action','args']);const a=tool.args||{};object(a,schemas[tool.action]);
 if(['search_construction_references','search_tailoring_knowledge'].includes(tool.action)){if(!name(a.query,500))throw Error('Укажите тему поиска длиной до 500 символов');if(a.limit!==undefined&&(!Number.isInteger(a.limit)||a.limit<1||a.limit>12))throw Error('Число результатов поиска: от 1 до 12');}
 if(tool.action==='read_tailoring_knowledge'&&(typeof a.id!=='string'||a.id.length>120||!/^tailor:[a-z0-9-]+$/.test(a.id)))throw Error('Выберите идентификатор из поиска по посадке');
 if(tool.action==='assess_garment_fit'){
  const {fit_scene,version,kind,...assessment}=a;
  require('./tailor-assessment.cjs').validateOwnArgs(assessment);
  if(fit_scene!==undefined||kind!==undefined||assessment.observations?.some(row=>row.measurement)){
   comparison.validateScene(fit_scene);
   if(!comparison.kinds.includes(kind))throw Error('Для измерений укажите вид примерки');
  }
  if(version!==undefined&&(!Number.isSafeInteger(version)||version<1))throw Error('Укажите номер сохранённой версии изделия');
 }
 if(tool.action==='compare_garment_fit')comparison.validate(a);
 if(tool.action==='assess_alteration_feasibility')require('./tailor-assessment.cjs').validateAlterationArgs(a);
 if(tool.action==='preview_local_pattern_change'){
  if(!name(a.query,300)||!name(a.parameter,96)||!/^[a-z][a-z0-9_]*$/.test(a.parameter))throw Error('Укажите изделие и существующий числовой параметр');
  if((a.delta_mm===undefined)===(a.value_mm===undefined))throw Error('Укажите величину изменения или новое значение');
  for(const key of ['delta_mm','value_mm'])if(a[key]!==undefined&&(typeof a[key]!=='number'||!Number.isFinite(a[key])||Math.abs(a[key])>10000))throw Error('Размер правки должен быть конечным числом в миллиметрах');
  for(const key of ['preserve_parameters','target_roles'])if(a[key]!==undefined&&(!Array.isArray(a[key])||a[key].length>64||new Set(a[key]).size!==a[key].length||a[key].some(x=>!name(x,120))))throw Error('Укажите список уникальных параметров или ролей деталей');
  if(a.target_check!==undefined){
   work.validateSaveArgs({finished_checks:[a.target_check]});
   if(!a.target_roles?.includes(a.target_check.role))throw Error('Контрольный размер должен относиться к одной из указанных ролей правки');
  }
 }
 return true;
}
function catalog(){let knowledge;try{knowledge=require('./tailor-knowledge.cjs').catalog();}catch{knowledge={available:false,message:'Справочник по посадке временно недоступен.'};}return {knowledge,assessment:require('./tailor-assessment.cjs').describe(),fit_scene:comparison.sceneFields,repeat_measurement:{action:'compare_garment_fit',args:schemas.compare_garment_fit,kinds:comparison.kinds,metric:comparison.metricFields,sample:comparison.sampleFields,units:['mm','percent','deg','kPa'],source:'Сообщённые замеры одного дефекта одним методом. Для обеих версий нужно получить fingerprint из assess_garment_fit с теми же условиями.'},local_preview:{read_only:true,args:schemas.preview_local_pattern_change,target_check:'Одна проверка размеров из схемы finished_checks задания. Измеряется 2D-размер до и после.'},rules:['Наблюдения допускают несколько причин; неизвестная величина правки не вычисляется из изображения.','Предварительная оценка не подтверждает посадку и не применяет изменения.','При локальной правке проверяйте затронутые детали и сохраняемые параметры.']};}
function geometry(piece){
 const origin=piece.seam_contour?.[0]?.start||[0,0];
 const point=p=>p.map((v,i)=>i<2?Math.round((v-origin[i])*1e5)/1e5:v);
 const segment=s=>Object.fromEntries(Object.entries(s).map(([k,v])=>[k,k==='controls'?v.map(point):Array.isArray(v)?point(v):v]));
 const production=piece.production&&{...piece.production,
  guides:piece.production.guides?.map(row=>({...row,points:row.points.map(point)})),
  marks:piece.production.marks?.map(row=>({...row,point:point(row.point),strokes:row.strokes.map(line=>line.map(point))}))};
 return {seam_contour:piece.seam_contour?.map(segment),cut_contour:piece.cut_contour?.map(segment),
  internal_lines:(piece.internal_lines||[]).map(line=>line.map(point)),grainline:piece.grainline?.map(point),
  seams:piece.seams,dart_details:piece.dart_details,internal_line_kinds:piece.internal_line_kinds,
  internal_line_names:piece.internal_line_names,material:piece.material,production,
  cut_quantity:piece.cut_quantity,mirror_cut:piece.mirror_cut,notches:(piece.notches||[]).map(({sewing_id,...n})=>n)};
}
function stitchTopology(g){
 const end=e=>({...e,piece:g.pieces[e.piece].role});
 const roles=new Map(g.pieces.map(p=>[p.role,[]]));
 for(const {id,a,b,...rest} of g.sewing_graph||[]){
  const row=JSON.stringify({a:end(a),b:end(b),...rest});
  for(const role of new Set([g.pieces[a.piece].role,g.pieces[b.piece].role]))roles.get(role).push(row);
 }
 for(const values of roles.values())values.sort();
 return roles;
}
function targetReport(g,next,check){
 if(!check)return null;
 const {role,target_mm,tolerance_mm}=check;
 try{
  const measure=garment=>work.measurement(garment.pieces.find(p=>p.role===role),check);
  const before=measure(g),after=measure(next);
  const difference=Math.abs(after.value-target_mm);
  return {basis:'computed_2d',role,kind:check.kind,target_mm,tolerance_mm,before_mm:before.value,after_mm:after.value,
   delta_mm:after.value-before.value,numerical_error_bound_mm:after.error,
   status:difference+after.error<=tolerance_mm+1e-9?'passed':difference-after.error>tolerance_mm+1e-9?'failed':'unknown'};
 }catch(error){return {basis:'computed_2d',role,status:'unknown',message:error.message};}
}
function guardLocalChange(garment,context){
 const proof=context.turn?.localFitPreviews?.get(garment.id);
 if(!proof)return {valid:true,allows_construction:true};
 const current=context.stores.garments.find(garment.id);
 const allowed=proof.valid&&current.version===proof.version&&current.qa_report?.quality?.quality_fingerprint===proof.base&&
  garment.version===current.version+1&&garment.qa_report?.quality?.quality_fingerprint===proof.candidate&&
  isDeepStrictEqual(garment.pattern_design,proof.design);
 return {valid:allowed,allows_construction:allowed,code:'local_fit_scope_failed',
  message:allowed?'Пределы проверенной локальной правки сохранены.':'Итоговая правка не совпадает с проверенным локальным вариантом. Повторите предпросмотр для актуальной конструкции.'};
}
async function preview(args,context){
 validateTool({action:'preview_local_pattern_change',args});const {GarmentStore}=require('./garment-store.cjs'),store=context.stores.garments,g=context.runtime?.assertGarment?context.runtime.assertGarment(args.query):store.find(args.query);
 const proof={valid:false,version:g.version,base:g.qa_report?.quality?.quality_fingerprint};
 if(context.turn)(context.turn.localFitPreviews??=new Map()).set(g.id,proof);
 const previous=g.parameters?.[args.parameter];if(typeof previous!=='number')throw Error('У выбранного изделия нет такого числового параметра');
 const preserved=args.preserve_parameters||[],roles=new Set(g.pieces.map(p=>p.role));for(const p of preserved)if(!Object.hasOwn(g.parameters,p))throw Error('Нет сохраняемого параметра: '+p);for(const r of args.target_roles||[])if(!roles.has(r))throw Error('Нет детали с ролью: '+r);
 const isolated=new GarmentStore(store.file);isolated.data=structuredClone(store.data);isolated.save=()=>{};const value=args.value_mm===undefined?previous+args.delta_mm:args.value_mm;
 const command=g.method==='parametric_design_v1'?{action:'revise_pattern_design',args:{query:g.id,parameters:{[args.parameter]:value}}}:{action:'update_garment',args:{query:g.id,parameter:args.parameter,value_mm:value}};
 let result;try{result=g.method==='parametric_design_v1'?await isolated.buildDesign(command.args,context.stores.profiles,true):await isolated.build(command.args,context.stores.profiles,true);}catch(error){return {valid:false,clo_changed:false,profile_changed:false,message:error.message,proposed_command:null};}
 if(!result.garment||(result.qa_report||result.garment.qa_report)?.valid!==true)return {valid:false,clo_changed:false,profile_changed:false,message:result.message||'Проверка пробной правки не пройдена.',needs_evidence:result.needs_input||null,proposed_command:null};
 await context.turn?.ensureCurrent?.();
 if(store.find(g.id)!==g)throw Error('Версия изделия изменилась во время проверки');
 const next=result.garment,old=new Map(g.pieces.map(p=>[p.role,p])),oldTopology=stitchTopology(g),newTopology=stitchTopology(next);
 const changed=next.pieces.filter(p=>!old.has(p.role)||!isDeepStrictEqual(geometry(old.get(p.role)),geometry(p))||
  !isDeepStrictEqual(oldTopology.get(p.role),newTopology.get(p.role))).map(p=>p.role);
 const removed=g.pieces.filter(p=>!newTopology.has(p.role)).map(p=>p.role);
 const violated=preserved.filter(p=>!isDeepStrictEqual(g.parameters[p],next.parameters[p]));
 const outside=args.target_roles?[...changed,...removed].filter(r=>!args.target_roles.includes(r)):[];
 const order=require('./garment-patternmaking-tools.cjs').guard(context,next);
 const intent=require('./design-bindings-tools.cjs').guard(context,next,order);
 const target=targetReport(g,next,args.target_check);
 const valid=!violated.length&&!outside.length&&(!order||order.allows_construction)&&intent.allows_construction&&(!target||target.status==='passed');
 const changedParameters=Object.keys({...g.parameters,...next.parameters}).filter(k=>!isDeepStrictEqual(g.parameters[k],next.parameters[k]));
 proof.candidate=next.qa_report?.quality?.quality_fingerprint;
 proof.design=next.pattern_design;
 proof.valid=!!(valid&&changedParameters.length&&proof.candidate);
 return {valid,clo_changed:false,profile_changed:false,garment:{id:g.id,name:g.name,version:g.version,fingerprint:g.qa_report?.quality?.geometry_fingerprint||null},
  changed_parameters:changedParameters,changed_roles:changed,removed_roles:removed,preserved_parameters:preserved,target_roles:args.target_roles||null,
  violated_parameters:violated,outside_target_roles:outside,scope_check:'parameters_pieces_sewing_and_requirements',
  parameter_preservation_verified:preserved.length?violated.length===0:null,piece_scope_verified:args.target_roles===undefined?null:outside.length===0,
  target_check:target,requirements:{work_order:order?{passed:order.allows_construction,failed_checks:order.checks?.filter(c=>c.status!=='passed').map(c=>c.id)||[]}:null,
   design_bindings:{passed:intent.allows_construction,issues:intent.issues?.map(issue=>issue.code)||[]}},
  physical_dimension_preservation_verified:false,translation_ignored:true,proposed_command:proof.valid?command:null,requires_explicit_user_instruction:true,fit_verified:false,sewing_ready:false,
  message:valid?'Пробная правка прошла геометрические проверки. Изменений в CLO нет.':'Пробная правка не выполнила одну из проверок области, требований или целевого размера.'};
}
async function read(tool,context){validateTool(tool);const a=tool.args||{};
 if(tool.action==='search_construction_references')return require('./construction-references.cjs').search(a.query,{limit:a.limit});
 if(tool.action==='search_tailoring_knowledge')return require('./tailor-knowledge.cjs').search(a.query,{limit:a.limit});
 if(tool.action==='read_tailoring_knowledge')return require('./tailor-knowledge.cjs').read(a.id);
 if(tool.action==='assess_alteration_feasibility')return require('./tailor-assessment.cjs').alterationFeasibility(a);
 if(tool.action==='preview_local_pattern_change')return preview(a,context);
 const query=a.query||'selected',store=context.stores.garments;
 const g=context.runtime?.assertGarment?context.runtime.assertGarment(query):store.find(query);
 if(tool.action==='compare_garment_fit')return comparison.compare(a,context,g);
 if(tool.action==='assess_garment_fit'){
  const {fit_scene,version,kind,...assessment}=a;
  const garment=version===undefined||version===g.version?g:comparison.savedVersion(store,g,version);
  if(!garment)throw Error('Сохранённая версия изделия недоступна');
  const result=require('./tailor-assessment.cjs').assess(garment,assessment);
  if(fit_scene){
   const {qa_report}=await require('./engineering-qa.cjs').worker({operation:'qa',garment,fit_scene});
   await context.turn?.ensureCurrent?.();
   if(store.find(g.id)!==g)throw Error('Версия изделия изменилась во время оценки');
   const q=qa_report.quality;
   result.fit_scope={version:garment.version,kind,fit_scene:q?.fit_scene||fit_scene,
    fingerprint:qa_report.valid?comparison.scopedFingerprint(kind,q?.fit_evidence_fingerprint):null,
    status:qa_report.valid?'scoped_reported_observations':'invalid_construction',fit_verified:false};
  }
  return result;
 }
 throw Error('Неизвестный инструмент оценки посадки');
}
const instructions='Tailoring tools (strict read-only JSON): search_construction_references {query,limit?}, search_tailoring_knowledge {query,limit?}, read_tailoring_knowledge {id}, assess_garment_fit {query,observations?,fabric?,fit_scene?,version?,kind?}, assess_alteration_feasibility {required_increase_mm,edges:[{id,available_mm?,retain_mm}]}, preview_local_pattern_change {query,parameter,delta_mm OR value_mm,preserve_parameters?,target_roles?,target_check?}, compare_garment_fit {query,fit_scene,kind,metric,before,after}. Read schemas from capabilities. Use only reported values, references and uncertainties. A measured observation needs fit_scene and kind (synthetic_drape or physical_fit). Compare like-for-like measurements from two committed versions in the same scene. A measured 2D target belongs in target_check; label it as model geometry. Do not copy a physical defect measurement into a draft dimension without a supported mapping. For fitting complaints inspect the actual selected garment and its measurements, observations and fabric. Use competing hypotheses, never infer a unique cause or a numeric correction from one wrinkle or uncalibrated photo. All observations remain reported, even if their declared source is measurement. Never copy illustrative inch amounts or universal ease values into this person. Fabric type alone does not determine stretch or negative ease. For alterations measure every physical allowance edge and retain a working allowance; a CAD allowance is not actual available fabric. Each edge contributes once, without implicit doubling. If data are missing return a useful provisional assessment and bounded next checks, not a full-body questionnaire or a refusal. If the user authorizes a provisional draft, disclose assumptions and use the existing trial path. A local request should use preview_local_pattern_change with exact roles and preserved parameters; a full-circumference ease parameter is not a one-piece correction. A successful preview is read-only, not consent: apply an existing strict update/revision command only for the user-authorized change and after normal preflight. An unsuccessful scope check must be corrected, not bypassed by scaling or changing unrelated pieces. Keep the fit report separate from native sewing, physical fit attestation and production release.';
module.exports={actions,validateTool,catalog,read,preview,instructions,guardLocalChange};
