'use strict';

const {createHash}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const action='prepare_new_construction';
const creations=new Set(['create_pattern_design','create_garment','develop_garment']);
const work=require('./garment-patternmaking-tools.cjs');
const specs=require('./design-spec-tools.cjs');
const bindings=require('./design-bindings-tools.cjs');
const id='0'.repeat(64);
const defaults={finished_checks:[],preserve_parameters:[],assumptions:[],fabric:{type:'unknown',source:'unknown'}};

const instructions=`For an explicit NEW construction, use one JSON tool: ${action} {order:{name,brief,required_roles,finished_checks?},requirements:[{id,kind,description,required,origin,reference_ids?}],bindings:[{requirement_id,state,roles?,parameters?,components?,checks?,reason?}],construction:{action,args}}. The host resolves IDs and runs geometric preflight and independent DesignReview automatically; submit a creation command directly. Keep separate tools for revisions. Needed inputs may be requested through plan_garment. Requirement id is lower snake_case; kind: category|silhouette|length|neckline|collar|sleeve|pocket|closure|symmetry|layers|material|other; origin: user_specified|observed|assumed|unknown; required is boolean. Only observed requirements use reference_ids, copied from the supplied images. For mapped bindings start with roles:["actual_piece_role"] (array of role IDs, not primitive types). Optional parameters is an array of bare keys such as ["width_mm"], with no p_ prefix. Omit reason from mapped bindings. Unsupported requires reason and no references. For initial dimensions use finished_checks [{id,role,kind:width|height|segment_length|seam_length|perimeter,target_mm,tolerance_mm,seam?,segments?,contour?}]. Width/height check the whole piece. Omit preserve_parameters on new construction because it compares against a prior confirmed version. Keep all explicit dimensions, roles, sources and features. If the bundle saved its intent but the candidate failed preflight, correct geometry and send just the inner creation tool against the same saved requirements.`;

const example={order:{name:'Panel',brief:'Requested panel outline',required_roles:['front'],finished_checks:[{id:'width',role:'front',kind:'width',target_mm:100,tolerance_mm:.1}]},requirements:[{id:'outline',kind:'silhouette',description:'Flat rectangular outline in the requested dimensions',required:true,origin:'user_specified'}],bindings:[{requirement_id:'outline',state:'mapped',roles:['front'],parameters:['width_mm','height_mm'],checks:['width']}],construction:{action:'create_pattern_design',args:{design:{version:1,name:'Panel',category:'custom',parameters:{width_mm:100,height_mm:200},measurements:[],pieces:[{role:'front',name:'Front',primitive:{type:'rectangle',width:'p_width_mm',height:'p_height_mm'}}]}}}};

function validate(args){
 if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).length!==4||!['order','requirements','bindings','construction'].every(key=>Object.hasOwn(args,key)))throw Error('Нужны order, requirements, bindings и construction');
 const {order,requirements,bindings:rows,construction}=args;
 work.validateTool({action:'save_pattern_work_order',args:order});
 if(!order?.name||!order.brief||!order.required_roles?.length||['id','expected_revision','query','brief_change_quote'].some(key=>Object.hasOwn(order,key)))throw Error('Пакет требует новое задание с name, brief и required_roles');
 if(order.preserve_parameters?.length)throw Error('При первом построении укажите целевые размеры через finished_checks. Для preserve_parameters нужна подтверждённая предыдущая версия');
 specs.validateTool({action:'save_design_spec',args:{order_id:id,expected_order_revision:1,requirements}});
 bindings.validateTool({action:'save_design_bindings',args:{spec_id:id,spec_fingerprint:id,expected_revision:0,bindings:rows}});
 const requirementIds=new Set(requirements.map(row=>row.id));
 const boundIds=new Set(rows.map(row=>row.requirement_id));
 if(rows.some(row=>!requirementIds.has(row.requirement_id))||requirements.some(row=>row.required&&!boundIds.has(row.id)))throw Error('Связи должны ссылаться на реальные требования и охватывать все обязательные требования');
 if(!creations.has(construction?.action)||!construction.args)throw Error('construction должен содержать create_pattern_design, create_garment или develop_garment');
 require('./command-validation.cjs').tool(construction);
 if(construction.action!=='create_pattern_design'&&!construction.args.method)throw Error('Для новой конструкции укажите method');
}

