"""Bounded composition over existing parametric pieces, never a second CAD engine."""
import ast
import copy
import hashlib
import json
import re
from pathlib import Path
from .dependencies import DependencyGraph

IDENT = re.compile(r'^[a-z][a-z0-9_]{0,63}$')
ROOT=Path(__file__).resolve().parents[1]
ENGINE_HASH=hashlib.sha256(b''.join((ROOT/name).read_bytes() for name in (
    'parametric_design.py','category_constructors.py','contour_engine.py','garment_engine.py','geometry_validation.py',
    'tshirt_engine.py','engineering/pattern_constraints.py','engineering/components.py',
    'engineering/component_library.py','engineering/component-library.json'))).hexdigest()


def strict(value, allowed, required, label):
    if not isinstance(value, dict) or set(value)-set(allowed) or set(required)-set(value):
        raise ValueError(label+': неверные поля')


def ident(value):
    if not isinstance(value, str) or not IDENT.fullmatch(value):
        raise ValueError('Узел: некорректный идентификатор')
    return value


def identifiers(value, label, empty=True):
    if not isinstance(value, list) or len(value)>64 or (not empty and not value):
        raise ValueError(label+': нужен список до 64 идентификаторов')
    for item in value: ident(item)
    if len(set(value))!=len(value): raise ValueError(label+': повтор идентификатора')
    return value


def names(value):
    if isinstance(value, str):
        try: return {n.id for n in ast.walk(ast.parse(value, mode='eval')) if isinstance(n, ast.Name)}
        except (SyntaxError, ValueError): return set()
    if isinstance(value, list): return set().union(*(names(v) for v in value)) if value else set()
    if isinstance(value, dict): return names(list(value.values()))
    return set()


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=True, allow_nan=False).encode('ascii')).hexdigest()


def prepare(design, env, profile, allowance, material):
    spec=design.get('components')
    if 'components' not in design: return None
    if 'recipe' in design: raise ValueError('Узлы пока задаются для явной схемы деталей, не для рецепта')
    strict(spec, {'version','nodes','interfaces','connections','library'}, {'version','nodes'}, 'Составное изделие')
    if type(spec['version']) is not int or spec['version']!=1: raise ValueError('Неизвестная версия узлов')
    nodes=spec['nodes']
    if not isinstance(nodes,list) or not 1<=len(nodes)<=64: raise ValueError('Допустимо от 1 до 64 узлов')
    pieces={p['role']:p for p in design['pieces']}
    by_id={};owner={};edges={}
    for node in nodes:
        strict(node, {'id','name','roles','depends_on','parameters'}, {'id','name','roles','depends_on','parameters'}, 'Узел')
        key=ident(node['id'])
        if key in by_id: raise ValueError('Повтор узла: '+key)
        if not isinstance(node['name'],str) or not node['name'].strip() or len(node['name'])>200: raise ValueError('Укажите название узла: '+key)
        for role in identifiers(node['roles'],key+' / детали',False):
            if role not in pieces or role in owner: raise ValueError('Деталь отсутствует или входит в два узла: '+role)
            owner[role]=key
        identifiers(node['depends_on'],key+' / зависимости')
        for parameter in identifiers(node['parameters'],key+' / параметры'):
            if parameter not in design['parameters']: raise ValueError(key+': неизвестный параметр '+parameter)
        by_id[key]=node;edges[key]=[]
    if set(owner)!=set(pieces): raise ValueError('Каждая деталь должна входить ровно в один узел')
    for node in nodes:
        for dependency in node['depends_on']:
            if dependency not in by_id: raise ValueError(node['id']+': неизвестная зависимость '+dependency)
            edges[dependency].append(node['id'])
    order=DependencyGraph(edges).order
    interfaces={}
    values=spec.get('interfaces',[])
    if not isinstance(values,list) or len(values)>128: raise ValueError('Допустимо до 128 интерфейсов узлов')
    for interface in values:
        strict(interface, {'id','node','piece','seam','internal'}, {'id','node','piece'}, 'Интерфейс')
        if ('seam' in interface)==('internal' in interface):
            raise ValueError('Интерфейс требует ровно один контурный шов или внутренний участок')
        for value in interface.values(): ident(value)
        key=interface['id']
        if key in interfaces or owner.get(interface['piece'])!=interface['node']: raise ValueError('Интерфейс не принадлежит указанному узлу: '+key)
        interfaces[key]=interface
    links=spec.get('connections',[]);relations=[];link_ids=set()
    if not isinstance(links,list) or len(links)>128: raise ValueError('Допустимо до 128 связей узлов')
    for link in links:
        strict(link, {'id','a','b','direction','ease_mm','tolerance_mm','alignment','type'}, {'id','a','b','direction','ease_mm','tolerance_mm','alignment'}, 'Связь узлов')
        key=ident(link['id'])
        ident(link['a']);ident(link['b'])
        if key in link_ids or link['a'] not in interfaces or link['b'] not in interfaces: raise ValueError('Неизвестный интерфейс или повтор связи: '+key)
        link_ids.add(key);a,b=interfaces[link['a']],interfaces[link['b']]
        if a['node']==b['node']: raise ValueError('Внутренний шов узла задайте в relations: '+key)
        if ('internal' in a)!=('internal' in b):
            raise ValueError('Соединяйте два контурных или два внутренних интерфейса')
        field='internal' if 'internal' in a else 'seam'
        relations.append(dict(a={'piece':a['piece'],field:a[field]},b={'piece':b['piece'],field:b[field]},
                              **{k:copy.deepcopy(link[k]) for k in ('direction','ease_mm','tolerance_mm','alignment','type') if k in link}))
    # A cross-node seam must use the explicit interface contract.
    for relation in design.get('relations',[]):
        if owner.get(relation.get('a',{}).get('piece'))!=owner.get(relation.get('b',{}).get('piece')):
            raise ValueError('Межузловое соединение должно быть объявлено в components.connections')
    signatures={};dependencies={}
    for key in order:
        node=by_id[key];formulas=[]
        for role in node['roles']:
            piece=pieces[role]
            formulas.extend([piece.get('points',{}),{k:v for k,v in piece.get('primitive',{}).items() if k!='type'}])
            formulas.extend(piece.get(k,[]) for k in ('translate','rotate_deg','grainline','internal_lines'))
        used=names(formulas);expanded=set(used);pending=list(used)
        while pending:
            variable=pending.pop()
            for symbol in names(design.get('variables',{}).get(variable,[])):
                if symbol not in expanded: expanded.add(symbol);pending.append(symbol)
        inferred={n[2:] for n in expanded if n.startswith('p_') and n in env}
        if inferred-set(node['parameters']): raise ValueError(key+': не объявлены зависимости от параметров '+', '.join(sorted(inferred-set(node['parameters']))))
        dependencies[key]=sorted(n for n in expanded if n in env)
        signatures[key]=fingerprint({'engine':ENGINE_HASH,'node':node,'pieces':[pieces[r] for r in node['roles']],
                                    'inputs':{n:env[n] for n in dependencies[key]},'parameters':{p:design['parameters'][p] for p in node['parameters']},
                                    'upstream':{p:signatures[p] for p in node['depends_on']},'allowance':allowance,'material':material,
                                    'profile_id':profile['id'],'profile_metadata':profile.get('metadata',{})})
    return {'spec':spec,'owner':owner,'order':order,'signatures':signatures,'relations':relations,'inputs':dependencies}


