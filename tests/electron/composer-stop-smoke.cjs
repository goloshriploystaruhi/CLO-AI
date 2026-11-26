'use strict';
const appDir=require('node:path').resolve(__dirname,'../../app');

const {app,BrowserWindow,ipcMain}=require('electron');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const folder=fs.mkdtempSync(path.join(appDir,'../research/composer-stop-'));
app.setPath('userData',folder);app.disableHardwareAcceleration();
const profiles=new(require('../../app/body-profiles.cjs').BodyProfiles)(path.join(folder,'profiles.json'));
let finish,stops=0,applied=0;
const calls=[];
ipcMain.handle('call',async(_,method,arg)=>{
 switch(method){
  case 'session':return {sharing:true};
  case 'models':return [{slug:'test'}];
  case 'bridge':return {connected:true};
  case 'project-state':return {available:true,session_id:'test'};
  case 'chat-history':return [];
  case 'measurement-help-close':return {closed:true};
  case 'dialogue-status':return {questions:[]};
  case 'profiles':return profiles.tool(arg.action,arg.args);
  case 'pick-reference':return {references:[{id:'photo',name:'Референс.png'}]};
  case 'reference-image':return {data_url:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a9sAAAAASUVORK5CYII='};
  case 'create':calls.push(arg);return new Promise(resolve=>{finish=resolve;});
  case 'stop-request':
   assert.equal(arg.request_id,calls.at(-1).request_id);stops++;
   if(stops===2){finish({id:'prepared'});return {stopped:true,message:'Запрос остановлен.'};}
   finish({cancelled:true,code:'user_stopped',message:'Запрос остановлен.'});return {stopped:true};
  case 'apply':applied++;return {queued:true};
  default:throw Error(method);
 }
});
app.whenReady().then(async()=>{
 const win=new BrowserWindow({show:false,webPreferences:{preload:path.join(appDir,'preload.cjs'),backgroundThrottling:false}});
 const js=query=>win.webContents.executeJavaScript(query,true);
 const wait=async query=>{const end=Date.now()+6000;while(Date.now()<end){if(await js(query))return;await new Promise(resolve=>setTimeout(resolve,20));}throw Error(query);};
 await win.loadFile(path.join(appDir,'index.html'));
 await wait("!document.querySelector('#workspace').hidden && !document.querySelector('#attach-reference').disabled");
 await js("document.querySelector('#attach-reference').click()");
 await wait("!document.querySelector('#send').disabled");
 await js("document.querySelector('#send').click()");
 await wait("document.querySelector('#reference-strip').hidden && document.querySelector('.message-user .chat-references img') && document.querySelector('#send').textContent==='Остановить'");
 await wait("!document.querySelector('#send').disabled && getComputedStyle(document.querySelector('#send')).color==='rgb(127, 127, 127)'");
 assert.deepEqual(calls[0].references,['photo']);
 finish({error:'Ошибка ответа',stage:'create'});
 await wait("!!document.querySelector('.retry-message')");
 await js("const draft=document.querySelector('#text');draft.value='Следующий вопрос';draft.dispatchEvent(new Event('input'));document.querySelector('.retry-message').click()");
 await wait("document.querySelector('#send').type==='button' && !document.querySelector('#send').disabled");
 assert.deepEqual(calls[1].references,['photo']);assert.equal(calls[1].text,calls[0].text);
 await js("draft.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));document.querySelector('#send').click()");
 await wait("document.querySelector('#send').textContent==='Отправить' && !document.querySelector('#send').disabled && document.querySelector('#history').textContent.includes('Запрос остановлен.')");
 assert.equal(stops,1);assert.equal(calls.length,2);assert.equal(await js('draft.value'),'Следующий вопрос');
 await js("document.querySelector('#send').click()");
 await wait("document.querySelector('#send').type==='button'");
 assert.deepEqual(calls[2].references,[]);finish({message:'Готово'});
 await wait("document.querySelector('#send').type==='submit' && document.querySelector('#send').disabled");
 await js("draft.value='Построй деталь';draft.dispatchEvent(new Event('input'));document.querySelector('#send').click()");
 await wait("document.querySelector('#send').type==='button'");
 await js("document.querySelector('#send').click()");
 await wait("!document.querySelector('#composer').hasAttribute('aria-busy')");
 assert.equal(stops,2);assert.equal(applied,0);
 console.log('PASS composer references, retry, stop and next draft');app.quit();
}).catch(error=>{console.error(error);app.exit(1);});
