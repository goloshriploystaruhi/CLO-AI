const testWorkspace = require('../helpers/test-workspace.cjs');
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const tools = require('../../app/design-spec-tools.cjs');

const clone = value => structuredClone(value);

function fixture() {
  const folder = testWorkspace.create('design-spec-tools-');
  const context = {
    stores:{garments:{file:path.join(folder, 'garments.json')}},
    runtime:{state:{project_id:'project-a'}},
    turn:{ticket:{project_id:'project-a'}, current_user_text:'Создай куртку с воротником-стойкой и двумя карманами.',
      design_reference_ids:['image-current'], construction_context_writable:true},
  };
  const orders = require('../../app/garment-patternmaking-tools.cjs').orders(context);
  const order = orders.save({name:'Куртка', brief:context.turn.current_user_text,
    required_roles:['front', 'back', 'collar', 'pocket_left', 'pocket_right']}).order;
  const args = {order_id:order.id, expected_order_revision:order.revision, requirements:[
    {id:'collar', kind:'collar', description:'Воротник-стойка', required:true, origin:'user_specified'},
    {id:'pockets', kind:'pocket', description:'Два накладных кармана на полочках', required:true,
      origin:'observed', reference_ids:['image-current']},
    {id:'lining', kind:'layers', description:'Наличие подкладки неизвестно', required:false, origin:'unknown'},
  ]};
  return {folder, context, orders, order, args};
}

test('DesignSpec tools expose metadata schemas and strictly reject executable or ambiguous arguments', () => {
  const h = fixture();
  assert(tools.actions.has('save_design_spec'));
  assert(tools.contextActions.has('save_design_spec'));
  assert.equal(tools.catalog().clo_changed, false);
  assert.equal(tools.catalog().fit_verified, false);
  assert(tools.catalog().schema.read_schema.properties.order_id);
  assert.equal(tools.validateTool({action:'different_tool'}), false);
  assert.equal(tools.validateTool({action:'read_design_spec', args:{}}), true);
  assert.equal(tools.validateTool({action:'save_design_spec', args:h.args}), true);
  for (const tool of [
    {action:'read_design_spec', args:{id:'a', order_id:'b'}},
    {action:'read_design_spec', args:{path:'../foreign'}},
    {action:'read_design_spec', args:{id:'a\nother'}},
    {action:'save_design_spec', args:{...h.args, fit_verified:true}},
    Object.assign(Object.create({approve:true}), {action:'read_design_spec', args:{}}),
  ]) assert.throws(() => tools.validateTool(tool));
  let called = false;
  assert.throws(() => tools.validateTool({get action() {called = true; return 'read_design_spec';}}));
  assert.equal(called, false);
});

test('a saved specification survives reloading, is current only for its order, and does not alter profiles or CLO', async () => {
  const h = fixture();
  const result = await tools.read({action:'save_design_spec', args:h.args}, h.context);
  assert.equal(result.available, true);
  assert.equal(result.clo_changed, false);
  assert.equal(result.profile_changed, false);
  assert.equal(result.fit_verified, false);
  assert.equal(result.sewing_ready, false);
  const current = tools.current(h.context);
  assert.equal(current.current, true);
  assert.equal(current.spec.order_id, h.order.id);
  assert.equal(current.spec.requirements.length, 3);
  const reloaded = await tools.read({action:'read_design_spec', args:{order_id:h.order.id}}, h.context);
  assert.deepEqual(reloaded.spec, current.spec);
  const historical = await tools.read({action:'read_design_spec', args:{id:current.spec.id}}, h.context);
  assert.equal(historical.current, false);
  assert.equal(historical.historical, true);
  assert.deepEqual(historical.spec, current.spec);
  assert(!fs.existsSync(path.join(h.folder, 'body-profiles.json')));
});

test('tools preserve immutable interpretation and reject references not included in the current image context', async () => {
  const h = fixture();
  await tools.read({action:'save_design_spec', args:h.args}, h.context);
  const file = tools.store(h.context).file;
  const before = fs.readFileSync(file, 'utf8');
  const changed = clone(h.args);
  changed.requirements[0].description = 'Отложной воротник';
  await assert.rejects(() => tools.read({action:'save_design_spec', args:changed}, h.context));
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  const other = fixture();
  other.context.turn.design_reference_ids = ['different-image'];
  await assert.rejects(() => tools.read({action:'save_design_spec', args:other.args}, other.context));
  assert(!fs.existsSync(tools.store(other.context).file));
  delete other.context.turn.design_reference_ids;
  await assert.rejects(() => tools.read({action:'save_design_spec', args:other.args}, other.context));
});

test('discussion cannot persist new specifications while current and historical reading remain available', async () => {
  const h = fixture();
  h.context.turn.construction_context_writable = false;
  await assert.rejects(() => tools.read({action:'save_design_spec', args:h.args}, h.context), /Обсуждение/);
  assert(!fs.existsSync(tools.store(h.context).file));
  assert.equal((await tools.read({action:'read_design_spec', args:{}}, h.context)).available, false);
  assert.equal(tools.current(h.context), null);
});

test('revised work orders make old interpretation stale and permit a separate current specification', async () => {
  const h = fixture();
  const first = await tools.read({action:'save_design_spec', args:h.args}, h.context);
  const updated = h.orders.save({id:h.order.id, expected_revision:h.order.revision,
    closure:'Молния с защитной планкой'}).order;
  const after = await tools.read({action:'read_design_spec', args:{order_id:h.order.id}}, h.context);
  assert.equal(after.current, false);
  assert.equal(after.stale, true);
  const next = await tools.read({action:'save_design_spec', args:{...h.args,
    expected_order_revision:updated.revision}}, h.context);
  assert.notEqual(next.spec.id, first.spec.id);
  assert.equal(next.current, true);
  assert.equal((await tools.read({action:'read_design_spec', args:{id:first.spec.id}}, h.context)).current, false);
});

test('project scope cannot be changed by model arguments or a foreign runtime file', async () => {
  const h = fixture();
  await tools.read({action:'save_design_spec', args:h.args}, h.context);
  const file = tools.store(h.context).file, before = fs.readFileSync(file, 'utf8');
  h.context.turn.ticket.project_id = 'project-b';
  await assert.rejects(() => tools.read({action:'read_design_spec', args:{id:'anything'}}, h.context));
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  delete h.context.turn.ticket.project_id;
  delete h.context.runtime.state.project_id;
  assert.throws(() => tools.store(h.context), /текущий проект/);
});

test('no active work order returns unavailable without creating a spec file', async () => {
  const h = fixture();
  const empty = {stores:{garments:{file:path.join(h.folder, 'empty', 'garments.json')}},
    turn:{ticket:{project_id:'new-project'}}};
  const result = await tools.read({action:'read_design_spec', args:{}}, empty);
  assert.equal(result.available, false);
  assert.equal(result.current, false);
  assert.equal(result.clo_changed, false);
  assert.equal(tools.current(empty), null);
  assert(!fs.existsSync(tools.store(empty).file));
});
