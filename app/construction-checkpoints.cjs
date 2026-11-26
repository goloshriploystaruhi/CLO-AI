'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const idPattern=/^[a-f0-9]{64}$/;
function validate(args){
 if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!['id','section','role'].includes(k))||!idPattern.test(args.id)||!['overview','piece','command','report'].includes(args.section)||
    (args.section==='piece'?(typeof args.role!=='string'||!/^[a-z][a-z0-9_]{0,63}$/.test(args.role)):args.role!==undefined))throw Error('Укажите идентификатор контрольной точки, раздел overview/command/piece/report и роль только для piece');
}
class Checkpoints{
 constructor(file,scope){this.scope=scope;this.parent=path.join(path.dirname(file),'construction-checkpoints');this.directory=path.join(this.parent,scope);}
 checked(create=false){
  for(const dir of [this.parent,this.directory]){if(create)fs.mkdirSync(dir,{recursive:true});if(fs.existsSync(dir)&&(!fs.lstatSync(dir).isDirectory()||fs.lstatSync(dir).isSymbolicLink()))throw Error('Каталог контрольных точек не должен быть ссылкой');}
 }
 save(command,result){
  const payload={version:1,scope:this.scope,command,result},id=digest(payload),bytes=Buffer.byteLength(JSON.stringify(payload,null,2));
  if(bytes>2000000)throw Object.assign(Error('Контрольная точка превышает 2 МБ; прежние результаты сохранены'),{code:'checkpoint_capacity'});
  this.checked(true);const file=path.join(this.directory,id+'.json');
  if(fs.existsSync(file)){this.load(id);return id;}
  const files=fs.readdirSync(this.directory),size=files.reduce((s,name)=>s+fs.lstatSync(path.join(this.directory,name)).size,0);
  if(files.length>=4096||size+bytes>64000000)throw Object.assign(Error('Хранилище контрольных точек заполнено; прежние результаты сохранены'),{code:'checkpoint_capacity'});
  require('./atomic-json.cjs').writeJSON(file,payload);return id;
 }
 load(id){
  if(!idPattern.test(id))throw Error('Некорректный идентификатор контрольной точки');this.checked();
  const file=path.join(this.directory,id+'.json'),stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>2000000)throw Error('Некорректный файл контрольной точки');
  const value=JSON.parse(fs.readFileSync(file,'utf8'));if(value.version!==1||value.scope!==this.scope||digest(value)!==id)throw Error('Контрольная точка повреждена или относится к другому профилю');return value;
 }
 read(args){
  validate(args);const value=this.load(args.id),command=value.command,design=command.args?.design;
  const base={checkpoint:args.id,section:args.section,historical:true,requires_fresh_preflight:true,fit_verified:false,clo_changed:false};
  if(args.section==='command'){
   if(JSON.stringify(command).length>40000)return {...base,command_omitted:true,message:'Схема велика: прочитайте overview и отдельные piece по ролям. Полная схема сохранена.'};
   return {...base,command};
  }
  if(args.section==='report')return {...base,report:value.result};
  if(args.section==='piece'){const piece=design?.pieces?.find(p=>p.role===args.role);if(!piece)throw Error('Деталь не найдена в контрольной точке');return {...base,piece};}
  const {pieces=[],...header}=design||{};return {...base,action:command.action,args:design?{...command.args,design:undefined}:command.args,design_header:header,pieces:pieces.map(p=>({role:p.role,name:p.name})),piece_count:pieces.length};
 }
}
module.exports={Checkpoints,validate,idPattern};
