"""Read GarmentCode specifications as static, millimetre pattern fixtures."""

import hashlib
import json
import math
from pathlib import Path

from contour_engine import Contour, Point, Segment, number
from parametric_design import MAX_PIECES, MAX_POINTS, MAX_SEGMENTS


MAX_BYTES = 4 * 1024 * 1024
MAX_RELATIONS = 128
ARC_BOUND_MM = .01


class UnsupportedPattern(ValueError):
    """The source is intact but a feature cannot fit the static adapter."""


def fields(data, keys, required, location):
    if not isinstance(data, dict) or not required <= data.keys():
        raise ValueError(f'{location}: missing or invalid fields')
    extra = data.keys() - keys
    if extra:
        raise UnsupportedPattern(f'{location}: unknown fields {sorted(extra)}')


def array(value, size, location):
    if not isinstance(value, list) or len(value) != size:
        raise ValueError(f'{location}: expected {size} values')
    return value


def index(value, count, location):
    if type(value) is not int or not 0 <= value < count:
        raise ValueError(f'{location}: index out of bounds')
    return value


def coord(values, count, scale, location):
    return [number(number(value) * scale) for value in array(values, count, location)]


def segment_json(segment):
    def pair(point):
        return [point.x, point.y]
    data = {'start': pair(segment.start), 'end': pair(segment.end)}
    if segment.c1 is not None:
        data.update(c1=pair(segment.c1), c2=pair(segment.c2))
    return data


def relative_control(start, end, pair, scale, frame):
    if frame == 'absolute':
        return Point(*coord(pair, 2, scale, 'absolute control'))
    x, y = coord(pair, 2, 1, 'relative control')
    dx, dy = end.x - start.x, end.y - start.y
    return Point(start.x + x * dx - y * dy, start.y + x * dy + y * dx)


def circle_segments(start, end, params, scale):
    radius, large, right = array(params, 3, 'circle parameters')
    radius = number(radius) * scale
    if type(large) is not int or type(right) is not int or large not in (0, 1) or right not in (0, 1):
        raise ValueError('circle flags must be 0 or 1')
    chord = start.distance(end)
    if radius <= 0 or radius < chord / 2 - 1e-8:
        raise ValueError('circle radius cannot span its chord')
    radius = max(radius, chord / 2)  # Round-off at the semicircle.
    if radius > 1e7:
        raise UnsupportedPattern('circle radius exceeds the numerical range')
    half_chord = chord / 2
    offset = math.sqrt((radius - half_chord) * (radius + half_chord))
    sign = 1 if right else -1
    side = sign * (-1 if large else 1)
    dx, dy = end.x - start.x, end.y - start.y
    center = Point((start.x + end.x) / 2 - dy / chord * offset * side,
                   (start.y + end.y) / 2 + dx / chord * offset * side)
    small_angle = 2 * math.asin(half_chord / radius)
    sweep = sign * (math.tau - small_angle if large else small_angle)

    count = max(1, math.ceil(abs(sweep) / (math.pi / 2)))
    while count <= MAX_SEGMENTS:
        step = sweep / count
        k = 4 / 3 * math.tan(step / 4)
        # For a symmetric tangent-matched cubic, |B(t)|² / r² - 1 equals
        # (6k cos(step/2) - 4 sin(step/2))² t² (1-t)² (2t-1)².
        # The last polynomial peaks at 1/108. Converting squared radius
        # gives the bound below; the cubic's polar angle is monotone.
        leading = 6 * k * math.cos(step / 2) - 4 * math.sin(step / 2)
        error = radius * leading ** 2 / 216 + 1e-8
        if error <= ARC_BOUND_MM:
            break
        count *= 2
    else:
        raise UnsupportedPattern('circle cannot meet the error bound within the segment limit')

    angle = math.atan2(start.y - center.y, start.x - center.x)
    result = []
    a = start
    for i in range(count):
        next_angle = angle + step
        b = end if i == count - 1 else Point(center.x + radius * math.cos(next_angle),
                                               center.y + radius * math.sin(next_angle))
        c1 = Point(a.x - k * (a.y - center.y), a.y + k * (a.x - center.x))
        c2 = Point(b.x + k * (b.y - center.y), b.y - k * (b.x - center.x))
        result.append(Segment(a, b, c1, c2))
        a, angle = b, next_angle
    return result, {'radius_mm': radius, 'large_arc': bool(large), 'right': bool(right),
                    'sweep_radians': sweep, 'max_radial_error_mm': error}


