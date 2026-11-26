'use strict';
// Synthetic setup for old IPC regression fixtures, never imported by production.
// Tests of interpretation, workflow enforcement and critic behavior use their own clients.
const {PreviewWindow}=require('./test-preview-renderer.cjs');
const clone=value=>JSON.parse(JSON.stringify(value));
function rectangleDesign(patterns){
 if(!patterns.length||patterns.length>20||patterns.some(p=>p?.type!=='rectangle'||!Number.isFinite(p.width_mm)||p.width_mm<=0||!Number.isFinite(p.height_mm)||p.height_mm<=0||['rotate_deg','reflect_axis','scale','translate'].some(k=>p[k]!==undefined)))return null;
 const used=new Set(),parameters={},pieces=patterns.map((p,index)=>{
  const role=p.role||(!index?'front':'fixture_part_'+(index+1));
  if(!/^[a-z][a-z0-9_]{0,63}$/.test(role)||used.has(role))throw Error('Synthetic rectangle fixture needs distinct valid roles');used.add(role);
  const width=index?'width_'+(index+1)+'_mm':'width_mm',height=index?'height_'+(index+1)+'_mm':'height_mm';parameters[width]=p.width_mm;parameters[height]=p.height_mm;
  return {role,name:p.name||role,primitive:{type:'rectangle',width:'p_'+width,height:'p_'+height},...(index?{translate:[index*1000,0]}:{})};
 });
 return {version:1,name:'Synthetic rectangle fixture',category:'custom',parameters,measurements:[],pieces,...(pieces.length>1?{assembly_groups:pieces.map(p=>[p.role])}:{})};
}
function convert(reply){
 const result=clone(reply),envelope=result.dialogue||result;
 if(Array.isArray(envelope.tools))for(const tool of envelope.tools){
  if(tool.action!=='create_parametric_piece')continue;const design=rectangleDesign([tool.args?.pattern]);if(design){tool.action='create_pattern_design';tool.args={design};}
 }
 else if(!result.relations&&Array.isArray(result.patterns)){
  const design=rectangleDesign(result.patterns);if(design){delete result.patterns;result.tools=[{action:'create_pattern_design',args:{design}}];}
 }else if(Number.isFinite(result.width_mm)&&Number.isFinite(result.height_mm)){
  const design=rectangleDesign([{type:'rectangle',width_mm:result.width_mm,height_mm:result.height_mm}]);if(design)return {tools:[{action:'create_pattern_design',args:{design}}]};
 }
 return result;
}
function critique(options){
 const text=options.input[0].content[0].text,payload=JSON.parse(text.slice(text.indexOf('{'))),pieces=payload.measurements.pieces,known=new Set(pieces.map(p=>p.role));
 return {text:JSON.stringify({requirements:payload.spec.requirements.map(requirement=>{
  const binding=payload.bindings.bindings.find(b=>b.requirement_id===requirement.id),roles=(binding?.roles||pieces.map(p=>p.role)).filter(role=>known.has(role));
  const reference_ids=(requirement.reference_ids||[]).filter(id=>payload.reference_ids.includes(id));
  const assessed=requirement.origin!=='unknown'&&roles.length>0&&(requirement.origin!=='observed'||reference_ids.length>0);
  return {id:requirement.id,status:assessed?'passed':'unknown',basis:assessed?'2d':'insufficient',evidence:{roles,metrics:roles.slice(0,1).map(role=>role+'.seam_bounds_mm.height'),reference_ids},message:'Deterministic synthetic fixture assessment.'};
 })})};
}
async function seed(tool,options,runtime){
 if(!['create_pattern_design','create_garment','develop_garment','plan_garment'].includes(tool.action))return;
 const text=[...(runtime.stores.conversation.data.messages||[])].reverse().find(row=>row.role==='user'&&typeof row.text==='string')?.text;
 if(!text)return;
 const context={stores:runtime.stores,runtime,turn:{current_user_text:text,construction_context_writable:true,allowApproximate:options.instructions?.includes('The user explicitly approved continuing this draft with missing data.')===true,design_reference_ids:[]}};
 let actual;try{actual=await require('../../app/construction-candidate.cjs').build(tool.action==='plan_garment'?{...tool,action:'create_garment'}:tool,context);}catch{return;}
 if(!actual.garment||actual.needs_input)return;
 const garment=actual.garment,orders=require('../../app/garment-patternmaking-tools.cjs').orders(context),specs=require('../../app/design-spec-tools.cjs'),bindings=require('../../app/design-bindings-tools.cjs');
 let order=orders.active();
 if(!order||order.binding&&order.binding.garment_id!==garment.id)order=orders.save({name:'Synthetic regression fixture',brief:text.slice(0,6000),required_roles:garment.pieces.map(p=>p.role)}).order;
 context.turn.work_order_id=order.id;
 let current=specs.current(context);
 if(!current?.current)current=await specs.read({action:'save_design_spec',args:{order_id:order.id,expected_order_revision:order.revision,requirements:[{id:'fixture_outline',kind:'silhouette',description:text.slice(0,1000),required:true,origin:'user_specified'}]}},context);
 const saved=bindings.store(context).read({spec:current.spec});
 if(!saved.available||saved.stale)await bindings.read({action:'save_design_bindings',args:{spec_id:current.spec.id,spec_fingerprint:current.spec.fingerprint,expected_revision:0,bindings:current.spec.requirements.filter(r=>r.required).map(r=>({requirement_id:r.id,state:'mapped',roles:order.required_roles,parameters:Object.keys(garment.parameters||{}).filter(key=>typeof garment.parameters[key]==='number').slice(0,64)}))}},context);
}
function wrap(client,{runtime}){
 return {...client,getSession:client.getSession?.bind(client),streamResponse:async options=>{
  if(options.designReview)return critique(options);
  const response=await client.streamResponse(options);let reply;try{reply=JSON.parse(response.text);}catch{return response;}
  const converted=convert(reply);
  for(const tool of converted.dialogue?.tools||converted.tools||[])await seed(tool,options,runtime);
  return {...response,text:JSON.stringify(converted)};
 }};
}
module.exports={wrap,PreviewWindow};
