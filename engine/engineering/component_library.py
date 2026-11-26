"""Expand bounded sewing templates into the existing parametric component contract."""
import copy
import json
from itertools import accumulate
from pathlib import Path

from contour_engine import Point, Segment
from tshirt_engine import cap_half, sleeve_solution
from .components import ident, strict
from .pattern_constraints import _cuts, _distance, _inside, _polyline


CATALOG = json.loads(Path(__file__).with_name('component-library.json').read_text(encoding='utf-8'))
TOLERANCE = .05


def describe():
    return {
        'status': 'qualified_2d_within_ranges',
        'contract': {'node':'existing component node ID','template':'exact catalog ID',
                     'roles':{'slot':'final role declared in node.roles'},
                     'parameters':{'template_field':'bare key in design.parameters'},
                     'hosts':{'host_slot':{'interface':'declared interface ID', 'direction':'same|reverse'}},
                     'mirror':'optional y for a single set-in sleeve'},
        'templates':CATALOG,
        'rules': [
            'components.library contains template instances. Omit their output roles from design.pieces. Declare those final roles in their owning node, work order and bindings.',
            'Declare the host interface using an existing named contour seam, or {id,node,piece,internal} for a named piece.internal_lines polyline.',
            'Host slots create checked connections automatically. Choose direction by matching host endpoints to template_endpoints in order; reverse when the host runs oppositely. Do not duplicate connections or reuse joined seams.',
            'The host chooses actual measured seam lengths. To edit, revise the design parameter used by the instance or the upstream host. Collar and hood are alternative finishes if they use the same neckline.',
            'A patch pocket needs four ordered points of a rectangular U stitch line wholly inside its host, with at least 3 mm clearance from the seam contour. The opening is the missing side.',
            'Two-panel hood uses symmetric left/right necklines. A zipper facing pair needs two equal straight opening edges; hardware and finishing are separate.'
        ]
    }


def fit_range(value, limits, label):
    if not limits[0]-1e-7 <= value <= limits[1]+1e-7:
        raise ValueError('{}: {:.2f} мм вне диапазона {}–{} мм'.format(label,value,*limits))
    return value


def coords(p):
    return [p.x,p.y]


def segments_piece(role, name, segments, seams=None, **extra):
    points = {'p'+str(i):coords(seg.start) for i,seg in enumerate(segments)}
    edges = []
    for i, segment in enumerate(segments):
        edge = {'name':'edge_'+str(i), 'type':'line', 'from':'p'+str(i), 'to':'p'+str((i+1)%len(segments))}
        if segment.c1 is not None:
            edge['type'] = 'cubic'
            edge['controls'] = ['c'+str(i)+'_'+str(j) for j in (1,2)]
            points.update(zip(edge['controls'], (coords(segment.c1),coords(segment.c2))))
        edges.append(edge)
    return {'role':role,'name':name,'points':points,'segments':edges,'seams':seams or {},**extra}


def polygon(role, name, positions, seams, **extra):
    points = [Point(*xy) for xy in positions]
    return segments_piece(role,name,[Segment(a,b) for a,b in zip(points,points[1:]+points[:1])],seams,**extra)


def folded_band(role, name, ports, hosts, depth):
    offset = [0.]+list(accumulate(hosts[key] for key in ports))
    end = offset[-1]
    return polygon(role,name,[(x,0) for x in offset]+[(end,2*depth),(0,2*depth)],
                   {**{port['seam']:[i] for i,port in enumerate(ports.values())},'outer_edge':[len(offset)]},
                   internal_lines={'fold':[[0,depth],[end,depth]]})


def sleeve(role, parameters, hosts, mirror):
    front, back = hosts['front'],hosts['back']
    length, width, cuff = (parameters[key] for key in ('length_mm','biceps_width_mm','cuff_width_mm'))
    if cuff > width:
        raise ValueError('Рукав: низ шире рукава на уровне бицепса')
    h, wf, wb = sleeve_solution(front,back,width,min(270,length-40))
    a = cap_half(wf,h,True).mapped(lambda p:Point(-p.x,p.y)).reversed()
    b = cap_half(wb,h,False)
    taper = (width-cuff)/2
    hem_back, hem_front = Point(wb-taper,length),Point(-wf+taper,length)
    geometry = [a,b,Segment(b.end,hem_back),Segment(hem_back,hem_front),Segment(hem_front,a.start)]
    return segments_piece(role,'Втачной рукав',geometry,{'cap_front':[0],'cap_back':[1],'underarm_back':[2],'hem':[3],'underarm_front':[4]},
                          **({'mirror':mirror} if mirror else {}))


