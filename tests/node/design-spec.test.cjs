'use strict';
const workspace = require('../helpers/test-workspace.cjs');
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {DesignSpecs, validateSaveArgs, describe, orderFingerprint} = require('../../app/design-spec.cjs');
const clone = value => JSON.parse(JSON.stringify(value));

function fixture() {
  const file = path.join(workspace.create('design-spec-'), 'design-specs.json');
  const order = {id: 'order-a', revision: 1, name: 'Куртка', brief: 'Куртка со стойкой и двумя карманами', required_roles: ['front', 'back', 'collar'], finished_checks: [], preserve_parameters: ['length_mm'], assumptions: [], fabric: {type: 'woven', source: 'measured'}, closure: 'Молния'};
  const requirements = [
    {id: 'collar', kind: 'collar', description: 'Воротник-стойка', required: true, origin: 'user_specified'},
    {id: 'pockets', kind: 'pocket', description: 'Два передних кармана', required: true, origin: 'observed', reference_ids: ['image-a']},
  ];
  const args = {order_id: order.id, expected_order_revision: 1, requirements};
  const context = {order, user_message: 'Создай куртку со стойкой по фотографии', reference_ids: ['image-a']};
  return {file, order, args, context, store: new DesignSpecs(file, {project_id: 'project-a'})};
}

test('persists an immutable scoped design intent with provenance hashes and explicit non-verification', () => {
  const f = fixture();
  assert.equal(f.store.read({order: f.order}).available, false);
  const saved = f.store.save(f.args, f.context);
  assert.equal(saved.created, true); assert.equal(saved.current, true); assert.equal(saved.stale, false);
  assert.equal(saved.spec.brief, f.order.brief); assert.equal(saved.spec.name, f.order.name);
  assert.equal(saved.spec.completeness.state, 'specified');
  assert.equal(saved.spec.provenance.user_message_sha256, createHash('sha256').update(f.context.user_message).digest('hex'));
  assert.deepEqual(saved.spec.provenance.reference_ids, ['image-a']);
  for (const key of ['clo_changed', 'profile_changed', 'fit_verified', 'sewing_ready']) assert.equal(saved[key], false);
  assert.equal(fs.readFileSync(f.file, 'utf8').includes(f.context.user_message), false);
  const reopened = new DesignSpecs(f.file, {project_id: 'project-a'}).read({order: f.order});
  assert.deepEqual(reopened.spec, saved.spec);
  reopened.spec.requirements[0].description = 'Подмена';
  assert.equal(f.store.read({order: f.order}).spec.requirements[0].description, 'Воротник-стойка');
});

test('identical saves are byte-preserving no-ops and cannot erase or replace requirements', () => {
  const f = fixture(), first = f.store.save(f.args, f.context), before = fs.readFileSync(f.file);
  const again = f.store.save({...f.args, requirements: f.args.requirements.map(row => ({...row, reference_ids: row.reference_ids || []}))}, {...f.context, user_message: 'Продолжай'});
  assert.equal(again.created, false); assert.equal(again.spec.id, first.spec.id);
  assert.deepEqual(fs.readFileSync(f.file), before);
  const changed = clone(f.args); changed.requirements.shift();
  assert.throws(() => f.store.save(changed, f.context), /неизменяема/);
  assert.deepEqual(fs.readFileSync(f.file), before);
});

test('new work-order revision appends history, and old records never claim freshness by ID', () => {
  const f = fixture(), first = f.store.save(f.args, f.context);
  const order = {...f.order, revision: 2, closure: 'Пуговицы'};
  assert.equal(f.store.read({order}).stale, true);
  const next = f.store.save({...f.args, expected_order_revision: 2}, {...f.context, order});
  assert.notEqual(next.spec.id, first.spec.id); assert.equal(next.current, true);
  const historical = f.store.read({id: first.spec.id});
  assert.equal(historical.current, false); assert.equal(historical.stale, true); assert.equal(historical.historical, true);
  assert.equal(f.store.read({id: first.spec.id, order}).stale, true);
  assert.equal(f.store.read({order}).spec.id, next.spec.id);
  assert.equal(JSON.parse(fs.readFileSync(f.file)).specs.length, 2);
});

