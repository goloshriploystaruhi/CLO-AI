"""Read-only component planning against the real registered jacket constructor.

Synthetic profile only. No rewrite of the jacket and no CLO calls.
"""
import json
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"engine"))
from tools.qa_scenarios import fixture
from engineering.pipeline import build
from reference_constructors import JACKET


def audit():
    profile,parameters=fixture(JACKET);result=build(JACKET,profile,parameters)
    if not result.get('qa_report',{}).get('valid'):raise ValueError('Исходная куртка не прошла QA')
    g=result['garment'];groups={}
    for piece in g['pieces']:
        role=piece['role']
        if role in ('back','front_right','front_left'):node='body'
        elif role.startswith('sleeve_'):node=role
        elif role.startswith('cuff_'):node='cuffs'
        elif role.startswith('collar_'):node='collar'
        elif role.startswith('zip_facing_'):node='closure'
        elif role.startswith('hem_facing_'):node='hem_facings'
        elif role.startswith('hand_pocket_left_'):node='hand_pocket_left'
        elif role.startswith('hand_pocket_right_'):node='hand_pocket_right'
        elif role.startswith('chest_pocket_'):node='chest_pocket'
        else:raise ValueError('Неизвестное назначение детали: '+role)
        groups.setdefault(node,[]).append(role)
    used=Counter((e['piece'],i) for r in g['sewing_graph'] for e in (r['a'],r['b']) for i in e.get('segments',[]))
    return {'method':JACKET,'profile':'synthetic-qa','piece_count':len(g['pieces']),'node_count':len(groups),'proposed_groups':groups,
            'source_qa_valid':True,'conversion_completed':False,'clo_changed':False,'fit_verified':False,'sewing_ready':False,
            'internal_line_connections':sum('internal_line' in r['a'] or 'internal_line' in r['b'] for r in g['sewing_graph']),
            'multi_connection_segments':[{'piece':g['pieces'][i]['role'],'segment':segment,'uses':count} for (i,segment),count in used.items() if count>1],
            'seams':[{'roles':[e['role'] for e in link['ends']],'lengths_mm':[e['length_mm'] for e in link['ends']],
                      'ease_mm':link['ease_mm'],'residual_mm':link['residual_mm'],'passed':link['passed']} for link in result['qa_report']['assembly']['links']],
            'next_contracts':['Именованные интерфейсы по внутренним линиям','Явные многослойные соединения без ослабления проверки случайного двойного использования среза',
                              'Отдельная методика подкладки и составного рукава; копирование внешней оболочки не считается её реализацией']}


if __name__=='__main__':print(json.dumps(audit(),ensure_ascii=True,indent=2))
