'use strict';
const workspace=require('../helpers/test-workspace.cjs');
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const previews=require('../../app/pattern-preview.cjs'),tools=require('../../app/pattern-preview-tools.cjs');
const rect=(w,h)=>[[[0,0],[w,0]],[[w,0],[w,h]],[[w,h],[0,h]],[[0,h],[0,0]]].map(([start,end])=>({start,end}));
function garment(){return {id:'g',name:'Synthetic',version:1,qa_report:{valid:true},pieces:[{id:'p',role:'front',name:'Перед',cut_contour:rect(100,200),seam_contour:rect(100,200),seams:{top:[0]},cut_quantity:1,allowance_mm:0,grainline:[[50,30],[50,150]],notches:[],internal_lines:[]}]};}
function renderer({fail=false}={}){
 const state={created:0,destroyed:0};
 class Window{
  constructor(config){this.config=config;this.closed=false;state.created++;assert.equal(config.show,false);assert.equal(config.webPreferences.nodeIntegration,false);
   this.webContents={setWindowOpenHandler(){},executeJavaScript:async()=>true,capturePage:async()=>{
    if(fail)throw Error('Synthetic capture error');const bytes=Buffer.alloc(24);Buffer.from([137,80,78,71,13,10,26,10]).copy(bytes);bytes.writeUInt32BE(config.width,16);bytes.writeUInt32BE(config.height,20);
    return {isEmpty:()=>false,getSize:()=>({width:config.width,height:config.height}),toPNG:()=>bytes};
   }};
  }
  async loadURL(url){assert(url.startsWith('data:text/html'));assert(!decodeURIComponent(url).includes('<script'));}
  isDestroyed(){return this.closed;}destroy(){this.closed=true;state.destroyed++;}
 }
 return {Window,state};
}
test('PNG/SVG/measurement bundle is immutable, scoped, reusable and integrity checked',async()=>{
 const base=workspace.create('pattern-preview-'),{Window,state}=renderer(),g=garment(),before=structuredClone(g);
 const result=await previews.create(g,{base,project_id:'p',BrowserWindow:Window});
 assert.equal(state.created,1);assert.equal(state.destroyed,1);assert(result.current);assert.equal(result.fit_verified,false);
 assert.equal(result.report.pieces[0].seam_perimeter_mm,600);for(const file of Object.values(result.paths))assert(fs.existsSync(file));
 assert.equal((await previews.create(g,{base,project_id:'p',BrowserWindow:Window})).reused,true);assert.equal(state.created,1);
 const historic=previews.load(base,result.id,'p');assert.equal(historic.current,false);assert.equal(historic.historical,true);assert.deepEqual(g,before);
 await assert.rejects(previews.create(g,{base,project_id:'foreign',BrowserWindow:Window}),/другому проекту/);
 g.version=2;const revised=await previews.create(g,{base,project_id:'p',BrowserWindow:Window});assert.notEqual(revised.id,result.id);assert(fs.existsSync(result.paths.png));
 fs.appendFileSync(result.paths.png,'corruption');assert.throws(()=>previews.load(base,result.id,'p'),/сумма/);
});
test('capture failure and changed project never publish a complete artifact and always close renderer',async()=>{
 const base=workspace.create('preview-failure-'),f=renderer({fail:true});
 await assert.rejects(previews.create(garment(),{base,project_id:'p',BrowserWindow:f.Window}),/capture error/);assert.equal(f.state.destroyed,1);
 assert.deepEqual(fs.readdirSync(path.join(base,'pattern-previews')),[]);
 const good=renderer();let checks=0;
 await assert.rejects(previews.create(garment(),{base,project_id:'p',BrowserWindow:good.Window,ensureCurrent:async()=>{if(++checks===2)throw Error('Project changed');}}),/Project changed/);
 assert.equal(good.state.destroyed,1);assert.deepEqual(fs.readdirSync(path.join(base,'pattern-previews')),[]);
});
test('transient staging locks retry bounded publication and retain verified artifact hashes',async t=>{
 const base=workspace.create('preview-publication-retry-'),f=renderer(),rename=fs.renameSync;let attempts=0,checks=0;const checkedAtAttempt=[];
 t.mock.method(fs,'renameSync',(from,to)=>{attempts++;checkedAtAttempt.push(checks);if(attempts<3)throw Object.assign(Error('Temporary folder lock'),{code:'EPERM'});return rename(from,to);});
 const result=await previews.create(garment(),{base,project_id:'p',BrowserWindow:f.Window,ensureCurrent:async()=>{checks++;}});
 assert.equal(attempts,3);assert(checkedAtAttempt[1]>checkedAtAttempt[0]);assert(checkedAtAttempt[2]>checkedAtAttempt[1]);
 const loaded=previews.load(base,result.id,'p');assert.equal(loaded.report.pieces[0].seam_perimeter_mm,600);assert.equal(loaded.manifest.files['overview.png'],result.manifest.files['overview.png']);
 assert.deepEqual(fs.readdirSync(path.join(base,'pattern-previews')),[result.id]);assert.equal(f.state.destroyed,1);
});
test('a permanent publication lock stops after four attempts and removes only owned staging data',async t=>{
 const base=workspace.create('preview-publication-failure-'),f=renderer();let attempts=0;
 t.mock.method(fs,'renameSync',()=>{attempts++;throw Object.assign(Error('Folder remains locked'),{code:'EPERM'});});
 await assert.rejects(previews.create(garment(),{base,project_id:'p',BrowserWindow:f.Window}),error=>error.code==='EPERM');
 assert.equal(attempts,4);assert.deepEqual(fs.readdirSync(path.join(base,'pattern-previews')),[]);assert.equal(f.state.destroyed,1);
});
test('a project change while publication waits prevents the next rename attempt',async t=>{
 const base=workspace.create('preview-publication-scope-'),f=renderer();let attempts=0,checks=0;
 t.mock.method(fs,'renameSync',()=>{attempts++;throw Object.assign(Error('Temporary folder lock'),{code:'EBUSY'});});
 await assert.rejects(previews.create(garment(),{base,project_id:'p',BrowserWindow:f.Window,ensureCurrent:async()=>{if(++checks===4)throw Error('Project changed during publication');}}),/Project changed during publication/);
 assert.equal(attempts,1);assert.deepEqual(fs.readdirSync(path.join(base,'pattern-previews')),[]);assert.equal(f.state.destroyed,1);
});
test('a colliding unverified target is preserved and never accepted as a published preview',async t=>{
 const base=workspace.create('preview-publication-collision-'),f=renderer();let target,attempts=0;
 t.mock.method(fs,'renameSync',(from,to)=>{target=to;attempts++;fs.mkdirSync(target);fs.writeFileSync(path.join(target,'foreign.txt'),'keep');throw Object.assign(Error('Concurrent target'),{code:'EPERM'});});
 await assert.rejects(previews.create(garment(),{base,project_id:'p',BrowserWindow:f.Window}),error=>error.code==='ENOENT');
 assert.equal(attempts,1);assert.equal(fs.readFileSync(path.join(target,'foreign.txt'),'utf8'),'keep');assert.deepEqual(fs.readdirSync(target),['foreign.txt']);
 assert.deepEqual(fs.readdirSync(path.join(base,'pattern-previews')),[path.basename(target)]);assert.equal(f.state.destroyed,1);
});
test('preview tools calculate real candidate geometry without changing profile or garment registry',async()=>{
 const base=workspace.create('preview-candidate-'),profiles=new(require('../../app/body-profiles.cjs').BodyProfiles)(path.join(base,'profiles.json'));profiles.create({name:'Synthetic'});
 const garments=new(require('../../app/garment-store.cjs').GarmentStore)(path.join(base,'garments.json')),f=renderer();
 const context={stores:{profiles,garments},turn:{ticket:{project_id:'p'}},BrowserWindow:f.Window};
 const before=fs.readFileSync(profiles.file,'utf8'),registry=structuredClone(garments.data),design={version:1,name:'Панель',category:'custom',measurements:[],parameters:{width_mm:100},pieces:[{role:'front',name:'Перед',primitive:{type:'rectangle',width:'p_width_mm',height:200}}]};
 const result=await require('../../app/agent-tools.cjs').read({action:'preview_pattern_design',args:{design}},context);
 assert(result.valid);assert.equal(result.projection,'2d_pattern_layout');assert.equal(result.report.pieces[0].seam_bounds_mm.width,100);assert.equal(result.validation.allows_construction,true);
 assert.equal(fs.readFileSync(profiles.file,'utf8'),before);assert.deepEqual(garments.data,registry);
 const loaded=await tools.read({action:'read_pattern_preview',args:{id:result.id,role:'front'}},context);assert.equal(loaded.report.coverage,'selected_piece');assert.equal(loaded.current,false);
 assert.equal(loaded.paths.png,result.paths.png);
});
test('reading against a current garment detects version changes and prevents unrelated project/path reads',async()=>{
 const base=workspace.create('preview-freshness-'),g=garment(),f=renderer(),context={stores:{garments:{file:path.join(base,'garments.json')}},runtime:{state:{project_id:'p'},assertGarment:()=>g},BrowserWindow:f.Window};
 const result=await tools.read({action:'get_pattern_preview',args:{query:'g'}},context);
 assert.equal((await tools.read({action:'read_pattern_preview',args:{id:result.id,query:'g'}},context)).current,true);
 g.version++;assert.equal((await tools.read({action:'read_pattern_preview',args:{id:result.id,query:'g'}},context)).current,false);
 const validation=require('../../app/command-validation.cjs');
 for(const tool of [{action:'read_pattern_preview',args:{id:'../outside'}},{action:'get_pattern_preview',args:{query:'g',directory:'C:/outside'}},{action:'preview_pattern_design',args:{design:{},execute:true}},{action:'preview_garment',args:{method:'unknown',parameters:{}}}])assert.throws(()=>validation.tool(tool));
 await assert.rejects(tools.read({action:'read_pattern_preview',args:{id:result.id}},{...context,runtime:{state:{project_id:'other'}}}),/другому проекту/);
});
test('renderer deadline rejects stalled capture and frees the hidden window',async()=>{
 const base=workspace.create('preview-deadline-'),f=renderer();class SlowWindow extends f.Window{async loadURL(){return new Promise(()=>{});}}
 await assert.rejects(previews.create(garment(),{base,project_id:'p',BrowserWindow:SlowWindow,timeoutMs:20}),/время/);
 assert.equal(f.state.destroyed,1);assert.deepEqual(fs.readdirSync(path.join(base,'pattern-previews')),[]);
});
test('a monitor-clamped hidden window uses the full viewport without accepting cropped PNG pixels',async()=>{
 const commands=[];let attached=false,detached=false,destroyed=false;
 const png=(width,height)=>{const bytes=Buffer.alloc(24);Buffer.from([137,80,78,71,13,10,26,10]).copy(bytes);bytes.writeUInt32BE(width,16);bytes.writeUInt32BE(height,20);return bytes;};
 class ClampedWindow{
  constructor(config){assert.equal(config.show,false);this.webContents={setWindowOpenHandler(){},executeJavaScript:async()=>true,capturePage:async()=>({isEmpty:()=>false,getSize:()=>({width:1600,height:768}),toPNG:()=>png(1600,768)}),debugger:{attach(version){assert.equal(version,'1.3');attached=true;},isAttached:()=>attached,detach(){attached=false;detached=true;},async sendCommand(command,args){commands.push({command,args});return command==='Page.captureScreenshot'?{data:png(1600,4096).toString('base64')}:{}}}};}
  async loadURL(){}isDestroyed(){return destroyed;}destroy(){destroyed=true;}
 }
 const bytes=await previews.renderPNG({width:1600,height:4096,svg:'<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="4096"/>'},ClampedWindow);
 assert.equal(bytes.readUInt32BE(20),4096);assert(detached);assert(destroyed);
 assert.deepEqual(commands,[{command:'Emulation.setDeviceMetricsOverride',args:{width:1600,height:4096,deviceScaleFactor:1,mobile:false}},{command:'Page.captureScreenshot',args:{format:'png',fromSurface:true,captureBeyondViewport:true,clip:{x:0,y:0,width:1600,height:4096,scale:1}}}]);
});
