"""Numerical reference for GarmentCode fixtures, separate from conversion."""

import cmath
import math

from contour_engine import Point, Segment


def bezier(points):
    degree = len(points) - 1
    derivative = [degree * (b - a) for a, b in zip(points, points[1:])]

    def evaluate(nodes, t):
        n = len(nodes) - 1
        return sum(math.comb(n, k) * t ** k * (1 - t) ** (n - k) * p for k, p in enumerate(nodes))

    return lambda t: evaluate(points, t), lambda t: evaluate(derivative, t)


def source_curve(vertices, edge, scale, frame):
    start, end = [complex(*vertices[i]) for i in edge['endpoints']]
    data = edge.get('curvature')
    if data is None:
        point, velocity = bezier([scale * start, scale * end])
        return point, velocity, None
    if isinstance(data, dict) and data['type'] == 'circle':
        radius, large, right = data['params']
        chord = end - start
        half = abs(chord) / 2
        radius = max(radius, half)
        height = math.sqrt(max(0, radius ** 2 - half ** 2))
        sagitta = radius + height if large else half ** 2 / (radius + height)
        normal = 1j * chord / abs(chord)
        center = ((start + end) / 2 + (-1 if right else 1) * (sagitta - radius) * normal) * scale
        delta = (1 if right else -1) * 4 * math.atan2(sagitta, half)
        arm = start * scale - center
        return (lambda t: center + arm * cmath.exp(1j * delta * t),
                lambda t: 1j * delta * arm * cmath.exp(1j * delta * t),
                (center, delta, radius * scale))
    handles = data if isinstance(data, dict) else {'params': [data]}
    controls = [complex(*value) for value in handles['params']]
    if frame == 'relative':
        controls = [start + (end - start) * item for item in controls]
    point, velocity = bezier([item * scale for item in [start, *controls, end]])
    return point, velocity, None


def integrate(function, tolerance=1e-7):
    def simpson(fa, fm, fb, width):
        return (fa + 4 * fm + fb) * width / 6

    def halves(a, b, fa, fm, fb, total, error, depth):
        mid = (a + b) / 2
        fl, fr = function((a + mid) / 2), function((mid + b) / 2)
        left, right = simpson(fa, fl, fm, mid - a), simpson(fm, fr, fb, b - mid)
        delta = left + right - total
        if abs(delta) <= 15 * error:
            return left + right + delta / 15
        if depth == 0:
            raise ValueError('numerical reference did not converge')
        return (halves(a, mid, fa, fl, fm, left, error / 2, depth - 1)
                + halves(mid, b, fm, fr, fb, right, error / 2, depth - 1))

    # Seed with eight intervals to avoid midpoint symmetry masking a feature.
    result = []
    for i in range(8):
        a, b = i / 8, (i + 1) / 8
        fa, fm, fb = function(a), function((a + b) / 2), function(b)
        result.append(halves(a, b, fa, fm, fb, simpson(fa, fm, fb, b - a), tolerance / 8, 24))
    return math.fsum(result)


def area(point, velocity):
    return integrate(lambda t: (point(t).conjugate() * velocity(t)).imag / 2)


def check(condition, message):
    if not condition:
        raise ValueError(message)


def segment_functions(segment):
    a, b = complex(*segment['start']), complex(*segment['end'])
    if 'c1' not in segment:
        native = Segment(Point(a.real, a.imag), Point(b.real, b.imag))
        point, velocity = bezier([a, b])
        return native, point, velocity
    c, d = complex(*segment['c1']), complex(*segment['c2'])
    native = Segment(Point(a.real, a.imag), Point(b.real, b.imag), Point(c.real, c.imag), Point(d.real, d.imag))
    point, velocity = bezier([a, c, d, b])
    return native, point, velocity