def convert_edge(edge, start, end, scale, frame):
    if start.distance(end) < 1e-8:
        raise ValueError('edge endpoints coincide')
    if 'curvature' not in edge:
        return 'line', [Segment(start, end)], None
    curve = edge['curvature']
    if isinstance(curve, list):
        kind, params = 'quadratic', [curve]
    else:
        fields(curve, {'type', 'params'}, {'type', 'params'}, 'curvature')
        kind, params = curve['type'], curve['params']
    if kind == 'circle':
        segments, arc = circle_segments(start, end, params, scale)
        return kind, segments, arc
    if kind not in ('quadratic', 'cubic'):
        raise UnsupportedPattern(f'unsupported curvature {kind!r}')
    controls = [relative_control(start, end, value, scale, frame)
                for value in array(params, 1 if kind == 'quadratic' else 2, 'curve controls')]
    if kind == 'quadratic':
        control = controls[0]
        controls = [start.mix(control, 2 / 3), end.mix(control, 2 / 3)]
    return kind, [Segment(start, end, *controls)], None


def convert_panel(panel, scale, frame):
    required = {'vertices', 'edges', 'translation', 'rotation'}
    fields(panel, required | {'label'}, required, 'panel')
    raw_vertices, edges = panel['vertices'], panel['edges']
    if not isinstance(raw_vertices, list) or not isinstance(edges, list) or len(edges) < 2:
        raise ValueError('invalid vertices or contour edges')
    if len(raw_vertices) > MAX_POINTS or len(edges) > MAX_SEGMENTS:
        raise UnsupportedPattern('source panel exceeds point or segment limit')
    vertices = [Point(*coord(vertex, 2, scale, 'vertex')) for vertex in raw_vertices]
    segments, mapping = [], []
    for source_index, edge in enumerate(edges):
        fields(edge, {'endpoints', 'curvature', 'label'}, {'endpoints'}, f'edge {source_index}')
        a, b = [index(i, len(vertices), 'edge vertex') for i in array(edge['endpoints'], 2, 'endpoints')]
        if mapping and mapping[-1]['source_endpoints'][1] != a:
            raise UnsupportedPattern('source edges are not ordered as one directed loop')
        kind, part, arc = convert_edge(edge, vertices[a], vertices[b], scale, frame)
        row = {'source_endpoints': [a, b], 'source_kind': kind,
               'segments': list(range(len(segments), len(segments) + len(part)))}
        if 'label' in edge:
            if not isinstance(edge['label'], str):
                raise ValueError('edge label must be text')
            row['label'] = edge['label']
        if arc is not None:
            row['circle'] = arc
        mapping.append(row)
        segments.extend(part)
    if mapping[-1]['source_endpoints'][1] != mapping[0]['source_endpoints'][0]:
        raise UnsupportedPattern('source edges are not ordered as one closed loop')
    if len(segments) > MAX_SEGMENTS:
        raise UnsupportedPattern('complete converted panel exceeds the segment limit')
    if len(vertices) + len(segments) - len(edges) + 2 * sum(s.c1 is not None for s in segments) > MAX_POINTS:
        raise UnsupportedPattern('complete converted panel exceeds the point limit')
    contour = Contour(tuple(segments))
    if any(max(abs(p.x), abs(p.y)) > 10000 for segment in segments
           for p in (segment.start, segment.end, segment.c1, segment.c2) if p is not None):
        raise UnsupportedPattern('complete converted panel exceeds the coordinate limit')
    data = {'vertices_mm': [[v.x, v.y] for v in vertices], 'contour': [segment_json(s) for s in contour.segments],
            'edge_map': mapping,
            'placement_3d': {'translation_mm': coord(panel['translation'], 3, scale, 'translation'),
                             'rotation_xyz_degrees': coord(panel['rotation'], 3, 1, 'rotation')}}
    if 'label' in panel:
        if not isinstance(panel['label'], str):
            raise ValueError('panel label must be text')
        data['label'] = panel['label']
    return data


