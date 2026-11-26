'use strict';
const appDir=require('node:path').resolve(__dirname,'../../app');

// Real calculation and native hidden Electron capture; no model or CLO access.
const {app,BrowserWindow,nativeImage}=require('electron'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const output=path.resolve(appDir,'../reports/algorithm-task-03/sample');fs.mkdirSync(output,{recursive:true});
app.setPath('userData',fs.mkdtempSync(path.join(path.resolve(appDir,'../research'),'preview-electron-')));app.disableHardwareAcceleration();app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{
 let stage='calculation';
 try{
  const design={version:1,name:'Проверка предпросмотра',category:'custom',measurements:[],parameters:{width_mm:300},pieces:[
   {role:'front',name:'Передняя деталь',primitive:{type:'rectangle',width:'p_width_mm',height:500}},
   {role:'collar',name:'Криволинейная деталь',primitive:{type:'annular_sector',inner_radius:150,width:40,angle_deg:120},translate:[400,0]}],assembly_groups:[['front'],['collar']]};
  const result=await require('../../app/pattern-design.cjs').worker({profile:{id:'synthetic',measurements:{}},design});
  assert.equal(result.qa_report.valid,true);
  stage='capture';
  const artifact=await require('../../app/pattern-preview.cjs').create(result.garment,{base:output,project_id:'preview-smoke',BrowserWindow});
  stage='verify';const image=nativeImage.createFromPath(artifact.paths.png),size=image.getSize();assert(!image.isEmpty());assert.deepEqual(size,artifact.manifest.image_pixels);
  assert.equal(artifact.report.pieces[0].seam_bounds_mm.width,300);assert.equal(artifact.report.pieces.length,2);
  fs.writeFileSync(path.join(output,'report.json'),JSON.stringify({passed:true,actual_math_worker:true,native_electron_capture:true,live_gpt:false,live_clo:false,...artifact},null,2));app.exit(0);
 }catch(error){fs.writeFileSync(path.join(output,'report.json'),JSON.stringify({passed:false,stage,error:error.stack},null,2));app.exit(1);}
});
