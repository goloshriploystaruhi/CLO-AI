const appDir=require('node:path').resolve(__dirname,'../../app');
// Real renderer, hidden window, isolated stores and synthetic transport.
const {app,BrowserWindow,ipcMain}=require('electron'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const workspace=require('../helpers/test-workspace.cjs'),folder=workspace.create('persistent-progress-ui-'),report=path.join(appDir,'../research/persistent-progress-ui-report.json');
app.setPath('userData',path.join(folder,'electron'));app.disableHardwareAcceleration();
const {ConversationStore}=require('../../app/conversation-store.cjs'),conversation=new ConversationStore(path.join(folder,'chat.json'));
const profiles=new(require('../../app/body-profiles.cjs').BodyProfiles)(path.join(folder,'profiles.json'));
let live={},epoch=1,operation=0,finish;
for(let i=0;i<12;i++)conversation.add('assistant','Предыдущее сообщение '+i);
const pause=ms=>new Promise(r=>setTimeout(r,ms));
ipcMain.handle('call',async(_,method,arg)=>{
 if(method==='session')return {sharing:true,status:'connected'};
 if(method==='models')return [{slug:'synthetic-model'}];
 if(method==='bridge')return {connected:true,version:3};
 if(method==='project-state')return {available:true,session_id:'session-'+epoch,generation:epoch,name:'Изолированный проект'};
 if(method==='profiles')return profiles.tool(arg.action,arg.args);
 if(method==='chat-history')return conversation.list();
 if(method==='dialogue-status')return {...live,questions:[],progress_messages:conversation.list().filter(m=>m.kind==='progress'&&m.operation_id===live.operation_id)};
 if(method==='create'){
  live={operation_id:'test-'+(++operation),started_at:Date.now(),events:[]};conversation.add('user',arg.text);
  const add=text=>conversation.add('assistant',text,{kind:'progress',operation_id:live.operation_id});
  add('Изучаю методику построения.');if(arg.text==='Ошибка проверки'){conversation.add('assistant','Синтетическая ошибка проверки.',{kind:'error'});return {error:'Синтетическая ошибка проверки.',stage:'create',recorded:true};}await new Promise(resolve=>{finish=resolve;});add('Проверяю размеры и сопряжение деталей.');
  conversation.add('assistant','Проверка завершена. CLO не изменён.');return {message:'Проверка завершена. CLO не изменён.'};
 }
 return {};
});
app.whenReady().then(async()=>{
 const errors=[],passed=[],win=new BrowserWindow({width:600,height:600,show:false,webPreferences:{offscreen:true,backgroundThrottling:false,preload:path.join(appDir,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
 win.webContents.on('console-message',(_,details)=>{if(details?.level==='error')errors.push(details.message);});
 const js=source=>win.webContents.executeJavaScript(source,true),wait=async source=>{for(let i=0;i<200;i++){if(await js(source))return;await pause(40);}throw Error('Timeout: '+source);};
 try{
  await win.loadFile(path.join(appDir,'index.html'));await wait('!document.getElementById("workspace").hidden');
  await js('window.h=document.querySelector("#history");window.jump=document.querySelector("#latest");window.statusLine=document.querySelector("#operation");window.draft=document.querySelector("#text");draft.value="Создай пробную деталь. ".repeat(22);draft.dispatchEvent(new Event("input",{bubbles:true}));');
  await wait('!document.querySelector("#send").disabled && h.scrollHeight>h.clientHeight');
  await js('h.scrollTop=0');await wait('!jump.hidden');await js('document.querySelector("#send").click()');
  await wait('document.querySelector(".work-progress:not([open])") && statusLine.textContent==="Изучаю методику построения."');
  await wait('jump.hidden && h.dataset.fadeBottom==="false" && Math.abs(h.scrollHeight-h.scrollTop-h.clientHeight)<=1');
  assert(await js('document.querySelector(".message-user").getBoundingClientRect().bottom<=h.getBoundingClientRect().bottom'));
  passed.push('Отправка возвращает к сообщению после изменения высоты ввода и появления прогресса');
  await js('h.scrollTop=0');await wait('!jump.hidden && h.dataset.fadeBottom==="true"');
  assert(await js('Math.abs(jump.getBoundingClientRect().top-statusLine.getBoundingClientRect().top)<1'));
  await js('window.firstProgress=document.querySelector(".work-progress");');finish();
  await wait('h.textContent.includes("Проверка завершена")');
  assert(await js('firstProgress.isConnected && !firstProgress.open && firstProgress.querySelectorAll("li").length===2 && h.scrollTop===0 && !jump.hidden && statusLine.hidden'));
  await js('jump.click()');await wait('jump.hidden && h.dataset.fadeBottom==="false"');
  await js('firstProgress.querySelector("summary").click()');assert(await js('firstProgress.open && firstProgress.innerText.includes("Проверяю размеры")'));
  passed.push('Статус и кнопка выровнены, ответ сохраняет позицию чтения, шаги доступны по раскрытию');
  const reopened=new ConversationStore(conversation.file);assert.equal(reopened.list().filter(m=>m.kind==='progress').length,2);
  await win.reload();await wait('document.querySelectorAll(".work-progress:not([open]) li").length===2');
  await js('document.getElementById("text").value="Ошибка проверки";document.getElementById("text").dispatchEvent(new Event("input",{bubbles:true}));');await wait('!document.getElementById("send").disabled');await js('document.getElementById("send").click()');await wait('document.querySelector(".message-error")');assert.equal(await js('document.querySelectorAll(".work-progress:not([open])").length'),2);passed.push('История и ошибка сохраняют шаги под одним заголовком на запрос');
  epoch++;conversation.data.messages=[];conversation.save();await js('window.dispatchEvent(new Event("focus"))');await wait('document.querySelector("#history").children.length===0');passed.push('При смене проекта сообщения прежней операции не появляются');
  assert.deepEqual(errors,[]);fs.writeFileSync(report,JSON.stringify({passed,renderer_errors:errors,real_gpt:false,real_clo:false},null,2));app.quit();
 }catch(error){fs.writeFileSync(report,JSON.stringify({error:error.message,passed,renderer_errors:errors},null,2));app.exit(1);}
});
