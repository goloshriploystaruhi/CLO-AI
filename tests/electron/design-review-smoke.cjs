'use strict';
const appDir=require('node:path').resolve(__dirname,'../../app');

// Native PNG + real math, synthetic critic. No account or live CLO access.
const {app,BrowserWindow,nativeImage}=require('electron'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const base=path.resolve(appDir,'../reports/algorithm-task-04/sample');fs.mkdirSync(base,{recursive:true});
app.setPath('userData',fs.mkdtempSync(path.resolve(appDir,'../research/review-electron-')));app.disableHardwareAcceleration();app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{
 try{
  const profiles=new(require('../../app/body-profiles.cjs').BodyProfiles)(path.join(base,'profiles.json'));profiles.create({name:'Synthetic review'});
  const garments=new(require('../../app/garment-store.cjs').GarmentStore)(path.join(base,'garments.json'));
  const context={stores:{profiles,garments},turn:{ticket:{project_id:'review-smoke'},current_user_text:'Создай воротник40мм',construction_context_writable:true,design_reference_ids:[]},BrowserWindow};
  const order=require('../../app/garment-patternmaking-tools.cjs').orders(context).save({name:'Воротник',brief:'Воротник40мм',required_roles:['collar']}).order;
  const spec=(await require('../../app/design-spec-tools.cjs').read({action:'save_design_spec',args:{order_id:order.id,expected_order_revision:1,requirements:[{id:'collar',kind:'collar',description:'Воротник высотой40мм',required:true,origin:'user_specified'}]}},context)).spec;
  await require('../../app/design-bindings-tools.cjs').read({action:'save_design_bindings',args:{spec_id:spec.id,spec_fingerprint:spec.fingerprint,expected_revision:0,bindings:[{requirement_id:'collar',state:'mapped',roles:['collar'],parameters:['collar_height_mm']}]}},context);
  const design=h=>({version:1,name:'Проверка воротника',category:'custom',parameters:{collar_height_mm:h},measurements:[],pieces:[{role:'collar',name:'Воротник',primitive:{type:'rectangle',width:250,height:'p_collar_height_mm'}}]});
  const records=[],request=async options=>{
   const parts=options.input[0].content,picture=parts.find(p=>p.type==='input_image'),bytes=Buffer.from(picture.image_url.split(',')[1],'base64');assert(!nativeImage.createFromBuffer(bytes).isEmpty());assert(bytes.length>1000);
   const text=parts[0].text,payload=JSON.parse(text.slice(text.indexOf('{'))),h=payload.measurements.pieces[0].seam_bounds_mm.height;
   assert.equal(payload.original_user_text,context.turn.current_user_text);
   records.push({height_mm:h,png_bytes:bytes.length});return {text:JSON.stringify({requirements:[{id:'collar',status:h===40?'passed':'failed',basis:'2d',evidence:{roles:['collar'],metrics:['collar.seam_bounds_mm.height'],reference_ids:[]},message:h===40?'40мм соответствует заданию.':'Требуется40мм вместо100мм.',...(h===40?{}:{suggested_parameters:{collar_height_mm:40}})}]})};
  };
  const service=require('../../app/design-review.cjs'),results=[];
  for(const h of [100,40]){
   const g=(await require('../../app/construction-candidate.cjs').build({action:'create_pattern_design',args:{design:design(h)}},context)).garment;
   const review=await service.review(g,context,{request,sourceInput:[{role:'user',content:'Создай воротник40мм'}],model:'synthetic-critic'});
   assert.equal(review.valid,h===40);assert.equal(service.guard(g,context).allows_construction,h===40);results.push(review);
  }
  fs.writeFileSync(path.join(base,'report.json'),JSON.stringify({passed:true,actual_math_worker:true,native_electron_png:true,synthetic_critic:true,live_gpt:false,live_clo:false,records,results},null,2));app.exit(0);
 }catch(error){fs.writeFileSync(path.join(base,'report.json'),JSON.stringify({passed:false,error:error.stack},null,2));app.exit(1);}
});
