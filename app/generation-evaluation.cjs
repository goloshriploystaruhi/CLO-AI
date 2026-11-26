'use strict';
// Electron CLI: isolated construction jobs only; never dispatches to the CLO bridge.
const {app,BrowserWindow,nativeImage,safeStorage,session}=require('electron');
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const root=path.resolve(__dirname,'..');
function args(argv){
 const result={mode:'scripted',output:path.join(root,'reports/algorithm-task-05/runs'),timeout_ms:120000};
 for(let i=0;i<argv.length;i+=2){const key=argv[i],value=argv[i+1];if(!value)throw Error('Missing option value');
  if(key==='--mode'&&['scripted','live'].includes(value))result.mode=value;
  else if(key==='--output')result.output=path.resolve(value);
  else if(key==='--timeout-ms'&&/^\d+$/.test(value)&&Number(value)>=1000&&Number(value)<=300000)result.timeout_ms=Number(value);
  else if(key==='--model')result.model=value;
  else if(key==='--holdout')result.holdout=path.resolve(value);
  else if(key==='--holdout-sha256')result.holdout_sha256=value;
  else if(key==='--cases')result.ids=value.split(',');else throw Error('Unknown evaluation option: '+key);
 }
 if(result.ids&&(new Set(result.ids).size!==result.ids.length||result.ids.some(id=>!id)))throw Error('Duplicate or empty case IDs');
 return result;
}
const config=args(process.argv.slice(2));
// Keep results inside this workspace; explicit separate runs never overwrite earlier data.
if(!config.output.startsWith(root+path.sep))throw Error('Evaluation output must be inside the workspace');
const privateRoot=path.join(root,'research')+path.sep;
if(config.holdout&&(!config.holdout.startsWith(privateRoot)||!config.output.startsWith(privateRoot)||!config.holdout_sha256||config.ids))throw Error('Use an unfiltered, checksum-pinned holdout and output inside research/');
fs.mkdirSync(config.output,{recursive:true});
const output=fs.mkdtempSync(path.join(config.output,config.mode+'-'));
const isolatedSession=path.join(output,'electron');fs.mkdirSync(isolatedSession,{recursive:true});
app.setPath('userData',isolatedSession);
// Windows OSCrypt loads Local State from sessionData. Reuse that encryption
// context without copying keys; every eval renderer/network uses an ephemeral
// partition, while all construction stores/jobs remain in output.
if(config.mode==='live'){app.setName('CLO AI');app.setPath('sessionData',path.join(app.getPath('appData'),'CLO AI'));}
app.disableHardwareAcceleration();app.on('window-all-closed',()=>{});
const write=(name,value)=>fs.writeFileSync(path.join(output,name),JSON.stringify(value,null,2));
function sourceHashes(){
 const files=[];
 function collect(directory,recursive){for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
  const file=path.join(directory,entry.name);
  if(entry.isDirectory()&&recursive&&entry.name!=='__pycache__')collect(file,true);
  else if(entry.isFile()&&/\.(?:cjs|mjs|py|json)$/.test(entry.name)&&!/(?:\.test|smoke)\./.test(entry.name))files.push(file);
 }}
 collect(__dirname,false);collect(path.join(root,'engine'),true);
 return Object.fromEntries(files.sort().map(file=>[path.relative(root,file).replace(/\\/g,'/'),createHash('sha256').update(fs.readFileSync(file)).digest('hex')]));
}
async function reference(testCase){
 if(!testCase.reference_svg)return undefined;
 const window=new BrowserWindow({show:false,width:500,height:500,webPreferences:{offscreen:true,nodeIntegration:false,contextIsolation:true,sandbox:true,partition:'evaluation-reference-'+testCase.id+'-'+Date.now()}});
 try{window.webContents.setWindowOpenHandler(()=>({action:'deny'}));await window.loadURL('data:image/svg+xml;charset=utf-8,'+encodeURIComponent(testCase.reference_svg));
  await window.webContents.executeJavaScript('document.fonts.ready.then(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))');
  const image=await window.webContents.capturePage();if(image.isEmpty())throw Error('Reference rasterization failed');
  const file=path.join(output,testCase.id+'-reference.png');fs.writeFileSync(file,image.toPNG());return file;
 }finally{window.destroy();}
}
async function liveClient(){
 const network=session.fromPartition('evaluation-network-'+Date.now());
 globalThis.fetch=(input,init)=>network.fetch(input,init);require('./siwc-transport.cjs').install();
 const {createChatGPT}=await import('../vendor/siwc/packages/local/dist/index.js');
 const client=createChatGPT({appName:'CLO AI',appId:'clo-ai',redirectPort:0,sendHostId:true,storageDir:path.join(app.getPath('appData'),'CLO AI','chatgpt'),
  credentialEncryption:{id:'electron-safe-storage-v1',isAvailable:()=>safeStorage.isEncryptionAvailable(),encrypt:s=>safeStorage.encryptString(s),decrypt:b=>safeStorage.decryptString(Buffer.from(b))},
  openBrowser:async()=>{throw Error('Evaluation cannot start a sign-in flow');}});
 const accountSession=await client.getSession();if(!accountSession.sharing)return {unavailable:'existing_session_'+accountSession.status,availability_detail:accountSession.error?.code||null};
 let model=config.model;
 if(!model){const result=await client.listModels({signal:AbortSignal.timeout(30000)}),models=Array.isArray(result)?result:result.models||result.data||[];
  const ids=models.map(m=>typeof m==='string'?m:m.slug||m.id).filter(Boolean);model=ids.find(id=>/^gpt-5/.test(id))||ids[0];
 }
 if(!model)return {unavailable:'no_available_model'};
 return {client,model};
}
app.whenReady().then(async()=>{
 try{
  const definitions=require('./generation-evaluation-cases.cjs');
  const holdout=config.holdout&&require('./generation-holdout.cjs');
  const suite=holdout?holdout.load(config.holdout,config.holdout_sha256):definitions.manifest();
  if(config.ids?.some(id=>!suite.cases.some(c=>c.id===id)))throw Error('Unknown case ID');
  const selected=config.ids?suite.cases.filter(c=>config.ids.includes(c.id)):suite.cases;
  const slots=holdout?holdout.schedule(selected):selected.map(testCase=>({testCase}));
  const evidence={generator:config.mode==='live'?'live':'scripted',critic:config.mode==='live'?'live':'scripted',math:'real',png:'native_electron',clo:'not_run',physical_fit:'not_run'};
  const budget={case_timeout_ms:config.timeout_ms,agent:require('./construction-agent.cjs').limits,manual_followups:0,attempts_per_case:1,selection:selected.map(c=>c.id),
   ...(holdout?{schedule:slots.map(({testCase,workflow})=>({case_id:testCase.id,workflow}))}:{})};
  write('manifest.json',{...suite,selection:selected.map(c=>c.id),budget,evidence,created_at:new Date().toISOString(),source_hashes:sourceHashes()});
  let connected={unavailable:'pending'};const observations=[];
  const persist=()=>{
   write('observations.json',observations);
   const summary=holdout?holdout.report(selected,observations,{evidence,budget}):require('./generation-evaluation-metrics.cjs').summarize(selected,observations,{evidence,budget});
   write('summary.json',{...summary,suite_sha256:suite.sha256,model:connected.model||null,availability:connected.unavailable||'available',availability_detail:connected.availability_detail||null,cost:{currency:null,value:null,status:'not_measured',reason:'No verified tariff or billing evidence'},fit_verified:false,sewing_ready:false});
  };
  persist();connected={};
  if(config.mode==='live')try{connected=await liveClient();}catch(error){connected={unavailable:'existing_client_'+String(error.code||'unavailable').replace(/[^a-z0-9_]/gi,'').slice(0,80)};}
  const notRun=({testCase,workflow},reason)=>({case_id:testCase.id,workflow,outcome:'not_run',reason});
  const references=new Map();
  if(connected.unavailable){for(const slot of slots)observations.push(notRun(slot,connected.unavailable));}
  else for(const {testCase,workflow} of slots){
   console.log('EVALUATION_START '+testCase.id+(workflow?' '+workflow:''));
   let observation;
   try{
    if(!references.has(testCase.id))references.set(testCase.id,await reference(testCase));
    const reference_path=references.get(testCase.id),client=config.mode==='live'?connected.client:definitions.scriptedClient(testCase,{bundled:workflow!=='sequential'});
    const {id,text,profile}=testCase;
    observation=await require('./generation-evaluation-harness.cjs').runCase({id,text,profile,reference_path},{directory:output,client,BrowserWindow,nativeImage,model:connected.model||'scripted-fixture',workflow,signal:AbortSignal.timeout(config.timeout_ms)});
    if(workflow)observation.reference_supplied=Boolean(reference_path);
   }catch(error){observation={case_id:testCase.id,outcome:'failed',native_status:'not_run',safely_blocked:false,error:{code:'evaluation_setup_failed',message:'Evaluation setup did not produce a result'}};}
   observations.push({...observation,workflow,evidence});persist();
   console.log('EVALUATION_END '+testCase.id+' '+observation.outcome);
   if(config.mode==='live'&&['subscription_sharing_usage_limit_exceeded','insufficient_quota'].includes(observation.error?.code)){
    connected={...connected,availability_detail:observation.error.code};
    for(const pending of slots.slice(observations.length))observations.push(notRun(pending,'account_limit'));
    break;
   }
  }
  persist();
  console.log('EVALUATION_REPORT '+path.join(output,'summary.json'));app.exit(0);
 }catch(error){write('runner-error.json',{code:error.code||'evaluation_error',message:String(error.message).slice(0,500)});console.error('EVALUATION_ERROR '+String(error.code||'evaluation_error'));app.exit(1);}
});
