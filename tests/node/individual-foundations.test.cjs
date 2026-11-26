'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const workspace=require('../helpers/test-workspace.cjs');
const {BodyProfiles}=require('../../app/body-profiles.cjs');
const {GarmentStore}=require('../../app/garment-store.cjs');
const {worker,profileSnapshot}=require('../../app/pattern-design.cjs');

test('individual profile methods expose exact measurements and block substitution after approximate consent',async()=>{
 const folder=workspace.create('individual-profile-');
 const profiles=new BodyProfiles(path.join(folder,'profiles.json'));
 const garments=new GarmentStore(path.join(folder,'garments.json'));
 const id='individual_sleeveless_v1',method='recipe:'+id;
 const {design,recipe}=await worker({operation:'patternmaking_recipe',id});
 assert.equal(recipe.id,id);
 const contract=profiles.tool('get_required_measurements',{method});
 assert.deepEqual(contract.required,design.measurements);
 assert.equal(profiles.definitions().find(d=>d.id==='shoulder_slope_left').profile_visible,false);
 assert.match(contract.measurement_instructions.chest_arc_front_left,/по поверхности/);
 assert.throws(()=>require('../../app/command-validation.cjs').tool({action:'create_garment',args:{method}}),/Неизвестная методика/);
 const absent=await garments.buildDesign({design,approximateConsent:true},profiles,false);
 assert.equal(absent.needs_input.missing_profile,true);
 profiles.create({name:'Синтетический профиль',metadata:{sex:'male'}});
 const snapshot=structuredClone(require('../fixtures/individual/reference-shapes-v1.json').examples.asymmetric.profile.measurements);
 for(const name of design.measurements){
  if(name==='torso_balance_back_right')continue;
  const data=snapshot[name];
  if(name==='shoulder_slope_right')data.source='calculated';
  profiles.update({measurement:name,...data});
 }
 assert.equal(profiles.profile().measurements.shoulder_slope_left.value,0);
 assert.deepEqual(profiles.validate({method}).inferred,['shoulder_slope_right']);
 const before=structuredClone(profiles.profile());
 const result=await garments.buildDesign({design,approximateConsent:true},profiles,false);
 assert.deepEqual(result.needs_input.missing_measurements,['torso_balance_back_right']);
 assert.deepEqual(result.needs_input.inferred_measurements,['shoulder_slope_right']);
 assert.equal(result.garment,undefined);
 assert(profileSnapshot(profiles,garments).catalog.find(d=>d.id==='shoulder_slope_left').profile_visible);
 assert.deepEqual(profiles.profile(),before);
});
