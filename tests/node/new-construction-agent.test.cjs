'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {run,limits}=require('../../app/construction-agent.cjs'),policy=require('../../app/new-construction-policy.cjs');
const legacy={tools:[{action:'create_parametric_piece',args:{pattern:{type:'rectangle',width_mm:100,height_mm:200}}}]};
const tracked={tools:[{action:'create_pattern_design',args:{design:{version:1,name:'Панель',category:'custom',parameters:{},measurements:[],pieces:[{role:'front',name:'Перед',primitive:{type:'rectangle',width:100,height:200}}]}}}]};
test('agent repairs a legacy create through the tracked workflow instead of returning it for execution',async()=>{
 const replies=[legacy,{tools:[{action:'save_pattern_work_order',args:{name:'Панель',brief:'100на200мм',required_roles:['front']}}]},tracked];let reads=0,previews=0,sawFeedback=false;
 const result=await run({options:{input:[{role:'user',content:'Создай панель100на200мм'}]},constructionPolicy:policy,ensureCurrent:async()=>{},request:async o=>{if(o.input.some(row=>String(row.content).includes('NEW_CONSTRUCTION_WORKFLOW_REQUIRED')))sawFeedback=true;return {text:JSON.stringify(replies.shift())};},read:async()=>{reads++;return {saved:true};},preview:async tool=>{previews++;assert.equal(tool.action,'create_pattern_design');return {valid:true};}});
 assert.equal(JSON.parse(result.text).tools[0].action,'create_pattern_design');assert.equal(reads,1);assert.equal(previews,1);assert(sawFeedback);
});
test('raw basic pattern output and repeated legacy commands cannot escape bounded workflow repair',async()=>{
 for(const reply of [legacy,{patterns:[{type:'rectangle',width_mm:100,height_mm:200}]},{width_mm:100,height_mm:200}]){
  let calls=0,previews=0;const result=await run({options:{input:[{role:'user',content:'Создай панель'}]},constructionPolicy:policy,ensureCurrent:async()=>{},request:async()=>{calls++;return {text:JSON.stringify(reply)};},preview:async()=>{previews++;return {valid:true};}});
  const output=JSON.parse(result.text);assert.equal(output.tools,undefined);assert.equal(output.patterns,undefined);assert(calls<=limits.workflowRepairs+1);assert.equal(previews,0);
 }
});
test('missing metadata repairs do not consume the geometric repair budget',async()=>{
 let calls=0,previews=0;const result=await run({options:{input:[{role:'user',content:'Создай панель'}]},constructionPolicy:policy,ensureCurrent:async()=>{},request:async()=>{calls++;const command=structuredClone(tracked);command.tools[0].args.design.name+=' '+calls;return {text:JSON.stringify(command)};},preview:async()=>{previews++;return previews<=4?{...policy.checkTool({action:'legacy_pattern_output'}),message:'Сохраните метаданные'}:{valid:true};}});
 assert.equal(JSON.parse(result.text).tools[0].action,'create_pattern_design');assert.equal(calls,5);assert.equal(previews,5);
});
test('invalid design metadata gets its actual field schema without a second catalogue lookup',()=>{
 const recovery=require('../../app/construction-recovery.cjs');
 const detail=recovery.recoveryFact(Object.assign(Error('Invalid kind'),{code:'model_schema'}),{stage:'response_schema',tool:{action:'save_design_spec'}});
 const row=detail.schema_hint.schema.properties.requirements.items.properties;
 assert(row.kind.enum.includes('silhouette'));assert(row.origin.enum.includes('observed'));assert.equal(row.description.maxLength,600);assert.equal(row.required.type,'boolean');
 const bindings=recovery.recoveryFact(Object.assign(Error('Invalid binding'),{code:'model_schema'}),{stage:'response_schema',tool:{action:'save_design_bindings'}});
 assert(bindings.schema_hint.schema.properties.bindings);
});
