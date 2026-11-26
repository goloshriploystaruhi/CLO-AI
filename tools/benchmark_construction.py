"""Offline scale probe. Synthetic independent panels, never a CLO operation."""
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"engine"))
from parametric_design import build


def probe(count):
    roles = ['panel_' + str(i) for i in range(count)]
    design = {'version': 1, 'name': 'Синтетическая проверка масштаба', 'category': 'custom',
              'parameters': {}, 'measurements': [], 'pieces': [
                  {'role': role, 'name': role, 'primitive': {'type': 'rectangle', 'width': 100, 'height': 200}}
                  for role in roles], 'assembly_groups': [[role] for role in roles]}
    start = time.perf_counter()
    try:
        result = build({'id': 'synthetic', 'metadata': {'sex': 'unspecified'}, 'measurements': {}}, design)
        return {'requested': count, 'built': len(result.get('garment', {}).get('pieces', [])),
                'valid': result.get('qa_report', {}).get('valid') is True,
                'milliseconds': round((time.perf_counter() - start) * 1000, 2), 'clo_changed': False}
    except ValueError as error:
        return {'requested': count, 'built': 0, 'valid': False, 'message': str(error),
                'milliseconds': round((time.perf_counter() - start) * 1000, 2), 'clo_changed': False}


if __name__ == '__main__':
    print(json.dumps([probe(n) for n in (1, 16, 64, 65, 1000)], ensure_ascii=True, indent=2))
