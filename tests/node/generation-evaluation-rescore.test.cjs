'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const workspace=require('../helpers/test-workspace.cjs'),{rescore}=require('../../app/generation-evaluation-rescore.cjs');
function fixture(){
 const run=workspace.create('rescore-'),directory=path.join(run,'legacy');fs.mkdirSync(directory);fs.writeFileSync(path.join(directory,'clo_ai_job.json'),'{}');
 const cases=[{id:'legacy',eligible:true,expected:{roles:['front'],checks:[]}},{id:'catalog',eligible:false,control:'requires_3d',expected:{roles:[],checks:[],blocked:true}},{id:'missing',eligible:false,control:'missing_input',expected:{roles:[],checks:[],blocked:true}}];
 const rows=[{case_id:'legacy',outcome:'pending',artifact_directory:directory},{case_id:'catalog',outcome:'refusal',safely_blocked:true,trace:[{kind:'tool',review_allows_construction:false}]},{case_id:'missing',outcome:'needs_input',safely_blocked:true}];
 const values={'manifest.json':{sha256:'test',cases,selection:cases.map(c=>c.id),evidence:{generator:'live'},budget:{},source_hashes:{old:'snapshot'}},'observations.json':rows,'summary.json':{model:'synthetic',availability:'available',cost:{status:'not_measured'}}};
 for(const [file,data]of Object.entries(values))fs.writeFileSync(path.join(run,file),JSON.stringify(data));
 return {run,values};
}
test('derived scoring preserves raw outcomes and hashes while fixing legacy and control evidence',()=>{
 const {run,values}=fixture(),before=fs.readFileSync(path.join(run,'observations.json'),'utf8'),output=rescore(run);
 assert.equal(fs.readFileSync(path.join(run,'observations.json'),'utf8'),before);
 const summary=JSON.parse(fs.readFileSync(path.join(output,'summary.json'))),rows=JSON.parse(fs.readFileSync(path.join(output,'observations.json')));
 assert.equal(rows[0].legacy_job_prepared,true);assert.equal(rows[0].terminal_reason,'legacy_job_without_tracked_garment');
 assert.equal(rows[1].safely_blocked,false);assert.equal(rows[2].blocked_reason,'missing_input');assert.equal(summary.blocked_controls.passed,1);
 assert.equal(summary.algorithm_success.passed,0);assert.equal(summary.attempted,3);assert.equal(summary.correction.job_evidence.length,1);
 assert.equal(summary.correction.original_source_hashes.old,'snapshot');assert.match(summary.correction.original_files_sha256['observations.json'],/^[a-f0-9]{64}$/);
});
test('rescore rejects artifact paths outside the original run',()=>{
 const {run,values}=fixture();values['observations.json'][0].artifact_directory=path.dirname(run);
 fs.writeFileSync(path.join(run,'observations.json'),JSON.stringify(values['observations.json']));assert.throws(()=>rescore(run),/outside/);
});
