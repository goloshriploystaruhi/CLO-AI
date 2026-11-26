'use strict';

// A DesignSpec describes intent. Saving it never verifies CAD geometry or fit.
const fs = require('node:fs');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');
const {writeJSON} = require('./atomic-json.cjs');

const LIMITS = Object.freeze({requirements: 64, references: 8, records: 64, fileBytes: 2000000, inputCharacters: 128000});
const KINDS = Object.freeze(['category', 'silhouette', 'length', 'neckline', 'collar', 'sleeve', 'pocket', 'closure', 'symmetry', 'layers', 'material', 'other']);
const ORIGINS = Object.freeze(['user_specified', 'observed', 'assumed', 'unknown']);
const FLAGS = Object.freeze({clo_changed: false, profile_changed: false, fit_verified: false, sewing_ready: false});
const IDENT = /^[a-z][a-z0-9_]{0,63}$/;
const HASH = /^[a-f0-9]{64}$/;
const clone = value => JSON.parse(JSON.stringify(value));

function inert(value, maximumNodes = 20000) {
  let nodes = 0;
  function visit(item, depth) {
    if (++nodes > maximumNodes || depth > 12) throw Error('Спецификация слишком сложная');
    if (item && typeof item === 'object') {
      const prototype = Object.getPrototypeOf(item);
      if (Array.isArray(item) ? prototype !== Array.prototype : prototype !== null && prototype !== Object.prototype) throw Error('Нужны обычные данные спецификации');
      for (const key of Reflect.ownKeys(item)) {
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (typeof key !== 'string' || ['__proto__', 'constructor', 'prototype'].includes(key) || !Object.hasOwn(descriptor, 'value')) throw Error('Вычисляемые или служебные поля запрещены');
        visit(descriptor.value, depth + 1);
      }
    } else if (typeof item === 'number' ? !Number.isFinite(item) : !['string', 'boolean'].includes(typeof item) && item !== null) {
      throw Error('Спецификация должна содержать только конечные числовые и текстовые данные');
    }
  }
  visit(value, 0);
}

function object(value, allowed, required = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Нужен объект спецификации');
  if (Reflect.ownKeys(value).some(key => !allowed.includes(key)) || required.some(key => !Object.hasOwn(value, key))) throw Error('Неизвестное или отсутствующее поле спецификации');
}

function text(value, maximum, oneLine = false) {
  return typeof value === 'string' && !!value.trim() && value.length <= maximum && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value) && (!oneLine || !/[\r\n]/.test(value));
}

function references(value) {
  if (!Array.isArray(value) || value.length > LIMITS.references || value.some(id => !text(id, 128, true)) || new Set(value).size !== value.length) throw Error('Укажите до восьми уникальных ID референсов');
}

