'use strict';
// Bindings establish traceability, never visual correspondence or fitting.
const fs=require('node:fs'),path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const LIMITS=Object.freeze({rows:64,refs:64,records:64,fileBytes:2000000,inputCharacters:128000});
const ID=/^[a-z][a-z0-9_]{0,63}$/,CHECK=/^[a-zA-Z0-9_-]{1,128}$/,HASH=/^[a-f0-9]{64}$/;
const refFields=['roles','components','parameters','checks'];
const flags={clo_changed:false,profile_changed:false,fit_verified:false,sewing_ready:false,design_verified:false};
const clone=v=>JSON.parse(JSON.stringify(v));
function inert(value,max=24000){let nodes=0;function visit(v,depth){
 if(++nodes>max||depth>12)throw Error('Манифест связей слишком сложный');
 if(v&&typeof v==='object'){
  const p=Object.getPrototypeOf(v);if(Array.isArray(v)?p!==Array.prototype:p!==null&&p!==Object.prototype)throw Error('Нужны обычные данные связей');
  for(const key of Reflect.ownKeys(v)){const d=Object.getOwnPropertyDescriptor(v,key);if(typeof key!=='string'||['__proto__','constructor','prototype'].includes(key)||!Object.hasOwn(d,'value'))throw Error('Вычисляемые или служебные поля запрещены');visit(d.value,depth+1);}
 }else if(typeof v==='number'?!Number.isFinite(v):!['string','boolean'].includes(typeof v)&&v!==null)throw Error('Недопустимые данные связей');
 }visit(value,0);}
