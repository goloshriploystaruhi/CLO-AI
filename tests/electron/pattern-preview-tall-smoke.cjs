'use strict';
const appDir=require('node:path').resolve(__dirname,'../../app');

// Native regression: full tall preview pixels, no model, account or CLO access.
const {app,BrowserWindow,nativeImage}=require('electron'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const output=path.resolve(appDir,'../reports/algorithm-task-05/preview-regression');fs.mkdirSync(output,{recursive:true});
app.setPath('userData',fs.mkdtempSync(path.resolve(appDir,'../research/tall-preview-electron-')));app.disableHardwareAcceleration();app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{
 const captures=[];
 class ObservedWindow extends BrowserWindow{
  constructor(config){super(config);const capture=this.webContents.capturePage.bind(this.webContents);this.webContents.capturePage=async(...args)=>{const image=await capture(...args);captures.push({requested:{width:config.width,height:config.height},content_size:this.getContentSize(),captured:image.getSize()});return image;};}
 }
 try{
  const design={version:1,name:'Tall collar regression',category:'custom',measurements:[],parameters:{collar_height_mm:40},pieces:[{role:'front',name:'Перед',primitive:{type:'rectangle',width:300,height:600}},{role:'collar',name:'Воротник',primitive:{type:'rectangle',width:250,height:'p_collar_height_mm'},translate:[400,0]}],assembly_groups:[['front'],['collar']]};
  const result=await require('../../app/pattern-design.cjs').worker({profile:{id:'synthetic',measurements:{}},design});assert.equal(result.qa_report.valid,true);
  const artifact=await require('../../app/pattern-preview.cjs').create(result.garment,{base:output,project_id:'tall-preview-regression',BrowserWindow:ObservedWindow});
  assert.deepEqual(nativeImage.createFromPath(artifact.paths.png).getSize(),artifact.manifest.image_pixels);
  const width=1600,height=4096,svg='<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="4096"><rect width="1600" height="4096" fill="white"/><rect x="0" y="4080" width="1600" height="16" fill="#00ff00"/></svg>';
  const bytes=await require('../../app/pattern-preview.cjs').renderPNG({width,height,svg},ObservedWindow),image=nativeImage.createFromBuffer(bytes);
  assert.deepEqual(image.getSize(),{width,height});const bitmap=image.toBitmap(),offset=((height-2)*width+800)*4;
  assert.deepEqual([...bitmap.subarray(offset,offset+4)],[0,255,0,255],'bottom pixels must include rendered geometry, not blank padding');
  fs.writeFileSync(path.join(output,'tall-4096.png'),bytes);
  fs.writeFileSync(path.join(output,'report.json'),JSON.stringify({passed:true,actual_math_worker:true,native_electron_png:true,bottom_pixels_verified:true,captures,garment_image_pixels:artifact.manifest.image_pixels,tall_image_pixels:{width,height},live_gpt:false,live_clo:false},null,2));app.exit(0);
 }catch(error){fs.writeFileSync(path.join(output,'report.json'),JSON.stringify({passed:false,captures,error:error.stack},null,2));app.exit(1);}
});
