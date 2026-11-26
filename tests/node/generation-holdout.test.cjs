'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {schedule,report,sequentialPrompt}=require('../../app/generation-holdout.cjs');
const {prompt,instructions}=require('../../app/construction-bundle.cjs');
const {scoreCase}=require('../../app/generation-evaluation-metrics.cjs');

const testCase={id:'fixture',eligible:true,expected:{roles:['flounce'],exact_roles:true,observed_reference:true,sewing_pairs:[],
 checks:[{id:'arc',role:'flounce',metric:'perimeter',min:120,max:121}]}};

test('paired schedule alternates starting arm and keeps provider-skipped slots in the denominator',()=>{
 const cases=[testCase,{...testCase,id:'second'}];
 assert.deepEqual(schedule(cases).map(s=>[s.testCase.id,s.workflow]),[['fixture','sequential'],['fixture','bundled'],['second','bundled'],['second','sequential']]);
 const summary=report(cases,[{case_id:'fixture',workflow:'sequential',outcome:'failed',error:{code:'insufficient_quota'}},
  {case_id:'fixture',workflow:'bundled',outcome:'not_run',reason:'account_limit'}],{});
 assert.equal(summary.arms.sequential.algorithm_success.total,2);
 assert.equal(summary.arms.bundled.attempted,0);
 assert.equal(summary.pairs[0].sequential.error_code,'insufficient_quota');
 assert.equal(summary.pairs[0].bundled.not_run_reason,'account_limit');
});

test('sequential instructions keep compact and full common context and omit the bundled command',()=>{
 const base=prompt('',{profiles:{data:{profiles:[]}}});
 const control=sequentialPrompt(base);
 assert.match(control,/save_design_bindings/);
 assert.doesNotMatch(control,/prepare_new_construction/);
 assert.ok(control.endsWith(base.split('\n').slice(3).join('\n')));
 assert.match(sequentialPrompt('Original dialogue.\n'+instructions),/^Original dialogue\.\nFor an explicit NEW/);
});

test('matched dimensions cannot replace the frozen perimeter, exact roles, seams or observed provenance',()=>{
 const flounce={role:'flounce'};
 const observation={case_id:'fixture',outcome:'completed',garment:{pieces:[flounce],qa_report:{valid:true},sewing_graph:[]},
  metrics:{pieces:[{...flounce,seam_perimeter_mm:120.5}]},spec_present:true,bindings_present:true,observed_reference_requirement:true,
  review:{allows_construction:true,requirements:[{required:true,status:'passed'}]},manual_interventions:0};
 assert.equal(scoreCase(testCase,observation).algorithm_success,true);
 for(const change of [
  {metrics:{pieces:[{...flounce,seam_perimeter_mm:126}]}},
  {garment:{...observation.garment,pieces:[flounce,{role:'extra'}]}},
  {garment:{...observation.garment,sewing_graph:[{a:{piece:0},b:{piece:0}}]}},
  {observed_reference_requirement:false}
 ])assert.equal(scoreCase(testCase,{...observation,...change}).algorithm_success,false);
});
