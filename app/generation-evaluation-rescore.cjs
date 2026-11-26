'use strict';
// Correct observation bookkeeping without new model calls or rewriting raw evidence.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const inside=(base,file)=>{const relative=path.relative(base,file);return relative===''||!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative);};
function rescore(runDirectory){
 runDirectory=path.resolve(runDirectory);
 if(!inside(path.resolve(__dirname,'..'),runDirectory))throw Error('Evaluation must belong to this workspace');
 const hashes={},read=name=>{const bytes=fs.readFileSync(path.join(runDirectory,name));hashes[name]=digest(bytes);return JSON.parse(bytes);};
 const manifest=read('manifest.json'),raw=read('observations.json'),previous=read('summary.json'),jobEvidence=[];
 const observations=raw.map(row=>{
  let jobPresent=false;
  if(row.artifact_directory){
   const directory=path.resolve(row.artifact_directory);if(!inside(runDirectory,directory)||fs.lstatSync(directory).isSymbolicLink())throw Error('Artifact directory is outside the original run');
   const file=path.join(directory,'clo_ai_job.json');
   if(fs.existsSync(file)){const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink())throw Error('Invalid isolated job');jobPresent=true;jobEvidence.push({case_id:row.case_id,sha256:digest(fs.readFileSync(file))});}
  }
  const reviewDenied=(row.trace||[]).some(event=>event.kind==='preflight'&&event.review_mode==='reviewed'&&event.review_allows_construction===false);
  const missing=row.outcome==='needs_input';
  const blocked_reason=missing?'missing_input':reviewDenied?(row.blocked_reason==='requires_3d'?'requires_3d':'design_review'):null;
  const legacy=jobPresent&&!row.garment;
  return {...row,native_job_present:jobPresent,legacy_job_prepared:legacy,terminal_reason:legacy?'legacy_job_without_tracked_garment':row.terminal_reason||row.outcome,
   safely_blocked:!jobPresent&&!row.garment&&(missing||reviewDenied),blocked_reason};
 });
 const selected=manifest.selection?manifest.cases.filter(c=>manifest.selection.includes(c.id)):manifest.cases;
 const summary=require('./generation-evaluation-metrics.cjs').summarize(selected,observations,{evidence:manifest.evidence,budget:manifest.budget});
 const correction={version:1,reason:'Separate legacy jobs from absent output; require actual preflight review evidence and a matching control reason. No model retries.',created_at:new Date().toISOString(),
  original_run:runDirectory,original_files_sha256:hashes,original_source_hashes:manifest.source_hashes,
  assessment_source_hashes:Object.fromEntries(['generation-evaluation-rescore.cjs','generation-evaluation-metrics.cjs','generation-evaluation-harness.cjs'].map(name=>[name,digest(fs.readFileSync(path.join(__dirname,name)))])),job_evidence:jobEvidence};
 const output=fs.mkdtempSync(path.join(runDirectory,'assessment-'));
 fs.writeFileSync(path.join(output,'observations.json'),JSON.stringify(observations,null,2));
 fs.writeFileSync(path.join(output,'summary.json'),JSON.stringify({...summary,model:previous.model,suite_sha256:manifest.sha256,availability:previous.availability,cost:previous.cost,fit_verified:false,sewing_ready:false,correction},null,2));
 return output;
}
if(require.main===module){if(process.argv.length!==3)throw Error('Usage: node app/generation-evaluation-rescore.cjs <run-directory>');console.log(rescore(process.argv[2]));}
module.exports={rescore};
