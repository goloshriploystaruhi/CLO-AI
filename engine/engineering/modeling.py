"""Reproducible, bounded operations on the seam line of a flat pattern."""
import math

from contour_engine import Contour, Point, Segment


FIELDS = {
    'split': ('piece', 'at', 'outputs'),
    'princess_seam': ('piece', 'at', 'outputs', 'controls'),
    'merge': ('pieces', 'seams', 'output'),
    'slash_spread': ('piece', 'at', 'angle_deg'),
    'transfer_dart': ('piece', 'dart_segment', 'target'),
    'knife_pleat': ('piece', 'at', 'depth_mm'),
}
JOIN = 'modeling_join'


def describe():
    anchor = {'segment': 'zero-based boundary segment index', 't': 'number or formula, 0 <= t < 1'}
    panel = {'role': 'final piece role', 'name': 'piece name'}
    return {
        'where': 'Top-level modeling array. Each step reads untouched source roles from pieces. Relations, checks and assembly_groups refer to final roles.',
        'split': {'type': 'split', 'piece': 'source role', 'at': [anchor, anchor], 'outputs': [panel, panel]},
        'princess_seam': {'type': 'princess_seam', 'piece': 'source role', 'at': [anchor, anchor], 'outputs': [panel, panel], 'controls': [['x', 'y'], ['x', 'y']], 'dart_segment': 'optional index of first open dart leg; second anchor must be at the apex'},
        'merge': {'type': 'merge', 'pieces': ['role_a', 'role_b'], 'seams': ['seam_a', 'seam_b'], 'output': panel},
        'slash_spread': {'type': 'slash_spread', 'piece': 'source role', 'at': [anchor, anchor], 'angle_deg': '1..45; first anchor opens, second is the fixed hinge'},
        'transfer_dart': {'type': 'transfer_dart', 'piece': 'source role', 'dart_segment': 'index of first of two straight, equal, open notch legs', 'target': anchor},
        'knife_pleat': {'type': 'knife_pleat', 'piece': 'source role', 'at': [anchor, anchor], 'depth_mm': '2..80; use interior positions on straight rails perpendicular to the fold'},
        'rules': [
            'At most 12 independent operations. Source pieces need automatic grainlines.',
            'Split outputs follow the source contour from first anchor to second, then the complementary arc. Both receive modeling_join and a checked reverse seam.',
            'Princess seam uses a shared cubic. With dart_segment it incorporates both original dart legs into the paired seam, retaining the original intake and apex.',
            'Merge removes two matching straight seams, aligns the second piece rigidly and prefixes surviving names a_ and b_. Use equal cut quantities and untransformed sources.',
            'An anchor at a vertex uses t:0 on its outgoing segment. Dart transfer preserves angle and leaves uncut dart lines. One knife pleat adds twice its depth and three guide lines.',
            'Final allowances, geometry, seam lengths and reproducibility must pass QA. No fit or native sewing certification.',
        ],
    }


def vector(a, b):
    return Point(b.x-a.x, b.y-a.y)


def cross(a, b):
    return a.x*b.y-a.y*b.x


def area(contour):
    """Signed analytic area via three-point Gauss integration of each cubic."""
    origin = contour.segments[0].start
    result = 0.
    for s in contour.segments:
        if s.c1 is None:
            result += cross(vector(origin, s.start), vector(origin, s.end))
            continue
        ab, bc, cd = vector(s.start, s.c1), vector(s.c1, s.c2), vector(s.c2, s.end)
        for t, w in ((.5-math.sqrt(.15), 5/18), (.5, 4/9), (.5+math.sqrt(.15), 5/18)):
            u = 1-t
            derivative = Point(3*(u*u*ab.x+2*u*t*bc.x+t*t*cd.x), 3*(u*u*ab.y+2*u*t*bc.y+t*t*cd.y))
            result += w*cross(vector(origin, s.point(t)), derivative)
    return result/2


def checked(entries, expected_area=None, sign=None):
    contour = Contour(tuple(s for s, _ in entries))
    if len(entries) > 64 or any(s.length() < .5 for s, _ in entries):
        raise ValueError('Недопустимое количество или длина участков после моделирования')
    contour.clo_points(.05)
    actual = area(contour)
    if sign is not None and actual*sign <= 0:
        raise ValueError('Линия моделирования выходит за контур или меняет обход детали')
    if expected_area is not None and abs(actual-expected_area) > max(.001, abs(expected_area)*1e-8):
        raise ValueError('Нарушен баланс площадей при моделировании')
    return contour


