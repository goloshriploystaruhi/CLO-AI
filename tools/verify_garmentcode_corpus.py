"""Check the pinned GarmentCode development fixtures without running upstream code."""

import argparse
import hashlib
import json
import re
from collections import Counter
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1] / 'tests' / 'fixtures' / 'garmentcode'


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def check(condition, message):
    if not condition:
        raise ValueError(message)


def inventory(data):
    document = json.loads(data)
    properties, pattern = document['properties'], document['pattern']
    panels = pattern['panels']
    check(bool(panels), 'empty panel collection')
    check(properties['units_in_meter'] > 0, 'invalid source unit scale')
    curves = Counter()
    for role, panel in panels.items():
        for edge in panel['edges']:
            endpoints = edge['endpoints']
            check(len(endpoints) == 2 and all(type(i) is int and 0 <= i < len(panel['vertices']) for i in endpoints),
                  f'invalid edge endpoint in {role}')
            curve = edge.get('curvature')
            curves[curve.get('type', 'untyped') if isinstance(curve, dict) else 'legacy' if curve else 'line'] += 1
    orientations = Counter()
    for stitch in pattern['stitches']:
        check(len(stitch) >= 2, 'missing stitch endpoint')
        for endpoint in stitch[:2]:
            role, index = endpoint['panel'], endpoint['edge']
            check(role in panels and type(index) is int and 0 <= index < len(panels[role]['edges']),
                  'stitch refers to missing panel or edge')
        orientations.update(json.dumps(value, sort_keys=True) for value in stitch[2:])
    return {
        'units_in_meter': properties['units_in_meter'],
        'curvature_coords': properties.get('curvature_coords'),
        'panels': len(panels),
        'edges': sum(curves.values()),
        'stitches': len(pattern['stitches']),
        'curves': dict(sorted(curves.items())),
        'stitch_extra_fields': dict(sorted(orientations.items())),
    }


def verify(root=ROOT, official_split=None):
    root = root.resolve()
    manifest = json.loads((root / 'manifest.json').read_bytes())
    file_paths = set()

    def verify_file(entry):
        path = (root / entry['path']).resolve()
        check(root in path.parents, f'path outside fixture root: {entry["path"]}')
        check(path not in file_paths, f'duplicate manifest path: {entry["path"]}')
        file_paths.add(path)
        data = path.read_bytes()
        check(len(data) == entry['bytes'] and sha256(data) == entry['sha256'], f'file changed: {entry["path"]}')
        if 'git_blob' in entry:
            blob = hashlib.sha1(f'blob {len(data)}\0'.encode() + data).hexdigest()
            check(blob == entry['git_blob'], f'upstream Git blob mismatch: {entry["path"]}')
        if 'inventory' in entry:
            check(inventory(data) == entry['inventory'], f'pattern inventory changed: {entry["path"]}')
        return data

    examples = manifest['repository_examples']
    verify_file(examples['license_file'])
    check({case['id'] for case in examples['fixtures']} == {'dress_pencil', 'hoody_mean', 'js_mean_all', 'shirt_mean'}
          and len(examples['fixtures']) == 4, 'expected four distinct upstream examples')
    for fixture in examples['fixtures']:
        check(fixture['local_split'] == 'development', 'invalid example split')
        verify_file(fixture['specification'])

    dataset = manifest['dataset_v2']
    expected_variants = {'default_body', 'random_body'}
    check(len(dataset['designs']) == 10, 'expected ten release designs')
    official_sets = None
    if official_split is not None:
        data = official_split.read_bytes()
        check(sha256(data) == dataset['official_split']['sha256'], 'official split hash mismatch')
        official_sets = {label: set(paths) for label, paths in json.loads(data).items()}

    identifiers = set()
    for design in dataset['designs']:
        design_id = design['id']
        check(design_id not in identifiers, f'duplicate design: {design_id}')
        identifiers.add(design_id)
        check(design['local_split'] == 'development' and design['official_split'] == 'training', f'invalid split: {design_id}')
        check(design['material_id'] in dataset['materials'], f'missing material assignment: {design_id}')
        params = design['design_params']
        check(set(params['archive_members']) == expected_variants, f'missing matched design provenance: {design_id}')
        verify_file(params)
        variants = design['variants']
        check(set(variants) == expected_variants, f'incomplete body pair: {design_id}')
        for variant, record in variants.items():
            check(variant in dataset['archives'], f'missing archive provenance: {design_id}')
            verify_file(record['specification'])
            measured = verify_file(record['body_measurements']).decode('utf-8')
            sample = re.search(r'^  body_sample: ([0-9]+_(?:straight|apart))\s*$', measured, re.MULTILINE)
            valid_body = (not sample and record['body'] == 'mean_all') if variant == 'default_body' else (
                sample is not None and record['body'] == sample[1])
            check(valid_body, f'body mismatch: {design_id}/{variant}')
        split_path = f'{design["batch"]}/default_body/{design_id}'
        check(design['official_split_path'] == split_path, f'invalid split path: {design_id}')
        if official_sets is not None:
            labels = [label for label, paths in official_sets.items() if split_path in paths]
            check(labels == [design['official_split']], f'wrong published split: {split_path}')
    actual_paths = {path.resolve() for path in (root / 'v2').rglob('*') if path.is_file()}
    check(actual_paths == {path for path in file_paths if root / 'v2' in path.parents}, 'untracked or missing v2 files')
    return {'examples': len(examples['fixtures']), 'designs_v2': len(identifiers), 'variants_v2': len(identifiers) * 2,
            'files_verified': len(file_paths), 'official_split_rechecked': official_sets is not None}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--official-split', type=Path, help='optional original ETH split JSON')
    options = parser.parse_args()
    print(json.dumps(verify(official_split=options.official_split), sort_keys=True))
