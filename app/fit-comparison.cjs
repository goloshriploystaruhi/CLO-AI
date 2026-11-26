'use strict';
const fs=require('node:fs'),path=require('node:path');
const {isDeepStrictEqual}=require('node:util');
const {createHash}=require('node:crypto');
const {worker}=require('./engineering-qa.cjs');

const kinds=['synthetic_drape','physical_fit'];
const sceneFields=['material_id','avatar_id','pose_id'];
const sampleFields=['version','fingerprint','value','uncertainty','reference'];
const metricFields=['id','region','side','unit','method','target','tolerance'];
const text=(v,max=160)=>typeof v==='string'&&v.trim().length>0&&v.length<=max&&!/[\x00-\x1f]/.test(v);
const scalar=v=>typeof v==='number'&&Number.isFinite(v)&&Math.abs(v)<=100000;
const scopedFingerprint=(kind,digest)=>digest?createHash('sha256').update('fit-measurement-v1:'+kind+':'+digest).digest('hex'):null;
function exact(value,fields){
 return value&&typeof value==='object'&&!Array.isArray(value)&&Reflect.ownKeys(value).length===fields.length&&
  fields.every(key=>Object.hasOwn(Object.getOwnPropertyDescriptor(value,key)||{},'value'));
}
function validateScene(scene){
 if(!exact(scene,sceneFields)||!sceneFields.every(key=>text(scene[key])))throw Error('Для примерки укажите идентификаторы ткани, фигуры и позы');
}
function validate(args){
 if(!text(args.query,300)||!kinds.includes(args.kind))throw Error('Укажите изделие и вид примерки');
 validateScene(args.fit_scene);
 const m=args.metric;
 if(!exact(m,metricFields)||!['id','region','side','method'].every(key=>text(m[key],300))||
   !['mm','percent','deg','kPa'].includes(m.unit)||!scalar(m.target)||!scalar(m.tolerance)||m.tolerance<0)
  throw Error('Укажите одну измеряемую характеристику, область, сторону, единицу, метод, цель и допуск');
 for(const sample of [args.before,args.after]){
  if(!exact(sample,sampleFields)||!Number.isSafeInteger(sample.version)||sample.version<1||
     typeof sample.fingerprint!=='string'||!/^[0-9a-f]{64}$/.test(sample.fingerprint)||
     !scalar(sample.value)||!scalar(sample.uncertainty)||sample.uncertainty<0||!text(sample.reference,500))
   throw Error('Для каждого замера укажите версию, отпечаток примерки, значение, погрешность и источник');
 }
 if(args.before.version>=args.after.version)throw Error('Повторный замер должен относиться к более новой версии');
}
function savedVersion(store,current,version){
 if(!/^[\w-]+$/.test(current.id)||!current.history?.some(row=>row.version===version))return null;
 const file=path.join(path.dirname(store.file),'garments',current.id,'v'+version+'.json');
 const stat=fs.lstatSync(file,{throwIfNoEntry:false});
 if(!stat?.isFile()||stat.size>16000000)return null;
 const g=JSON.parse(fs.readFileSync(file,'utf8'));
 return g.id===current.id&&g.version===version&&g.pieces?.length>0&&g.bindings?.length===g.pieces.length?g:null;
}
const materials=g=>[g.material,g.parameters?.material,Object.fromEntries(g.pieces.map(p=>[p.role,p.material]))];
const distance=(sample,target)=>{
 const error=Math.abs(sample.value-target);
 return {min:Math.max(0,error-sample.uncertainty),max:error+sample.uncertainty};
};
async function compare(args,context,g){
 validate(args);
 const flags={kind:args.kind,source:'reported_measurements',fit_verified:false,sewing_ready:false,apply_authorized:false};
 const stale=reason=>({...flags,status:'stale',reason});
 const store=context.stores.garments;
 if(g.version!==args.after.version)return stale('current_version_changed');
 const previous=savedVersion(store,g,args.before.version);
 if(!previous)return stale('baseline_missing');
 if(previous.profile_id!==g.profile_id||!isDeepStrictEqual(previous.measurement_snapshot,g.measurement_snapshot))return stale('body_measurements_changed');
 if(!isDeepStrictEqual(materials(previous),materials(g)))return stale('material_changed');
 const reports=await Promise.all([previous,g].map(garment=>worker({operation:'qa',garment,fit_scene:args.fit_scene})));
 await context.turn?.ensureCurrent?.();
 if(store.find(g.id)!==g)return stale('current_version_changed');
 for(const [index,sample] of [args.before,args.after].entries()){
  const report=reports[index].qa_report;
  if(!report.valid||scopedFingerprint(args.kind,report.quality?.fit_evidence_fingerprint)!==sample.fingerprint)
   return stale(index?'followup_scope_mismatch':'baseline_scope_mismatch');
 }
 const {target,tolerance}=args.metric,before=distance(args.before,target),after=distance(args.after,target);
 const trend=after.max<before.min?'improved':after.min>before.max?'worsened':
  before.min===before.max&&after.min===after.max&&before.min===after.min?'unchanged':'indeterminate';
 const target_status=after.max<=tolerance?'within_tolerance':after.min>tolerance?'outside_tolerance':'indeterminate';
 return {...flags,status:'compared',trend,target_status,metric:args.metric,fit_scene:reports[1].qa_report.quality.fit_scene,
  before:{...args.before,distance_to_target:before},after:{...args.after,distance_to_target:after}};
}
module.exports={validate,validateScene,savedVersion,compare,scopedFingerprint,sceneFields,kinds,metricFields,sampleFields};