def anchors(contour, values, env):
    from parametric_design import expression, strict

    positions = []
    for row in values:
        strict(row, {'segment', 't'}, {'segment', 't'}, 'точка моделирования')
        index, fraction = row['segment'], expression(row['t'], env, 'доля участка')
        if type(index) is not int or not 0 <= index < len(contour.segments) or not 0 <= fraction < 1:
            raise ValueError('Точка моделирования: индекс участка или доля вне диапазона')
        positions.append((index, fraction))
    if len(positions) != len(set(positions)):
        raise ValueError('Точки моделирования должны различаться')
    entries, indices = [], {}
    for i, segment in enumerate(contour.segments):
        previous = 0.
        for fraction in sorted(t for index, t in positions if index == i):
            if fraction:
                leading, segment = segment.split((fraction-previous)/(1-previous))
                entries.append((leading, i))
            indices[i, fraction] = len(entries)
            previous = fraction
        entries.append((segment, i))
    return entries, [indices[p] for p in positions], positions


def walk(entries, start, end):
    return entries[start:end] if start < end else entries[start:]+entries[:end]


def sides(entries, first, second, cut, source_area):
    forward, backward = walk(entries, first, second), walk(entries, second, first)
    a, b = forward+[(cut.reversed(), JOIN)], backward+[(cut, JOIN)]
    left, right = checked(a, sign=source_area), checked(b, sign=source_area)
    if abs(area(left)+area(right)-source_area) > max(.001, abs(source_area)*1e-8):
        raise ValueError('Разделение не сохраняет площадь исходной детали')
    return a, b


def rotation(center, theta, destination=None):
    c, s = math.cos(theta), math.sin(theta)
    destination = destination or center
    return lambda p: Point(destination.x+c*(p.x-center.x)-s*(p.y-center.y),
                           destination.y+s*(p.x-center.x)+c*(p.y-center.y))


def mapped(entries, transform):
    return [(s.mapped(transform), tag) for s, tag in entries]


def join_names(entries, sources):
    seams = {}
    for name, tags in sources.items():
        ids = [i for tag in tags for i, (_, key) in enumerate(entries) if key == tag]
        # An allowance opening or a removed join can interrupt a named seam.
        if ids and all(entries[a][0].end.distance(entries[b][0].start) <= 1e-7 for a, b in zip(ids, ids[1:])):
            seams[name] = ids
    return seams


def panel(spec, entries, sources, lines=(), kinds=()):
    return spec, checked(entries), join_names(entries, sources), lines, kinds


def merge(step, originals, read_geometry):
    first, second = originals
    if any(any(key in piece for key in ('rotate_deg', 'translate', 'mirror')) for piece in originals):
        raise ValueError('Для объединения используйте исходные детали без поворота, переноса и отражения')
    if first.get('cut_quantity', 1) != second.get('cut_quantity', 1):
        raise ValueError('Объединяемые детали должны иметь одинаковое количество кроя')
    contours, names, edges, runs = [], [], [], []
    for spec, seam in zip(originals, step['seams']):
        contour, seams = read_geometry(spec)
        ids = seams.get(seam, [])
        if len(ids) != 1 or contour.segments[ids[0]].c1 is not None:
            raise ValueError('Объединение требует по одному именованному прямому участку')
        contour.clo_points(.05)
        index = ids[0]
        contours.append(contour)
        names.append(seams)
        edges.append(contour.segments[index])
        entries = [(s, i) for i, s in enumerate(contour.segments)]
        runs.append(walk(entries, (index+1)%len(entries), index))
    a, b = edges
    length = a.length()
    if length < .5 or abs(length-b.length()) > 1e-7 or area(contours[0])*area(contours[1]) <= 0:
        raise ValueError('Объединение требует равных швов и одинакового направления обхода')
    va, vb = vector(a.end, a.start), vector(b.start, b.end)
    theta = math.atan2(cross(vb, va), vb.x*va.x+vb.y*va.y)
    merged, sources = [], {}
    for prefix, run, seams in zip(('a_', 'b_'), (runs[0], mapped(runs[1], rotation(b.start, theta, a.end))), names):
        merged.extend((s, (prefix, i)) for s, i in run)
        sources.update({prefix+name: [(prefix, i) for i in ids] for name, ids in seams.items() if name != 'outline'})
    if any(len(name)>64 for name in sources):
        raise ValueError('Имя унаследованного шва после объединения длиннее 64 символов')
    combined = area(contours[0])+area(contours[1])
    checked(merged, combined, area(contours[0]))
    spec = {**step['output'], 'cut_quantity': first.get('cut_quantity', 1)}
    return [panel(spec, merged, sources)], {'removed_seam_mm': length, 'area_mm2': abs(combined)}


