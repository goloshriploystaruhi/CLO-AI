'use strict';
// Deterministic projection of calculated geometry, never a generated design image.
const {createHash}=require('node:crypto');
const geometry=require('./print-patterns-geometry.cjs');
const {measurement}=require('./pattern-work-order.cjs');
const WIDTH=1600,MAX_HEIGHT=4096,MARGIN=24,GAP=16,HEADER=84,FOOTER=32,LABEL=40,PAD=8;
const flags={fit_verified:false,sewing_ready:false,design_verified:false};
const text=(v,max)=>typeof v==='string'&&v.trim().length>0&&v.length<=max;
function canonical(value,state={nodes:0},depth=0){
 if(++state.nodes>1000000||depth>24)throw Error('Превью содержит слишком сложные данные');
 if(value===null||typeof value==='string'||typeof value==='boolean')return value;
 if(typeof value==='number'){if(!Number.isFinite(value))throw Error('Превью содержит неконечное число');return value;}
 if(!value||typeof value!=='object')throw Error('Превью должно содержать обычные данные');
 const proto=Object.getPrototypeOf(value);
 if(Array.isArray(value)?proto!==Array.prototype:proto!==Object.prototype&&proto!==null)throw Error('Превью должно содержать обычные данные');
 for(const key of Reflect.ownKeys(value))if(typeof key!=='string'||!Object.hasOwn(Object.getOwnPropertyDescriptor(value,key),'value'))throw Error('Вычисляемые данные превью запрещены');
 if(Array.isArray(value))return value.map(item=>canonical(item,state,depth+1));
 return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key],state,depth+1)]));
}
function sourceHash(garment){
 const keys=['id','name','version','pieces','parameters','measurement_snapshot','material','profile_context','design_bindings','sewing_graph','components'];
 const snapshot=Object.fromEntries(keys.filter(key=>garment[key]!==undefined).map(key=>[key,garment[key]]));
 const encoded=JSON.stringify(canonical(snapshot));if(Buffer.byteLength(encoded)>16000000)throw Error('Данные превью превышают 16 МБ');
 return createHash('sha256').update(encoded).digest('hex');
}
function createPreview(garment){
 if(!garment||typeof garment!=='object'||Array.isArray(garment))throw Error('Нужна рассчитанная конструкция');
 for(const key of Reflect.ownKeys(garment))if(!Object.hasOwn(Object.getOwnPropertyDescriptor(garment,key),'value'))throw Error('Вычисляемые данные конструкции запрещены');
 if(!garment||!text(garment.id,200)||!text(garment.name,300)||!Number.isSafeInteger(garment.version)||garment.version<1)throw Error('Для превью нужны ID, имя и версия конструкции');
 if(garment.qa_report&&typeof garment.qa_report==='object'&&Object.getOwnPropertyDescriptor(garment.qa_report,'valid')&&!Object.hasOwn(Object.getOwnPropertyDescriptor(garment.qa_report,'valid'),'value'))throw Error('Вычисляемый результат QA запрещён');
 if(garment.qa_report?.valid===false)throw Error('Нельзя построить превью отклонённой геометрии');
 if(!Array.isArray(garment.pieces)||!garment.pieces.length||garment.pieces.length>64)throw Error('Для превью требуется 1–64 детали');
 // Hash validation precedes geometry traversal, so getter payloads never execute.
 const fingerprint=sourceHash(garment),ids=new Set(),roles=new Set();let segments=0;
 const inspected=garment.pieces.map((piece,index)=>{
  if(!text(piece.id,200)||ids.has(piece.id)||!text(piece.role,128)||roles.has(piece.role)||!text(piece.name,300))throw Error('Нужны уникальные ID/роли и имена деталей');
  ids.add(piece.id);roles.add(piece.role);const item=geometry.inspectPiece(piece,index);
  segments+=piece.cut_contour.length+piece.seam_contour.length;if(segments>30000)throw Error('Превью содержит более 30000 сегментов');
  return item;
 });
 const budget={remaining:500000};
 const pieces=inspected.map(({piece})=>{
  const seam=measurement(piece,{kind:'perimeter',contour:'seam'},budget),cut=measurement(piece,{kind:'perimeter',contour:'cut'},budget);
  const seams=Object.entries(piece.seams||{});if(seams.length>128)throw Error('Слишком много именованных швов детали');
  const lengths={},errors={};for(const [name]of seams){const result=measurement(piece,{kind:'seam_length',seam:name,contour:'seam'},budget);Object.defineProperty(lengths,name,{value:result.value,enumerable:true});Object.defineProperty(errors,name,{value:result.error,enumerable:true});}
  return {id:piece.id,role:piece.role,name:piece.name,seam_bounds_mm:geometry.bounds(piece.seam_contour),cut_bounds_mm:geometry.bounds(piece.cut_contour),
   seam_perimeter_mm:seam.value,cut_perimeter_mm:cut.value,seam_lengths_mm:lengths,
   length_error_bounds_mm:{seam_perimeter:seam.error,cut_perimeter:cut.error,seams:errors},cut_quantity:piece.cut_quantity,allowance_mm:piece.allowance_mm,
   ...(piece.production?{production:{cut:piece.production.cut,allowance_by_segment_mm:piece.production.allowance_by_segment_mm,
    hem:piece.production.hem||null,marks:piece.production.marks.map(m=>({kind:m.kind,id:m.id}))}}:{})};
 });
 const columns=Math.ceil(Math.sqrt(pieces.length)),rows=Math.ceil(pieces.length/columns),cellWidth=(WIDTH-2*MARGIN-(columns-1)*GAP)/columns;
 const maxWidth=Math.max(...inspected.map(item=>item.visualBounds.width+2*PAD)),maxHeight=Math.max(...inspected.map(item=>item.visualBounds.height+2*PAD));
 const scale=Math.min(2,cellWidth/maxWidth,(MAX_HEIGHT-HEADER-FOOTER-(rows-1)*GAP-rows*LABEL)/(rows*maxHeight));
 const cellHeight=LABEL+maxHeight*scale,height=Math.min(MAX_HEIGHT,Math.max(240,Math.ceil(HEADER+rows*cellHeight+(rows-1)*GAP+FOOTER)));
 const escape=geometry.escape,layout=[];
 const shorten=value=>{const max=Math.max(8,Math.floor((cellWidth-16)/7));return value.length>max?value.slice(0,max-1)+'…':value;};
 const cards=inspected.map((item,index)=>{
  const {piece,visualBounds:box}=item,x=MARGIN+(index%columns)*(cellWidth+GAP),y=HEADER+Math.floor(index/columns)*(cellHeight+GAP);
  const dx=x+(cellWidth-box.width*scale)/2-box.left*scale,dy=y+LABEL+PAD*scale-box.top*scale;
  layout.push({id:piece.id,x_px:x,y_px:y,width_px:cellWidth,height_px:cellHeight,drawing_bounds_px:{left:dx+box.left*scale-PAD*scale,top:dy+box.top*scale-PAD*scale,right:dx+box.right*scale+PAD*scale,bottom:dy+box.bottom*scale+PAD*scale}});
  return '<g data-piece-id="'+escape(piece.id)+'"><title>'+escape(piece.name+' · '+piece.role)+'</title><rect x="'+x+'" y="'+y+'" width="'+cellWidth+'" height="'+cellHeight+'" rx="4" fill="white" stroke="#d9dee4"/>'+
   '<text x="'+(x+8)+'" y="'+(y+16)+'" font-family="Arial,sans-serif" font-size="12" fill="#111">'+escape(shorten((index+1)+'. '+piece.role))+'</text>'+
   '<text x="'+(x+8)+'" y="'+(y+32)+'" font-family="Arial,sans-serif" font-size="12" fill="#555">'+escape(shorten(piece.name))+'</text>'+
   '<g transform="translate('+dx+' '+dy+') scale('+scale+')">'+geometry.drawing(piece,{prefix:'preview-'+index,colour:true})+'</g></g>';
 }).join('');
 const report={schema_version:1,garment_id:garment.id,garment_version:garment.version,source_fingerprint:fingerprint,units:'mm',projection:'2d_pattern_layout',pieces,
  layout:{width_px:WIDTH,height_px:height,columns,rows,scale_px_per_mm:scale,pieces:layout},...flags};
 const svg='<svg xmlns="http://www.w3.org/2000/svg" width="'+WIDTH+'" height="'+height+'" viewBox="0 0 '+WIDTH+' '+height+'" role="img"><title>'+escape(garment.name)+'</title>'+
  '<rect width="100%" height="100%" fill="white"/><text x="24" y="30" font-family="Arial,sans-serif" font-size="22" fill="#111">'+escape(garment.name.length>100?garment.name.slice(0,99)+'…':garment.name)+'</text>'+
  '<text x="24" y="54" font-family="Arial,sans-serif" font-size="13" fill="#555">2D выкройки · версия '+garment.version+' · деталей '+pieces.length+' · общий масштаб '+scale.toFixed(4)+' px/мм</text>'+
  cards+'<text x="24" y="'+(height-12)+'" font-family="Arial,sans-serif" font-size="12" fill="#555">Обзор рассчитанной геометрии. Не печать 1:1; форма и посадка не подтверждены.</text></svg>';
 if(Buffer.byteLength(svg)>16000000)throw Error('SVG превью превышает 16 МБ');
 return {svg,report,width:WIDTH,height,fingerprint};
}
module.exports={createPreview};