test('currentness covers the work-order requirements and material, excluding native binding and timestamps', () => {
  const f = fixture(); f.store.save(f.args, f.context);
  const bound = {...f.order, binding: {garment_id: 'g', native_confirmed: true}, updated_at: 'tomorrow'};
  assert.equal(orderFingerprint(bound), orderFingerprint(f.order));
  assert.equal(f.store.read({order: bound}).current, true);
  for (const change of [
    {fabric: {...f.order.fabric, type: 'knit'}}, {closure: 'Пуговицы'}, {required_roles: ['front']}, {assumptions: ['Условная ткань']}, {finished_checks: [{id: 'width', target_mm: 300}]},
  ]) {
    const order = {...f.order, ...change};
    assert.equal(f.store.read({order}).stale, true);
    assert.throws(() => f.store.save(f.args, {...f.context, order}), /неизменяема/);
  }
});

test('unknown and assumed mandatory requirements have distinct completeness states', () => {
  const f = fixture();
  f.args.requirements = [{id: 'lining', kind: 'layers', description: 'Подкладка неизвестна', required: true, origin: 'unknown'}];
  const unknown = f.store.save(f.args, f.context);
  assert.equal(unknown.spec.completeness.state, 'needs_clarification');
  assert.deepEqual(unknown.spec.completeness.unknown_required, ['lining']);
  const order = {...f.order, revision: 2};
  const provisional = f.store.save({...f.args, expected_order_revision: 2, requirements: [{...f.args.requirements[0], origin: 'assumed'}]}, {...f.context, order});
  assert.equal(provisional.spec.completeness.state, 'provisional');
  assert.deepEqual(provisional.spec.completeness.assumed_required, ['lining']);
  assert.equal(provisional.fit_verified, false);
});

test('source checks reject fabricated image IDs, missing current messages, and stale orders before writing', () => {
  const f = fixture();
  assert.throws(() => f.store.save(f.args, {...f.context, reference_ids: ['foreign-image']}), /Референс/);
  assert.throws(() => f.store.save(f.args, {...f.context, user_message: ''}), /актуальное сообщение/);
  assert.throws(() => f.store.save({...f.args, expected_order_revision: 2}, f.context), /Задание изменилось/);
  assert.throws(() => f.store.save({...f.args, order_id: 'foreign'}, f.context), /Задание изменилось/);
  assert.equal(fs.existsSync(f.file), false);
});

test('assumed and unknown requirements are permitted without inventing user-message provenance', () => {
  const f = fixture();
  const result = f.store.save({...f.args, requirements: [{id: 'back', kind: 'other', description: 'Спинка не видна', required: false, origin: 'unknown'}]}, {order: f.order});
  assert.equal(result.spec.provenance.user_message_sha256, null);
  assert.deepEqual(result.spec.provenance.reference_ids, []);
  assert.equal(result.spec.completeness.state, 'specified');
});

test('validation rejects unknown fields, duplicate IDs, wrong origins, non-finite numbers and oversized strings', () => {
  const f = fixture();
  const mutations = [
    x => { x.execute = true; }, x => { x.requirements.push(clone(x.requirements[0])); },
    x => { x.requirements[0].id = true; },
    x => { x.requirements[0].description = 'x'.repeat(601); }, x => { x.requirements[0].required = 'yes'; },
    x => { x.requirements[0].origin = 'verified'; }, x => { x.requirements[0].reference_ids = ['image-a']; },
    x => { x.requirements[1].reference_ids = []; }, x => { x.requirements[1].reference_ids = null; },
    x => { x.expected_order_revision = Infinity; }, x => { x.expected_order_revision = 1.2; },
    x => { x.requirements = []; }, x => { x.requirements = Array.from({length: 65}, (_, i) => ({...x.requirements[0], id: 'r_' + i})); },
  ];
  for (const mutate of mutations) { const args = clone(f.args); mutate(args); assert.throws(() => validateSaveArgs(args)); }
  assert.equal(fs.existsSync(f.file), false);
});