def audit(source, result):
    raw = source['pattern']
    scale = 1000 / source['properties']['units_in_meter']
    frame = source['properties']['curvature_coords']
    check(list(result['panels']) == raw.get('panel_order', list(raw['panels'])), 'panel order differs')
    check(len(raw['stitches']) == len(result['stitches']), 'stitch count differs')
    check(result['allowance_mm'] is None, 'fixture gained a seam allowance')
    totals = {'panels': len(result['panels']), 'source_edges': 0, 'segments': 0, 'stitches': len(raw['stitches']),
              'circle_edges': 0, 'right_wrong': 0, 'max_point_error_mm': 0, 'max_edge_length_error_mm': 0,
              'max_panel_perimeter_error_mm': 0, 'max_signed_area_error_mm2': 0, 'max_source_stitch_delta_mm': 0}
    lengths = {}
    for name, panel in result['panels'].items():
        original = raw['panels'][name]
        contour, mapping = panel['contour'], panel['edge_map']
        check(panel['vertices_mm'] == [[x * scale for x in vertex] for vertex in original['vertices']],
              f'{name}: stored vertices differ')
        check(len(mapping) == len(original['edges']), f'{name}: source edge count differs')
        check(all(segment['end'] == contour[(i + 1) % len(contour)]['start']
                  for i, segment in enumerate(contour)), f'{name}: converted contour is open')
        check([i for row in mapping for i in row['segments']] == list(range(len(contour))), f'{name}: segment mapping differs')
        check(panel.get('label') == original.get('label'), f'{name}: panel label differs')
        placement = panel['placement_3d']
        check(placement['translation_mm'] == [x * scale for x in original['translation']]
              and placement['rotation_xyz_degrees'] == original['rotation'], f'{name}: 3D metadata differs')
        original_area = converted_area = perimeter_error = 0
        for i, (edge, mapped) in enumerate(zip(original['edges'], mapping)):
            loc = f'{name}/{i}'
            check(mapped['source_endpoints'] == edge['endpoints'] and mapped.get('label') == edge.get('label'),
                  f'{loc}: source edge identity differs')
            point, velocity, circle = source_curve(original['vertices'], edge, scale, frame)
            source_length = circle[2] * abs(circle[1]) if circle else integrate(lambda t: abs(velocity(t)))
            original_area += area(point, velocity)
            lengths[name, i] = source_length
            length = max_error = 0
            radial_samples = []
            if circle:
                totals['circle_edges'] += 1
                center, delta, radius = circle
                bound = mapped['circle']['max_radial_error_mm']
                check(0 <= bound <= .01, f'{loc}: invalid arc error bound')
            else:
                check(len(mapped['segments']) == 1, f'{loc}: noncircle has multiple segments')
            for segment_id in mapped['segments']:
                segment, converted_point, converted_velocity = segment_functions(contour[segment_id])
                length += integrate(lambda t: abs(converted_velocity(t)))
                converted_area += area(converted_point, converted_velocity)
                for step in range(33):
                    fraction = step / 32
                    p = segment.point(fraction)
                    p = complex(p.x, p.y)
                    if circle:
                        radial = p - center
                        radial_samples.append(cmath.phase(radial))
                        deviation = abs(abs(radial) - radius)
                    else:
                        deviation = abs(p - point(fraction))
                    max_error = max(max_error, deviation)
            starts = contour[mapped['segments'][0]]['start']
            ends = contour[mapped['segments'][-1]]['end']
            check(abs(complex(*starts) - point(0)) < 1e-5 and abs(complex(*ends) - point(1)) < 1e-5,
                  f'{loc}: edge endpoints differ')
            if circle:
                increments = [math.remainder(b - a, math.tau) for a, b in zip(radial_samples, radial_samples[1:])]
                check(all(increment * delta >= -1e-10 for increment in increments)
                      and abs(math.fsum(increments) - delta) <= 1e-7, f'{loc}: arc sweep differs')
                check(max_error <= bound + 1e-7, f'{loc}: radial deviation exceeds bound')
            else:
                check(max_error <= 1e-7, f'{loc}: Bézier or line deviates')
            length_error = abs(length - source_length)
            check(length_error <= (.02 if circle else 1e-5), f'{loc}: arc length differs by {length_error} mm')
            perimeter_error += length_error
            totals['max_point_error_mm'] = max(totals['max_point_error_mm'], max_error)
            totals['max_edge_length_error_mm'] = max(totals['max_edge_length_error_mm'], length_error)
        area_error = abs(original_area - converted_area)
        check(original_area * converted_area > 0, f'{name}: contour winding or area differs')
        check(area_error <= max(1e-5, abs(original_area) * .001), f'{name}: area changed beyond 0.1%')
        totals['max_signed_area_error_mm2'] = max(totals['max_signed_area_error_mm2'], area_error)
        totals['max_panel_perimeter_error_mm'] = max(totals['max_panel_perimeter_error_mm'], perimeter_error)
        totals['source_edges'] += len(mapping)
        totals['segments'] += len(contour)
    for i, (original, current) in enumerate(zip(raw['stitches'], result['stitches'])):
        marker = original[2] if len(original) == 3 else None
        check(current['source_index'] == i and current['source_marker'] == marker
              and current['direction'] == ('same' if marker else 'reverse'), f'stitch {i}: direction differs')
        side_lengths = []
        for key, old in zip(('a', 'b'), original[:2]):
            name, edge = old['panel'], old['edge']
            check(current[key] == {'panel': name, 'source_edge': edge,
                                   'segments': result['panels'][name]['edge_map'][edge]['segments']},
                  f'stitch {i}: endpoint differs')
            side_lengths.append(lengths[name, edge])
        totals['right_wrong'] += bool(marker)
        totals['max_source_stitch_delta_mm'] = max(totals['max_source_stitch_delta_mm'], abs(side_lengths[0] - side_lengths[1]))
    return totals
