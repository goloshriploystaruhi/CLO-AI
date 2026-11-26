'use strict';
const appDir=require('node:path').resolve(__dirname,'../../app');

const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const baseRequire=require('node:module').createRequire(require('node:path').join(appDir,'main.cjs')),workspace=require('../helpers/test-workspace.cjs');
async function simulate(account,{quota=false}={}){
 const directory=workspace.create('evaluation-auth-'),output=path.join(directory,'runs'),appData=path.join(directory,'pretend-roaming'),paths={appData},partitions=[];
 let finish;const done=new Promise(resolve=>{finish=resolve;});let calls=0,ready=false;
 const app={getPath:name=>paths[name],setPath:(name,value)=>{assert.equal(ready,false);paths[name]=value;},setName(){},disableHardwareAcceleration(){},on(){},whenReady:()=>{ready=true;return Promise.resolve();},exit:code=>finish(code)};
 const client={getSession:async()=>account,listModels:async()=>[{slug:'gpt-5-test'}],streamResponse:async()=>({text:'synthetic'})};
 const source=fs.readFileSync(path.join(appDir,'generation-evaluation.cjs'),'utf8'),importText="await import('../vendor/siwc/packages/local/dist/index.js')";
 assert.equal(source.split(importText).length,2,'Keep the test adapter aligned with the real client import');
 const testCase={id:'sample',eligible:true,text:'Создай учебную деталь',expected:{roles:['front'],checks:[]}};
 const requireMock=id=>{
  if(id==='electron')return {app,safeStorage:{isEncryptionAvailable:()=>true,encryptString:()=>Buffer.from('test-only'),decryptString:()=>{assert.equal(paths.sessionData,path.join(appData,'CLO AI'));return 'test-only';}},session:{fromPartition:name=>{assert(!name.startsWith('persist:'));partitions.push(name);return {fetch:async()=>{}};}}};
  if(id==='./siwc-transport.cjs')return {install(){}};
  if(id==='./generation-evaluation-cases.cjs')return {manifest:()=>({version:1,sha256:'fixture',cases:quota?[testCase,{...testCase,id:'second'},{...testCase,id:'third'}]:[testCase]})};
  if(id==='./generation-evaluation-harness.cjs')return {runCase:async(c,options)=>{calls++;assert.equal(options.client,client);assert.equal(options.model,'gpt-5-test');assert.equal(options.directory.startsWith(output+path.sep),true);return {case_id:c.id,outcome:quota?'failed':'needs_input',...(quota?{error:{code:'subscription_sharing_usage_limit_exceeded'}}:{}),manual_interventions:0,native_status:'not_run'};}};
  return baseRequire(id);
 };
 const context={require:requireMock,__dirname:appDir,Buffer,AbortSignal,URL,console:{log(){},error(){}},process:{argv:['electron','evaluation','--mode','live','--output',output]},
  importClient:async()=>({createChatGPT:config=>{assert.equal(config.storageDir,path.join(appData,'CLO AI','chatgpt'));assert.equal(config.credentialEncryption.decrypt(Buffer.from('test')), 'test-only');return client;}})};
 vm.runInNewContext(source.replace(importText,'await importClient()'),context);
 assert.equal(await done,0);const folders=fs.readdirSync(output);assert.equal(folders.length,1);
 const summary=JSON.parse(fs.readFileSync(path.join(output,folders[0],'summary.json')));
 assert.equal(paths.userData.startsWith(output+path.sep),true);assert.equal(paths.sessionData,path.join(appData,'CLO AI'));
 assert.equal(partitions.length,1);assert.equal(fs.existsSync(appData),false,'No credentials or encryption keys are copied into the test');
 return {summary,calls};
}
test('live evaluation reuses the OS encryption context with isolated jobs and an ephemeral network partition',async()=>{
 const {summary,calls}=await simulate({sharing:true,status:'connected'});
 assert.equal(summary.availability,'available');assert.equal(summary.model,'gpt-5-test');assert.equal(summary.attempted,1);assert.equal(calls,1);
});
test('credential decryption failure is distinguishable from an unmeasured generation failure',async()=>{
 const {summary,calls}=await simulate({sharing:false,status:'reauth_required',error:{code:'storage_decryption_failed'}});
 assert.equal(summary.availability_detail,'storage_decryption_failed');assert.equal(summary.measurement_status,'not_measured');assert.equal(summary.outcomes.not_run,1);assert.equal(calls,0);
});
test('account quota terminates the benchmark and preserves unrun cases in the denominator',async()=>{
 const {summary,calls}=await simulate({sharing:true,status:'connected'},{quota:true});
 assert.equal(calls,1);
 assert.equal(summary.outcomes.failed,1);
 assert.equal(summary.outcomes.not_run,2);
 assert.equal(summary.algorithm_success.total,3);
 assert.equal(summary.availability_detail,'subscription_sharing_usage_limit_exceeded');
});
