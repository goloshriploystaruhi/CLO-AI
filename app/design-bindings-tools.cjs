'use strict';
const path=require('node:path');
const specs=require('./design-spec-tools.cjs'),work=require('./garment-patternmaking-tools.cjs');
const actions=new Set(['save_design_bindings','read_design_bindings','check_design_bindings']);
const contextActions=new Set(['save_design_bindings']);
const flags={clo_changed:false,profile_changed:false,fit_verified:false,sewing_ready:false,design_verified:false};
function object(value,keys){
 if(!value||typeof value!=='object'||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw Error('Нужен объект связей требований');
 for(const key of Reflect.ownKeys(value))if(!keys.includes(key)||!Object.hasOwn(Object.getOwnPropertyDescriptor(value,key),'value'))throw Error('Неизвестное или вычисляемое поле связей');
}
function validateTool(tool){
 if(!tool||typeof tool!=='object')return false;
 const action=Object.getOwnPropertyDescriptor(tool,'action');if(action&&!Object.hasOwn(action,'value'))throw Error('Вычисляемое имя инструмента запрещено');
 if(!actions.has(action?.value))return false;object(tool,['action','args']);
 const args=tool.args===undefined?{}:tool.args;
 if(action.value==='save_design_bindings')require('./design-bindings.cjs').validateSaveArgs(args);
 else {const key=action.value==='check_design_bindings'?'query':'spec_id';object(args,[key]);if(args[key]!==undefined&&(typeof args[key]!=='string'||!args[key].trim()||args[key].length>(key==='query'?300:128)))throw Error('Некорректный ID конструкции или спецификации');if(key==='query'&&!args.query)throw Error('Укажите конструкцию для проверки');}
 return true;
}
function store(context){return new(require('./design-bindings.cjs').DesignBindings)(path.join(path.dirname(context.stores.garments.file),'design-bindings.json'),{project_id:context.turn?.ticket?.project_id||context.runtime?.state?.project_id});}
function resolveSpec(context,id){
 if(!id)return specs.current(context);
 const historical=specs.store(context).read({id});if(!historical.available)return historical;
 const order=work.orders(context).read({id:historical.spec.order_id}).order;
 const current=specs.store(context).read({order});return current.spec?.id===id?current:historical;
}
function failure(code,message,extra={}){return {valid:false,allows_construction:false,mode:'mapped',message,issues:[{code,field:'design_bindings',message}],...extra,...flags};}
function guard(context,garment,workOrder){
 const previous=context.stores.garments.data?.garments?.find(g=>g.id===garment.id);
 const protectedIntent=previous?.design_bindings||garment.design_bindings;
 const orderId=workOrder?.order_id||protectedIntent?.order_id;
 if(!orderId)return protectedIntent?failure('DESIGN_SPEC_MISSING','Не найдено задание сохранённых требований изделия.'): {valid:true,allows_construction:true,mode:'legacy',reason:'no_design_spec',...flags};
 const order=work.orders(context).read({id:orderId}).order;
 if(protectedIntent&&protectedIntent.order_id!==order.id&&!context.turn?.work_order_quote)return failure('DESIGN_BRIEF_REVISION_REQUIRED','Смена применённого замысла требует явного пересмотра задания по текущему поручению.');
 const result=specs.store(context).read({order});
 if(!result.available)return protectedIntent?failure('DESIGN_SPEC_MISSING','Для правки изделия нужна актуальная спецификация замысла.'): {valid:true,allows_construction:true,mode:'legacy',reason:'no_design_spec',...flags};
 if(!result.current)return failure('DESIGN_SPEC_STALE','Спецификация устарела. Сохраните замысел текущей версии задания.',{spec_id:result.spec.id});
 const saved=store(context).read({spec:result.spec});
 if(!saved.available||saved.stale)return failure('DESIGN_BINDINGS_MISSING','Свяжите обязательные требования с программой через save_design_bindings.',{spec_id:result.spec.id});
 if(protectedIntent?.order_id===order.id){
  const original=specs.store(context).read({id:protectedIntent.spec_id});
  if(!original.available)return failure('DESIGN_SPEC_MISSING','Исходная спецификация изделия не найдена.');
  for(const required of original.spec.requirements.filter(row=>row.required)){
   const next=result.spec.requirements.find(row=>row.id===required.id),old=protectedIntent.bindings.find(row=>row.requirement_id===required.id),binding=saved.manifest.bindings.find(row=>row.requirement_id===required.id);
   if(!next?.required||next.kind!==required.kind||next.description!==required.description||old?.state==='mapped'&&(binding?.state!=='mapped'||['roles','components','parameters','checks'].some(key=>(old[key]||[]).some(ref=>!binding[key]?.includes(ref)))))return failure('DESIGN_BINDING_WEAKENED','Нельзя удалить или ослабить применённое требование «'+required.id+'». Для изменённого замысла пересмотрите задание явно.');
  }
 }
 const report=require('./design-bindings.cjs').evaluate(result.spec,saved.manifest,garment,{checks:order.finished_checks,assessment:workOrder});
 return {...report,spec_id:result.spec.id,binding_revision:saved.manifest.revision,
  message:report.valid?'Связи требований существуют в рассчитанной конструкции. Форма и посадка отдельно не подтверждены.':report.issues.map(issue=>issue.message).join('\n'),
  ...(report.valid?{artifact:{...saved.manifest,order_id:order.id,order_revision:order.revision}}:{}),...flags};
}
function current(context){const spec=specs.current(context);return spec?{...spec,bindings:store(context).read({spec:spec.spec}),...flags}:null;}
async function read(tool,context){
 if(!validateTool(tool))throw Error('Неизвестный инструмент связей');const args=tool.args||{};
 if(tool.action==='check_design_bindings'){
  const garment=context.runtime?.assertGarment?context.runtime.assertGarment(args.query):context.stores.garments.find(args.query);
  return guard(context,garment,work.guard(context,garment));
 }
 const spec=resolveSpec(context,args.spec_id);
 if(tool.action==='read_design_bindings')return spec?.available?{...store(context).read({spec:spec.spec}),spec_current:spec.current,...flags}:{available:false,...flags};
 if(context.turn?.construction_context_writable===false)throw Error('Обсуждение не разрешает менять связи требований');
 if(!spec?.current)throw Error('Для сохранения связей нужна актуальная спецификация замысла');
 return {...store(context).save(args,{spec:spec.spec}),...flags};
}
function catalog(){return {tools:[...actions],schema:require('./design-bindings.cjs').describe(),...flags};}
const instructions='Requirement bindings: inspect design_bindings schema in get_construction_capabilities. After saving DesignSpec, save_design_bindings {spec_id,spec_fingerprint,expected_revision:0 for first save or current manifest revision,bindings:[{requirement_id,state:mapped|unsupported,roles?:[piece role],components?:[node ID],parameters?:[parameter key],checks?:[finished-check ID],reason?:text for unsupported}]}. Read with read_design_bindings {spec_id?}; inspect an applied garment with check_design_bindings {query}. Map every mandatory requirement to actual program elements before trial/create. An unsupported requirement must name the missing operation; it never counts as implemented. Unknown mandatory features require clarification. Only existing work-order finished_checks can be referenced as checks; do not invent check IDs. Keep these declarations outside Python design schema. Mapping checks existence and numerical-check status, NOT the shape, semantic correctness or fit. Preserve requirements on edits; never remove a mapping or change the brief merely to pass. Existing garments without a DesignSpec use explicit legacy mode. Once tracked, an edited garment cannot silently return to legacy mode. Metadata does not authorize native operations.';
module.exports={actions,contextActions,validateTool,store,guard,current,read,catalog,instructions};
