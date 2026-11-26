"""Convert and audit every GarmentCode development fixture in the frozen corpus."""

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"engine"))
from garmentcode_adapter import UnsupportedPattern, convert, read_specification
from tools.garmentcode_geometry_audit import audit
from tools.verify_garmentcode_corpus import ROOT


def cases(manifest):
    examples = manifest['repository_examples']
    for row in examples['fixtures']:
        yield row['id'], row['specification'], {
            'dataset': examples['project'], 'version': examples['commit'],
            'license': examples['license'], 'split': row['local_split'],
            'body': row['body'], 'material': row['material'],
        }
    dataset = manifest['dataset_v2']
    for design in dataset['designs']:
        for variant, row in design['variants'].items():
            yield f'{design["id"]}__{variant}', row['specification'], {
                'dataset': dataset['title'], 'version': dataset['release'], 'doi': dataset['doi'],
                'license': dataset['license'], 'split': design['local_split'],
                'official_split': design['official_split'], 'official_split_path': design['official_split_path'],
                'batch': design['batch'], 'variant': variant, 'body': row['body'],
                'material': dataset['materials'][design['material_id']],
                'design_parameters_fixture': design['design_params'],
                'body_measurements_fixture': row['body_measurements'],
                'archive': dataset['archives'][variant],
            }


def run(root=ROOT, artifacts=None):
    root = root.resolve()
    source_manifest = (root / 'manifest.json').read_bytes()
    records = []
    seen = set()
    for identity, entry, provenance in cases(json.loads(source_manifest)):
        if not re.fullmatch(r'[A-Za-z0-9_]{1,128}', identity) or identity in seen:
            raise ValueError(f'invalid or duplicate case ID: {identity}')
        seen.add(identity)
        path = (root / entry['path']).resolve()
        if root not in path.parents:
            raise ValueError(f'path outside corpus: {entry["path"]}')
        record = {'id': identity, 'input': entry['path'], 'source_sha256': entry['sha256']}
        try:
            source, digest = read_specification(path, entry['sha256'])
            result = convert(source)
            metrics = audit(source, result)
            result['provenance'] = {**provenance, 'id': identity, 'specification_fixture': entry, 'source_sha256': digest}
        except UnsupportedPattern as error:
            record.update(status='unsupported', reason=str(error))
        except (ValueError, KeyError, TypeError, OSError, ArithmeticError, RecursionError) as error:
            record.update(status='failed', reason=str(error))
        else:
            record.update(status='supported', metrics=metrics)
            if artifacts is not None:
                target = artifacts / (identity + '.json')
                with target.open('x', encoding='utf-8') as file:
                    json.dump(result, file, ensure_ascii=False, indent=2, allow_nan=False)
                    file.write('\n')
        records.append(record)
    counts = Counter(row['status'] for row in records)
    metrics = [row['metrics'] for row in records if row['status'] == 'supported']
    totals = {key: sum(item[key] for item in metrics)
              for key in ('panels', 'source_edges', 'segments', 'stitches', 'circle_edges', 'right_wrong')}
    maxima = {key: max(item[key] for item in metrics) if metrics else None
              for key in ('max_point_error_mm', 'max_edge_length_error_mm', 'max_panel_perimeter_error_mm',
                          'max_signed_area_error_mm2', 'max_source_stitch_delta_mm')}
    return {'version': 1, 'kind': 'static_dataset_fixture', 'manifest_sha256': hashlib.sha256(source_manifest).hexdigest(),
            'total': len(records), 'counts': {key: counts[key] for key in ('supported', 'unsupported', 'failed')},
            'totals': totals, 'maxima': maxima, 'cases': records}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--report', type=Path)
    parser.add_argument('--artifacts', type=Path, help='new directory for complete converted fixtures')
    options = parser.parse_args()
    if options.artifacts is not None:
        options.artifacts.mkdir(parents=True, exist_ok=False)
    summary = run(artifacts=options.artifacts)
    if options.report is not None:
        with options.report.open('x', encoding='utf-8') as file:
            json.dump(summary, file, ensure_ascii=False, indent=2, allow_nan=False)
            file.write('\n')
    print(json.dumps({key: value for key, value in summary.items() if key != 'cases'}, sort_keys=True))
    sys.exit(1 if summary['counts']['failed'] else 0)