def dart_geometry(contour, index, source_area):
    if type(index) is not int or not 0 <= index < len(contour.segments):
        raise ValueError('Укажите индекс первой стороны открытой вытачки')
    left, right = contour.segments[index], contour.segments[(index+1)%len(contour.segments)]
    u, v = vector(left.end,left.start), vector(left.end,right.end)
    theta = math.atan2(cross(u,v), u.x*v.x+u.y*v.y)
    if left.c1 or right.c1 or min(left.length(),right.length()) < 2 or abs(left.length()-right.length())>1e-7 or not 1<=abs(math.degrees(theta))<=45 or theta*source_area<=0:
        raise ValueError('Открытая вытачка требует двух равных прямых сторон и угла 1–45° внутрь контура')
    return left, theta


def single(step, spec, read_geometry, env):
    from parametric_design import expression, point

    kind = step['type']
    contour, seams = read_geometry(spec)
    contour.clo_points(.05)
    source_area = area(contour)
    sources = {key: ids for key, ids in seams.items() if key != 'outline'}
    lines, kinds = (), ()
    if kind == 'transfer_dart':
        i, n = step['dart_segment'], len(contour.segments)
        left, theta = dart_geometry(contour,i,source_area)
        pivot = left.end
        entries, (target, apex, old_left, old_right), _ = anchors(contour, [
            step['target'], {'segment': (i+1)%n, 't': 0}, {'segment': i, 't': 0}, {'segment': (i+2)%n, 't': 0}], env)
        if entries[target][1] in (i, (i+1)%n):
            raise ValueError('Цель переноса должна быть вне сторон исходной вытачки')
        start = entries[target][0].start
        sides(entries, target, apex, Segment(start, pivot), source_area)
        turn = rotation(pivot, theta)
        moved = turn(start)
        result = walk(entries, old_right, target)+[(Segment(start,moved),None)]+mapped(walk(entries,target,old_left),turn)
        lines, kinds = ((start,pivot), (moved,pivot)), ('dart_leg','dart_leg')
        wedge = cross(vector(pivot,start),vector(pivot,moved))/2
        checked(result, source_area+wedge, source_area)
        info = {'angle_deg': abs(math.degrees(theta)), 'intake_mm': start.distance(moved), 'leg_length_mm': start.distance(pivot)}
    else:
        entries, (first, second), positions = anchors(contour, step['at'], env)
        start, end = entries[first][0].start, entries[second][0].start
        chord = Segment(start, end)
        if kind in ('split','princess_seam'):
            if kind == 'princess_seam':
                chord = Segment(start,end,*(point(p,env,'контроль рельефа') for p in step['controls']))
            if JOIN in sources:
                raise ValueError('Имя modeling_join зарезервировано для нового разреза')
            sources[JOIN] = [JOIN]
            info = {'seam_length_mm':chord.length(.001), 'area_mm2':abs(source_area)}
            if 'dart_segment' in step:
                i = step['dart_segment']
                leg, theta = dart_geometry(contour,i,source_area)
                second_leg = (i+1)%len(contour.segments)
                if positions[1]!=(second_leg,0) or positions[0][0] in (i,second_leg):
                    raise ValueError('Рельеф вытачки должен идти от другого среза точно к её вершине')
                sources[JOIN] = [i,JOIN,second_leg]
                info['seam_length_mm'] += leg.length()
                info['dart_intake_angle_deg'] = abs(math.degrees(theta))
            opts = {key:spec[key] for key in ('mirror','rotate_deg','translate','cut_quantity') if key in spec}
            children = sides(entries, first, second, chord, source_area)
            return [panel({**opts, **output}, child, sources) for output,child in zip(step['outputs'],children)], info
        a, b = sides(entries, first, second, chord, source_area)
        forward, backward = a[:-1], b[:-1]
        sign = math.copysign(1, source_area)
        if kind == 'slash_spread':
            degrees = expression(step['angle_deg'], env, 'угол разведения')
            if not 1 <= degrees <= 45:
                raise ValueError('Угол разведения должен быть 1–45°')
            turn = rotation(end, sign*math.radians(degrees))
            moved = turn(start)
            result = backward+[(Segment(start,moved),None)]+mapped(forward,turn)
            increase = cross(vector(end,start),vector(end,moved))/2
            info = {'angle_deg': degrees, 'opening_mm': start.distance(moved), 'added_area_mm2': abs(increase)}
        else:
            depth = expression(step['depth_mm'], env, 'глубина складки')
            if not 2 <= depth <= 80:
                raise ValueError('Глубина складки должна быть 2–80 мм')
            direction = chord.tangent(0)
            for index, fraction in positions:
                rail = contour.segments[index]
                tangent = rail.tangent(0)
                if not fraction or rail.c1 or abs(tangent.x*direction.x+tangent.y*direction.y)>1e-7:
                    raise ValueError('Складка требует точек внутри прямых срезов, перпендикулярных сгибу')
            dx, dy = sign*2*depth*direction.y, -sign*2*depth*direction.x
            def shift(p, t=1): return Point(p.x+t*dx,p.y+t*dy)
            result = backward+[(Segment(start,shift(start)),None)]+mapped(forward,shift)+[(Segment(shift(end),end),None)]
            lines = tuple((shift(start,t),shift(end,t)) for t in (0,.5,1))
            kinds = ('pleat_placement','fold','pleat_placement')
            increase = sign*2*depth*chord.length()
            info = {'depth_mm':depth,'takeup_mm':2*depth,'fold_length_mm':chord.length(),'added_area_mm2':abs(increase)}
        checked(result,source_area+increase,source_area)
    return [panel(spec, result, sources, lines, kinds)], info


