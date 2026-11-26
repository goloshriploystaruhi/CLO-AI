'use strict';
// Test-only PNG header; native pixel capture is verified by separate smoke runs.
class PreviewWindow{
 constructor(config){this.closed=false;this.webContents={setWindowOpenHandler(){},executeJavaScript:async()=>true,capturePage:async()=>{
  const bytes=Buffer.alloc(24);Buffer.from([137,80,78,71,13,10,26,10]).copy(bytes);bytes.writeUInt32BE(config.width,16);bytes.writeUInt32BE(config.height,20);
  return {isEmpty:()=>false,getSize:()=>({width:config.width,height:config.height}),toPNG:()=>bytes};
 }};}
 async loadURL(){}isDestroyed(){return this.closed;}destroy(){this.closed=true;}
}
module.exports={PreviewWindow};