def hood(roles, parameters, hosts):
    front, back = hosts['left_front'],hosts['left_back']
    if abs(front-hosts['right_front'])>TOLERANCE or abs(back-hosts['right_back'])>TOLERANCE:
        raise ValueError('Капюшон: симметричный шаблон требует одинаковых срезов горловины слева и справа')
    depth, height, base = parameters['depth_mm'],parameters['height_mm'],front+back
    if not base <= depth <= 1.65*base:
        raise ValueError('Капюшон: глубина должна быть 1–1,65 длины одной стороны основания')
    a,b,c,d,e = Point(0,0),Point(front,0),Point(base,0),Point(depth,-.72*height),Point(0,-height)
    outline = [Segment(a,b),Segment(b,c),
               Segment(c,d,Point(min(depth,base+depth*.10),-.23*height),Point(depth,-.40*height)),
               Segment(d,e,Point(depth,-height),Point(depth*.48,-height)),Segment(e,a)]
    seams = {'base_front':[0],'base_back':[1],'crown':[2,3],'face_opening':[4]}
    return [segments_piece(roles[side],'Капюшон '+('левый' if side=='left' else 'правый'),outline,seams,
                           **({'mirror':'y'} if side=='right' else {})) for side in ('left','right')]


def pocket_size(contour, points, port):
    if len(points)!=4:
        raise ValueError('Карман: нужны четыре точки П-образной линии притачивания')
    a,b,c,d = points
    depth, width = a.distance(b),b.distance(c)
    fit_range(width,port['width_mm'],'Ширина кармана')
    fit_range(depth,port['height_mm'],'Высота кармана')
    if abs((a.x-b.x)*(c.x-b.x)+(a.y-b.y)*(c.y-b.y))>1e-7*width*depth or a.distance(Point(d.x+b.x-c.x,d.y+b.y-c.y))>1e-6:
        raise ValueError('Карман: линия притачивания должна образовать прямоугольное П')
    outer = _polyline(contour,.01)
    boundary = list(zip(outer,outer[1:]+outer[:1]))
    if any(not _inside(p,boundary) for p in points):
        raise ValueError('Карман выходит за контур основной детали')
    for x,y in zip(points,points[1:]+points[:1]):
        if any(_cuts(x,y,u,v) or min(_distance(x,u,v),_distance(y,u,v),_distance(u,x,y),_distance(v,x,y))<3.01 for u,v in boundary):
            raise ValueError('Карман: вся деталь должна находиться внутри срезов с зазором 3 мм')
    return width,depth


def build_parts(template, roles, parameters, hosts, mirror):
    if template=='set_in_sleeve_v1':
        role=roles['sleeve']
        join={'a':{'piece':role,'seam':'underarm_back'},'b':{'piece':role,'seam':'underarm_front'},
              'direction':'reverse','tolerance_mm':TOLERANCE}
        return [sleeve(role,parameters,hosts,mirror)],[join]
    if template=='hood_two_panel_v1':
        join = {'a':{'piece':roles['left'],'seam':'crown'},'b':{'piece':roles['right'],'seam':'crown'},
                'direction':'same','tolerance_mm':TOLERANCE}
        return hood(roles,parameters,hosts),[join]
    if template=='patch_pocket_v1':
        w,h = hosts['placement']
        return [{'role':roles['pocket'],'name':'Накладной карман','primitive':{'type':'rectangle','width':w,'height':h},
                 'internal_lines':{'attachment':[[w,0],[w,h],[0,h],[0,0]]}}],[]
    if template=='zipper_facing_v1':
        length,w=hosts['left'],parameters['width_mm']
        if abs(length-hosts['right'])>TOLERANCE:
            raise ValueError('Молния: нужны два прямых среза одинаковой длины')
        return [polygon(roles[side],'Обтачка молнии '+('левая' if side=='left' else 'правая'),
                        [(0,0),(w,0),(w,length),(0,length)],{'zip_edge':[3]},
                        **({'mirror':'y'} if side=='right' else {})) for side in ('left','right')],[]
    collar = template=='collar_stand_v1'
    return [folded_band(roles['collar' if collar else 'band'],'Воротник-стойка' if collar else 'Пояс',
                        CATALOG[template]['hosts'],hosts,parameters['height_mm'])],[]


def port_input(definition, interface, piece, env, read_geometry, read_lines):
    contour,seams = read_geometry(piece,env)
    if 'internal' in definition:
        lines = read_lines(piece,env)
        if 'internal' not in interface or interface['internal'] not in lines:
            raise ValueError('Для кармана нужна именованная внутренняя линия основной детали')
        return pocket_size(contour,lines[interface['internal']],definition)
    if 'seam' not in interface or interface['seam'] not in seams:
        raise ValueError('Отсутствует контурный шов интерфейса '+interface['id'])
    segments = [contour.segments[i] for i in seams[interface['seam']]]
    length = sum(s.length(.001/len(segments)) for s in segments)
    if definition.get('straight') and (any(s.c1 is not None for s in segments) or abs(segments[0].start.distance(segments[-1].end)-length)>1e-6):
        raise ValueError('Обтачка молнии требует прямого среза без перегибов')
    return fit_range(length,definition['length_mm'],interface['id']+' / линия стачивания')