def convert_stitches(rows, panels):
    if not isinstance(rows, list):
        raise ValueError('invalid stitch list')
    if len(rows) > MAX_RELATIONS:
        raise UnsupportedPattern('source stitch count exceeds the relation limit')
    stitched = set()
    result = []
    for i, row in enumerate(rows):
        if not isinstance(row, list) or len(row) < 2:
            raise ValueError(f'stitch {i}: expected two sides')
        if row[2:] not in ([], ['right_wrong']):
            raise UnsupportedPattern(f'stitch {i}: unknown orientation metadata {row[2:]!r}')
        sides = []
        for side in row[:2]:
            fields(side, {'panel', 'edge'}, {'panel', 'edge'}, f'stitch {i} side')
            name = side['panel']
            if not isinstance(name, str) or name not in panels:
                raise ValueError(f'stitch {i}: unknown panel')
            source_edge = index(side['edge'], len(panels[name]['edge_map']), f'stitch {i} edge')
            if (name, source_edge) in stitched:
                raise UnsupportedPattern(f'stitch {i}: source edge is stitched more than once')
            stitched.add((name, source_edge))
            sides.append({'panel': name, 'source_edge': source_edge,
                          'segments': list(panels[name]['edge_map'][source_edge]['segments'])})
        marker = row[2] if len(row) == 3 else None
        result.append({'source_index': i, 'a': sides[0], 'b': sides[1],
                       'direction': 'same' if marker else 'reverse', 'source_marker': marker})
    return result


def convert(document):
    required = {'pattern', 'properties'}
    fields(document, required | {'parameters', 'parameter_order'}, required, 'specification')
    props = document['properties']
    fields(props, {'units_in_meter', 'curvature_coords', 'normalize_panel_translation', 'normalized_edge_loops',
                   'original_units_in_meter'}, {'units_in_meter', 'curvature_coords'}, 'properties')
    units = number(props['units_in_meter'])
    if not 0 < units <= 1e9:
        raise ValueError('units_in_meter must be positive')
    scale, frame = 1000 / units, props['curvature_coords']
    if frame not in ('relative', 'absolute') or props.get('normalize_panel_translation', False):
        raise UnsupportedPattern('unsupported curvature frame or pending panel translation normalization')
    pattern = document['pattern']
    fields(pattern, {'panels', 'stitches', 'panel_order'}, {'panels', 'stitches'}, 'pattern')
    raw = pattern['panels']
    if not isinstance(raw, dict) or not raw or any(not name or len(name) > 160 for name in raw):
        raise ValueError('invalid source panel names')
    if len(raw) > MAX_PIECES:
        raise UnsupportedPattern('source exceeds the panel limit')
    order = pattern.get('panel_order', list(raw))
    if not isinstance(order, list) or any(not isinstance(name, str) for name in order) or len(order) != len(raw) or set(order) != set(raw):
        raise ValueError('invalid source panel order')
    panels = {}
    for name in order:
        try:
            panels[name] = convert_panel(raw[name], scale, frame)
        except (UnsupportedPattern, ValueError) as error:
            raise type(error)(f'{name}: {error}') from error
    return {'version': 1, 'kind': 'static_dataset_fixture', 'units': 'mm', 'source_properties': props,
            'contour_semantics': 'as_serialized_panel_boundary', 'allowance_mm': None, 'panel_order': list(order),
            'panels': panels, 'stitches': convert_stitches(pattern['stitches'], panels),
            'source_template': {key: document[key] for key in ('parameters', 'parameter_order') if key in document}}


def _unique_pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f'duplicate JSON key: {key}')
        result[key] = value
    return result


def read_specification(path, expected_sha256=None):
    """Read inert JSON bytes, optionally binding them to corpus provenance."""
    with Path(path).open('rb') as handle:
        data = handle.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise UnsupportedPattern('source file exceeds the byte limit')
    digest = hashlib.sha256(data).hexdigest()
    if expected_sha256 is not None and digest != expected_sha256:
        raise ValueError('source checksum mismatch')
    def invalid_number(token):
        raise ValueError(f'non-finite JSON number: {token}')
    return json.loads(data, object_pairs_hook=_unique_pairs, parse_constant=invalid_number,
                      parse_float=lambda token: number(float(token))), digest
