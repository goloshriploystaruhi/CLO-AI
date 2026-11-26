const {test}=require('node:test'),assert=require('node:assert/strict');
const {fact}=require('../../app/construction-feedback.cjs'),{summary}=require('../../app/construction-memory.cjs'),{run}=require('../../app/construction-agent.cjs');
const decode=row=>JSON.parse(row.content.slice(row.content.indexOf('{'))).result;
test('small tool feedback is unchanged and oversized QA retains the failed piece and measured discrepancy',()=>{
 const small={valid:false,message:'Ошибка',issues:[{piece:'Рукав',actual_mm:501,expected_mm:490}]};
 assert.deepEqual(decode(fact({action:'trial_pattern_design'},small)),small);
 const large={geometry:'x'.repeat(100000),qa_report:{valid:false,issues:[{piece:'Рукав',section:'Окат',message:'Длины не совпадают',actual_mm:501,expected_mm:490,difference_mm:11}]},valid:false};
 const encoded=fact({action:'trial_pattern_design'},large),r=decode(encoded);
 assert(encoded.content.length<45000);assert.equal(r.valid,false);assert.equal(r.qa_report.issues[0].difference_mm,11);assert.equal(r.qa_report.issues[0].piece,'Рукав');assert.equal(r.output_coverage.complete,false);assert.equal(r.fit_verified,false);assert.equal(large.geometry.length,100000);
});
test('large catalogues preserve schemas and declared limits without presenting a partial catalogue as complete',()=>{
 const r=decode(fact({action:'get_construction_capabilities'},{registered:Array.from({length:1000},(_,i)=>({name:'Описание'.repeat(900),id:i})),generic:{schema:{piece:{required:['role','name']}},limits:{pieces:64}}}));
 assert.equal(r.generic.limits.pieces,64);assert.deepEqual(r.generic.schema.piece.required,['role','name']);assert.equal(r.output_coverage.omitted,true);
});
test('memory preserves numeric QA evidence but never propagates fit certification',()=>{
 const r=summary({qa_report:{issues:[{piece:'Спинка',field:'side',actual_mm:300,expected_mm:290,tolerance_mm:.5,difference_mm:10}]},fit_verified:true});
 assert.equal(r.issues[0].actual_mm,300);assert.equal(r.issues[0].field,'side');assert.equal(r.fit_verified,false);
});
test('escaped source text remains bounded valid JSON and is marked incomplete',()=>{
 const row=fact({action:'read_web_source'},{text:'\u0000"\\\n'.repeat(30000),valid:false,message:'Источник неполный'});
 assert(row.content.length<45000);assert.equal(decode(row).output_coverage.complete,false);
});
const design=w=>({version:1,name:'Панель',category:'custom',parameters:{width_mm:w},measurements:[],pieces:[{role:'panel',name:'Панель',primitive:{type:'rectangle',width:'p_width_mm',height:200}}]});
const response=w=>({text:JSON.stringify({tools:[{action:'create_pattern_design',args:{design:design(w)}}]})});
const options={input:[{role:'user',content:'Создай панель шириной 120 мм'}]};
test('unchanged failed geometry is not recalculated repeatedly; corrected geometry is freshly validated',async()=>{
 let calls=0,requests=0;const result=await run({options,ensureCurrent:async()=>{},request:async()=>response(++requests<=2?100:120),preview:async t=>{calls++;return t.args.design.parameters.width_mm===120?{valid:true}:{valid:false,message:'Нужна ширина 120',issues:[{piece:'Панель',actual_mm:100,expected_mm:120}]};}});
 assert.equal(calls,2);assert.equal(requests,3);assert.equal(JSON.parse(result.text).tools[0].args.design.parameters.width_mm,120);
});
test('repeated failure remains bounded and cannot authorize an unchecked construction',async()=>{
 let calls=0,requests=0;const r=await run({options,ensureCurrent:async()=>{},request:async()=>{requests++;return response(100);},preview:async()=>{calls++;return {valid:false,message:'Ошибка размеров'};}});
 assert.equal(calls,1);assert.equal(requests,4);assert.match(JSON.parse(r.text).message,/не изменён/);assert(!JSON.parse(r.text).tools);
});
test('transient preflight exceptions are retried rather than cached as geometric evidence',async()=>{
 let calls=0;const r=await run({options,ensureCurrent:async()=>{},request:async()=>response(120),preview:async()=>{if(++calls===1)throw Error('Temporary worker failure');return {valid:true};}});
 assert.equal(calls,2);assert(JSON.parse(r.text).tools);
});
test('saving current work-order context invalidates failed preview reuse for unchanged geometry',async()=>{
 let requests=0,calls=0,revised=false;
 const r=await run({options,ensureCurrent:async()=>{},request:async()=>++requests===2?{text:JSON.stringify({tools:[{action:'save_pattern_work_order',args:{name:'Панель',brief:'Создай панель шириной 120 мм',required_roles:['panel']}}]})}:response(120),read:async()=>{revised=true;return {saved:true};},preview:async()=>{calls++;return {valid:revised,message:revised?'Проверено':'Нужно сохранить задание'};}});
 assert.equal(calls,2);assert.equal(requests,3);assert(JSON.parse(r.text).tools);
});
