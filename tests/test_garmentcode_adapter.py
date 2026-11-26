import copy
import hashlib
import json
import math
from pathlib import Path
import tempfile
import unittest

from garmentcode_adapter import UnsupportedPattern, convert, read_specification
from tools.benchmark_garmentcode_adapter import run
from tools.garmentcode_geometry_audit import audit, segment_functions


def fixture(curvature=None, second=False, marker=None):
    a = {'vertices': [[0, 0], [10, 0], [10, 20], [0, 20]],
         'edges': [{'endpoints': [i, (i + 1) % 4]} for i in range(4)],
         'translation': [1, 2, 3], 'rotation': [0, 90, 0]}
    if curvature is not None:
        a['edges'][0]['curvature'] = curvature
    pattern = {'panels': {'front': a}, 'stitches': []}
    if second:
        pattern['panels']['back'] = copy.deepcopy(a)
        stitch = [{'panel': 'front', 'edge': 0}, {'panel': 'back', 'edge': 0}]
        pattern['stitches'].append(stitch if marker is None else stitch + [marker])
        pattern['panel_order'] = ['back', 'front']
    return {'pattern': pattern, 'properties': {'curvature_coords': 'relative', 'units_in_meter': 100}}


class GarmentCodeAdapterTest(unittest.TestCase):
    def test_relative_quadratic_preserves_endpoints_and_shape_in_mm(self):
        source = fixture({'type': 'quadratic', 'params': [[.5, -.2]]})
        result = convert(source)
        row = result['panels']['front']
        segment = row['contour'][0]
        self.assertEqual([row['vertices_mm'][1], row['placement_3d']['translation_mm']], [[100, 0], [10, 20, 30]])
        self.assertAlmostEqual(segment['c1'][0], 100 / 3)
        self.assertAlmostEqual(segment['c1'][1], -40 / 3)
        self.assertAlmostEqual(segment_functions(segment)[0].point(.5).y, -10)
        self.assertLess(audit(source, result)['max_point_error_mm'], 1e-8)

    def test_absolute_controls_and_non_centimetre_scale(self):
        source = fixture({'type': 'cubic', 'params': [[3, -2], [6, -2]]})
        source['properties'].update(curvature_coords='absolute', units_in_meter=10)
        result = convert(source)
        self.assertEqual(result['panels']['front']['contour'][0]['c2'], [600, -200])
        audit(source, result)

    def test_circle_preserves_side_length_and_stitch_correspondence(self):
        for marker in (None, 'right_wrong'):
            with self.subTest(marker=marker):
                source = fixture({'type': 'circle', 'params': [5, 0, 1]}, second=True, marker=marker)
                result = convert(source)
                self.assertEqual(result['panel_order'], ['back', 'front'])
                panel = result['panels']['front']
                indices = panel['edge_map'][0]['segments']
                self.assertGreater(len(indices), 1)
                self.assertTrue(any(segment['end'][1] < -49.99 for segment in panel['contour']))
                stitch = result['stitches'][0]
                self.assertEqual(stitch['a']['segments'], indices)
                self.assertEqual(stitch['direction'], 'same' if marker else 'reverse')
                self.assertEqual(stitch['source_marker'], marker)
                self.assertLess(audit(source, result)['max_edge_length_error_mm'], .02)

    def test_major_arc_turns_beyond_half_circle(self):
        source = fixture({'type': 'circle', 'params': [8, 1, 1]})
        result = convert(source)
        arc = result['panels']['front']['edge_map'][0]['circle']
        self.assertGreater(arc['sweep_radians'], math.pi)
        self.assertLessEqual(arc['max_radial_error_mm'], .01)
        audit(source, result)

    def test_unknown_orientation_and_over_limit_are_explicitly_unsupported(self):
        with self.assertRaisesRegex(UnsupportedPattern, 'orientation'):
            convert(fixture(second=True, marker='unknown_orientation'))
        source = fixture()
        panel = source['pattern']['panels']['front']
        panel['vertices'] = [[2 * math.cos(i * math.tau / 64), 2 * math.sin(i * math.tau / 64)]
                             for i in range(64)]
        panel['edges'] = [{'endpoints': [i, (i + 1) % 64]} for i in range(64)]
        panel['edges'][0]['curvature'] = {'type': 'circle', 'params': [1, 1, 1]}
        with self.assertRaisesRegex(UnsupportedPattern, 'complete converted panel exceeds the segment limit'):
            convert(source)
        self.assertEqual(len(panel['edges']), 64)

    def test_audit_catches_geometry_and_stitch_corruption_independently(self):
        source = fixture({'type': 'quadratic', 'params': [[.5, -.2]]}, second=True)
        result = convert(source)
        result['stitches'][0]['direction'] = 'same'
        with self.assertRaisesRegex(ValueError, 'direction'):
            audit(source, result)
        result = convert(source)
        result['panels']['front']['contour'][0]['c1'][1] += 5
        with self.assertRaises(ValueError):
            audit(source, result)

    def test_file_rejects_bad_hash_duplicate_keys_and_invalid_stitch(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'source.json'
            path.write_bytes(b'{"pattern":{},"pattern":{}}')
            with self.assertRaisesRegex(ValueError, 'checksum'):
                read_specification(path, 'bad')
            with self.assertRaisesRegex(ValueError, 'duplicate JSON key'):
                read_specification(path, hashlib.sha256(path.read_bytes()).hexdigest())
        source = fixture(second=True)
        source['pattern']['stitches'][0][0]['edge'] = 999
        with self.assertRaisesRegex(ValueError, 'edge: index out of bounds'):
            convert(source)

    def test_frozen_corpus_reports_all_inputs_and_preserves_feature_counts(self):
        report = run()
        self.assertEqual(report['total'], 24)
        self.assertEqual(report['counts'], {'supported': 24, 'unsupported': 0, 'failed': 0})
        self.assertEqual(report['totals']['circle_edges'], 212)
        self.assertEqual(report['totals']['stitches'], 754)
        self.assertEqual(report['totals']['right_wrong'], 16)
        self.assertLess(report['maxima']['max_point_error_mm'], .01)


if __name__ == '__main__':
    unittest.main()