def apply(pieces, steps, env, read_geometry):
    from parametric_design import identifier, strict, text

    if not isinstance(steps,list) or not 1 <= len(steps) <= 12:
        raise ValueError('Допустимо 1–12 операций моделирования')
    originals = {p['role']:p for p in pieces}
    consumed, generated, links, reports = set(), {}, [], []
    for step in steps:
        kind = step.get('type') if isinstance(step,dict) else None
        if not isinstance(kind,str) or kind not in FIELDS:
            raise ValueError('Неизвестный вид операции моделирования')
        keys = set(FIELDS[kind])|{'type'}
        strict(step,keys|({'dart_segment'} if kind=='princess_seam' else set()),keys,'операция '+kind)
        inputs = step['pieces'] if kind == 'merge' else [step['piece']]
        if not isinstance(inputs,list) or len(inputs) != (2 if kind == 'merge' else 1):
            raise ValueError('Неверное количество исходных деталей моделирования')
        inputs = [identifier(role,'роль исходной детали') for role in inputs]
        if len(set(inputs)) != len(inputs) or any(r not in originals or r in consumed for r in inputs):
            raise ValueError('Операция требует разные, ещё не изменённые исходные детали')
        specs = [originals[r] for r in inputs]
        if any('grainline' in p for p in specs):
            raise ValueError('Для моделирования требуется автоматическая долевая исходной детали')
        if any('internal_lines' in p for p in specs):
            raise ValueError('Для моделирования исходные детали должны быть без именованных внутренних линий')
        outputs = step.get('outputs') if kind in ('split','princess_seam') else [step['output']] if kind=='merge' else []
        if not isinstance(outputs,list) or len(outputs)!=(2 if kind in ('split','princess_seam') else int(kind=='merge')):
            raise ValueError('Неверное количество выходных деталей моделирования')
        roles = []
        for output in outputs:
            strict(output,{'role','name'},{'role','name'},'новая деталь моделирования')
            roles.append(identifier(output['role'],'роль новой детали'))
            text(output['name'],'имя новой детали')
        if len(set(roles))!=len(roles) or any(r in generated or r in originals and r not in inputs for r in roles):
            raise ValueError('Роль результата моделирования уже занята')
        field = 'seams' if kind=='merge' else 'at'
        if field in step and (not isinstance(step[field],list) or len(step[field])!=2):
            raise ValueError('Операция требует ровно две ссылки на границу')
        if kind=='merge':
            for seam in step['seams']: identifier(seam,'имя объединяемого шва')
        if kind=='princess_seam' and (not isinstance(step['controls'],list) or len(step['controls'])!=2):
            raise ValueError('Рельеф требует две контрольные точки кубической кривой')
        result, info = merge(step,specs,read_geometry) if kind=='merge' else single(step,specs[0],read_geometry,env)
        if len(result)==2:
            links.append({'a':{'piece':roles[0],'seam':JOIN},'b':{'piece':roles[1],'seam':JOIN},'type':'рельеф' if kind=='princess_seam' else 'стачной','direction':'reverse','tolerance_mm':.01})
        consumed.update(inputs)
        generated.update((entry[0]['role'],entry) for entry in result)
        reports.append({'type':kind,'sources':inputs,'outputs':roles or inputs,**info})
    final = [p for p in pieces if p['role'] not in consumed]+[item[0] for item in generated.values()]
    return final, generated, links, reports