test('getters, prototypes and executable data are rejected without executing getters', () => {
  const f = fixture(); let accessed = 0;
  const args = {...f.args}; Object.defineProperty(args, 'requirements', {enumerable: true, get() { accessed++; return []; }});
  assert.throws(() => validateSaveArgs(args), /Вычисляемые/); assert.equal(accessed, 0);
  assert.throws(() => validateSaveArgs(Object.assign(Object.create({hidden: true}), f.args)), /обычные данные/);
  const arrayPrototype = clone(f.args); Object.setPrototypeOf(arrayPrototype.requirements, {malicious: true}); assert.throws(() => validateSaveArgs(arrayPrototype), /обычные данные/);
  const hidden = clone(f.args); Object.defineProperty(hidden, 'execute', {value: true}); assert.throws(() => validateSaveArgs(hidden), /Неизвестное/);
  const nested = clone(f.args); nested.requirements[0].description = () => 'исполнение'; assert.throws(() => validateSaveArgs(nested));
  const proto = JSON.parse(JSON.stringify(f.args)); proto.requirements[0] = JSON.parse('{"__proto__":{},"id":"a"}'); assert.throws(() => validateSaveArgs(proto));
  const read = {}; Object.defineProperty(read, 'id', {get() { accessed++; return 'id'; }});
  assert.throws(() => f.store.read(read), /Вычисляемое|вычисляемое/); assert.equal(accessed, 0);
});

test('foreign and corrupted stores are preserved byte-for-byte on failed read or save', () => {
  const f = fixture(); f.store.save(f.args, f.context);
  const before = fs.readFileSync(f.file);
  const foreign = new DesignSpecs(f.file, {project_id: 'project-b'});
  assert.throws(() => foreign.read(), /другому проекту/);
  assert.throws(() => foreign.save(f.args, f.context), /другому проекту/);
  assert.deepEqual(fs.readFileSync(f.file), before);
  const data = JSON.parse(before); data.specs[0].requirements[0].description = 'Незаметная подмена';
  fs.writeFileSync(f.file, JSON.stringify(data)); const corrupted = fs.readFileSync(f.file);
  assert.throws(() => f.store.read(), /Контрольная сумма/);
  assert.throws(() => f.store.save(f.args, f.context), /Контрольная сумма/);
  assert.deepEqual(fs.readFileSync(f.file), corrupted);
  fs.writeFileSync(f.file, '{bad-json');
  assert.throws(() => f.store.save(f.args, f.context), /повреждено/);
  assert.equal(fs.readFileSync(f.file, 'utf8'), '{bad-json');
});

test('capacity failures keep all existing immutable records readable', () => {
  const f = fixture();
  const rows = Array.from({length: 64}, (_, i) => ({id: 'feature_' + i, kind: 'other', description: 'Описание '.repeat(66), required: true, origin: 'assumed'}));
  let last, limitReached = false;
  for (let revision = 1; revision <= 65; revision++) {
    const order = {...f.order, revision};
    const before = fs.existsSync(f.file) ? fs.readFileSync(f.file) : null;
    try { last = f.store.save({order_id: order.id, expected_order_revision: revision, requirements: rows}, {order}); }
    catch (error) {
      assert.match(error.message, /объём|заполнено/); assert.deepEqual(fs.readFileSync(f.file), before);
      assert.equal(f.store.read({id: last.spec.id}).available, true); limitReached = true; break;
    }
  }
  assert.equal(limitReached, true);
});

test('describe exposes bounded strict tools and explicitly separates completeness from fitting', () => {
  const spec = describe();
  assert.equal(spec.save_schema.additionalProperties, false);
  assert.equal(spec.save_schema.properties.requirements.maxItems, 64);
  assert.equal(spec.save_schema.properties.requirements.items.additionalProperties, false);
  assert.deepEqual(spec.read_schema.required, []);
  assert.equal(spec.fit_verified, false); assert.equal(spec.sewing_ready, false);
  assert(spec.rules.some(rule => rule.includes('never implementation or fit')));
});