def expand(design, env, read_geometry, read_lines):
    result = copy.deepcopy(design)
    spec = result['components']
    instances = spec['library']
    if not isinstance(instances,list) or not 1<=len(instances)<=24:
        raise ValueError('Нужно от 1 до 24 библиотечных узлов')
    if any(not isinstance(spec.get(key,[]),list) for key in ('nodes','interfaces','connections')) or 'nodes' not in spec:
        raise ValueError('Некорректный контракт узлов библиотеки')
    nodes = {ident(n['id']):n for n in spec['nodes']}
    parts = {ident(p['role']):p for p in result['pieces']}
    interfaces = {ident(i['id']):i for i in spec.get('interfaces',[])}
    pending, used_nodes, reserved = [],set(),set(parts)
    for row in instances:
        required={'node','template','roles','parameters','hosts'}
        strict(row,required|{'mirror'},required,'Библиотечный узел')
        node_id, template = ident(row['node']),ident(row['template'])
        if node_id not in nodes or node_id in used_nodes or template not in CATALOG:
            raise ValueError('Неизвестный шаблон, узел или повтор экземпляра')
        used_nodes.add(node_id)
        definition = CATALOG[template]
        if 'mirror' in row and (row['mirror']!='y' or template!='set_in_sleeve_v1'):
            raise ValueError('Отражение y поддерживается для одношовного рукава')
        for key, fields in (('roles',definition['slots']),('parameters',definition['parameters_mm']),('hosts',definition['hosts'])):
            strict(row[key],set(fields),set(fields),template+' / '+key)
        node, roles = nodes[node_id],row['roles']
        if set(ident(role) for role in roles.values())!=set(node['roles']) or len(set(roles.values()))!=len(roles) or reserved.intersection(roles.values()):
            raise ValueError('Выходные роли шаблона должны совпадать с ролями узла и не повторять исходные детали')
        reserved.update(roles.values())
        params = {}
        for key,global_key in row['parameters'].items():
            if ident(global_key) not in design['parameters']:
                raise ValueError('Неизвестный параметр библиотечного узла: '+global_key)
            params[key] = fit_range(env['p_'+global_key],definition['parameters_mm'][key],template+' / '+key)
        for host in row['hosts'].values():
            strict(host,{'interface','direction'},{'interface','direction'},'Стык библиотечного узла')
            interface=interfaces.get(ident(host['interface']))
            if not interface or interface['node']==node_id or host['direction'] not in ('same','reverse'):
                raise ValueError('Библиотечному узлу нужен внешний интерфейс и направление шва')
        pending.append((row,params))
    out_interfaces,out_connections = spec.setdefault('interfaces',[]),spec.setdefault('connections',[])
    result.setdefault('relations',[])
    if not isinstance(result['relations'],list): raise ValueError('Соединения должны быть списком')
    while pending:
        remaining=[]
        for row,params in pending:
            node_id,template=row['node'],row['template']
            hosts={name:interfaces[ref['interface']] for name,ref in row['hosts'].items()}
            if any(host['piece'] not in parts for host in hosts.values()):
                remaining.append((row,params));continue
            definition=CATALOG[template]
            measured={name:port_input(port,hosts[name],parts[hosts[name]['piece']],env,read_geometry,read_lines) for name,port in definition['hosts'].items()}
            pieces,internal_joins=build_parts(template,row['roles'],params,measured,row.get('mirror'))
            for name, port in definition['hosts'].items():
                interface_id=ident(node_id+'_'+name)
                location={key:port[key] for key in ('seam','internal') if key in port}
                out_interfaces.append({'id':interface_id,'node':node_id,'piece':row['roles'][port['slot']],**location})
                seam_type = 'настрочной карман' if 'internal' in port else 'обтачка молнии' if template=='zipper_facing_v1' else 'стачной'
                out_connections.append({'id':ident(interface_id+'_join'),'a':hosts[name]['id'],'b':interface_id,
                                        'direction':row['hosts'][name]['direction'],'ease_mm':0,'tolerance_mm':TOLERANCE,
                                        'alignment':[0,1] if 'internal' in port else [0,.5,1],
                                        'type':seam_type})
            node=nodes[node_id]
            node['parameters']=list(dict.fromkeys(node['parameters']+list(row['parameters'].values())))
            node['depends_on']=list(dict.fromkeys(node['depends_on']+[h['node'] for h in hosts.values()]))
            parts.update((p['role'],p) for p in pieces)
            result['pieces'].extend(pieces)
            result['relations'].extend(internal_joins)
        if len(remaining)==len(pending):
            raise ValueError('Цикл библиотечных узлов или отсутствует исходная деталь интерфейса')
        pending=remaining
    return result
