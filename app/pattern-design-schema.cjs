const designKeys=['version','name','category','parameters','measurements','variables','seam_allowance_mm','pieces','relations','operations','modeling','production','sources','notes','intended_sex','parameter_labels','material','checks','pattern_checks','recipe','assembly_groups','components'];
const individualRecipes=require('../engine/engineering/individual-foundations.json').recipes;
const knownRecipe=id=>id==='patternmaking_skirt_v1'||typeof id==='string'&&Object.hasOwn(individualRecipes,id);
function object(value,allowed,required=[]){if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Нужен объект конструкции');for(const key of Object.keys(value))if(!allowed.includes(key))throw Error('Неизвестное свойство конструкции: '+key);for(const key of required)if(value[key]===undefined)throw Error('Не указано свойство конструкции: '+key);}
function boundedJSON(value){let nodes=0;function check(v,depth){if(++nodes>14000||depth>24)throw Error('Описание конструкции слишком сложное');if(typeof v==='number'&&(!Number.isFinite(v)||Math.abs(v)>10000))throw Error('Размер конструкции выходит за пределы ±10000 мм');if(typeof v==='string'&&v.length>4000)throw Error('Слишком длинное описание конструкции');if(v&&typeof v==='object')for(const key of Object.keys(v)){if(['__proto__','constructor','prototype'].includes(key))throw Error('Недопустимое свойство конструкции');check(v[key],depth+1);}}check(value,0);if(JSON.stringify(value).length>300000)throw Error('Описание конструкции слишком большое');}
const roleId=id=>typeof id==='string'&&/^[a-z][a-z0-9_]{0,63}$/.test(id);
const formula=value=>typeof value==='number'&&Number.isFinite(value)||typeof value==='string'&&value.trim().length>0&&value.length<=256;
function modelRoles(design){
 const {modeling,pieces}=design,source=pieces.map(p=>p?.role);
 if(modeling===undefined)return source;
 if(design.recipe!==undefined||design.components!==undefined)throw Error('Моделирование задаётся для явной схемы без зарегистрированных узлов и рецепта');
 if(!Array.isArray(modeling)||!modeling.length||modeling.length>12||!source.every(roleId)||new Set(source).size!==source.length)throw Error('Допустимо 1–12 операций по уникальным исходным деталям');
 const fields={
  split:['piece','at','outputs'],princess_seam:['piece','at','outputs','controls'],merge:['pieces','seams','output'],
  slash_spread:['piece','at','angle_deg'],transfer_dart:['piece','dart_segment','target'],knife_pleat:['piece','at','depth_mm']
 };
 const pair=value=>Array.isArray(value)&&value.length===2;
 const segment=i=>Number.isInteger(i)&&i>=0&&i<64;
 const anchor=value=>{
  object(value,['segment','t'],['segment','t']);
  if(!segment(value.segment)||!formula(value.t)||typeof value.t==='number'&&(value.t<0||value.t>=1))throw Error('Точка моделирования требует индекс участка и долю 0 ≤ t < 1');
 };
 const used=new Set(),outputs=new Set();
 for(const step of modeling){
  if(!Object.hasOwn(fields,step?.type))throw Error('Неизвестный вид операции моделирования');
  const keys=['type',...fields[step.type]];
  object(step,step.type==='princess_seam'?[...keys,'dart_segment']:keys,keys);
  const merging=step.type==='merge',splitting=step.type==='split'||step.type==='princess_seam';
  const inputs=merging?step.pieces:[step.piece];
  if(merging&&(!pair(inputs)||!pair(step.seams)||!step.seams.every(roleId))||new Set(inputs).size!==inputs.length||inputs.some(id=>!source.includes(id)||used.has(id)))throw Error('Операция требует разные, ещё не изменённые исходные детали');
  for(const id of inputs)used.add(id);
  if(step.at!==undefined){
   if(!pair(step.at))throw Error('Моделирование требует две точки на границе');
   step.at.forEach(anchor);
  }
  if((step.type==='transfer_dart'||step.dart_segment!==undefined)&&!segment(step.dart_segment))throw Error('Укажите индекс первой стороны вытачки');
  if(step.type==='transfer_dart')anchor(step.target);
  if(step.type==='princess_seam'&&(!pair(step.controls)||!step.controls.every(p=>pair(p)&&p.every(formula))))throw Error('Рельеф требует две контрольные точки');
  for(const key of ['depth_mm','angle_deg'])if(step[key]!==undefined&&!formula(step[key]))throw Error('Размер моделирования задаётся числом или формулой');
  if(splitting&&!pair(step.outputs))throw Error('Разрез требует две выходные детали');
  for(const result of splitting?step.outputs:merging?[step.output]:[]){
   object(result,['role','name'],['role','name']);
   if(!roleId(result.role)||typeof result.name!=='string'||!result.name.trim()||result.name.length>300||outputs.has(result.role)||source.includes(result.role)&&!inputs.includes(result.role))throw Error('Недопустимая роль или имя результата моделирования');
   outputs.add(result.role);
  }
  if(!splitting&&!merging)outputs.add(step.piece);
 }
 const result=[...source.filter(id=>!used.has(id)),...outputs];
 if(result.length>64)throw Error('После моделирования допустимо до 64 деталей');
 return result;
}
function validateDesign(design){
 boundedJSON(design);object(design,designKeys,['version','name','category','parameters','measurements','pieces']);if(design.version!==1)throw Error('Неизвестная версия описания конструкции');if(typeof design.name!=='string'||!design.name.trim()||design.name.length>200)throw Error('Укажите название конструкции');
 if(design.components!==undefined)require('./component-schema.cjs').validate(design);
 if(design.recipe!==undefined&&!knownRecipe(design.recipe))throw Error('Неизвестный проверяемый рецепт конструкции');
 if(!Array.isArray(design.pieces)||(design.recipe?design.pieces.length!==0:design.pieces.length<1||design.pieces.length>64))throw Error(design.recipe?'Детали рецепта рассчитывает движок; передайте пустой список pieces':'Допустимо от 1 до 64 деталей');
 const finalRoles=modelRoles(design);
 if(design.components?.library)finalRoles.push(...require('./component-schema.cjs').libraryRoles(design));
 if(design.production!==undefined){
  if(design.recipe)throw Error('Технологические сведения задаются для явной параметрической схемы');
  const p=design.production;
  object(p,['version','pieces','closures','instructions'],['version','pieces','instructions']);
  if(p.version!==1)throw Error('Неизвестная версия технологического комплекта');
  object(p.pieces,finalRoles,finalRoles);
  for(const row of Object.values(p.pieces)){
   object(row,['cut','allowances','hem','bevel','marks'],['cut']);
   object(row.cut,['mode','quantity','seam'],['mode','quantity']);
   if(!['single','mirror_pair','on_fold'].includes(row.cut.mode)||!Number.isInteger(row.cut.quantity)||row.cut.quantity<1||row.cut.quantity>8||
     row.cut.mode==='mirror_pair'&&row.cut.quantity!==2||(row.cut.mode==='on_fold'?!roleId(row.cut.seam):row.cut.seam!==undefined))throw Error('Некорректный режим раскроя');
  }
  if(!Array.isArray(p.instructions)||!p.instructions.length||p.instructions.length>10||p.instructions.some(s=>typeof s!=='string'||!s.trim()||s.length>210))throw Error('Нужно от 1 до 10 операций сборки');
  if(p.closures!==undefined&&(!Array.isArray(p.closures)||p.closures.length>4))throw Error('Допустимо до 4 молний');
 }
 for(const piece of design.pieces){
  const lines=piece?.internal_lines;
  if(lines===undefined)continue;
  if(!lines||typeof lines!=='object'||Array.isArray(lines)||Object.keys(lines).length>16||Object.entries(lines).some(([name,line])=>!roleId(name)||!Array.isArray(line)||line.length<2||line.length>32||line.some(p=>!Array.isArray(p)||p.length!==2||!p.every(formula))))throw Error('Некорректные именованные внутренние линии');
 }
 if(design.assembly_groups!==undefined){
  const groups=design.assembly_groups,role=id=>typeof id==='string'&&/^[a-z][a-z0-9_]{0,63}$/.test(id);
  if(!Array.isArray(groups)||!groups.length||groups.length>64||groups.some(group=>!Array.isArray(group)||!group.length||group.length>64||group.some(id=>!role(id))))throw Error('Группы сборки: от 1 до 64 непустых списков ролей деталей');
  const roles=groups.flat();if(roles.length>64||new Set(roles).size!==roles.length)throw Error('Каждая деталь должна входить ровно в одну группу сборки');
  if(!design.recipe&&(roles.length!==finalRoles.length||finalRoles.some(role=>!roles.includes(role))))throw Error('Группы сборки должны охватывать все детали комплекта без неизвестных ролей');
 }
 if(design.parameters!==undefined&&(!design.parameters||typeof design.parameters!=='object'||Array.isArray(design.parameters)||Object.values(design.parameters).some(v=>typeof v!=='number'||!Number.isFinite(v))))throw Error('Параметры конструкции должны быть конечными числами');
 if(design.measurements!==undefined&&(!Array.isArray(design.measurements)||design.measurements.length>64||new Set(design.measurements).size!==design.measurements.length||design.measurements.some(id=>typeof id!=='string'||!/^[a-z][a-z0-9_-]{0,95}$/.test(id))))throw Error('Некорректный список мерок конструкции');
 if(design.intended_sex!==undefined&&!['female','male','unspecified'].includes(design.intended_sex))throw Error('Некорректное назначение конструкции по полу');
 if(design.sources!==undefined&&(!Array.isArray(design.sources)||design.sources.length>8||design.sources.some(s=>typeof s!=='string'||!/^https:\/\//.test(s))))throw Error('Источники конструкции должны быть ссылками HTTPS');
 for(const key of ['operations','notes'])if(design[key]!==undefined&&(!Array.isArray(design[key])||design[key].length>80||design[key].some(s=>typeof s!=='string')))throw Error('Некорректные пояснения к конструкции');
 if(design.relations!==undefined){
  if(!Array.isArray(design.relations))throw Error('Связи деталей должны быть списком');
  for(const relation of design.relations){
   if(relation?.alignment===undefined)continue;
   const a=relation.alignment;
   if(!Array.isArray(a)||a.length<2||a.length>16||a.some(v=>typeof v!=='number'||!Number.isFinite(v)||v<0||v>1)||a[0]!==0||a.at(-1)!==1||a.some((v,i)=>i>0&&v<=a[i-1]))throw Error('Контрольные позиции шва: 2–16 возрастающих долей от 0 до 1, включая оба конца');
  }
 }
 if(design.pattern_checks!==undefined){
  if(!Array.isArray(design.pattern_checks)||design.pattern_checks.length>64)throw Error('Допустимо до 64 конструктивных проверок');
  const ident=value=>typeof value==='string'&&/^[a-z][a-z0-9_]{0,63}$/.test(value),formula=value=>typeof value==='number'&&Number.isFinite(value)||typeof value==='string'&&value.trim().length>0;
  for(const check of design.pattern_checks){
   if(check?.type==='fold'){
    object(check,['type','piece','seam','tolerance_deg'],['type','piece','seam']);
    if(!ident(check.seam)||check.tolerance_deg!==undefined&&(typeof check.tolerance_deg!=='number'||!Number.isFinite(check.tolerance_deg)||check.tolerance_deg<0||check.tolerance_deg>2))throw Error('Проверка сгиба: нужен именованный участок и допуск 0–2°');
   }else if(check?.type==='within'){
    object(check,['type','piece','parent','translate','rotate_deg','mirror','tolerance_mm'],['type','piece','parent','translate']);
    if(!ident(check.parent)||!Array.isArray(check.translate)||check.translate.length!==2||!check.translate.every(formula)||check.rotate_deg!==undefined&&!formula(check.rotate_deg)||check.mirror!==undefined&&!['x','y'].includes(check.mirror)||check.tolerance_mm!==undefined&&(typeof check.tolerance_mm!=='number'||!Number.isFinite(check.tolerance_mm)||check.tolerance_mm<0||check.tolerance_mm>1))throw Error('Проверка вложенной детали: укажите основную деталь, положение и допуск 0–1 мм');
   }else throw Error('Неизвестная конструктивная проверка');
   if(!ident(check.piece))throw Error('Укажите роль детали конструктивной проверки');
  }
 }
 return design;
}
function validateTool(tool){
 if(tool.action==='prepare_new_construction'){object(tool,['action','args'],['action','args']);require('./construction-bundle.cjs').validate(tool.args);return true;}
 if(require('./design-review.cjs').validateTool(tool))return true;
 if(require('./pattern-preview-tools.cjs').validateTool(tool))return true;
 if(require('./design-bindings-tools.cjs').validateTool(tool))return true;
 if(require('./design-spec-tools.cjs').validateTool(tool))return true;
 if(tool.action==='get_garment_components'){object(tool.args,['query'],['query']);if(typeof tool.args.query!=='string'||!tool.args.query.trim()||tool.args.query.length>300)throw Error('Укажите изделие для просмотра узлов');return true;}
 if(tool.action==='read_construction_checkpoint'){require('./construction-checkpoints.cjs').validate(tool.args);return true;}
 if(require('./garment-patternmaking-tools.cjs').validateTool(tool))return true;
 if(require('./tailoring-tools.cjs').validateTool(tool))return true;
 const schemas={get_construction_capabilities:[],create_pattern_design:['design'],trial_pattern_design:['design','query'],revise_pattern_design:['query','parameters','design'],list_design_recipes:['query'],get_design_recipe:['id'],export_print_patterns:['query','format'],search_patternmaking_knowledge:['query','limit'],read_patternmaking_knowledge:['id'],get_patternmaking_recipe:['id','parameters']};
 if(!Object.hasOwn(schemas,tool.action))return false;
 object(tool,['action','args'],['action']);object(tool.args||{},schemas[tool.action]);const a=tool.args||{};
 if(['create_pattern_design','trial_pattern_design'].includes(tool.action)&&!a.design)throw Error('Нужно описание параметрической конструкции');
 if(a.design)validateDesign(a.design);
 if(tool.action==='search_patternmaking_knowledge'){if(typeof a.query!=='string'||!a.query.trim()||a.query.length>500)throw Error('Укажите тему поиска длиной до 500 символов');if(a.limit!==undefined&&(!Number.isInteger(a.limit)||a.limit<1||a.limit>12))throw Error('Число результатов поиска: от 1 до 12');}
 if(tool.action==='read_patternmaking_knowledge'&&(typeof a.id!=='string'||a.id.length>180||!(/^(?:(?:kb|guide):)?[a-z0-9][a-z0-9/_#-]*$/).test(a.id)||a.id.includes('..')))throw Error('Выберите идентификатор из поиска методических материалов');
 if(tool.action==='get_patternmaking_recipe'){if(!knownRecipe(a.id))throw Error('Выберите проверяемый рецепт из списка возможностей');if(a.parameters!==undefined){boundedJSON(a.parameters);if(!a.parameters||typeof a.parameters!=='object'||Array.isArray(a.parameters)||Object.values(a.parameters).some(v=>typeof v!=='number'||!Number.isFinite(v)))throw Error('Параметры рецепта должны быть конечными числами');}}
 if(tool.action==='revise_pattern_design'){if(typeof a.query!=='string'||!a.query)throw Error('Укажите изделие для изменения');if((a.design===undefined)===(a.parameters===undefined))throw Error('Укажите новые параметры или новое описание конструкции');if(a.parameters!==undefined){boundedJSON(a.parameters);if(!a.parameters||typeof a.parameters!=='object'||Array.isArray(a.parameters)||Object.values(a.parameters).some(v=>typeof v!=='number'||!Number.isFinite(v)))throw Error('Параметры должны быть конечными числами');}}
 if(a.query!==undefined&&(typeof a.query!=='string'||a.query.length>(tool.action==='search_patternmaking_knowledge'?500:300)))throw Error('Некорректный идентификатор изделия или тема поиска');if(a.id!==undefined&&(typeof a.id!=='string'||a.id.length>(tool.action==='read_patternmaking_knowledge'?180:100)))throw Error('Некорректный идентификатор методики');
 if(a.format!==undefined&&!['A4','A0'].includes(a.format))throw Error('Выберите формат A4 или A0');return true;
}
module.exports={validateDesign,validateTool};
