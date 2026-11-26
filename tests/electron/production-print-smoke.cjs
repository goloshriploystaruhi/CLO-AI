'use strict';
const appDir=require('node:path').resolve(__dirname,'../../app');

// Produce the reference PDF with the shipping renderer and Python worker.
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs'),path=require('node:path');
const workspace=path.resolve(appDir,'..');
const research=path.join(workspace,'research','algorithm-task-11');
fs.mkdirSync(research,{recursive:true});
app.setPath('userData',fs.mkdtempSync(path.join(research,'electron-')));
app.disableHardwareAcceleration();
app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{
 try{
  const design=require('../fixtures/production/centered-zip-skirt-v1.json');
  const {garment}=await require('../../app/pattern-design.cjs').worker({design,profile:{id:'production-synthetic',measurements:{}}});
  if(garment?.qa_report?.valid!==true||garment.pieces.length!==4)throw Error('Reference pattern did not pass QA');
  const printed=await require('../../app/print-patterns.cjs').exportPrint(garment,path.join(workspace,'output','pdf','task-11'),{BrowserWindow,format:'A0'});
  fs.writeFileSync(path.join(research,'print-result.json'),JSON.stringify(printed,null,2));
  app.exit(0);
 }catch(error){
  fs.writeFileSync(path.join(research,'print-error.txt'),String(error.stack||error));
  app.exit(1);
 }
});