function requirements(value) {
  if (!Array.isArray(value) || !value.length || value.length > LIMITS.requirements) throw Error('Нужно от 1 до 64 требований дизайна');
  const ids = new Set();
  for (const requirement of value) {
    object(requirement, ['id', 'kind', 'description', 'required', 'origin', 'reference_ids'], ['id', 'kind', 'description', 'required', 'origin']);
    if (typeof requirement.id !== 'string' || !IDENT.test(requirement.id) || ids.has(requirement.id)) throw Error('Требования должны иметь уникальные именованные ID');
    ids.add(requirement.id);
    if (!KINDS.includes(requirement.kind)) throw Error('kind должен быть одним из: '+KINDS.join(', '));
    if (!text(requirement.description, 600)) throw Error('description требования должна содержать от1 до600 символов');
    if (typeof requirement.required !== 'boolean') throw Error('required требования должен быть boolean');
    if (!ORIGINS.includes(requirement.origin)) throw Error('origin должен быть одним из: '+ORIGINS.join(', '));
    const refs = Object.hasOwn(requirement, 'reference_ids') ? requirement.reference_ids : [];
    references(refs);
    if (requirement.origin === 'observed' ? !refs.length : refs.length) throw Error('Референсы обязательны только для наблюдаемого признака');
  }
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
const hash = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const textHash = value => createHash('sha256').update(value).digest('hex');
const normalizedRequirements = value => value.map(row => ({...row, reference_ids: [...(row.reference_ids || [])]}));

function validateSaveArgs(args) {
  inert(args);
  object(args, ['order_id', 'expected_order_revision', 'requirements'], ['order_id', 'expected_order_revision', 'requirements']);
  if (!text(args.order_id, 128, true) || !Number.isSafeInteger(args.expected_order_revision) || args.expected_order_revision < 1) throw Error('Укажите ID и текущую версию задания');
  requirements(args.requirements);
  if (JSON.stringify(args).length > LIMITS.inputCharacters) throw Error('Спецификация превышает допустимый объём');
  return args;
}

function checkOrder(order) {
  if (!order || !text(order.id, 128, true) || !Number.isSafeInteger(order.revision) || order.revision < 1 || !text(order.name, 200, true) || !text(order.brief, 6000)) throw Error('Не получено актуальное сохранённое задание');
}

function orderFingerprint(order) {
  checkOrder(order);
  const fields = ['name', 'brief', 'required_roles', 'finished_checks', 'preserve_parameters', 'assumptions', 'fabric', 'closure'];
  const specification = Object.fromEntries(fields.filter(key => order[key] !== undefined).map(key => [key, order[key]]));
  inert(specification);
  return hash(specification);
}

function completeness(rows) {
  const unknown_required = rows.filter(row => row.required && row.origin === 'unknown').map(row => row.id);
  const assumed_required = rows.filter(row => row.required && row.origin === 'assumed').map(row => row.id);
  return {state: unknown_required.length ? 'needs_clarification' : assumed_required.length ? 'provisional' : 'specified', unknown_required, assumed_required, meaning: 'Полнота описания замысла; не подтверждение реализации, геометрии или посадки'};
}

class DesignSpecs {
  constructor(file, {project_id} = {}) {
    if (!text(project_id, 128, true)) throw Error('Для спецификации нужен текущий проект CLO');
    this.file = path.resolve(file);
    this.project_id = project_id;
  }

  _safePath() {
    for (const entry of [path.dirname(this.file), this.file]) {
      let stat;
      try { stat = fs.lstatSync(entry); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      if (stat.isSymbolicLink() || (entry === this.file ? !stat.isFile() : !stat.isDirectory())) throw Error('Хранилище спецификаций не должно быть ссылкой');
      if (entry === this.file && stat.size > LIMITS.fileBytes) throw Error('Хранилище спецификаций превышает допустимый объём');
    }
  }

  _data() {
    this._safePath();
    if (!fs.existsSync(this.file)) return {version: 1, project_id: this.project_id, specs: []};
    let data;
    try { data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { throw Error('Хранилище спецификаций повреждено; исходный файл сохранён'); }
    inert(data, 200000);
    object(data, ['version', 'project_id', 'specs'], ['version', 'project_id', 'specs']);
    if (data.version !== 1 || data.project_id !== this.project_id || !Array.isArray(data.specs) || data.specs.length > LIMITS.records) throw Error('Хранилище спецификаций повреждено или относится к другому проекту');
    const ids = new Set(), orders = new Set();
    for (const record of data.specs) {
      object(record, ['version', 'id', 'project_id', 'order_id', 'order_revision', 'order_fingerprint', 'name', 'brief', 'requirements', 'provenance', 'completeness', 'created_at', 'fingerprint'], ['version', 'id', 'project_id', 'order_id', 'order_revision', 'order_fingerprint', 'name', 'brief', 'requirements', 'provenance', 'completeness', 'created_at', 'fingerprint']);
      const {fingerprint, ...content} = record;
      if (record.version !== 1 || record.project_id !== this.project_id || !text(record.id, 128, true) || ids.has(record.id) || !HASH.test(record.order_fingerprint) || fingerprint !== hash(content)) throw Error('Контрольная сумма или область спецификации не совпадает');
      checkOrder({id: record.order_id, revision: record.order_revision, name: record.name, brief: record.brief});
      requirements(record.requirements);
      object(record.provenance, ['user_message_sha256', 'reference_ids'], ['user_message_sha256', 'reference_ids']);
      references(record.provenance.reference_ids);
      if (record.provenance.user_message_sha256 !== null && !HASH.test(record.provenance.user_message_sha256)) throw Error('Некорректное происхождение спецификации');
      if (hash(record.completeness) !== hash(completeness(record.requirements)) || !text(record.created_at, 64, true)) throw Error('Статус спецификации повреждён');
      for (const row of record.requirements) {
        if (row.origin === 'user_specified' && !record.provenance.user_message_sha256 || (row.reference_ids || []).some(id => !record.provenance.reference_ids.includes(id))) throw Error('Происхождение требования не подтверждено');
      }
      const key = JSON.stringify([record.order_id, record.order_revision]);
      if (orders.has(key)) throw Error('Повторная версия спецификации');
      ids.add(record.id); orders.add(key);
    }
    return data;
  }

  _result(record, order, extra = {}) {
    if (!record) return {available: false, ...FLAGS};
    const current = !!order && record.order_id === order.id && record.order_revision === order.revision && record.order_fingerprint === orderFingerprint(order);
    return {available: true, spec: clone(record), current, stale: !current, historical: !current, requires_fresh_review: true, ...extra, ...FLAGS};
  }

  save(args, {order, user_message, reference_ids = []} = {}) {
    validateSaveArgs(args); checkOrder(order);
    if (args.order_id !== order.id || args.expected_order_revision !== order.revision) throw Error('Задание изменилось. Прочитайте текущую версию перед сохранением спецификации');
    references(reference_ids);
    if (user_message !== undefined && (typeof user_message !== 'string' || user_message.length > 20000)) throw Error('Некорректный источник сообщения пользователя');
    if (args.requirements.some(row => row.origin === 'user_specified') && !user_message?.trim()) throw Error('Для требования пользователя нужно актуальное сообщение');
    const requestedReferences = [...new Set(args.requirements.flatMap(row => row.reference_ids || []))];
    if (requestedReferences.some(id => !reference_ids.includes(id))) throw Error('Референс требования недоступен в текущем контексте');
    if (requestedReferences.length > LIMITS.references) throw Error('Спецификация использует более восьми референсов');
    const data = this._data(), rows = normalizedRequirements(args.requirements), order_fingerprint = orderFingerprint(order);
    const existing = data.specs.find(row => row.order_id === order.id && row.order_revision === order.revision);
    if (existing) {
      if (existing.order_fingerprint !== order_fingerprint || hash(existing.requirements) !== hash(rows)) throw Error('Сохранённая спецификация неизменяема. Для изменения требований нужна новая версия задания');
      return this._result(existing, order, {created: false});
    }
    if (data.specs.length >= LIMITS.records) throw Error('Хранилище спецификаций заполнено; предыдущие записи сохранены');
    const content = {version: 1, id: randomUUID(), project_id: this.project_id, order_id: order.id, order_revision: order.revision, order_fingerprint, name: order.name, brief: order.brief, requirements: clone(rows), provenance: {user_message_sha256: user_message?.trim() ? textHash(user_message) : null, reference_ids: requestedReferences}, completeness: completeness(rows), created_at: new Date().toISOString()};
    const record = {...content, fingerprint: hash(content)};
    const next = {...data, specs: [...data.specs, record]};
    if (Buffer.byteLength(JSON.stringify(next, null, 2), 'utf8') > LIMITS.fileBytes) throw Error('Хранилище спецификаций превышает допустимый объём; предыдущие записи сохранены');
    this._safePath(); writeJSON(this.file, next, {backup: true});
    return this._result(record, order, {created: true});
  }

  read(args = {}) {
    // `order` is a trusted work-order snapshot, never an AI-created geometry.
    if (!args || typeof args !== 'object' || Array.isArray(args) || ![Object.prototype, null].includes(Object.getPrototypeOf(args))) throw Error('Нужен объект чтения спецификации');
    const descriptors = Object.getOwnPropertyDescriptors(args);
    if (Reflect.ownKeys(args).some(key => !['order', 'id'].includes(key) || !Object.hasOwn(descriptors[key], 'value'))) throw Error('Неизвестное или вычисляемое поле чтения спецификации');
    const {order, id} = args;
    if (id !== undefined && !text(id, 128, true)) throw Error('Некорректный ID спецификации');
    if (order !== undefined) checkOrder(order);
    const data = this._data();
    const record = id ? data.specs.find(row => row.id === id) : order ? [...data.specs].reverse().find(row => row.order_id === order.id) : data.specs.at(-1);
    return this._result(record, order);
  }
}

function describe() {
  const string = maxLength => ({type: 'string', minLength: 1, maxLength});
  const objectSchema = (properties, required = Object.keys(properties)) => ({type: 'object', additionalProperties: false, properties, required});
  return {
    version: 1, limits: LIMITS,
    save_schema: objectSchema({order_id: string(128), expected_order_revision: {type: 'integer', minimum: 1}, requirements: {type: 'array', minItems: 1, maxItems: 64, items: objectSchema({id: {...string(64), pattern: IDENT.source}, kind: {enum: [...KINDS]}, description: string(600), required: {type: 'boolean'}, origin: {enum: [...ORIGINS]}, reference_ids: {type: 'array', maxItems: 8, uniqueItems: true, items: string(128)}}, ['id', 'kind', 'description', 'required', 'origin'])}}),
    read_schema: objectSchema({id: string(128)}, []),
    rules: ['One immutable DesignSpec per saved work-order revision.', 'observed requires current reference_ids; other origins forbid nonempty reference_ids.', 'user_specified records the hash of the current user message; it does not prove semantic interpretation.', 'unknown and assumed remain explicit; specified describes completeness, never implementation or fit.', 'Historical records require the current work order to establish freshness.'],
    ...FLAGS,
  };
}

module.exports = {DesignSpecs, validateSaveArgs, describe, orderFingerprint};
