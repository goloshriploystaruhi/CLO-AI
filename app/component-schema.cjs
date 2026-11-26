'use strict';
const ident=v=>typeof v==='string'&&/^[a-z][a-z0-9_]{0,63}$/.test(v);
const templates=require('../engine/engineering/component-library.json');
function object(v,keys,required,label){if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!keys.includes(k))||required.some(k=>v[k]===undefined))throw Error(label+': неверные поля');}
function list(v,max,label,nonempty=false){if(!Array.isArray(v)||v.length>max||nonempty&&!v.length)throw Error(label+': неверный список');}
function ids(v,label,nonempty=false){list(v,64,label,nonempty);if(v.some(x=>!ident(x))||new Set(v).size!==v.length)throw Error(label+': неверные или повторные идентификаторы');}
function libraryRoles(design){
 const instances=design.components?.library;
 if(instances===undefined)return [];
 list(instances,24,'Библиотечные узлы',true);
 const keys=['node','template','roles','parameters','hosts'],seen=new Set(),roles=[];
 for(const row of instances){
  object(row,[...keys,'mirror'],keys,'Библиотечный узел');
  if(!ident(row.template)||!Object.hasOwn(templates,row.template)||!ident(row.node)||seen.has(row.node))throw Error('Неизвестный шаблон, узел или повтор экземпляра');
  seen.add(row.node);
  const definition=templates[row.template];
  if(row.mirror!==undefined&&(row.template!=='set_in_sleeve_v1'||row.mirror!=='y'))throw Error('Отражение y поддерживается для одношовного рукава');
  object(row.roles,definition.slots,definition.slots,'Роли шаблона');
  ids(Object.values(row.roles),'Роли шаблона',true);
  roles.push(...Object.values(row.roles));
  const params=Object.keys(definition.parameters_mm);
  object(row.parameters,params,params,'Параметры шаблона');
  for(const key of Object.values(row.parameters))if(!ident(key)||!Object.hasOwn(design.parameters||{},key))throw Error('Неизвестный параметр библиотечного узла');
  const hosts=Object.keys(definition.hosts);
  object(row.hosts,hosts,hosts,'Стыки шаблона');
  for(const host of Object.values(row.hosts)){
   object(host,['interface','direction'],['interface','direction'],'Стык шаблона');
   if(!ident(host.interface)||!['same','reverse'].includes(host.direction))throw Error('Нужны именованный интерфейс и направление');
  }
 }
 return roles;
}
function validate(design){
 const c=design.components;object(c,['version','nodes','interfaces','connections','library'],['version','nodes'],'Узлы');if(c.version!==1||design.recipe)throw Error('Узлы версии 1 задаются для явных деталей');
 list(c.nodes,64,'Узлы',true);if(!Array.isArray(design.pieces))throw Error('Нужен список деталей узлов');
 const declared=[...design.pieces.map(p=>p?.role),...libraryRoles(design)];
 const roles=new Set(declared),owner=new Map(),nodes=new Map();
 if(roles.size!==declared.length||roles.size>64)throw Error('Итоговые детали узлов должны иметь уникальные роли, максимум 64');
 for(const n of c.nodes){object(n,['id','name','roles','depends_on','parameters'],['id','name','roles','depends_on','parameters'],'Узел');if(!ident(n.id)||nodes.has(n.id)||typeof n.name!=='string'||!n.name.trim()||n.name.length>200)throw Error('Некорректное имя или повтор узла');
  ids(n.roles,'Детали узла',true);ids(n.depends_on,'Зависимости узла');ids(n.parameters,'Параметры узла');
  for(const r of n.roles){if(!roles.has(r)||owner.has(r))throw Error('Деталь отсутствует или входит в несколько узлов: '+r);owner.set(r,n.id);}
  for(const p of n.parameters)if(!Object.hasOwn(design.parameters||{},p))throw Error('Неизвестный параметр узла: '+p);nodes.set(n.id,n);
 }
 if(owner.size!==roles.size)throw Error('Каждая деталь должна входить в узел');
 const pending=new Set(nodes.keys()),done=new Set();while(pending.size){let changed=false;for(const id of pending){const n=nodes.get(id);if(n.depends_on.some(d=>!nodes.has(d)))throw Error('Неизвестная зависимость узла');if(n.depends_on.every(d=>done.has(d))){done.add(id);pending.delete(id);changed=true;}}if(!changed)throw Error('Обнаружен цикл зависимостей узлов');}
 const interfaces=new Map();list(c.interfaces||[],128,'Интерфейсы');
 for(const i of c.interfaces||[]){object(i,['id','node','piece','seam','internal'],['id','node','piece'],'Интерфейс');if((i.seam===undefined)===(i.internal===undefined)||Object.values(i).some(v=>!ident(v))||interfaces.has(i.id)||owner.get(i.piece)!==i.node)throw Error('Неизвестный, повторный или чужой интерфейс');interfaces.set(i.id,i);}
 for(const row of c.library||[]){
  const node=nodes.get(row.node);
  if(!node||node.roles.length!==Object.keys(row.roles).length||node.roles.some(role=>!Object.values(row.roles).includes(role)))throw Error('Выходные роли шаблона должны совпадать с ролями узла');
  for(const [name,ref] of Object.entries(row.hosts)){
   const host=interfaces.get(ref.interface),internal=templates[row.template].hosts[name].internal!==undefined;
   if(!host||host.node===row.node||internal!==(host.internal!==undefined))throw Error('Библиотечному узлу нужен внешний интерфейс подходящего типа');
  }
 }
 list(c.connections||[],128,'Связи');const links=new Set();
 for(const l of c.connections||[]){object(l,['id','a','b','direction','ease_mm','tolerance_mm','alignment','type'],['id','a','b','direction','ease_mm','tolerance_mm','alignment'],'Связь');
  if(!ident(l.id)||links.has(l.id)||!interfaces.has(l.a)||!interfaces.has(l.b)||interfaces.get(l.a).node===interfaces.get(l.b).node)throw Error('Некорректная межузловая связь');links.add(l.id);
  if(!['same','reverse'].includes(l.direction)||typeof l.tolerance_mm!=='number'||!Number.isFinite(l.tolerance_mm)||l.tolerance_mm<0||l.tolerance_mm>1)throw Error('Нужны направление и допуск связи 0–1 мм');
  if(!(typeof l.ease_mm==='number'&&Number.isFinite(l.ease_mm)||typeof l.ease_mm==='string'&&l.ease_mm.trim()))throw Error('Посадка связи должна быть числом или формулой');
  const a=l.alignment;if(!Array.isArray(a)||a.length<2||a.length>16||a[0]!==0||a.at(-1)!==1||a.some((v,i)=>typeof v!=='number'||!Number.isFinite(v)||v<0||v>1||i&&v<=a[i-1]))throw Error('Контрольные позиции связи: возрастающие доли от 0 до 1');
  const inner=interfaces.get(l.a).internal!==undefined;
  if(inner!==(interfaces.get(l.b).internal!==undefined)||inner&&a.length!==2)throw Error('Для внутреннего шва нужны два внутренних конца и только концевые метки');
  if(l.type!==undefined&&(typeof l.type!=='string'||!l.type.trim()||l.type.length>300))throw Error('Некорректный тип шва');
 }
 for(const l of design.relations||[])if(owner.get(l.a?.piece)!==owner.get(l.b?.piece))throw Error('Межузловые швы задавайте через components.connections');
 return c;
}
function summary(g){return {garment_id:g.id,version:g.version,name:g.name,method:g.method,components:g.components||null,construction_manifest:g.qa_report?.construction_manifest||null,piece_count:g.pieces.length,parameters:g.parameters,fit_verified:false,clo_changed:false,editing_tool:g.method==='parametric_design_v1'?'revise_pattern_design {query:garment_id, parameters:{declared_parameter:new_value}}':'update_garment {query:garment_id,parameter:declared_parameter,value_mm:new_value}',note:g.components?'Параметры узлов используют имена общей схемы; общие параметры могут затрагивать несколько узлов.':'Это изделие пока не разделено на явные узлы.'};}
module.exports={validate,summary,libraryRoles};
