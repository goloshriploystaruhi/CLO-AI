'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const geometry=require('./pattern-preview-geometry.cjs');
const hash=value=>createHash('sha256').update(value).digest('hex');
const flags={clo_changed:false,profile_changed:false,design_verified:false,fit_verified:false,sewing_ready:false};
const ID=/^[a-f0-9]{64}$/,MAX_FILE=24000000;
function root(base,create=false){
 if(typeof base!=='string'||!path.isAbsolute(base))throw Error('Нужна проектная папка предпросмотра');
 if(fs.lstatSync(base).isSymbolicLink())throw Error('Папка предпросмотра не должна быть ссылкой');
 const directory=path.join(base,'pattern-previews');if(create)fs.mkdirSync(directory,{recursive:true});
 if(fs.existsSync(directory)&&(fs.lstatSync(directory).isSymbolicLink()||!fs.lstatSync(directory).isDirectory()))throw Error('Некорректная папка предпросмотра');
 return directory;
}
function load(base,id,project_id){
 if(!ID.test(id))throw Error('Некорректный ID предпросмотра');
 const directory=path.join(root(base),id);if(!fs.existsSync(directory))throw Error('Предпросмотр недоступен в текущем проекте');
 if(fs.lstatSync(directory).isSymbolicLink())throw Error('Предпросмотр не должен быть ссылкой');
 const read=name=>{const file=path.join(directory,name),stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>MAX_FILE)throw Error('Некорректный файл предпросмотра');return fs.readFileSync(file);};
 const manifest=JSON.parse(read('manifest.json').toString('utf8'));
 if(manifest.schema_version!==1||manifest.id!==id||manifest.project_id!==project_id||!manifest.files)throw Error('Предпросмотр повреждён или относится к другому проекту');
 const files={};for(const name of ['overview.svg','overview.png','measurements.json']){const bytes=read(name);if(manifest.files[name]!==hash(bytes))throw Error('Контрольная сумма предпросмотра не совпадает');files[name]=path.join(directory,name);}
 const report=JSON.parse(fs.readFileSync(files['measurements.json'],'utf8'));
 if(report.source_fingerprint!==manifest.source_fingerprint||report.garment_id!==manifest.garment_id||report.garment_version!==manifest.garment_version||id!==hash('pattern-preview-v1:'+report.source_fingerprint))throw Error('Предпросмотр не соответствует расчёту');
 return {id,manifest,report,paths:{svg:files['overview.svg'],png:files['overview.png'],measurements:files['measurements.json']},historical:true,current:false,...flags};
}
async function renderPNG(preview,BrowserWindow,timeoutMs=15000){
 if(typeof BrowserWindow!=='function')throw Error('Для изображения предпросмотра нужен встроенный Electron');
 let win,timer;
 try{
  win=new BrowserWindow({show:false,width:preview.width,height:preview.height,useContentSize:true,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,offscreen:true,backgroundThrottling:false,partition:'pattern-preview-'+randomUUID()}});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  const operation=(async()=>{
   const html='<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;; img-src &#39;none&#39;; font-src &#39;none&#39;"><style>html,body{margin:0;padding:0;background:white;overflow:hidden}svg{display:block}</style></head><body>'+preview.svg+'</body></html>';
   await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html));
   await win.webContents.executeJavaScript('document.fonts.ready.then(()=>true)');
   const painted=()=>win.webContents.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
   await painted();
   let image;try{image=await win.webContents.capturePage({x:0,y:0,width:preview.width,height:preview.height},{stayHidden:true});}
   catch(error){if(error.message!=='UnknownVizError')throw error;await painted();image=await win.webContents.capturePage({x:0,y:0,width:preview.width,height:preview.height},{stayHidden:true});}
   const size=image.getSize();let bytes=image.toPNG({scaleFactor:1});
   const complete=buffer=>buffer.length>=24&&buffer.length<=MAX_FILE&&buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&buffer.readUInt32BE(16)===preview.width&&buffer.readUInt32BE(20)===preview.height;
   if(image.isEmpty()||size.width!==preview.width||size.height!==preview.height||!complete(bytes)){
    // Windows can clamp a hidden native window to the monitor work area. CDP
    // captures a full emulated viewport, without shrinking or clipping the SVG.
    const debuggerAPI=win.webContents.debugger;
    if(!debuggerAPI||typeof debuggerAPI.attach!=='function')throw Error('Не удалось получить полное PNG-изображение расчёта');
    debuggerAPI.attach('1.3');
    try{
     await debuggerAPI.sendCommand('Emulation.setDeviceMetricsOverride',{width:preview.width,height:preview.height,deviceScaleFactor:1,mobile:false});
     await painted();
     const captured=await debuggerAPI.sendCommand('Page.captureScreenshot',{format:'png',fromSurface:true,captureBeyondViewport:true,clip:{x:0,y:0,width:preview.width,height:preview.height,scale:1}});
     if(typeof captured.data!=='string'||captured.data.length>MAX_FILE*4/3+8)throw Error('Некорректное PNG-изображение расчёта');
     bytes=Buffer.from(captured.data,'base64');
    }finally{if(!win.isDestroyed()&&debuggerAPI.isAttached())debuggerAPI.detach();}
   }
   if(!complete(bytes))throw Error('Не удалось получить полное PNG-изображение расчёта');
   return bytes;
  })();
  return await Promise.race([operation,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Истекло время подготовки предпросмотра')),timeoutMs);})]);
 }finally{clearTimeout(timer);if(win&&!win.isDestroyed())win.destroy();}
}
async function create(garment,{base,project_id,BrowserWindow,ensureCurrent=async()=>{},timeoutMs}={}){
 if(typeof project_id!=='string'||!project_id||project_id.length>128)throw Error('Для предпросмотра нужен текущий проект');
 await ensureCurrent();const preview=geometry.createPreview(garment),id=hash('pattern-preview-v1:'+preview.fingerprint),directory=root(base,true),target=path.join(directory,id);
 if(fs.existsSync(target)){const existing=load(base,id,project_id);await ensureCurrent();return {...existing,current:true,historical:false,reused:true};}
 const png=await renderPNG(preview,BrowserWindow,timeoutMs);await ensureCurrent();
 const files={'overview.svg':Buffer.from(preview.svg),'overview.png':png,'measurements.json':Buffer.from(JSON.stringify(preview.report,null,2))};
 for(const bytes of Object.values(files))if(bytes.length>MAX_FILE)throw Error('Предпросмотр слишком велик');
 const manifest={schema_version:1,id,project_id,source_fingerprint:preview.fingerprint,garment_id:garment.id,garment_version:garment.version,image_pixels:{width:preview.width,height:preview.height},files:Object.fromEntries(Object.entries(files).map(([name,bytes])=>[name,hash(bytes)])),...flags};
 const staging=fs.mkdtempSync(path.join(directory,'build-'));
 try{
  for(const [name,bytes]of Object.entries(files))fs.writeFileSync(path.join(staging,name),bytes,{flag:'wx'});
  fs.writeFileSync(path.join(staging,'manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'});
  for(let attempt=0;;attempt++){
   await ensureCurrent();
   if(fs.existsSync(target)){load(base,id,project_id);break;}
   try{fs.renameSync(staging,target);break;}
   catch(error){
    if(fs.existsSync(target)){load(base,id,project_id);break;}
    // Windows indexing/antivirus can briefly hold a completed staging folder.
    // Retry only that transient publication error; never replace a target.
    const transient=['EPERM','EBUSY'].includes(error.code)||process.platform==='win32'&&error.code==='EACCES';
    if(!transient||attempt>=3)throw error;
    await new Promise(resolve=>setTimeout(resolve,[40,80,160][attempt]));
   }
  }
 }finally{
  if(fs.existsSync(staging)&&path.dirname(staging)===directory&&path.basename(staging).startsWith('build-')&&!fs.lstatSync(staging).isSymbolicLink())fs.rmSync(staging,{recursive:true});
 }
 return {...load(base,id,project_id),current:true,historical:false,reused:false};
}
module.exports={create,load,renderPNG};
