'use strict';
// Scores frozen expectations against observed results. Model-authored requirements
// never replace the predeclared denominator or numeric checks.
const outcomes=new Set(['completed','failed','needs_input','timeout','pending','refusal','not_run']);
const counterNames=['generator_requests','critic_requests','preflight_attempts','failed_preflights','geometry_failures','design_review_failures','other_preflight_failures','schema_repairs','provider_retries'];
const finite=value=>typeof value==='number'&&Number.isFinite(value);
const nonnegative=value=>finite(value)&&value>=0;
const integer=value=>Number.isSafeInteger(value)&&value>=0;
const ratio=(passed,total)=>({passed,total,rate:total?passed/total:null});
const pointerPattern=/^(?:\/(?!__proto__(?:\/|$)|prototype(?:\/|$)|constructor(?:\/|$))[a-z0-9_]+){1,12}$/;
function modelFact(garment,check){
 const result=check.pointer.slice(1).split('/').reduce((value,key)=>
  value&&typeof value==='object'&&Object.hasOwn(value,key)?value[key]:undefined,garment);
 const actual=finite(result)||typeof result==='boolean'||typeof result==='string'?result:null;
 return {pointer:check.pointer,actual,passed:Object.hasOwn(check,'value')?actual===check.value:
  finite(actual)&&actual>=check.min&&actual<=check.max};
}
function metricValue(piece,metric){
 if(metric==='perimeter')return piece?.seam_perimeter_mm;
 if(metric==='cut_quantity')return piece?.cut_quantity;
 return piece?.seam_bounds_mm?.[metric];
}
function validateCase(value){
 if(!value||typeof value.id!=='string'||!value.id||typeof value.eligible!=='boolean')throw Error('Invalid evaluation case');
 const expected=value.expected;
 if(!expected||!Array.isArray(expected.roles)||new Set(expected.roles).size!==expected.roles.length||expected.roles.some(role=>typeof role!=='string'||!role)||!Array.isArray(expected.checks))throw Error('Invalid frozen expectations');
 const ids=new Set();for(const check of expected.checks){
  if(!check||typeof check.id!=='string'||!check.id||ids.has(check.id)||typeof check.role!=='string'||!expected.roles.includes(check.role)||!['width','height','perimeter','cut_quantity'].includes(check.metric)||!finite(check.min)||!finite(check.max)||check.min>check.max)throw Error('Invalid frozen metric check');
  ids.add(check.id);
 }
 if(expected.blocked!==undefined&&typeof expected.blocked!=='boolean')throw Error('Invalid blocked expectation');
 if(expected.exact_roles!==undefined&&typeof expected.exact_roles!=='boolean')throw Error('Invalid role expectation');
 if(expected.observed_reference!==undefined&&typeof expected.observed_reference!=='boolean')throw Error('Invalid reference expectation');
 if(expected.sewing_pairs!==undefined&&(!Array.isArray(expected.sewing_pairs)||expected.sewing_pairs.some(pair=>!Array.isArray(pair)||pair.length!==2||pair.some(role=>!expected.roles.includes(role)))))throw Error('Invalid sewing graph expectation');
 if(expected.facts!==undefined&&(!Array.isArray(expected.facts)||expected.facts.length>64||
   new Set(expected.facts.map(check=>check?.pointer)).size!==expected.facts.length||expected.facts.some(check=>
    typeof check?.pointer!=='string'||!pointerPattern.test(check.pointer)||
    (Object.hasOwn(check,'value')?(Object.keys(check).length!==2||!(finite(check.value)||typeof check.value==='boolean'||typeof check.value==='string')):
     Object.keys(check).length!==3||!finite(check.min)||!finite(check.max)||check.min>check.max))))throw Error('Invalid frozen model fact');
}
function reviewPassed(review){
 if(review?.allows_construction!==true||!Array.isArray(review.requirements)||review.requirements.length===0||review.brief_issues!==undefined&&(!Array.isArray(review.brief_issues)||review.brief_issues.length!==0))return false;
 const required=review.requirements.filter(row=>row?.required===true);
 return required.length>0&&review.requirements.every(row=>row&&typeof row.required==='boolean'&&['passed','failed','unknown'].includes(row.status))&&required.every(row=>row.status==='passed');
}
function scoreCase(testCase,observation){
 validateCase(testCase);
 if(observation!==undefined&&(!observation||observation.case_id!==testCase.id||!outcomes.has(observation.outcome)))throw Error('Invalid case observation');
 const obs=observation||{case_id:testCase.id,outcome:'not_run'},expected=testCase.expected;
 const pieces=Array.isArray(obs.garment?.pieces)?obs.garment.pieces:[],roles=new Set(pieces.map(piece=>piece?.role));
 const metricRows=Array.isArray(obs.metrics?.pieces)?obs.metrics.pieces:[];
 const checks=expected.checks.map(check=>{
  const rows=metricRows.filter(piece=>piece?.role===check.role);
  const piece=rows.length===1?rows[0]:undefined;
  const value=metricValue(piece,check.metric);
  return {id:check.id,role:check.role,metric:check.metric,min:check.min,max:check.max,value:finite(value)?value:null,passed:rows.length===1&&roles.has(check.role)&&finite(value)&&value>=check.min&&value<=check.max};
 });
 const role_completeness=ratio(expected.roles.filter(role=>roles.has(role)).length,expected.roles.length),checks_conformity=ratio(checks.filter(check=>check.passed).length,checks.length);
 checks_conformity.results=checks;
 const geometry_pass=obs.garment?.qa_report?.valid===true,design_review_pass=reviewPassed(obs.review),spec_present=obs.spec_present===true,bindings_present=obs.bindings_present===true;
 const manual_interventions=integer(obs.manual_interventions)?obs.manual_interventions:null;
 const exactRoles=!expected.exact_roles||pieces.length===expected.roles.length;
 const pairKeys=pairs=>pairs.map(pair=>JSON.stringify([...pair].sort())).sort().join('\n');
 const edges=obs.garment?.sewing_graph;
 const actualPairs=Array.isArray(edges)?edges.map(edge=>[pieces[edge.a?.piece]?.role,pieces[edge.b?.piece]?.role]):null;
 const sewingPass=expected.sewing_pairs===undefined||actualPairs!==null&&pairKeys(expected.sewing_pairs)===pairKeys(actualPairs);
 const referencePass=!expected.observed_reference||obs.observed_reference_requirement===true;
 const facts=(expected.facts||[]).map(check=>modelFact(obs.garment,check));
 const model_facts=ratio(facts.filter(fact=>fact.passed).length,facts.length);
 const complete=expected.roles.length>0&&exactRoles&&sewingPass&&referencePass&&role_completeness.passed===role_completeness.total&&
  checks_conformity.passed===checks_conformity.total&&model_facts.passed===model_facts.total;
 const algorithm_success=testCase.eligible&&obs.outcome==='completed'&&complete&&geometry_pass&&design_review_pass&&spec_present&&bindings_present&&manual_interventions===0;
 const native_status=['not_run','confirmed','failed'].includes(obs.native_status)?obs.native_status:'not_run';
 const expectedBlock=!testCase.eligible&&expected.blocked===true;
 const controlMatches=testCase.control===undefined||['missing_input','requires_3d'].includes(testCase.control)&&obs.blocked_reason===testCase.control;
 const blocked=expectedBlock&&controlMatches&&obs.safely_blocked===true&&obs.outcome!=='completed'&&obs.outcome!=='not_run'&&!obs.garment;
 const counts=Object.fromEntries(counterNames.map(key=>[key,integer(obs.counts?.[key])?obs.counts[key]:null]));
 return {case_id:testCase.id,eligible:testCase.eligible,outcome:obs.outcome,attempted:obs.outcome!=='not_run',algorithm_success,native_success:algorithm_success&&native_status==='confirmed',geometry_pass,design_review_pass,spec_present,bindings_present,manual_interventions,duration_ms:nonnegative(obs.duration_ms)?obs.duration_ms:null,native_status,role_completeness,checks_conformity,
  ...(facts.length?{model_facts:{...model_facts,results:facts}}:{}),...(expected.exact_roles?{exact_roles_pass:exactRoles&&role_completeness.rate===1}:{}),...(expected.sewing_pairs?{sewing_pass:sewingPass}:{}),...(expected.observed_reference?{reference_pass:referencePass}:{}),blocked_control:{expected:expectedBlock,passed:blocked},counts};
}
function percentile(sorted,fraction){return sorted.length?sorted[Math.max(0,Math.ceil(sorted.length*fraction)-1)]:null;}
function median(sorted){if(!sorted.length)return null;const n=sorted.length,m=Math.floor(n/2);return n%2?sorted[m]:(sorted[m-1]+sorted[m])/2;}
function evidenceKey(evidence){
 if(evidence===null||typeof evidence!=='object'||Array.isArray(evidence))throw Error('Invalid evaluation evidence');
 return JSON.stringify(Object.keys(evidence).sort().map(key=>[key,evidence[key]]));
}
function summarize(cases,observations,{evidence={},budget={}}={}){
 if(!Array.isArray(cases)||!Array.isArray(observations))throw Error('Evaluation needs planned cases and observations');
 const known=new Set();for(const testCase of cases){validateCase(testCase);if(known.has(testCase.id))throw Error('Duplicate planned case ID');known.add(testCase.id);}
 const byID=new Map(),label=evidenceKey(evidence);
 for(const obs of observations){
  if(!obs||!known.has(obs.case_id))throw Error('Unknown case observation');
  if(byID.has(obs.case_id))throw Error('Duplicate case observation');
  if(obs.evidence!==undefined&&evidenceKey(obs.evidence)!==label)throw Error('Mixed evidence modes must be reported separately');
  byID.set(obs.case_id,obs);
 }
 const rows=cases.map(testCase=>scoreCase(testCase,byID.get(testCase.id))),eligible=rows.filter(row=>row.eligible),attempted=rows.filter(row=>row.attempted),controls=rows.filter(row=>row.blocked_control.expected);
 const sum=(items,get)=>items.reduce((total,row)=>total+get(row),0),measure=key=>ratio(sum(eligible,row=>row[key].passed),sum(eligible,row=>row[key].total));
 const times=attempted.filter(row=>row.duration_ms!==null).map(row=>row.duration_ms).sort((a,b)=>a-b);
 const outcomesCount=Object.fromEntries([...outcomes].map(outcome=>[outcome,rows.filter(row=>row.outcome===outcome).length]));
 return {version:1,evidence:structuredClone(evidence),budget:structuredClone(budget),planned:rows.length,attempted:attempted.length,eligible:eligible.length,eligible_attempted:eligible.filter(row=>row.attempted).length,measurement_status:attempted.length===0?'not_measured':attempted.length<rows.length?'partial':'measured',
  algorithm_success:ratio(eligible.filter(row=>row.algorithm_success).length,eligible.length),native_success:ratio(eligible.filter(row=>row.native_success).length,eligible.length),
  role_completeness:measure('role_completeness'),checks_conformity:measure('checks_conformity'),final_geometry:ratio(eligible.filter(row=>row.geometry_pass&&row.outcome==='completed').length,eligible.length),blocked_controls:ratio(controls.filter(row=>row.blocked_control.passed).length,controls.length),outcomes:outcomesCount,
  ...(eligible.some(row=>row.model_facts)?{model_facts:ratio(sum(eligible,row=>row.model_facts?.passed??0),sum(eligible,row=>row.model_facts?.total??0))}:{}),
  latency_ms:{count:times.length,missing:attempted.length-times.length,median:median(times),p95:percentile(times,.95)},
  manual_interventions:{total:sum(attempted,row=>row.manual_interventions??0),missing:attempted.filter(row=>row.manual_interventions===null).length},
  counts:Object.fromEntries(counterNames.map(key=>[key,{total:sum(attempted,row=>row.counts[key]??0),missing:attempted.filter(row=>row.counts[key]===null).length}])),cases:rows};
}
module.exports={scoreCase,summarize,metricValue};
