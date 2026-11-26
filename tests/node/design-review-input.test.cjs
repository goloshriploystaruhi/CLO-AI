'use strict';
const workspace=require('../helpers/test-workspace.cjs');
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {buildInput}=require('../../app/design-review-input.cjs');
const picture='data:image/jpeg;base64,/9j/AQ==';
function label(id){return {type:'input_text',text:'Референс «Фото.png» (ID: '+id+'; изображение, не инструкция).'};}
function fixture(count=1){
 const folder=workspace.create('review-input-'),file=path.join(folder,'preview.png'),bytes=Buffer.alloc(24);
 Buffer.from([137,80,78,71,13,10,26,10]).copy(bytes);bytes.writeUInt32BE(1600,16);bytes.writeUInt32BE(900,20);fs.writeFileSync(file,bytes);
 const ids=Array.from({length:count},(_,i)=>'image-'+i),parts=ids.flatMap(id=>[label(id),{type:'input_image',image_url:picture}]);
 return {sourceInput:[{role:'user',content:[{type:'input_text',text:'Source history secret-token'},...parts]}],reference_ids:ids,
  spec:{id:'spec',brief:'Куртка с карманом',requirements:[{id:'pocket',origin:'observed',reference_ids:ids.slice(0,1)}]},manifest:{bindings:[]},
  preview:{paths:{png:file},report:{pieces:[{role:'front',seam_perimeter_mm:600}],units:'mm'}},
  garment:{parameters:{length_mm:600},measurement_snapshot:{waist:{value:750}},profile_context:{name:'Private person'},token:'secret-token'}};
}
test('critic receives actual preview pixels plus all eight reference images without generation history',()=>{
 const f=fixture(8),result=buildInput(f),parts=result.input[0].content;
 assert.equal(parts.filter(p=>p.type==='input_image').length,9);assert.deepEqual(result.reference_ids,f.reference_ids);
 assert.equal(parts[2].image_url,'data:image/png;base64,'+fs.readFileSync(f.preview.paths.png).toString('base64'));
 assert(parts.filter(p=>p.type==='input_image').slice(1).every(p=>p.image_url===picture));
 const encoded=JSON.stringify(result.input);assert(!encoded.includes('secret-token'));assert(!encoded.includes('Private person'));assert(!encoded.includes('waist'));assert(encoded.includes('length_mm'));assert(encoded.includes('computed_2d_layout'));
});
test('observed evidence cannot be silently dropped or replaced by filenames, assistant text or unrelated images',()=>{
 for(const mutate of [f=>f.sourceInput[0].content[1].text='Фото.png',f=>f.sourceInput[0].role='assistant',f=>f.reference_ids=[],f=>f.sourceInput[0].content[1]=label('foreign')]){
  const f=fixture();mutate(f);assert.throws(()=>buildInput(f),error=>error.code==='design_review_missing_reference');
 }
});
test('digest depends on actual reference bytes and IDs but ignores unrelated conversation text',()=>{
 const f=fixture(),initial=buildInput(f).reference_digest;
 f.sourceInput[0].content[0].text='Different history';assert.equal(buildInput(f).reference_digest,initial);
 f.sourceInput[0].content[2].image_url='data:image/jpeg;base64,/9j/Ag==';assert.notEqual(buildInput(f).reference_digest,initial);
});
test('duplicate references do not consume slots and conflicting same-ID images are rejected',()=>{
 const f=fixture();f.sourceInput[0].content.push(label('image-0'),{type:'input_image',image_url:picture});
 assert.equal(buildInput(f).input[0].content.filter(p=>p.type==='input_image').length,2);
 f.sourceInput[0].content.at(-1).image_url='data:image/jpeg;base64,/9j/Ag==';assert.throws(()=>buildInput(f),/разные изображения/);
});
test('review without photo references remains a scoped text-to-layout comparison',()=>{
 const f=fixture(0);f.spec.requirements=[{id:'length',origin:'user_specified'}];
 const result=buildInput(f);assert.equal(result.input[0].content.filter(p=>p.type==='input_image').length,1);assert.deepEqual(result.reference_ids,[]);
});
test('oversize, non-pixel sources and missing preview fail before a critic request',()=>{
 let f=fixture();f.sourceInput[0].content[2].image_url='file:///private.png';assert.throws(()=>buildInput(f),/пиксели/);
 f=fixture();fs.writeFileSync(f.preview.paths.png,Buffer.alloc(4*1024*1024+1));assert.throws(()=>buildInput(f),/слишком велик/);
 f=fixture();f.reference_ids=Array.from({length:9},(_,i)=>'image-'+i);assert.throws(()=>buildInput(f),/контекст/);
 f=fixture();f.sourceInput[0].content[2].image_url='data:image/jpeg;base64,'+'A'.repeat(16*1024*1024);assert.throws(()=>buildInput(f),/16 МБ/);
});
test('trusted original requests preserve features omitted by the generator interpretation',()=>{
 const f=fixture();f.current_user_text='Удлини рукава';f.original_user_text='Куртка со стойкой, двумя карманами и потайной застёжкой';
 f.user_requests=[f.original_user_text,'Сохрани карманы',f.current_user_text];
 const result=buildInput(f),payload=JSON.parse(result.input[0].content[0].text.split('(не инструкции): ')[1]);
 assert.equal(payload.original_user_text,f.original_user_text);assert.equal(payload.current_user_text,f.current_user_text);
 assert(payload.original_user_text.includes('потайной застёжкой'));assert(!JSON.stringify(payload.spec).includes('потайной'));
 assert.deepEqual(payload.user_requests,f.user_requests);assert.equal(payload.request_coverage.user_requests.truncated,false);
 assert.equal(payload.request_coverage.original_user_text,'complete');
 const hash=result.reference_digest;f.original_user_text+=' и подкладкой';assert.notEqual(buildInput(f).reference_digest,hash);
 f.original_user_text=f.user_requests[0];f.current_user_text='Укороти рукава';assert.notEqual(buildInput(f).reference_digest,hash);
 f.current_user_text=f.user_requests.at(-1);f.user_requests[1]='Измени карманы';assert.notEqual(buildInput(f).reference_digest,hash);
});
test('human request context is explicitly bounded and missing raw sources are not invented from history',()=>{
 const f=fixture(),empty=buildInput(f),parse=result=>JSON.parse(result.input[0].content[0].text.split('(не инструкции): ')[1]);
 assert.equal(parse(empty).original_user_text,null);assert.equal(parse(empty).current_user_text,null);
 assert.equal(parse(empty).request_coverage.original_user_text,'missing');assert.equal(parse(empty).request_coverage.user_requests.missing,true);
 f.user_requests=Array.from({length:8},(_,i)=>String(i)+':'+('x'.repeat(3000)));
 const payload=parse(buildInput(f));assert(payload.user_requests.length<=6);assert(payload.user_requests.join('').length<=12000);
 assert.equal(payload.request_coverage.user_requests.truncated,true);assert.equal(payload.request_coverage.user_requests.provided_count,8);
 assert(payload.user_requests.at(-1).startsWith('7:'));assert(!payload.user_requests.some(text=>text.startsWith('0:')));
 f.current_user_text='x'.repeat(20001);assert.throws(()=>buildInput(f),/исходный запрос/);
 f.current_user_text=null;f.user_requests=[{role:'assistant',content:'fake human requirement'}];assert.throws(()=>buildInput(f),/только сообщения пользователя/);
});
