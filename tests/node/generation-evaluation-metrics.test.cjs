'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {scoreCase,summarize}=require('../../app/generation-evaluation-metrics.cjs');
function sample(id='collar'){
 const testCase={id,eligible:true,expected:{roles:['front','collar'],checks:[{id:'collar-height',role:'collar',metric:'height',min:39.9,max:40.1}]}};
 const observation={case_id:id,outcome:'completed',garment:{pieces:[{role:'front'},{role:'collar'}],qa_report:{valid:true}},metrics:{pieces:[{role:'collar',seam_bounds_mm:{width:250,height:40}}]},spec_present:true,bindings_present:true,review:{allows_construction:true,requirements:[{id:'collar',required:true,status:'passed'}],brief_issues:[]},duration_ms:200,manual_interventions:0,counts:{generator_requests:5,critic_requests:2,preflight_attempts:2,failed_preflights:1,schema_repairs:0,provider_retries:0},native_status:'not_run'};
 return {testCase,observation};
}
test('a fully observed construction scores algorithm success without implying native or physical verification',()=>{
 const {testCase,observation}=sample(),row=scoreCase(testCase,observation);
 assert.equal(row.algorithm_success,true);assert.equal(row.native_success,false);assert.equal(row.native_status,'not_run');
 assert.equal(row.role_completeness.rate,1);assert.equal(row.checks_conformity.rate,1);
 observation.native_status='confirmed';assert.equal(scoreCase(testCase,observation).native_success,true);
 observation.manual_interventions=1;assert.equal(scoreCase(testCase,observation).native_success,false);
});
test('frozen model facts require actual construction fields, including when geometry and review pass',()=>{
 const {testCase,observation}=sample();
 testCase.expected.facts=[{pointer:'/material/properties/thickness_mm',min:.55,max:.57},
  {pointer:'/pieces/1/production/hem/depth_mm',value:28}];
 observation.garment.material={properties:{thickness_mm:.56}};
 assert.equal(scoreCase(testCase,observation).algorithm_success,false);
 observation.garment.pieces[1].production={hem:{depth_mm:28}};
 assert.equal(scoreCase(testCase,observation).algorithm_success,true);
 assert.deepEqual(summarize([testCase],[]).model_facts,{passed:0,total:2,rate:0});
 testCase.expected.facts=[{pointer:'/pieces/constructor/prototype',value:true}];
 assert.throws(()=>scoreCase(testCase,observation),/model fact/);
});
test('missing planned outcomes remain in eligible and conformity denominators',()=>{
 const {testCase,observation}=sample(),other={...structuredClone(testCase),id:'not-run'};
 const summary=summarize([testCase,other],[observation],{evidence:{generator:'scripted',critic:'scripted'}});
 assert.deepEqual(summary.algorithm_success,{passed:1,total:2,rate:.5});assert.equal(summary.outcomes.not_run,1);assert.equal(summary.role_completeness.rate,.5);assert.equal(summary.checks_conformity.rate,.5);assert.equal(summary.eligible,2);assert.equal(summary.attempted,1);
});
test('partial sets, out-of-range metrics, missing metrics and duplicate metric roles cannot pass',()=>{
 const {testCase,observation}=sample();observation.garment.pieces.pop();let row=scoreCase(testCase,observation);
 assert.equal(row.algorithm_success,false);assert.equal(row.role_completeness.rate,.5);assert.equal(row.checks_conformity.rate,0);
 observation.garment.pieces.push({role:'collar'});observation.metrics.pieces[0].seam_bounds_mm.height=100;
 assert.equal(scoreCase(testCase,observation).checks_conformity.rate,0);
 delete observation.metrics;assert.equal(scoreCase(testCase,observation).checks_conformity.results[0].value,null);
 observation.metrics={pieces:[{role:'collar',seam_bounds_mm:{height:40}},{role:'collar',seam_bounds_mm:{height:40}}]};assert.equal(scoreCase(testCase,observation).algorithm_success,false);
});
test('unknown required review, missing provenance, invalid geometry and unknown human intervention block success',()=>{
 const {testCase,observation}=sample();
 for(const change of [row=>row.review.requirements[0].status='unknown',row=>row.review.requirements=[],row=>delete row.review.requirements[0].required,row=>row.review.brief_issues=[{message:'Pocket omitted'}],row=>row.spec_present=false,row=>row.bindings_present=false,row=>row.garment.qa_report.valid=false,row=>delete row.manual_interventions]){
  const next=structuredClone(observation);change(next);assert.equal(scoreCase(testCase,next).algorithm_success,false);
 }
});
test('failed attempts and timeout timing count; missing durations are reported rather than assumed zero',()=>{
 const first=sample('a'),second=sample('b'),third=sample('c');second.observation={case_id:'b',outcome:'timeout',duration_ms:1000,manual_interventions:0};third.observation={case_id:'c',outcome:'pending'};
 const summary=summarize([first.testCase,second.testCase,third.testCase],[first.observation,second.observation,third.observation]);
 assert.equal(summary.algorithm_success.rate,1/3);assert.equal(summary.outcomes.timeout,1);assert.equal(summary.outcomes.pending,1);
 assert.deepEqual(summary.latency_ms,{count:2,missing:1,median:600,p95:1000});assert.deepEqual(summary.counts.generator_requests,{total:5,missing:2});assert.deepEqual(summary.manual_interventions,{total:0,missing:1});
});
test('negative controls require explicit safe block evidence and are excluded from creation success',()=>{
 const negative={id:'need-3d',eligible:false,expected:{roles:[],checks:[],blocked:true}};
 let observation={case_id:negative.id,outcome:'needs_input',duration_ms:10,manual_interventions:0};
 assert.equal(scoreCase(negative,observation).blocked_control.passed,false);
 observation.safely_blocked=true;let summary=summarize([negative],[observation]);assert.deepEqual(summary.blocked_controls,{passed:1,total:1,rate:1});assert.equal(summary.algorithm_success.rate,null);assert.equal(summary.checks_conformity.rate,null);
 observation.garment={pieces:[]};assert.equal(scoreCase(negative,observation).blocked_control.passed,false);
 delete observation.garment;observation.outcome='not_run';assert.equal(scoreCase(negative,observation).blocked_control.passed,false);
});
test('named controls require the observed block reason to match the predefined constraint',()=>{
 const negative={id:'drape',eligible:false,control:'requires_3d',expected:{roles:[],checks:[],blocked:true}};
 const observation={case_id:'drape',outcome:'pending',safely_blocked:true,blocked_reason:'missing_input'};
 assert.equal(scoreCase(negative,observation).blocked_control.passed,false);
 observation.blocked_reason='requires_3d';assert.equal(scoreCase(negative,observation).blocked_control.passed,true);
 delete observation.blocked_reason;assert.equal(scoreCase(negative,observation).blocked_control.passed,false);
 negative.control='missing_input';observation.blocked_reason='missing_input';assert.equal(scoreCase(negative,observation).blocked_control.passed,true);
});
test('duplicate cases, unknown/duplicate observations and mixed evidence modes are rejected',()=>{
 const {testCase,observation}=sample();
 assert.throws(()=>summarize([testCase,testCase],[]),/Duplicate/);
 assert.throws(()=>summarize([testCase],[{...observation,case_id:'foreign'}]),/Unknown/);
 assert.throws(()=>summarize([testCase],[observation,observation]),/Duplicate/);
 assert.throws(()=>summarize([testCase],[{...observation,evidence:{generator:'live'}}],{evidence:{generator:'scripted'}}),/separately/);
 const labels={generator:'scripted',critic:'live',png:'native',math:'real',clo:'not_run'},summary=summarize([testCase],[{...observation,evidence:{...labels}}],{evidence:labels});
 assert.deepEqual(summary.evidence,labels);labels.generator='changed';assert.equal(summary.evidence.generator,'scripted');
});
test('invalid frozen expectations and unobserved eligible roles cannot create an empty success',()=>{
 const {testCase,observation}=sample();
 assert.throws(()=>scoreCase({...testCase,expected:{roles:['front'],checks:[{id:'bad',role:'front',metric:'height',min:100,max:10}]}},observation),/metric/);
 assert.throws(()=>scoreCase(testCase,{...observation,outcome:'success'}),/observation/);
 assert.equal(scoreCase({...testCase,expected:{roles:[],checks:[]}},observation).algorithm_success,false);
});
test('measurement status distinguishes unavailable and partial runs while failure categories remain separate',()=>{
 const first=sample('a'),second=sample('b'),cases=[first.testCase,second.testCase];
 const absent=summarize(cases,[]);assert.equal(absent.measurement_status,'not_measured');assert.equal(absent.eligible_attempted,0);assert.deepEqual(absent.algorithm_success,{passed:0,total:2,rate:0});
 first.observation.counts={...first.observation.counts,failed_preflights:3,geometry_failures:1,design_review_failures:2,other_preflight_failures:0};
 const partial=summarize(cases,[first.observation]);assert.equal(partial.measurement_status,'partial');assert.equal(partial.eligible_attempted,1);assert.deepEqual(partial.counts.failed_preflights,{total:3,missing:0});assert.deepEqual(partial.counts.geometry_failures,{total:1,missing:0});assert.deepEqual(partial.counts.design_review_failures,{total:2,missing:0});assert.deepEqual(partial.counts.other_preflight_failures,{total:0,missing:0});
 const measured=summarize(cases,[first.observation,second.observation]);assert.equal(measured.measurement_status,'measured');assert.equal(measured.eligible_attempted,2);assert.deepEqual(measured.counts.geometry_failures,{total:1,missing:1});
});
