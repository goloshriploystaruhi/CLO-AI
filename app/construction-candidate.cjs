'use strict';
// A real calculation in an isolated store: no profiles, registries or CLO writes.
async function build(tool,context){
 const {stores,turn}=context,{GarmentStore}=require('./garment-store.cjs');
 const isolated=new GarmentStore(stores.garments.file);
 isolated.data=structuredClone(stores.garments.data);isolated.save=()=>{};isolated.libraryFile=stores.garments.libraryFile;
 if(['create_pattern_design','revise_pattern_design','trial_pattern_design'].includes(tool.action))return isolated.buildDesign({...tool.args,signal:context.signal,approximateConsent:turn?.allowApproximate===true},stores.profiles,tool.action==='revise_pattern_design'||!!tool.args.query);
 require('./command-validation.cjs').tool(tool);
 if(!['create_garment','develop_garment','update_garment','revise_development','trial_garment'].includes(tool.action))throw Error('Неподдерживаемый пробный расчёт');
 const args=tool.args||{},editing=['update_garment','revise_development'].includes(tool.action);
 const revision=tool.action==='revise_development'?{_development:{version:1,features:args.features,sources:args.sources||[]}}:{};
 return isolated.build({...args,...revision,signal:context.signal,parameters:require('./agent-tools.cjs').parameters(args),approximateConsent:turn?.allowApproximate===true},stores.profiles,editing);
}
module.exports={build};
