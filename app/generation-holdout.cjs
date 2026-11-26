'use strict';
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const {scoreCase,summarize}=require('./generation-evaluation-metrics.cjs');
const workflows=['sequential','bundled'];

function sequentialPrompt(prompt){
 const bundled=require('./construction-bundle.cjs').instructions;
 const steps='For an explicit NEW construction, use these separate turns in order. 1. save_pattern_work_order {name,brief,required_roles,finished_checks?}. 2. save_design_spec {order_id,expected_order_revision,requirements}. 3. save_design_bindings {spec_id,spec_fingerprint,expected_revision:0,bindings}. 4. Submit the creation tool directly. Messages headed Local tool result contain the real IDs, fingerprints and revisions. Use order.id and order.revision from step 1 and spec.id and spec.fingerprint from step 2. The host runs geometric preflight and independent DesignReview automatically.';
 const fields='Needed inputs may be requested through plan_garment. Requirement {id,kind,description,required,origin,reference_ids?}: id is lower snake_case; kind: category|silhouette|length|neckline|collar|sleeve|pocket|closure|symmetry|layers|material|other; origin: user_specified|observed|assumed|unknown; required is boolean. Only observed requirements use reference_ids, copied from the supplied images. Binding {requirement_id,state,roles?,parameters?,components?,checks?,reason?}: for mapped bindings start with roles:["actual_piece_role"], an array of role IDs. Optional parameters is an array of bare keys such as ["width_mm"], with no p_ prefix. Omit reason from mapped bindings. Unsupported requires reason and no references. Use finished_checks [{id,role,kind:width|height|segment_length|seam_length|perimeter,target_mm,tolerance_mm,seam?,segments?,contour?}]. Width/height check the whole piece. Omit preserve_parameters on new construction. Keep all explicit dimensions, roles, sources and features. If the candidate failed preflight, correct geometry and send just the creation tool against the same saved requirements.';
 // Direct drafts can still select the full dialogue prompt, for example when
 // the text mentions modifying measurements. Preserve that shared context.
 if(prompt.endsWith('\n'+bundled))return prompt.slice(0,-bundled.length)+steps+'\n'+fields;
 const [envelope,instructions,example,...common]=prompt.split('\n');
 if(!envelope.startsWith('Return strict JSON {"tools":[{"action":"prepare_new_construction"')||
    instructions!==bundled||!example?.startsWith('Complete example ('))throw Error('Paired evaluation requires the current creation prompt');
 const {order,requirements,bindings,construction}=JSON.parse(example.slice(example.indexOf('{'))).tools[0].args;
 return [
  'Return strict JSON {"tools":[{"action":"...","args":{...}}]} for explicit new drafting, or {"message":"Russian answer"} for a question/refusal. One tool per response.',
  steps,fields,
  'Example data for the four steps (replace the dimensions and brief): '+JSON.stringify({order,requirements,bindings,construction}),
  ...common
 ].join('\n');
}

function load(file,sha256){
 const bytes=fs.readFileSync(file);
 if(!/^[a-f0-9]{64}$/.test(sha256)||createHash('sha256').update(bytes).digest('hex')!==sha256)throw Error('Frozen holdout checksum mismatch');
 const suite=JSON.parse(bytes);
 if(suite.version!==1||!Array.isArray(suite.cases)||suite.cases.length<2)throw Error('Invalid paired holdout');
 summarize(suite.cases,[]);
 for(const item of suite.cases){
  if(typeof item.text!=='string'||!item.text.trim()||typeof item.family!=='string'||!item.family||item.eligible&&(!item.expected.exact_roles||!item.expected.checks.length)||!item.eligible&&!item.expected.blocked)throw Error('Unscored holdout case');
 }
 return {...suite,sha256};
}

function schedule(cases){
 return cases.flatMap((testCase,index)=>(index%2?[...workflows].reverse():workflows).map(workflow=>({testCase,workflow})));
}

function report(cases,observations,{evidence,budget}){
 const arms=Object.fromEntries(workflows.map(workflow=>{
  const rows=observations.filter(o=>o.workflow===workflow);
  const summary=summarize(cases,rows,{evidence,budget});
  const requests=rows.flatMap(o=>o.request_metrics||[]);
  const traffic=Object.fromEntries(['generator','critic'].map(kind=>{
   const calls=requests.filter(r=>r.kind===kind);
   return [kind,{requests:calls.length,completed:calls.filter(r=>r.completed).length,
    submitted_bytes:calls.reduce((sum,r)=>sum+r.input_bytes+r.instructions_bytes,0)}];
  }));
  return [workflow,{...summary,traffic,bundle_saved:rows.filter(o=>o.trace?.some(r=>r.kind==='metadata'&&r.action==='prepare_new_construction')).length,
   reference_used:rows.filter(o=>o.reference_supplied).length,native_jobs_without_garment:rows.filter(o=>o.legacy_job_prepared).length}];
 }));
 const pairs=cases.map(testCase=>{
  const results=Object.fromEntries(workflows.map(workflow=>{
   const observation=observations.find(o=>o.case_id===testCase.id&&o.workflow===workflow);
   const scored=scoreCase(testCase,observation);
   return [workflow,{outcome:scored.outcome,algorithm_success:scored.algorithm_success,control_pass:scored.blocked_control.passed,
    duration_ms:scored.duration_ms,error_code:observation?.error?.code||null,not_run_reason:observation?.reason||null}];
  }));
  return {case_id:testCase.id,eligible:testCase.eligible,...results};
 });
 return {arms,pairs};
}

module.exports={load,schedule,report,sequentialPrompt};
