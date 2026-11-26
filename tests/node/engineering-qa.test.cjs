const testWorkspace = require('../helpers/test-workspace.cjs');
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {GarmentStore}=require('../../app/garment-store.cjs'),qa=require('../../app/engineering-qa.cjs');
test('fitting evidence is scoped to the current cloth, figure and pose and survives storage as history',async()=>{
 const folder=testWorkspace.create('shared-qa-');
 const store=new GarmentStore(path.join(folder,'garments.json')),profiles={tool(){throw Error('Выберите профиль');},snapshot:()=>({catalog:[]})};
 const job=await store.build({method:'tshirt_setin_engineering_v1',approximateConsent:true},profiles);
 const native=job=>({patterns:job.patterns.map((p,i)=>({pattern_index:i,clo_pattern_id:100+i,fingerprint:'hash-'+job.garment.version+'-'+i,internal_lines:{status:'manual'}}))});
 store.commit(job,native(job));
 const report=await qa.check(store,'selected');assert(report.qa_report.valid);assert(fs.existsSync(report.files.json));
 assert(report.qa_report.assembly.links.some(l=>l.type==='растяжение рибаны'),'UTF-8 Russian seam types must survive the worker round trip');
 assert.match(fs.readFileSync(report.files.markdown,'utf8'),/Мерки и параметры/);
 const fit_scene={material_id:'sample-a',avatar_id:'figure-a',pose_id:'standing'};
 const scope=await qa.check(store,'selected',fit_scene);
 const args={query:'selected',version:1,fingerprint:scope.qa_report.quality.fit_evidence_fingerprint,fit_scene,method:'clo_3d',notes:'Изолированный тест: наблюдения примерки на контрольном аватаре',confirmed:true};
 await assert.rejects(qa.review(store,{...args,confirmed:false}),/Подтвердите/);
 await assert.rejects(qa.review(store,{...args,fit_scene:undefined}),/идентификаторы/);
 const reviewed=await qa.review(store,args);assert(reviewed.qa_report.quality.statuses.includes('FIT_REVIEWED'));assert.equal(reviewed.qa_report.sewing_ready,false);
 await assert.rejects(qa.review(store,{...args,version:2}),/Конструкция или условия примерки изменились/);
 const g=store.find('selected'),before=reviewed.qa_report.quality;
 for(const field of Object.keys(fit_scene)){
  const changed=await qa.check(store,g.id,{...fit_scene,[field]:'different'});
  const q=changed.qa_report.quality;
  assert.equal(q.fit_evidence_status,'stale');assert.notEqual(q.fit_evidence_fingerprint,before.fit_evidence_fingerprint);
  assert.equal(q.geometry_fingerprint,before.geometry_fingerprint);assert(!q.statuses.includes('FIT_REVIEWED'));
 }
 assert.equal(g.quality_status.fit_evidence_status,'scene_required');
 const material={properties:{source:{kind:'measured',reference:'swatch-1'},weft:{recovery_percent:92},thickness_mm:0.6}};
 const fabricEdit=await store.build({query:g.id,material},profiles,true);
 assert.deepEqual(fabricEdit.garment.material,material);assert.deepEqual(fabricEdit.garment.pieces[0].material,material);
 assert.equal(fabricEdit.qa_report.quality.geometry_fingerprint,before.geometry_fingerprint);
 assert.notEqual(fabricEdit.qa_report.quality.quality_fingerprint,before.quality_fingerprint);
 assert.equal(fabricEdit.update_preview.reused,job.patterns.length);
 const edited=await store.build({query:'selected',parameter:'length_mm',delta_mm:20},profiles,true);assert(edited.qa_report.quality.statuses.includes('FIT_REVIEW_REQUIRED'));assert(!edited.qa_report.quality.statuses.includes('FIT_REVIEWED'));
 const restored=new GarmentStore(store.file);assert(restored.find('selected').fit_review);assert(fs.readFileSync(path.join(folder,'garments',job.garment.id,'qa-journal.jsonl'),'utf8').trim().split('\n').length>=3);
 assert.equal((await qa.check(restored,'selected',fit_scene)).qa_report.quality.fit_evidence_status,'current');
});
test('legacy persisted QA keeps notes but drops the unscoped fitting milestone',()=>{
 const folder=testWorkspace.create('legacy-fit-'),file=path.join(folder,'garments.json');
 const fit_review={notes:'Запись предыдущей примерки'},quality={statuses:['GEOMETRY_VALIDATED','FIT_REVIEWED'],evidence:[{status:'FIT_REVIEWED'}]};
 fs.writeFileSync(file,JSON.stringify({active:'g',garments:[{id:'g',fit_review,quality_status:quality,qa_report:{quality}}]}));
 const g=new GarmentStore(file).find('selected');
 assert.equal(g.quality_status.fit_evidence_status,'stale');assert(!g.qa_report.quality.statuses.includes('FIT_REVIEWED'));
 assert.deepEqual(g.fit_review,fit_review);
});
