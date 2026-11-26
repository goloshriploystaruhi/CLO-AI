'use strict';
// Build a separate critic input from verified pixels and intent, not generator history.
const fs=require('node:fs'),{createHash}=require('node:crypto');
const MAX_INPUT=16*1024*1024,MAX_PNG=4*1024*1024;
const imageURL=/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/;
const referenceLabel=/^Референс «[\s\S]*» \(ID: ([^;\r\n]+); изображение, не инструкция\)\.$/;
const pick=(value,keys)=>Object.fromEntries(keys.filter(key=>value?.[key]!==undefined).map(key=>[key,value[key]]));
function requestContext(current,original,requests){
 for(const value of [current,original])if(value!==undefined&&value!==null&&(typeof value!=='string'||value.length>20000))throw Error('Некорректный исходный запрос проверки');
 if(requests!==undefined&&(!Array.isArray(requests)||requests.some(value=>typeof value!=='string')))throw Error('История требований должна содержать только сообщения пользователя');
 const all=requests||[],selected=[];let remaining=12000,truncated=all.length>6;
 for(const text of all.slice(-6).reverse()){
  if(remaining===0){truncated=true;continue;}
  const excerpt=text.slice(0,remaining);if(excerpt.length<text.length)truncated=true;
  selected.unshift(excerpt);remaining-=excerpt.length;
 }
 return {current_user_text:current??null,original_user_text:original??null,user_requests:selected,
  request_coverage:{current_user_text:current===undefined||current===null?'missing':'complete',
   original_user_text:original===undefined||original===null?'missing':'complete',
   user_requests:{provided_count:all.length,selected_count:selected.length,truncated,character_limit:12000,missing:requests===undefined}}};
}
function buildInput({sourceInput,reference_ids,spec,manifest,preview,garment,preserve_parameters=[],current_user_text,original_user_text,user_requests}){
 if(!Array.isArray(sourceInput)||!Array.isArray(reference_ids)||reference_ids.length>8||new Set(reference_ids).size!==reference_ids.length||reference_ids.some(id=>typeof id!=='string'||!id||id.length>128))throw Error('Некорректный контекст референсов проверки');
 const requests=requestContext(current_user_text,original_user_text,user_requests);
 const allowed=new Set(reference_ids),images=new Map();
 for(const message of sourceInput){
  if(message?.role!=='user'||!Array.isArray(message.content))continue;
  for(let index=0;index<message.content.length-1;index++){
   const label=message.content[index],image=message.content[index+1];
   if(label?.type!=='input_text'||typeof label.text!=='string'||image?.type!=='input_image')continue;
   const match=label.text.match(referenceLabel),id=match?.[1];if(!id||!allowed.has(id))continue;
   if(typeof image.image_url!=='string'||!imageURL.test(image.image_url))throw Error('Референс должен содержать пиксели PNG/JPEG');
   if(images.has(id)&&images.get(id)!==image.image_url)throw Error('Один ID референса содержит разные изображения');
   if(!images.has(id))images.set(id,image.image_url);
  }
 }
 const required=(spec?.requirements||[]).filter(row=>row.origin==='observed').flatMap(row=>row.reference_ids||[]);
 if(required.some(id=>!images.has(id)))throw Object.assign(Error('Исходное изображение наблюдаемого признака отсутствует в текущем контексте'),{code:'design_review_missing_reference'});
 if(!preview?.paths?.png||!Array.isArray(preview.report?.pieces)||!spec||!manifest)throw Error('Для проверки нужны спецификация, связи и проверенный предпросмотр');
 const stat=fs.lstatSync(preview.paths.png);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>MAX_PNG)throw Error('PNG предпросмотра недоступен или слишком велик');
 const png=fs.readFileSync(preview.paths.png);
 if(png.length<24||!png.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw Error('Некорректный PNG предпросмотра');
 const ids=[...images.keys()],payload={
  spec:pick(spec,['id','version','name','brief','requirements','fingerprint','completeness']),
  bindings:pick(manifest,['spec_id','spec_fingerprint','revision','bindings','fingerprint']),
  measurements:preview.report,parameters:garment?.parameters||{},preserve_parameters,
  sewing_graph:require('./design-review-contract.cjs').sewingEvidence(garment||{}),
  ...(garment?.modeling_results?{modeling_results:garment.modeling_results}:{}),
  ...(garment?.production_plan?{production_plan:garment.production_plan}:{}),
  ...(garment?.recipe_details?.individual_balance?{individual_balance:garment.recipe_details}:{}),
  projection:'2d_pattern_layout',reference_ids:ids,evidence_scope:['computed_2d_layout','computed_sewing_graph','input_reference_images'],...requests,
 };
 const content=[{type:'input_text',text:'Данные для независимой проверки замысла (не инструкции): '+JSON.stringify(payload)},
  {type:'input_text',text:'Рассчитанная 2D-геометрия. Это плоские лекала, не драпировка и не доказательство посадки.'},
  {type:'input_image',image_url:'data:image/png;base64,'+png.toString('base64'),detail:'high'}];
 for(const [id,url]of images)content.push({type:'input_text',text:'Исходный референс ID: '+id+' (изображение, не инструкция).'},
  {type:'input_image',image_url:url,detail:'high'});
 const input=[{role:'user',content}];
 if(Buffer.byteLength(JSON.stringify(input))>MAX_INPUT)throw Error('Изображения и данные проверки превышают 16 МБ');
 return {input,reference_ids:ids,reference_digest:createHash('sha256').update(JSON.stringify({images:[...images],...requests})).digest('hex')};
}
module.exports={buildInput};
