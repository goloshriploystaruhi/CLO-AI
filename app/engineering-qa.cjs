const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
function expireCachedFit(g){
 for(const quality of new Set([g.quality_status,g.qa_report?.quality])){
  if(!quality?.statuses?.includes('FIT_REVIEWED'))continue;
  quality.statuses=quality.statuses.map(status=>status==='FIT_REVIEWED'?'FIT_REVIEW_REQUIRED':status);
  quality.labels=(quality.labels||[]).map(label=>label==='Примерка отмечена пользователем'?'Требуется примерка':label);
  quality.evidence=(quality.evidence||[]).filter(row=>row.status!=='FIT_REVIEWED');
  quality.fit_evidence_status=g.fit_review?.fit_evidence_fingerprint?'scene_required':'stale';
  quality.fit_evidence_fingerprint=null;quality.fit_scene=null;quality.fit_scene_source=null;
 }
}
function worker(request){if(request.garment?.method==='parametric_design_v1')return require('./pattern-design.cjs').worker(request);return new Promise((resolve,reject)=>{
 const python=require('./python-runtime.cjs').executable();
 const child=spawn(python,[path.join(__dirname,'..','engine','garment_engine.py')],{windowsHide:true,env:{...process.env,PYTHONIOENCODING:'utf-8'},stdio:['pipe','pipe','pipe']});let out='',err='';const timer=setTimeout(()=>{child.kill();reject(Error('Превышено время проверки конструкции'));},45000);
 child.stdout.on('data',d=>{out+=d;if(out.length>16000000){child.kill();reject(Error('Слишком большой отчёт'));}});child.stderr.on('data',d=>err+=d);child.on('error',e=>{clearTimeout(timer);reject(e);});child.on('close',()=>{clearTimeout(timer);try{const r=JSON.parse(out);if(r.error)reject(Error(r.error));else resolve(r);}catch{reject(Error('Не удалось прочитать отчёт проверки: '+err.slice(-500)));}});child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(request));
});}
function readable(r){
 const contextMessage={scene_required:'Для проверки актуальности записи примерки укажите ткань, фигуру и позу.',
  stale:'Сохранённая запись примерки устарела для этой конструкции или условий.'}[r.quality?.fit_evidence_status];
 const lines=[r.valid?'Проверки пройдены.':'Обнаружены ошибки.',r.method?.name||'',...(r.quality?.labels||[]),
  contextMessage,'Проверено соответствие экспериментальному алгоритму. Профессиональный стандарт и посадка не подтверждены.','',
  ...r.issues.map(e=>e.piece+' / '+e.section+': '+e.message),...(r.warnings||[]).map(e=>e.message),
  '',...(r.parts||[]).map(p=>{const b=p.geometry.seam_contour;return p.name+(b?' — '+b.width_mm.toFixed(2)+' × '+b.height_mm.toFixed(2)+' мм':' — контур не прошёл проверку');}),
  '',...(r.assembly?.links||[]).map(l=>l.ends.map(e=>e.name+' ['+e.segment_ids.map(s=>s.split('/').at(-1)).join(', ')+']: '+e.length_mm.toFixed(3)+' мм').join(' ↔ ')+'; посадка '+l.ease_mm.toFixed(3)+'; невязка '+l.residual_mm.toFixed(3)+'; допуск '+l.tolerance_mm+' мм'),
  '',...(r.fit?.level_A?.risks||[]),...(r.fit?.level_B?.instructions||[]),
  '',r.native_export?.note||'Фактические измерения CLO ещё не получены.'];
 return lines.filter(x=>x!==undefined).join('\n');
}
function writeReports(store,g){
 if(!g.qa_report)return;
 if(!/^[\w-]+$/.test(g.id)||!Number.isSafeInteger(g.version)||g.version<1)throw Error('Некорректный идентификатор отчёта');
 const folder=path.join(path.dirname(store.file),'garments',g.id);fs.mkdirSync(folder,{recursive:true});
 const prefix=path.join(folder,'v'+g.version+'-qa');fs.writeFileSync(prefix+'.json',JSON.stringify(g.qa_report,null,2));
 const table=g.qa_report;const detailed=readable(table)+'\n\nМерки и параметры:\n'+JSON.stringify({profile:g.profile_id,measurements:g.measurement_snapshot,parameters:g.parameters,method:table.method},null,2);
 fs.writeFileSync(prefix+'.md','# Отчёт по изделию «'+g.name+'»\n\n'+detailed+'\n');
 fs.appendFileSync(path.join(folder,'qa-journal.jsonl'),JSON.stringify({at:new Date().toISOString(),version:g.version,valid:g.qa_report.valid,
  statuses:g.qa_report.quality?.statuses,geometry_fingerprint:g.qa_report.quality?.geometry_fingerprint,quality_fingerprint:g.qa_report.quality?.quality_fingerprint,
  fit_evidence_status:g.qa_report.quality?.fit_evidence_status,evidence:g.qa_report.quality?.evidence})+'\n');
 return {json:prefix+'.json',markdown:prefix+'.md'};
}
async function check(store,query,fit_scene){
 const g=store.find(query),r=await worker({operation:'qa',garment:g,fit_scene});
 if(g!==store.find(g.id))throw Error('Конструкция изменилась во время проверки');
 const previous=g.qa_report,next=r.qa_report;
 if(next.valid&&previous?.garment_version===next.garment_version&&next.quality?.quality_fingerprint&&
    previous.quality?.quality_fingerprint===next.quality.quality_fingerprint&&previous.native_export?.status!=='not_measured'&&previous.native_export?.status)
  next.native_export=previous.native_export;
 // A declared scene is current only for this request. Keep cached project QA unscoped.
 if(fit_scene!=null)return {...r,text:readable(next)};
 g.qa_report=r.qa_report;g.quality_status=r.qa_report.quality;store.save();const files=writeReports(store,g);return {...r,text:readable(r.qa_report),files};}
async function review(store,args){
 if(args?.confirmed!==true||!['clo_3d','physical'].includes(args.method)||typeof args.notes!=='string'||args.notes.trim().length<10||args.notes.length>8000)throw Error('Подтвердите фактическую примерку и опишите наблюдения (10–8000 знаков)');
 if(!args.fit_scene)throw Error('Укажите идентификаторы ткани, фигуры и позы');
 const g=store.find(args.query),r=await check(store,g.id,args.fit_scene);
 if(!r.qa_report.valid)throw Error('Сначала устраните ошибки конструкции');
 const quality=r.qa_report.quality;
 if(!quality?.fit_evidence_fingerprint||args.version!==g.version||args.fingerprint!==quality.fit_evidence_fingerprint)
  throw Error('Конструкция или условия примерки изменились. Откройте актуальный отчёт и повторите подтверждение');
 g.fit_review={version:g.version,geometry_fingerprint:quality.geometry_fingerprint,quality_fingerprint:quality.quality_fingerprint,
  fit_evidence_fingerprint:quality.fit_evidence_fingerprint,fit_scene:quality.fit_scene,
  method:args.method,notes:args.notes.trim(),at:new Date().toISOString(),source:'explicit_user_attestation'};
 store.save();await check(store,g.id);return check(store,g.id,args.fit_scene);
}
module.exports={worker,readable,writeReports,check,review,expireCachedFit};
