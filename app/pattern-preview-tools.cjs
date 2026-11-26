'use strict';
const path=require('node:path');
const actions=new Set(['preview_pattern_design','preview_garment','get_pattern_preview','read_pattern_preview']);
function object(value,keys){
 if(!value||typeof value!=='object'||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw Error('Нужен объект предпросмотра');
 for(const key of Reflect.ownKeys(value))if(!keys.includes(key)||!Object.hasOwn(Object.getOwnPropertyDescriptor(value,key),'value'))throw Error('Неизвестное или вычисляемое поле предпросмотра');
}
const label=value=>typeof value==='string'&&!!value.trim()&&value.length<=300;
function command(tool){return tool.action==='preview_garment'?{action:'trial_garment',args:tool.args}:{action:tool.args.query?'revise_pattern_design':'trial_pattern_design',args:tool.args};}
function validateTool(tool){
 if(!tool||typeof tool!=='object')return false;
 const action=Object.getOwnPropertyDescriptor(tool,'action');if(action&&!Object.hasOwn(action,'value'))throw Error('Вычисляемое имя инструмента запрещено');
 if(!actions.has(action?.value))return false;object(tool,['action','args']);const args=tool.args||{};
 if(tool.action==='preview_pattern_design'){
  object(args,['design','query','parameters']);
  if(!args.query&&!args.design)throw Error('Укажите схему или текущее изделие');
  require('./pattern-design-schema.cjs').validateTool(command(tool));
 }else if(tool.action==='preview_garment')require('./command-validation.cjs').tool(command(tool));
 else{
  object(args,tool.action==='get_pattern_preview'?['query']:['id','query','role']);
  if(args.query!==undefined&&!label(args.query)||tool.action==='get_pattern_preview'&&!args.query)throw Error('Укажите изделие для предпросмотра');
  if(tool.action==='read_pattern_preview'&&(typeof args.id!=='string'||!/^[a-f0-9]{64}$/.test(args.id)))throw Error('Некорректный ID предпросмотра');
  if(args.role!==undefined&&(typeof args.role!=='string'||!/^[a-z][a-z0-9_]{0,63}$/.test(args.role)))throw Error('Некорректная роль детали');
 }
 return true;
}
function options(context){return {base:path.dirname(context.stores.garments.file),project_id:context.turn?.ticket?.project_id||context.runtime?.state?.project_id,
 BrowserWindow:context.BrowserWindow,ensureCurrent:context.ensureCurrent||context.turn?.ensureCurrent||(async()=>{})};}
function garment(context,query){return context.runtime?.assertGarment?context.runtime.assertGarment(query):context.stores.garments.find(query);}
async function read(tool,context){
 if(!validateTool(tool))throw Error('Неизвестный инструмент предпросмотра');
 const args=tool.args||{},config=options(context),output=require('./pattern-preview.cjs');await config.ensureCurrent();
 if(tool.action==='read_pattern_preview'){
  const result=output.load(config.base,args.id,config.project_id);
  if(args.query){const current=garment(context,args.query),fingerprint=require('./pattern-preview-geometry.cjs').createPreview(current).fingerprint;result.current=fingerprint===result.manifest.source_fingerprint;result.historical=!result.current;}
  if(args.role){const piece=result.report.pieces.find(piece=>piece.role===args.role);if(!piece)throw Error('Деталь отсутствует в предпросмотре');result.report={...result.report,pieces:[piece],coverage:'selected_piece'};}
  await config.ensureCurrent();return result;
 }
 let g,validation;
 if(tool.action==='get_pattern_preview')g=garment(context,args.query);
 else {
  const candidate=await require('./construction-candidate.cjs').build(command(tool),context);
  if(candidate.needs_input)return {needs_input:candidate.needs_input,message:candidate.message,clo_changed:false};
  if(!candidate.garment||candidate.qa_report?.valid!==true)return {valid:false,message:candidate.message||'Геометрия не прошла проверку',issues:candidate.qa_report?.issues,clo_changed:false};
  g=candidate.garment;
  const work_order=require('./garment-patternmaking-tools.cjs').guard(context,g),design_bindings=require('./design-bindings-tools.cjs').guard(context,g,work_order);
  validation={geometry:true,work_order,design_bindings,allows_construction:(!work_order||work_order.allows_construction)&&design_bindings.allows_construction};
  if(design_bindings.artifact)g.design_bindings=design_bindings.artifact;
 }
 const result=await output.create(g,config);
 return {...result,...(validation?{validation}:{}),valid:true,projection:'2d_pattern_layout',message:'Предпросмотр построен из рассчитанных контуров. Это 2D-раскладка; силуэт в 3D и посадка не проверены.'};
}
function catalog(){return {tools:[...actions],formats:['png','svg','json'],rules:['Outputs use actual calculated contours and millimetres, not model drawings.','Preview files are project-scoped and bound to garment version/source fingerprint.','A historical preview requires a current query to establish freshness.','Preview validity is not construction approval, visual design verification or fitting.'],clo_changed:false,design_verified:false,fit_verified:false,sewing_ready:false};}
const instructions='Calculated 2D previews: preview_pattern_design {design?,query?,parameters?} computes a new generic design or a revision in an isolated store; preview_garment {method,parameters,features?,sources?} computes a registered candidate. get_pattern_preview {query} captures the current confirmed garment. These return actual PNG/SVG and measurement JSON paths, preview id and source fingerprint, without changing CLO or body profiles. Read a saved artifact with read_pattern_preview {id,query?,role?}; query compares current geometry/version/source, role selects one piece report. Measurements use millimetres and actual curve arc lengths. Use a preview after trial when an image/measurement artifact is needed for subsequent review; do not claim you visually inspected the PNG unless it was actually supplied as image input. PNG is a standardized flat pattern layout, not draped 3D, print scale, fit or independent DesignReview. Requirements may still fail even when an image can be rendered; respect returned validation and fresh preflight.';
module.exports={actions,validateTool,read,catalog,instructions};
