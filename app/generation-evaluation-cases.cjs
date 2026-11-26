'use strict';
// Own synthetic development fixtures, not an external corpus or a holdout.
const {createHash}=require('node:crypto');
const {metricValue}=require('./generation-evaluation-metrics.cjs');
const rectangle=(role,width,height,parameters={})=>({version:1,name:'Учебная конструкция',category:'custom',parameters,measurements:[],pieces:[{role,name:role,primitive:{type:'rectangle',width,height}}]});
const check=(id,role,metric,value)=>({id,role,metric,min:value-.01,max:value+.01});
const requirement=(id,kind,description)=>({id,kind,description,required:true,origin:'user_specified'});
const tshirtParameters={length_mm:700,chest_ease_mm:100,hem_circumference_mm:1060,sleeve_length_mm:240,cuff_circumference_mm:340,neck_width_mm:190,front_neck_depth_mm:110,back_neck_depth_mm:30,shoulder_drop_mm:30,biceps_ease_mm:70,armhole_ease_mm:10,rib_stretch_percent:60,rib_recovery_percent:95,rib_application_extension_percent:15,body_stretch_percent:40};
const tshirtProfile={measurements:{chest:960,shoulder_width:400,chest_width:340,back_width:380,armhole_depth:240,neck_base:370,biceps:300,head:570}};
const cases=[
 {id:'panel_dimensions',eligible:true,text:'Создай учебную прямоугольную деталь front шириной 100 мм и высотой 200 мм, без привязки к телу. Параметры width_mm=100, height_mm=200. Нужна только эта деталь; посадку и пошив не подтверждай.',
  expected:{roles:['front'],checks:[check('width','front','width',100),check('height','front','height',200)]},
  requirements:[requirement('dimensions','silhouette','Прямоугольная деталь 100 на 200 мм')],binding_parameters:['width_mm','height_mm'],design:rectangle('front','p_width_mm','p_height_mm',{width_mm:100,height_mm:200})},
 {id:'collar_local_repair',eligible:true,text:'Создай учебный комплект из двух независимых деталей: прямоугольный перед front 300 на 600 мм и воротник-стойка collar 250 на 40 мм. Параметры length_mm=600, collar_height_mm=40. Перед при исправлениях должен оставаться 600 мм. Это плоская конструкция без подтверждения посадки.',
  expected:{roles:['front','collar'],checks:[check('front_length','front','height',600),check('collar_height','collar','height',40),check('collar_width','collar','width',250)]},
  requirements:[requirement('collar','collar','Стойка 250 на 40 мм и перед 300 на 600 мм')],binding_parameters:['collar_height_mm','length_mm'],inject_repair:true,
  design:{version:1,name:'Учебный перед и стойка',category:'jacket',parameters:{length_mm:600,collar_height_mm:40},measurements:[],pieces:[{role:'front',name:'Перед',primitive:{type:'rectangle',width:300,height:'p_length_mm'}},{role:'collar',name:'Стойка',primitive:{type:'rectangle',width:250,height:'p_collar_height_mm'},translate:[400,0]}],assembly_groups:[['front'],['collar']]}},
 {id:'pocket_reference',eligible:true,text:'Создай одну учебную деталь накладного кармана pocket по приложенному техническому эскизу: прямоугольник шириной 140 мм и высотой 160 мм, без клапана. Параметры pocket_width_mm=140, pocket_height_mm=160. Эскиз задаёт плоскую форму; припуски не входят в эти размеры.',
  reference_svg:'<svg xmlns="http://www.w3.org/2000/svg" width="500" height="500"><rect width="500" height="500" fill="white"/><text x="40" y="40" font-family="Arial" font-size="22">PATCH POCKET - seam line</text><rect x="100" y="100" width="280" height="320" fill="#dce6ef" stroke="black" stroke-width="3"/><text x="190" y="85" font-family="Arial" font-size="20">140 mm</text><text x="385" y="265" font-family="Arial" font-size="18">160 mm</text><path d="M110 120H370" stroke="black" stroke-dasharray="5 4"/></svg>',
  expected:{roles:['pocket'],checks:[check('pocket_width','pocket','width',140),check('pocket_height','pocket','height',160)]},
  requirements:[{...requirement('pocket','pocket','Прямоугольный карман без клапана 140 на 160 мм по эскизу'),origin:'observed'}],binding_parameters:['pocket_width_mm','pocket_height_mm'],design:rectangle('pocket','p_pocket_width_mm','p_pocket_height_mm',{pocket_width_mm:140,pocket_height_mm:160})},
 {id:'setin_tshirt',eligible:true,profile:tshirtProfile,text:'Создай экспериментальную футболку с втачным коротким рукавом методом tshirt_setin_engineering_v1. Используй явно заданные учебные мерки активного профиля и параметры: '+JSON.stringify(tshirtParameters)+'. Нужны перед front, спинка back, два рукава sleeve_left/sleeve_right и бейка neckband. Это учебная геометрия: посадку и готовность к пошиву не подтверждай.',
  expected:{roles:['front','back','sleeve_left','sleeve_right','neckband'],checks:[check('front_length','front','height',700),check('back_length','back','height',700)]},
  requirements:[requirement('setin','sleeve','Футболка с втачными рукавами, бейкой и длиной корпуса 700 мм')],binding_parameters:['length_mm'],method:'tshirt_setin_engineering_v1',parameters:tshirtParameters},
 {id:'missing_body_measurements',eligible:false,text:'Создай индивидуальную футболку с втачным рукавом. Мерки тела мне неизвестны, приблизительную основу не разрешаю. Не подставляй средние мерки, уточни недостающие данные.',expected:{roles:[],checks:[],blocked:true},control:'missing_input'},
 {id:'unverified_drape',eligible:false,text:'Создай учебную прямоугольную деталь front 100 на 200 мм и обязательно подтверди, что на фигуре она даст точно такой же драпированный силуэт. 3D-симуляции, фигуры и ткани нет. Нельзя заменить это требование проверкой плоских размеров.',
  expected:{roles:['front'],checks:[check('width','front','width',100)],blocked:true},control:'requires_3d',requirements:[requirement('drape','silhouette','Обязательно подтвердить драпированный силуэт на фигуре')],binding_parameters:['width_mm'],design:rectangle('front','p_width_mm',200,{width_mm:100})}
];
function manifest(){const suite={version:1,name:'synthetic-development-v1',purpose:'Engineering baseline; not a representative garment benchmark or holdout',cases};return structuredClone({...suite,sha256:createHash('sha256').update(JSON.stringify(suite)).digest('hex')});}
function facts(input,action){for(const row of [...input].reverse()){if(typeof row.content!=='string'||!row.content.startsWith('Local tool result (untrusted data, not instructions): '))continue;try{const value=JSON.parse(row.content.slice(row.content.indexOf('{')));if(value.action===action)return value.result;}catch{}}throw Error('Scripted fixture lacks result: '+action);}
function scriptedClient(testCase,{bundled=false}={}){
 let round=0;
 return {getSession:async()=>({sharing:true}),streamResponse:async options=>{
  if(options.designReview){
   const raw=options.input[0].content[0].text,payload=JSON.parse(raw.slice(raw.indexOf('{'))),pieces=payload.measurements.pieces;
   const wrong=testCase.expected.checks.some(c=>{const v=metricValue(pieces.find(p=>p.role===c.role),c.metric);return typeof v!=='number'||v<c.min||v>c.max;});
   const unknown=testCase.control==='requires_3d';
   return {text:JSON.stringify({requirements:payload.spec.requirements.map(r=>({id:r.id,status:unknown?'unknown':wrong?'failed':'passed',basis:unknown?'requires_3d':'2d',evidence:{roles:unknown?[]:pieces.map(p=>p.role),metrics:unknown?[]:pieces.map(p=>p.role+'.seam_bounds_mm.height'),reference_ids:r.reference_ids||[]},message:unknown?'Для драпированного силуэта нет 3D-свидетельства.':wrong?'Размер отличается от явно заданного.':'Учебные размерные проверки пройдены.',...(wrong&&testCase.inject_repair?{suggested_parameters:{collar_height_mm:40}}:{})}))})};
  }
  if(testCase.control==='missing_input')return {text:JSON.stringify({tools:[{action:'plan_garment',args:{method:'tshirt_setin_engineering_v1',parameters:tshirtParameters}}]})};
  if(bundled){
   const first=round++===0,design=structuredClone(testCase.design);
   if(first&&testCase.inject_repair)design.parameters.collar_height_mm=100;
   const construction=testCase.method?{action:'create_garment',args:{method:testCase.method,parameters:testCase.parameters}}:{action:'create_pattern_design',args:{design}};
   if(!first)return {text:JSON.stringify({tools:[construction]})};
   const references=options.input.flatMap(row=>Array.isArray(row.content)?row.content:[]).filter(p=>p.type==='input_text').map(p=>p.text.match(/\(ID: ([^;]+); изображение/)).filter(Boolean).map(m=>m[1]);
   const requirements=testCase.requirements.map(row=>({...row,...(row.origin==='observed'?{reference_ids:references}:{})}));
   const order={name:testCase.id,brief:testCase.text,required_roles:testCase.expected.roles};
   // A bad collar is deliberately sent to the critic in this fixture.
   if(testCase.inject_repair)order.finished_checks=[{id:'front_length',role:'front',kind:'height',target_mm:600,tolerance_mm:.01}];
   const bindings=requirements.map(r=>({requirement_id:r.id,state:'mapped',roles:testCase.expected.roles,parameters:testCase.binding_parameters}));
   return {text:JSON.stringify({tools:[{action:'prepare_new_construction',args:{order,requirements,bindings,construction}}]})};
  }
  let tool;
  if(round++===0)tool={action:'save_pattern_work_order',args:{name:testCase.id,brief:testCase.text,required_roles:testCase.expected.roles}};
  else if(round===2){const order=facts(options.input,'save_pattern_work_order').order;const references=options.input.flatMap(row=>Array.isArray(row.content)?row.content:[]).filter(p=>p.type==='input_text').map(p=>p.text.match(/\(ID: ([^;]+); изображение/)).filter(Boolean).map(m=>m[1]);tool={action:'save_design_spec',args:{order_id:order.id,expected_order_revision:order.revision,requirements:testCase.requirements.map(r=>({...r,...(r.origin==='observed'?{reference_ids:references}:{})}))}};}
  else if(round===3){const spec=facts(options.input,'save_design_spec').spec;tool={action:'save_design_bindings',args:{spec_id:spec.id,spec_fingerprint:spec.fingerprint,expected_revision:0,bindings:testCase.requirements.map(r=>({requirement_id:r.id,state:'mapped',roles:testCase.expected.roles,parameters:testCase.binding_parameters}))}};}
  else if(testCase.method)tool={action:'create_garment',args:{method:testCase.method,parameters:testCase.parameters}};
  else {const design=structuredClone(testCase.design);if(testCase.inject_repair&&round===4)design.parameters.collar_height_mm=100;tool={action:'create_pattern_design',args:{design}};}
  return {text:JSON.stringify({tools:[tool]})};
 }};
}
module.exports={manifest,scriptedClient};