def summary(prepared, reused):
    return {'version':1,'order':prepared['order'],
            'nodes':[dict(copy.deepcopy(node),signature=prepared['signatures'][node['id']],inputs=prepared['inputs'][node['id']],
                          status='reused' if set(node['roles'])<=reused else 'rebuilt') for node in prepared['spec']['nodes']],
            'interfaces':copy.deepcopy(prepared['spec'].get('interfaces',[])), 'connections':copy.deepcopy(prepared['spec'].get('connections',[])),
            **({'library':copy.deepcopy(prepared['spec']['library'])} if 'library' in prepared['spec'] else {}),
            'verification':'Полная независимая от кэша реконструкция и общая проверка швов обязательны'}


def comparable(value):
    if value is None: return None
    result=copy.deepcopy(value)
    for node in result.get('nodes',[]):
        node.pop('status',None)
        # Cache signatures depend on installed source bytes; they are not QA
        # evidence and must not invalidate equal geometry on another machine.
        node.pop('signature',None)
    return result


def manifest(garment, assembly, dimensions, constraints, quality):
    """Verified projection of the assembled model, including cross-node seams."""
    spec = garment['components']
    by_role = {role: node['id'] for node in spec['nodes'] for role in node['roles']}
    joins = []
    for link in assembly.get('links', []):
        a, b = [end['role'] for end in link['ends']]
        joins.append({'a': a, 'b': b, 'node_a': by_role.get(a), 'node_b': by_role.get(b),
                      'end_segments': [end['segment_ids'] for end in link['ends']],
                      'direction': link['direction'], 'ease_mm': link['ease_mm'], 'alignment': link['alignment'],
                      'residual_mm': link['residual_mm'], 'tolerance_mm': link['tolerance_mm'], 'passed': link['passed']})
    return {'version': 1, 'status': 'complete', 'complete': True,
            'quality_fingerprint': quality, 'design_fingerprint': fingerprint(garment['pattern_design']),
            'roles': list(by_role), 'node_order': spec['order'],
            'nodes': [{key:node[key] for key in ('id', 'roles', 'depends_on', 'status')} for node in spec['nodes']],
            'assembly_groups': garment.get('assembly_groups'), 'declared_seams': len(garment['sewing_graph']),
            'checked_seams': len(joins), 'cross_node_seams': [row for row in joins if row['node_a'] != row['node_b']],
            'dimension_checks': len(dimensions), 'pattern_checks': len(constraints),
            'full_reconstruction_verified': True}
