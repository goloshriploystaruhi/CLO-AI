'use strict';
// A critic supplies bounded evidence and proposals, never native commands or fit certification.
const {createHash}=require('node:crypto');
const geometry=require('./print-patterns-geometry.cjs');
const {measurement}=require('./pattern-work-order.cjs');
const ID=/^[a-z][a-z0-9_]{0,63}$/,HASH=/^[a-f0-9]{64}$/;
const flags={visual_design_review:true,fit_verified:false,sewing_ready:false};
const text=(v,max=1000)=>typeof v==='string'&&v.trim().length>0&&v.length<=max&&!/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(v);
function object(value,allowed,required=allowed){
 if(!value||typeof value!=='object'||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw Error('Нужен обычный объект DesignReview');
 for(const key of Reflect.ownKeys(value))if(typeof key!=='string'||!Object.hasOwn(Object.getOwnPropertyDescriptor(value,key),'value')||allowed&&!allowed.includes(key))throw Error('Неизвестное или вычисляемое поле DesignReview');
 if(required?.some(key=>!Object.hasOwn(value,key)))throw Error('Отсутствует обязательное поле DesignReview');
}
function canonical(value,state={nodes:0},depth=0,omitUndefinedFields=false){
 if(++state.nodes>500000||depth>32)throw Error('Слишком сложные данные DesignReview');
 if(value===null||typeof value==='string'||typeof value==='boolean')return value;
 if(typeof value==='number'&&Number.isFinite(value))return value;
 if(!value||typeof value!=='object')throw Error('Недопустимые данные DesignReview');
 if(Array.isArray(value)){
  if(Object.getPrototypeOf(value)!==Array.prototype)throw Error('Нужен обычный массив DesignReview');
  for(const key of Reflect.ownKeys(value))if(typeof key!=='string'||!Object.hasOwn(Object.getOwnPropertyDescriptor(value,key),'value')||key!=='length'&&!/^(0|[1-9]\d*)$/.test(key))throw Error('Вычисляемый или служебный элемент массива');
  return value.map(item=>canonical(item,state,depth+1,omitUndefinedFields));
 }
 object(value,null,[]);
 return Object.fromEntries(Object.keys(value).filter(key=>!omitUndefinedFields||value[key]!==undefined).sort().map(key=>[key,canonical(value[key],state,depth+1,omitUndefinedFields)]));
}
// Trusted calculated snapshots can contain absent optional JS metadata (for
// example a reference draft's profile_context.name). Serialized records omit it.
// The reviewer-response validator still calls strict canonical(value) below.
const digest=value=>createHash('sha256').update(JSON.stringify(canonical(value,{nodes:0},0,true))).digest('hex');
function pick(value,keys){object(value,null,[]);return Object.fromEntries(keys.filter(k=>value[k]!==undefined).map(k=>[k,value[k]]));}
function sources(spec,manifest){
 object(spec,null,[]);object(manifest,null,[]);
 if(!HASH.test(spec.fingerprint)||!HASH.test(manifest.fingerprint)||manifest.spec_id!==spec.id||manifest.spec_fingerprint!==spec.fingerprint||!Array.isArray(spec.requirements)||!spec.requirements.length||spec.requirements.length>64||!Array.isArray(manifest.bindings)||manifest.bindings.length>64)throw Error('Нужны актуальные спецификация и связи');
 const known=new Set();for(const r of spec.requirements){object(r,null,[]);if(typeof r.id!=='string'||!ID.test(r.id)||known.has(r.id)||typeof r.required!=='boolean'||!['observed','user_specified','assumed','unknown'].includes(r.origin))throw Error('Некорректное требование спецификации');known.add(r.id);}
 return known;
}
function pieces(garment){
 object(garment,null,[]);if(!Array.isArray(garment.pieces)||!garment.pieces.length||garment.pieces.length>64)throw Error('Нужна рассчитанная конструкция');
 const roles=new Map();for(const p of garment.pieces){object(p,null,[]);if(typeof p.role!=='string'||!ID.test(p.role)||roles.has(p.role))throw Error('Роли деталей должны быть уникальными');roles.set(p.role,p);}
 return roles;
}
function sewingTopology(garment){
 const endpoint=e=>{
  object(e,null,[]);
  if(!Number.isInteger(e.piece)||!garment.pieces[e.piece])throw Error('Некорректная ссылка графа швов');
  return {role:garment.pieces[e.piece].role,...pick(e,['segments','internal_line'])};
 };
 return (garment.sewing_graph||[]).map(edge=>({a:endpoint(edge.a),b:endpoint(edge.b),...pick(edge,['direction','ease_mm','tolerance_mm','type','alignment'])}));
}
const topologyKey=edge=>JSON.stringify(canonical(edge));
function sewingEvidence(garment){
 const graph=sewingTopology(garment);
 const reports=garment.qa_report?.valid===true?garment.qa_report.assembly?.links||[]:[];
 const byID=new Map(reports.map(row=>[row.id,row]));
 return graph.map((edge,index)=>{
  const raw=garment.sewing_graph[index],report=byID.get(raw.id);
  const ends=report?.ends||[];
  const measured=ends.length===2&&Number.isFinite(report.residual_mm)&&Number.isFinite(report.tolerance_mm)&&['a','b'].every((side,i)=>{
   const end=edge[side],piece=garment.pieces[raw[side].piece];
   const ids=Array.isArray(end.segments)?end.segments.map(n=>piece.id+'/s'+n):[piece.id+'/internal/'+end.internal_line];
   return ends[i].role===end.role&&Number.isFinite(ends[i].length_mm)&&JSON.stringify(ends[i].segment_ids)===JSON.stringify(ids);
  });
  const result={...edge};
  for(const [i,side] of ['a','b'].entries()){
   const end=edge[side],piece=garment.pieces[raw[side].piece];
   const names=Array.isArray(end.segments)?Object.entries(piece.seams||{}).filter(([,ids])=>Array.isArray(ids)&&ids.length===end.segments.length&&ids.every((id,j)=>id===end.segments[j])).map(([name])=>name):[];
   const internalName=Number.isInteger(end.internal_line)?Object.keys(piece.internal_line_names||{}).find(name=>piece.internal_line_names[name]===end.internal_line):undefined;
   result[side]={...end,...(names.length?{seam_names:names}:{}),...(internalName?{internal_name:internalName}:{}),...(measured?{length_mm:ends[i].length_mm}:{})};
  }
  if(measured)Object.assign(result,{residual_mm:report.residual_mm,checked_tolerance_mm:report.tolerance_mm,passed:report.passed===true});
  return {key:topologyKey(edge),result};
 }).sort((a,b)=>a.key.localeCompare(b.key)).map(row=>row.result);
}
function fingerprint(garment,spec,manifest){
 sources(spec,manifest);pieces(garment);
 const cleanPiece=p=>({...pick(p,['role','name','seam_contour','cut_contour','seams','internal_lines','internal_line_names','internal_line_kinds','grainline','allowance_mm','cut_quantity','mirror_cut','production','material','landmarks']),notches:(p.notches||[]).map(n=>Object.fromEntries(Object.entries(pick(n,Object.keys(n))).filter(([key])=>key!=='sewing_id')))});
 const sewing=sewingTopology(garment);
 sewing.sort((a,b)=>topologyKey(a).localeCompare(topologyKey(b)));
 let components;
 if(garment.components)components={...pick(garment.components,['version','interfaces','connections','library']),nodes:(garment.components.nodes||[]).map(n=>pick(n,['id','name','roles','depends_on','parameters'])).sort((a,b)=>a.id.localeCompare(b.id))};
 const snapshot={garment:{...pick(garment,['name','category','subcategory','method','version','parameters','measurement_snapshot','material','profile_context','assembly_groups','modeling_results','production_plan']),pieces:garment.pieces.map(cleanPiece).sort((a,b)=>a.role.localeCompare(b.role)),sewing_graph:sewing,...(components?{components}:{}),...(garment.recipe_details?.individual_balance?{individual_balance:garment.recipe_details}:{})},spec:{id:spec.id,fingerprint:spec.fingerprint,requirements:spec.requirements},manifest:{fingerprint:manifest.fingerprint,bindings:manifest.bindings}};
 return digest(snapshot);
}
function list(value,max=128){if(!Array.isArray(value)||value.length>max||new Set(value).size!==value.length||value.some(v=>!text(v,300)))throw Error('Нужны уникальные ссылки на свидетельства');}
function metricsFor(roles){
 const known=new Set(),budget={remaining:500000};
 for(const [role,p]of roles){
  geometry.bounds(p.seam_contour);measurement(p,{kind:'perimeter',contour:'seam'},budget);measurement(p,{kind:'perimeter',contour:'cut'},budget);
  for(const suffix of ['seam_bounds_mm.width','seam_bounds_mm.height','seam_perimeter_mm','cut_perimeter_mm'])known.add(role+'.'+suffix);
  for(const seam of Object.keys(p.seams||{})){measurement(p,{kind:'seam_length',seam,contour:'seam'},budget);known.add(role+'.seam_lengths_mm.'+seam);}
 }
 return known;
}
function validateReview(value,{garment,spec,manifest,reference_ids=[],preserve_parameters=[]}={}){
 canonical(value);object(value,['requirements','brief_issues'],['requirements']);sources(spec,manifest);
 if(!Array.isArray(value.requirements)||value.requirements.length!==spec.requirements.length)throw Error('DesignReview должен оценить каждое требование');
 list(reference_ids,8);list(preserve_parameters,64);
 const roles=pieces(garment),metrics=metricsFor(roles),requirements=new Map(spec.requirements.map(r=>[r.id,r])),seen=new Set(),issues=[],normalized=[],proposals={};
 for(const [index,edge] of sewingEvidence(garment).entries())if(Number.isFinite(edge.residual_mm)){
  for(const key of ['a.length_mm','b.length_mm','residual_mm'])metrics.add('sewing_graph.'+index+'.'+key);
 }
 for(const [index,row] of (garment.modeling_results||[]).entries()){
  for(const [key,value] of Object.entries(row))if(Number.isFinite(value))metrics.add('modeling_results.'+index+'.'+key);
 }
 const briefIssues=Object.hasOwn(value,'brief_issues')?value.brief_issues:[];
 if(!Array.isArray(briefIssues)||briefIssues.length>16)throw Error('Допустимо до16 расхождений с исходным запросом');
 for(const issue of briefIssues){
  object(issue,['source','message','reference_ids']);
  if(!['user_text','reference'].includes(issue.source)||!text(issue.message))throw Error('Некорректное расхождение с исходным запросом');
  list(issue.reference_ids,8);
  if(issue.reference_ids.some(id=>!reference_ids.includes(id))||issue.source==='user_text'&&issue.reference_ids.length||issue.source==='reference'&&!issue.reference_ids.length)throw Error('Некорректный источник расхождения с запросом');
  issues.push({code:'brief_mismatch',requirement_id:null,field:'brief',message:issue.message});
 }
 for(const row of value.requirements){
  object(row,['id','status','basis','evidence','message','suggested_parameters'],['id','status','basis','evidence','message']);
  if(!requirements.has(row.id)||seen.has(row.id)||!['passed','failed','unknown'].includes(row.status)||!['2d','requires_3d','insufficient'].includes(row.basis)||!text(row.message))throw Error('Некорректная оценка требования DesignReview');seen.add(row.id);
  object(row.evidence,['roles','metrics','reference_ids']);for(const key of ['roles','metrics','reference_ids'])list(row.evidence[key],key==='reference_ids'?8:128);
  if(row.evidence.roles.some(r=>!roles.has(r))||row.evidence.metrics.some(m=>!metrics.has(m))||row.evidence.reference_ids.some(id=>!reference_ids.includes(id)))throw Error('Свидетельство DesignReview ссылается на отсутствующие данные');
  const requirement=requirements.get(row.id);
  if(row.basis!=='2d'&&row.status!=='unknown')throw Error('Для непроверяемого 3D/неполного свидетельства допустим только unknown');
  if(row.status==='passed'&&(row.basis!=='2d'||requirement.origin==='unknown'||!row.evidence.roles.length&&!row.evidence.metrics.length))throw Error('Положительная оценка требует проверяемого 2D-свидетельства');
  if(row.status==='passed'&&requirement.origin==='observed'&&!(requirement.reference_ids||[]).some(id=>row.evidence.reference_ids.includes(id)))throw Error('Наблюдаемый признак требует исходного изображения');
  if(row.suggested_parameters!==undefined){
   object(row.suggested_parameters,null,[]);const allowed=manifest.bindings.find(b=>b.requirement_id===row.id)?.parameters||[];
   if(Object.keys(row.suggested_parameters).length>64)throw Error('Слишком много предлагаемых параметров');
   for(const [key,value]of Object.entries(row.suggested_parameters)){
    if(!allowed.includes(key)||preserve_parameters.includes(key)||!Object.hasOwn(garment.parameters||{},key)||typeof garment.parameters[key]!=='number'||!Number.isFinite(garment.parameters[key])||typeof value!=='number'||!Number.isFinite(value)||Math.abs(value)>10000)throw Error('Недопустимая или защищённая поправка параметра');
    if(Object.hasOwn(proposals,key)&&proposals[key]!==value)throw Error('Конфликт предлагаемых поправок');proposals[key]=value;
   }
  }
  const entry={...row,required:requirement.required};normalized.push(entry);
  if(requirement.required&&row.status!=='passed')issues.push({code:row.status==='failed'?'design_mismatch':'design_unassessed',requirement_id:row.id,field:'requirements',message:row.message});
 }
 const valid=issues.length===0;
 return {valid,allows_construction:valid,requirements:normalized,brief_issues:briefIssues,issues,suggested_parameters:proposals,proposal_only:true,...flags};
}
const instructions='Return ONLY JSON {requirements:[{id,status:passed|failed|unknown,basis:2d|requires_3d|insufficient,evidence:{roles:[],metrics:[],reference_ids:[]},message,suggested_parameters?:{parameter:number}}],brief_issues?:[{source:user_text|reference,message,reference_ids:[]}]}. Include every DesignSpec requirement once. Compare the provided original/current user text and original references with BOTH the specification and the result: spec.brief is not the sole truth. If a requested feature was omitted from the model-authored specification, emit a brief_issues entry even though that feature has no requirement ID. user_text issues use no reference IDs; reference issues cite at least one supplied image ID. Every brief issue blocks approval. Evidence references real piece roles, measurement paths (<role>.seam_bounds_mm.width/height, <role>.seam_perimeter_mm, <role>.cut_perimeter_mm or <role>.seam_lengths_mm.<seam>) and supplied image IDs. A passed observed feature cites its original reference. Flat patterns cannot certify draped silhouette, physical fit, pressure or movement: use unknown with requires_3d. Missing evidence is unknown, never passed. A passed row needs a concrete piece/measurement anchor. Explain the actual discrepancy and a local correction; optional parameter suggestions must use that requirement binding parameters and respect protected parameters. Suggestions are proposals, never commands or permission. Do not weaken or omit the original requirements.';
function describe(){return {version:1,statuses:['passed','failed','unknown'],bases:['2d','requires_3d','insufficient'],limits:{requirements:64,brief_issues:16,message:1000,reference_images:8},instructions,...flags};}
module.exports={fingerprint,validateReview,instructions,describe,sewingEvidence};
