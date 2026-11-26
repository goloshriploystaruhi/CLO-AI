"""Evidence-based milestones. Mathematical QA never grants sewing readiness."""
import hashlib
import json
from datetime import datetime, timezone

STATUSES=('DRAFT','GEOMETRY_VALIDATED','CONSTRUCTION_VALIDATED','ASSEMBLY_VALIDATED',
          'FIT_REVIEW_REQUIRED','FIT_REVIEWED','PRODUCTION_REVIEW_REQUIRED')
LABELS={'DRAFT':'Черновик','GEOMETRY_VALIDATED':'Геометрия проверена',
        'CONSTRUCTION_VALIDATED':'Правила методики проверены','ASSEMBLY_VALIDATED':'Сопряжения проверены',
        'FIT_REVIEW_REQUIRED':'Требуется примерка','FIT_REVIEWED':'Примерка отмечена пользователем',
        'PRODUCTION_REVIEW_REQUIRED':'Требуется производственная проверка'}


FINGERPRINT_VERSION = 2
SCENE_FIELDS = ('material_id', 'avatar_id', 'pose_id')


def _json_numbers(value):
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, dict):
        return {key: _json_numbers(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_numbers(item) for item in value]
    return value


def _canonical(value):
    return json.dumps(_json_numbers(value), sort_keys=True, allow_nan=False, separators=(',', ':'))


def _digest(value):
    return hashlib.sha256(_canonical(value).encode('ascii')).hexdigest()


def fingerprint(g):
    from .components import comparable
    roles = [p['role'] for p in g['pieces']]
    relations = {}
    graph = []
    for relation in g['sewing_graph']:
        row = {k: v for k, v in relation.items() if k != 'id'}
        for side in ('a', 'b'):
            end = row[side]
            row[side] = {**end, 'piece': roles[end['piece']]}
        relations[relation.get('id')] = _digest(row)
        graph.append(row)
    pieces = []
    for piece in sorted(g['pieces'], key=lambda p: p['role']):
        row = {k: v for k, v in piece.items() if k not in ('id', 'material', 'construction_version', 'notches')}
        row['notches'] = sorted([
            {**mark, 'sewing_id': relations.get(mark['sewing_id'], 'unresolved')}
            if 'sewing_id' in mark else mark for mark in piece.get('notches', [])
        ], key=_canonical)
        pieces.append(row)
    content = {key: g[key] for key in ('method', 'category', 'measurement_snapshot', 'construction_lines',
               'assembly_groups', 'modeling_results', 'production_plan', 'recipe_details', 'pattern_constraints',
               'dimension_checks', 'operations', 'tshirt_engineering') if key in g}
    content.update(fingerprint_version=FINGERPRINT_VERSION, pieces=pieces, sewing_graph=sorted(graph, key=_canonical),
                   method_version=g.get('construction_revision', g['method_spec'].get('implementation_version', 'legacy-1')),
                   parameters={k:v for k,v in g['parameters'].items() if k != 'material'},
                   components=comparable(g.get('components')))
    return _digest(content)


def quality_fingerprint(g, geometry_fingerprint):
    return _digest({'geometry': geometry_fingerprint, 'material': g.get('material'),
                    'piece_materials': {piece['role']: piece.get('material') for piece in g['pieces']},
                    'material_parameter': g['parameters'].get('material')})


def normalize_scene(scene):
    if not isinstance(scene, dict) or set(scene) != set(SCENE_FIELDS):
        raise ValueError('Укажите идентификаторы ткани, фигуры и позы')
    if any(not isinstance(value, str) or not value.strip() or len(value) > 160 for value in scene.values()):
        raise ValueError('Идентификаторы ткани, фигуры и позы должны содержать 1–160 знаков')
    return {key: scene[key].strip() for key in SCENE_FIELDS}


def evidence_scope(g, geometry_fingerprint, scene=None, valid=True, review=None):
    current = quality_fingerprint(g, geometry_fingerprint) if geometry_fingerprint else None
    scene = normalize_scene(scene) if scene is not None else None
    scoped = _digest({'quality': current, 'garment': g['id'], 'version': g['version'], 'scene': scene}) if scene and current and valid else None
    status = 'not_recorded'
    if review:
        if not valid or not current or review.get('quality_fingerprint') != current or review.get('version') != g['version'] or not review.get('fit_evidence_fingerprint'):
            status = 'stale'
        elif scene is None:
            status = 'scene_required'
        elif review['fit_evidence_fingerprint'] == scoped and review.get('method') in ('clo_3d', 'physical') and (review.get('notes') or '').strip():
            status = 'current'
        else:
            status = 'stale'
    return {'fingerprint_version': FINGERPRINT_VERSION, 'geometry_fingerprint': geometry_fingerprint,
            'quality_fingerprint': current, 'fit_evidence_fingerprint': scoped,
            'fit_evidence_status': status, 'fit_scene': scene, 'fit_scene_source': 'user_declared' if scene else None}


def milestones(g,geometry,construction,assembly,review=None,scene=None):
    digest=fingerprint(g);now=datetime.now(timezone.utc).isoformat()
    scope=evidence_scope(g,digest,scene,geometry and construction and assembly,review)
    statuses=['DRAFT'];events=[]
    for name,passed,criterion in (
        ('GEOMETRY_VALIDATED',geometry,'Замкнутость, топология, размеры и припуски'),
        ('CONSTRUCTION_VALIDATED',construction,'Соответствие детерминированному экспериментальному конструктору и заявленным правилам; не профессиональная сертификация'),
        ('ASSEMBLY_VALIDATED',assembly,'Сопряжения по линиям стачивания и технологически заданная разница длин')):
        events.append({'status':name,'passed':bool(passed),'criterion':criterion,'at':now,'version':g['version'],'geometry_fingerprint':digest,'source':'deterministic_engine'})
        if passed:statuses.append(name)
    valid_review=scope['fit_evidence_status']=='current'
    statuses.append('FIT_REVIEWED' if valid_review else 'FIT_REVIEW_REQUIRED')
    if valid_review:events.append({'status':'FIT_REVIEWED','passed':True,'version':g['version'],'geometry_fingerprint':digest,'source':'user_attestation','evidence':review,'at':review.get('at',now)})
    statuses.append('PRODUCTION_REVIEW_REQUIRED')
    return {'statuses':statuses,'labels':[LABELS[s] for s in statuses],'evidence':events,
            **scope,'professional_standard_verified':False,'fit_verified':False,'sewing_ready':False}
