import copy
import json
import unittest
from pathlib import Path

from contour_engine import Contour, Point
from engineering.production import offset_profile
from garment_engine import deserialize
from parametric_design import audit, build


PROFILE={'id':'synthetic-production','measurements':{}}


def fixture():
    return json.loads((Path(__file__).parent/'fixtures/production/centered-zip-skirt-v1.json').read_text(encoding='utf-8'))


def rectangle():
    return {'version':1,'name':'Fold test','category':'custom','measurements':[],'parameters':{},
            'pieces':[{'role':'panel','name':'Panel','primitive':{'type':'rectangle','width':120,'height':200}}],
            'production':{'version':1,'pieces':{'panel':{'cut':{'mode':'on_fold','quantity':1,'seam':'left'}}},
                          'instructions':['Совместите левый срез со сгибом ткани.']}}


class ProductionTests(unittest.TestCase):
    def checked(self, design, previous=None):
        result=build(PROFILE,design,previous)
        self.assertTrue(result['qa_report']['valid'],result.get('message'))
        return result['garment']

    def test_variable_collinear_joint_keeps_both_actual_widths(self):
        seam=Contour.polygon([(0,0),(50,0),(100,0),(100,100),(0,100)])
        cut=offset_profile(seam,[10,15,7,9,10],[])
        points={segment.start for segment in cut.segments}
        self.assertIn(Point(50,-10),points)
        self.assertIn(Point(50,-15),points)
        c=offset_profile(seam,[10,15,7,9,10],[2])
        self.assertNotIn(Point(107,-15),{seg.start for seg in c.segments})
        self.assertIn(Point(100,-15),{seg.start for seg in c.segments})

    def test_fold_is_zero_width_and_has_an_explicit_cutting_instruction(self):
        d=rectangle()
        g=self.checked(d)
        panel,=g['pieces']
        self.assertEqual(panel['production']['allowance_by_segment_mm'],[10,10,10,0])
        self.assertEqual(min(s.start.x for s in deserialize(panel['cut_contour']).segments),0)
        self.assertEqual(panel['production']['guides'][0]['kind'],'cut_fold')
        d['production']['pieces']['panel']['cut']={'mode':'mirror_pair','quantity':2}
        revised=self.checked(d,g)
        self.assertEqual(panel['id'],revised['pieces'][0]['id'])
        self.assertEqual(revised['pieces'][0]['cut_quantity'],2)

    def test_skirt_includes_facing_bevels_notches_hem_and_two_zip_stops(self):
        g=self.checked(fixture())
        self.assertEqual(len(g['pieces']),4)
        self.assertEqual(len(g['sewing_graph']),5)
        front,face,back,_=g['pieces']
        for panel in (front,back):
            tech=panel['production']
            self.assertEqual(tech['allowance_by_segment_mm'],[10,15,15,37,10,10])
            self.assertEqual(tech['guides'][1]['points'][0][1],638)
            self.assertEqual(max(s.start.y for s in deserialize(panel['cut_contour']).segments),647)
            single,double,top,bottom=tech['marks']
            self.assertEqual((len(single['strokes']),len(double['strokes'])),(1,2))
            self.assertAlmostEqual(Point(*top['point']).distance(Point(*bottom['point'])),180,places=5)
        self.assertEqual(face['production']['bevel'],[0])
        self.assertEqual(len(face['cut_contour']),5)
        self.assertFalse(g['production_plan']['expert_verified'])
        self.assertFalse(g['readiness']['sewing_ready'])

    def test_parameter_revision_recalculates_hem_and_zipper_without_moving_ids(self):
        design=fixture()
        first=self.checked(design)
        design['parameters'].update(hem_mm=32,zipper_mm=200)
        after=self.checked(design,first)
        self.assertEqual([p['id'] for p in first['pieces']],[p['id'] for p in after['pieces']])
        self.assertEqual(after['pieces'][0]['production']['allowance_by_segment_mm'][3],41)
        self.assertEqual(after['production_plan']['closures'][0]['zipper_mm'],200)

    def test_rejects_bad_fold_hem_zipper_and_overlapping_widths(self):
        fold=rectangle()
        fold['pieces'][0]['grainline']=[[10,30],[90,30]]
        with self.assertRaisesRegex(ValueError,'Долевая'):
            build(PROFILE,fold)
        cases=[
            (lambda d:d['production']['pieces'].pop('back'),'каждой итоговой'),
            (lambda d:d['production']['pieces']['front']['allowances'].update(hem=25),'только глубиной'),
            (lambda d:d['production']['pieces']['front']['allowances'].update(left=15,left_lower=10),'дважды'),
            (lambda d:d['production']['pieces']['front']['hem'].update(seam='left_upper'),'касательная'),
            (lambda d:d['production']['closures'][0].update(zipper_mm=175),'длина открытия'),
            (lambda d:d['production']['closures'][0]['facings']['a'].update(upper='end'),'соединяться с верхом'),
        ]
        for change,message in cases:
            d=fixture();change(d)
            with self.subTest(message=message),self.assertRaisesRegex(ValueError,message):
                build(PROFILE,d)

    def test_production_replay_detects_forged_positions_and_opening(self):
        g=self.checked(fixture())
        changed=copy.deepcopy(g)
        changed['pieces'][0]['production']['marks'][2]['point'][1]+=2
        changed['production_plan']['closures'][0]['top_gap_mm']=7
        result=audit(changed)
        self.assertFalse(result['valid'])
        self.assertTrue(any(row['code']=='DESIGN_PRODUCTION' for row in result['issues']))
        self.assertTrue(any(row['section']=='production' for row in result['issues']))