function object(v,keys,required=keys){if(!v||typeof v!=='object'||Array.isArray(v)||Reflect.ownKeys(v).some(k=>!keys.includes(k))||required.some(k=>!Object.hasOwn(v,k)))throw Error('Неизвестное или отсутствующее поле манифеста');}
const text=(v,max=128)=>typeof v==='string'&&v.trim().length>0&&v.length<=max&&!/[\x00-\x1f]/.test(v);
function canonical(v){if(Array.isArray(v))return v.map(canonical);return v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;}
const hash=v=>createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex');
function rows(bindings){
 if(!Array.isArray(bindings)||bindings.length>LIMITS.rows)throw Error('Допустимо до64 связей требований');
 const ids=new Set();for(const row of bindings){
  object(row,['requirement_id','state',...refFields,'reason'],['requirement_id','state']);
  if(typeof row.requirement_id!=='string'||!ID.test(row.requirement_id)||ids.has(row.requirement_id)||!['mapped','unsupported'].includes(row.state))throw Error('Неверное или повторное требование в связях');ids.add(row.requirement_id);
  let refs=0;for(const field of refFields){if(row[field]===undefined)continue;const list=row[field];if(!Array.isArray(list)||list.length>LIMITS.refs||new Set(list).size!==list.length||list.some(id=>typeof id!=='string'||!(field==='checks'?CHECK:ID).test(id)))throw Error('Неверные ссылки: '+field);refs+=list.length;}
  if(row.state==='mapped'?(refs===0||Object.hasOwn(row,'reason')):(!text(row.reason,600)||refs!==0))throw Error('mapped требует ссылки; unsupported требует причину без ссылок');
 }
}
function validateSaveArgs(args){inert(args);object(args,['spec_id','spec_fingerprint','expected_revision','bindings']);if(!text(args.spec_id)||typeof args.spec_fingerprint!=='string'||!HASH.test(args.spec_fingerprint)||!Number.isSafeInteger(args.expected_revision)||args.expected_revision<0)throw Error('Укажите спецификацию, её отпечаток и ожидаемую версию связей');rows(args.bindings);if(JSON.stringify(args).length>LIMITS.inputCharacters)throw Error('Манифест связей слишком велик');return args;}
function checkSpec(spec){if(!spec||!text(spec.id)||typeof spec.fingerprint!=='string'||!HASH.test(spec.fingerprint)||!Array.isArray(spec.requirements)||spec.requirements.length>64)throw Error('Не получена сохранённая спецификация замысла');const ids=new Set();for(const r of spec.requirements){if(!r||typeof r.id!=='string'||!ID.test(r.id)||ids.has(r.id)||typeof r.required!=='boolean'||!['user_specified','observed','assumed','unknown'].includes(r.origin))throw Error('Спецификация содержит неверные требования');ids.add(r.id);}return ids;}
function checkManifest(m){inert(m);object(m,['version','id','project_id','spec_id','spec_fingerprint','revision','bindings','fingerprint']);const {fingerprint,...content}=m;if(m.version!==1||!text(m.id)||!text(m.project_id)||!text(m.spec_id)||!HASH.test(m.spec_fingerprint)||!Number.isSafeInteger(m.revision)||m.revision<1||fingerprint!==hash(content))throw Error('Манифест связей повреждён');rows(m.bindings);}
class DesignBindings{
 constructor(file,{project_id}={}){if(typeof file!=='string'||!path.isAbsolute(file)||!text(project_id))throw Error('Укажите абсолютный путь и проект связей');this.file=file;this.project_id=project_id;}
 _safe(){for(const entry of [path.dirname(this.file),this.file]){let s;try{s=fs.lstatSync(entry);}catch(e){if(e.code==='ENOENT')continue;throw e;}if(s.isSymbolicLink()||(entry===this.file?!s.isFile():!s.isDirectory()))throw Error('Хранилище связей не должно быть ссылкой');if(entry===this.file&&s.size>LIMITS.fileBytes)throw Error('Хранилище связей слишком велико');}}
 _data(){this._safe();if(!fs.existsSync(this.file))return {version:1,project_id:this.project_id,manifests:[]};let data;try{data=JSON.parse(fs.readFileSync(this.file,'utf8'));}catch{throw Error('Хранилище связей повреждено; исходник сохранён');}inert(data,200000);object(data,['version','project_id','manifests']);if(data.version!==1||data.project_id!==this.project_id||!Array.isArray(data.manifests)||data.manifests.length>LIMITS.records)throw Error('Чужое или повреждённое хранилище связей');const specs=new Set(),ids=new Set();for(const m of data.manifests){checkManifest(m);if(m.project_id!==this.project_id||specs.has(m.spec_id)||ids.has(m.id))throw Error('Неверная область или повторный манифест связей');specs.add(m.spec_id);ids.add(m.id);}return data;}
 read({spec}={}){checkSpec(spec);if(spec.project_id!==undefined&&spec.project_id!==this.project_id)throw Error('Спецификация относится к другому проекту');const manifest=this._data().manifests.find(m=>m.spec_id===spec.id);return manifest?{available:true,manifest:clone(manifest),stale:manifest.spec_fingerprint!==spec.fingerprint,...flags}:{available:false,stale:false,...flags};}
 save(args,{spec}={}){validateSaveArgs(args);const known=checkSpec(spec);if(spec.project_id!==undefined&&spec.project_id!==this.project_id)throw Error('Спецификация относится к другому проекту');if(args.spec_id!==spec.id||args.spec_fingerprint!==spec.fingerprint)throw Error('Спецификация изменилась; перечитайте замысел');for(const row of args.bindings)if(!known.has(row.requirement_id))throw Error('Неизвестное требование: '+row.requirement_id);
  const data=this._data(),old=data.manifests.find(m=>m.spec_id===spec.id);if(args.expected_revision!==(old?.revision||0))throw Error('Версия связей изменилась; перечитайте манифест');if(old&&old.spec_fingerprint!==spec.fingerprint)throw Error('Манифест относится к другой версии спецификации');
  if(old&&hash(old.bindings)===hash(args.bindings))return {available:true,manifest:clone(old),stale:false,created:false,...flags};
  if(!old&&data.manifests.length>=LIMITS.records)throw Error('Хранилище связей заполнено; прежние записи сохранены');
  const content={version:1,id:old?.id||randomUUID(),project_id:this.project_id,spec_id:spec.id,spec_fingerprint:spec.fingerprint,revision:(old?.revision||0)+1,bindings:clone(args.bindings)};
  const manifest={...content,fingerprint:hash(content)},next={...data,manifests:[...data.manifests.filter(m=>m.spec_id!==spec.id),manifest]};if(Buffer.byteLength(JSON.stringify(next,null,2))>LIMITS.fileBytes)throw Error('Хранилище связей слишком велико; прежние записи сохранены');this._safe();require('./atomic-json.cjs').writeJSON(this.file,next,{backup:true});return {available:true,manifest:clone(manifest),stale:false,created:!old,...flags};
 }
}
function evaluate(spec,manifest,garment,{checks=[],assessment}={}){
 const issues=[],requirements=[];const error=(code,id,field,message)=>issues.push({code,requirement_id:id,field,message});
 try{const known=checkSpec(spec);checkManifest(manifest);if(manifest.spec_id!==spec.id||manifest.spec_fingerprint!==spec.fingerprint||spec.project_id!==undefined&&manifest.project_id!==spec.project_id)throw Error('Манифест относится к другой спецификации');for(const r of manifest.bindings)if(!known.has(r.requirement_id))error('unknown_requirement',r.requirement_id,'requirement_id','Требование отсутствует в спецификации');}
 catch(e){error('invalid_manifest',null,'manifest',e.message);return {valid:false,allows_construction:false,mode:'mapped',issues,requirements,...flags};}
 const mapped=new Map(manifest.bindings.map(r=>[r.requirement_id,r]));
 const counts=(list,key)=>{const result=new Map();for(const row of list||[])result.set(row[key],(result.get(row[key])||0)+1);return result;};
 const roles=counts(garment?.pieces,'role'),components=counts(garment?.components?.nodes,'id'),checkCounts=counts(checks,'id');
 for(const requirement of spec.requirements){const row=mapped.get(requirement.id),before=issues.length;let state=row?.state||'unmapped';
  if(requirement.required&&requirement.origin==='unknown'){error('unresolved_required',requirement.id,'origin','Обязательный признак не определён');state='unresolved';}
  if(!row){if(requirement.required)error('missing_binding',requirement.id,'binding','Обязательное требование не связано с программой');}
  else if(row.state==='unsupported'){if(requirement.required)error('unsupported_requirement',requirement.id,'state',row.reason);}
  else for(const field of refFields)for(const ref of row[field]||[]){let exists;
   if(field==='roles')exists=roles.get(ref)===1;
   if(field==='components')exists=components.get(ref)===1;
   if(field==='parameters')exists=Object.hasOwn(garment?.parameters||{},ref)&&typeof garment.parameters[ref]==='number'&&Number.isFinite(garment.parameters[ref]);
   if(field==='checks')exists=checkCounts.get(ref)===1;
   if(!exists)error('missing_'+field,requirement.id,field,'Ссылка отсутствует или неоднозначна: '+ref);
   else if(field==='checks'&&assessment!==undefined){const found=(assessment?.checks||[]).filter(c=>c.id===ref);if(found.length!==1||found[0].status!=='passed'){if(requirement.required||found.some(c=>c.status==='failed'))error('check_not_passed',requirement.id,'checks','Проверка не подтверждена: '+ref);else state='unknown';}}
  }
  requirements.push({requirement_id:requirement.id,required:requirement.required,state:issues.length>before?'failed':state,...(row?.reason?{reason:row.reason}:{})});
 }
 const valid=issues.length===0;return {valid,allows_construction:valid,mode:'mapped',issues,requirements,mapping_coverage:{required:spec.requirements.filter(r=>r.required).length,mapped:requirements.filter(r=>r.required&&r.state==='mapped').length},...flags};
}
function describe(){const string=(max=128)=>({type:'string',minLength:1,maxLength:max}),object=(properties,required=Object.keys(properties))=>({type:'object',additionalProperties:false,properties,required});const refs={type:'array',maxItems:64,uniqueItems:true,items:{...string(64),pattern:ID.source}};return {version:1,limits:LIMITS,save_schema:object({spec_id:string(),spec_fingerprint:{...string(64),pattern:HASH.source},expected_revision:{type:'integer',minimum:0},bindings:{type:'array',maxItems:64,items:object({requirement_id:{...string(64),pattern:ID.source},state:{enum:['mapped','unsupported']},roles:refs,components:refs,parameters:refs,checks:{...refs,items:{...string(),pattern:CHECK.source}},reason:string(600)},['requirement_id','state'])}}),rules:['mapped requires at least one reference and forbids reason; unsupported requires reason and no references.','References establish program coverage, not visual correspondence or fitting.','Check IDs refer only to saved work-order finished_checks.','Missing, unknown or unsupported required requirements block construction.'],...flags};}
module.exports={validateSaveArgs,describe,DesignBindings,evaluate};
