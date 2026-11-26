'use strict';

// DesignSpec records interpretation of the brief. Saving one never approves a
// geometry operation, promotes a recipe or certifies the resulting garment.
const fs = require('node:fs');
const path = require('node:path');
const actions = new Set(['read_design_spec', 'save_design_spec']);
const contextActions = new Set(['save_design_spec']);
const flags = () => ({clo_changed:false, profile_changed:false, fit_verified:false, sewing_ready:false});

function object(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw Error('Параметры спецификации должны быть обычным объектом');
  }
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || !allowed.includes(key) || !Object.hasOwn(descriptor, 'value')) {
      throw Error('Неизвестное или вычисляемое поле спецификации');
    }
  }
}

function label(value) {
  return typeof value === 'string' && value.trim().length > 0 &&
    value.length <= 128 && !/[\x00-\x1f]/.test(value);
}

function validateTool(tool) {
  if (!tool || typeof tool !== 'object') return false;
  const action = Object.getOwnPropertyDescriptor(tool, 'action');
  if (action && !Object.hasOwn(action, 'value')) throw Error('Вычисляемое имя инструмента запрещено');
  if (!actions.has(action?.value)) return false;
  object(tool, ['action', 'args']);
  const args = tool.args === undefined ? {} : tool.args;
  if (action.value === 'save_design_spec') {
    require('./design-spec.cjs').validateSaveArgs(args);
  } else {
    object(args, ['id', 'order_id']);
    if (args.id !== undefined && !label(args.id) || args.order_id !== undefined && !label(args.order_id)) {
      throw Error('Укажите корректный ID спецификации или задания');
    }
    if (args.id !== undefined && args.order_id !== undefined) {
      throw Error('Читайте спецификацию по id либо по order_id, не одновременно');
    }
  }
  return true;
}

function store(context) {
  const project_id = context.turn?.ticket?.project_id || context.runtime?.state?.project_id;
  if (!project_id) throw Error('Для спецификации нужен текущий проект CLO');
  return new (require('./design-spec.cjs').DesignSpecs)(
    path.join(path.dirname(context.stores.garments.file), 'design-specs.json'), {project_id});
}

function currentOrder(context, order_id) {
  const orders = require('./garment-patternmaking-tools.cjs').orders(context);
  const id = order_id || context.turn?.work_order_id;
  return id ? orders.read({id}).order : orders.active();
}

function unavailable() {
  return {available:false, current:false, ...flags(),
    message:'Спецификация замысла ещё не сохранена. Сначала сохраните задание конструкции.'};
}

function catalog() {
  const schema = require('./design-spec.cjs').describe();
  // The storage API accepts a trusted order object; the model-facing adapter
  // resolves that object from a project-local order ID instead.
  schema.read_schema.properties.order_id = {type:'string', minLength:1, maxLength:128};
  schema.read_schema.not = {required:['id', 'order_id']};
  return {tools:[...actions], schema, ...flags()};
}

async function read(tool, context) {
  if (!validateTool(tool)) throw Error('Неизвестный инструмент спецификации');
  const args = tool.args || {};
  if (tool.action === 'save_design_spec') {
    if (context.turn?.construction_context_writable === false) {
      throw Error('Обсуждение или чтение не разрешает сохранять новую спецификацию замысла');
    }
    const order = currentOrder(context, args.order_id);
    if (!order) throw Error('Сначала сохраните задание конструкции');
    return {...store(context).save(args, {
      order,
      user_message:context.turn?.current_user_text,
      reference_ids:context.turn?.design_reference_ids || [],
    }), ...flags()};
  }
  if (args.id !== undefined) {
    return {...store(context).read({id:args.id}), historical:true, current:false, ...flags()};
  }
  const order = currentOrder(context, args.order_id);
  if (!order) return unavailable();
  return {...store(context).read({order}), ...flags()};
}

function current(context) {
  const specs = store(context);
  if (!fs.existsSync(specs.file)) return null;
  const order = currentOrder(context);
  if (!order) return null;
  const result = specs.read({order});
  return result.available ? {...result, ...flags()} : null;
}

const instructions = 'Design intent tools (metadata only): read_design_spec {id? OR order_id?} and save_design_spec {order_id,expected_order_revision,requirements:[{id,kind,description,required,origin,reference_ids?}]}. First save/read the current pattern work order, then inspect design_spec schema in get_construction_capabilities before saving. Record silhouette, sleeves, collar/neckline, pockets, closure, symmetry, layers, material and other actually relevant features with stable requirement IDs. origin is user_specified, observed, assumed or unknown. User-specified provenance is attached to the actual current user message by the tool. observed requires IDs of reference images actually included with pixels in the current request; use the IDs shown next to those images, never a filename, invented ID or unrelated project image. For missing or hidden details use unknown; use assumed only for explicit provisional assumptions. Save records as interpretation, not as measured body data. At the same work-order revision a saved specification is immutable; changed requirements need a revised work order through the existing current-user brief revision rules. Before editing/resuming read the current spec and preserve required features. Its specified/provisional/needs_clarification completeness describes the specification only, never verified geometry, design correspondence, fit or sewing readiness. A historical or stale spec is not current evidence or permission to construct. DesignSpec does not replace the work-order guard, trial/preflight, native readback or later independent DesignReview. Discussion-only requests do not save new specifications.';

module.exports = {actions, contextActions, validateTool, catalog, read, current, store, instructions};