function prompt(text,stores,{allowApproximate=false}={}){
 const catalog=Object.values(require('../engine/construction-catalog.json')).filter(method=>!method.legacy);
 const methods=catalog.map(method=>text.includes(method.id)?{
  id:method.id,variant:method.variant,measurements:method.required_measurements,parameters:method.required_parameters
 }:[method.id,method.name]);
 const profile=stores.profiles.data.profiles.find(row=>row.id===stores.profiles.data.active);
 const measured=Object.fromEntries(Object.entries(profile?.measurements||{}).map(([key,{value,unit,status}])=>[key,{value,unit,status}]));
 return [
  'Return strict JSON {"tools":[{"action":"prepare_new_construction","args":{...}}]} for explicit new drafting, or {"message":"Russian answer"} for a question/refusal. One creation command per response.',
  instructions,
  'Complete example (replace the example dimensions and brief): '+JSON.stringify({tools:[{action,args:example}]}),
  'Choose create_garment {method,parameters} for a matching documented base, or create_pattern_design {design} for custom geometry. Independent unsewn assemblies use assembly_groups containing every role once. Use ONLY tshirt_setin_engineering_v1 for a classic set-in T-shirt. Never invent seams, body values or fabrication evidence.',
  'For unfamiliar geometry call get_construction_capabilities {}; for detailed method prerequisites call get_required_measurements {method:"garment:<method ID>"}. Use local research only when it resolves a concrete gap. Sizes are mm, m_<id> is a real body measurement and p_<key> an explicit garment parameter. For a registered base with missing inputs plan_garment {method,parameters} asks for those inputs.',
  'For an explicit split, princess seam, merge, slash-and-spread, dart transfer or knife pleat inspect get_construction_capabilities and use generic.modeling. Bind the requirements to the final roles and use final named seams in finished checks. Modeling in operations text alone does not change geometry.',
  'For suitable set-in sleeve, stand collar, hood, patch pocket, waistband or straight zipper facing inspect generic.component_library. Use components.library with exact host interfaces and final roles. Template seam lengths are measured by the engine.',
  'For a requested cutting or sewing package, inspect generic.production. Declare the cut mode for every final role, named allowances, measured hems and the actual opening and facings for a supported zipper. Provide the assembly sequence without claiming expert approval.',
  'For measured individual skirt or sleeveless bodice balance, load get_patternmaking_recipe {id:"individual_skirt_v1" or "individual_sleeveless_v1"}. Keep measurements from the returned design. Use get_required_measurements with "recipe:"+recipe ID if needed. Do not divide a total body girth or substitute an unmeasured side.',
  allowApproximate?'The user explicitly approved continuing this draft with missing data. Use the supported approximation path with disclosed assumptions. Do not write reference values to the body profile.':'Never infer consent to approximate.',
  'Native sewing and automatic 3D arrangement are unavailable. Do not promise fit, drape or CLO confirmation. Discussion remains discussion. Respect the current text and actual references.',
  'Active person context: '+JSON.stringify({sex:profile?.metadata?.sex,measurements:measured})+'. Registered methods: '+JSON.stringify(methods)+'.'
 ].join('\n');
}

async function save(args,context){
 validate(args);
 const {turn}=context;
 if(turn?.construction_context_writable!==true||!turn.current_user_text?.trim())throw Error('Для сохранения требований необходимо явное поручение пользователя');
 const references=turn.design_reference_ids||[];
 if(args.requirements.some(row=>(row.reference_ids||[]).some(ref=>!references.includes(ref))))throw Error('Референс требования недоступен в текущем запросе');
 const orders=work.orders(context);
 const active=turn.work_order_id?orders.read({id:turn.work_order_id}).order:orders.active();
 const expected={...defaults,...args.order};
 const orderFields=['name','brief','required_roles','finished_checks','preserve_parameters','assumptions','fabric','closure'];
 const matches=active&&!active.binding&&orderFields.every(key=>isDeepStrictEqual(active[key],expected[key]));
 if(turn.work_order_id&&!matches)throw Error('Задание текущего запроса уже сохранено. Исправьте программу без изменения требований');
 if(matches){
  const saved=specs.store(context).read({order:active});
  const source=createHash('sha256').update(turn.current_user_text).digest('hex');
  if(saved.available&&saved.spec.provenance.user_message_sha256!==source)throw Error('Задание относится к другому запросу. Сформулируйте отдельное задание для новой конструкции');
 }
 const order=matches?active:(await work.read({action:'save_pattern_work_order',args:args.order},context)).order;
 turn.work_order_id=order.id;
 const {spec}=specs.store(context).save({order_id:order.id,expected_order_revision:order.revision,requirements:args.requirements},{order,user_message:turn.current_user_text,reference_ids:references});
 const store=bindings.store(context);
 const prior=store.read({spec});
 if(prior.available&&!isDeepStrictEqual(prior.manifest.bindings,args.bindings))throw Error('Связи уже сохранены. Для их изменения используйте save_design_bindings с актуальной версией');
 store.save({spec_id:spec.id,spec_fingerprint:spec.fingerprint,expected_revision:prior.manifest?.revision||0,bindings:args.bindings},{spec});
 return {order_id:order.id,spec_id:spec.id};
}

module.exports={action,instructions,validate,save,prompt};
