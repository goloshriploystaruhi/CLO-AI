import copy
import math
import unittest

from engineering.modeling import area
from garment_engine import deserialize
from parametric_design import audit, build, describe


PROFILE = {'id': 'synthetic', 'measurements': {}}
DETAILS = [{'role': 'first', 'name': 'First'}, {'role': 'second', 'name': 'Second'}]


def rectangle(role='base', width=220, height=200):
    return {'role': role, 'name': role, 'primitive': {'type': 'rectangle', 'width': width, 'height': height}}


def anchor(segment, t=.5):
    return {'segment': segment, 't': t}


def base(step, pieces=None):
    return {'version': 1, 'name': 'Modeling fixture', 'category': 'custom', 'parameters': {}, 'measurements': [],
            'pieces': pieces or [rectangle()], 'seam_allowance_mm': 5, 'modeling': [step]}


def notch():
    points = [[0,0],[90,0],[110,80],[130,0],[220,0],[220,200],[0,200]]
    ids = ['p'+str(i) for i in range(len(points))]
    return {'role':'base','name':'Dart', 'points':dict(zip(ids,points)),
            'segments':[{'type':'line','name':'edge_'+str(i),'from':a,'to':b}
                        for i,(a,b) in enumerate(zip(ids,ids[1:]+ids[:1]))]}


def shape(piece):
    return deserialize(piece['seam_contour'])


class PatternModelingTest(unittest.TestCase):
    def garment(self, design, previous=None):
        result = build(PROFILE, design, previous)
        self.assertTrue(result['qa_report']['valid'], result.get('message'))
        return result['garment']

    def test_split_and_princess_preserve_area_and_pair_the_actual_cut(self):
        for kind in ('split','princess_seam'):
            with self.subTest(kind=kind):
                step = {'type':kind, 'piece':'base','at':[anchor(0),anchor(2)],'outputs':DETAILS}
                if kind=='princess_seam':
                    step['controls'] = [[150,65],[145,140]]
                design = base(step)
                design['assembly_groups'] = [['first','second']]
                design['checks'] = [{'piece':'first','metric':'seam_length','seam':'top','expected':110}]
                g = self.garment(design)
                a,b = g['pieces']
                self.assertAlmostEqual(area(shape(a))+area(shape(b)),44000,places=7)
                edge, = g['sewing_graph']
                seam_a, = a['seams']['modeling_join']
                seam_b, = b['seams']['modeling_join']
                self.assertEqual(shape(a).segments[seam_a], shape(b).segments[seam_b].reversed())
                self.assertEqual(shape(a).segments[seam_a].c1 is not None,kind=='princess_seam')
                self.assertEqual((edge['a']['segments'],edge['b']['segments'],edge['direction']),([seam_a],[seam_b],'reverse'))
                self.assertTrue(g['qa_report']['assembly']['links'][0]['passed'])

    def test_merge_aligns_rotated_edges_and_keeps_other_seams(self):
        step={'type':'merge','pieces':['a','b'],'seams':['right','top'],'output':{'role':'merged','name':'Merged'}}
        g=self.garment(base(step,[rectangle('a',100),rectangle('b',200,120)]))
        p,=g['pieces']
        self.assertAlmostEqual(area(shape(p)),44000,places=7)
        self.assertIn('a_top',p['seams'])
        self.assertIn('b_right',p['seams'])
        self.assertNotIn('a_right',p['seams'])
        self.assertNotIn('b_top',p['seams'])
        self.assertEqual(g['sewing_graph'],[])

    def test_split_subdivides_source_curves_without_flattening_them(self):
        source={'role':'base','name':'Sector','primitive':{'type':'annular_sector','inner_radius':90,'width':50,'angle_deg':180}}
        d=base({'type':'split','piece':'base','at':[anchor(0),anchor(4)],'outputs':DETAILS},[source])
        g=self.garment(d)
        p,q=g['pieces']
        size=lambda piece,name:sum(shape(piece).segments[i].length(.0001) for i in piece['seams'][name])
        original=copy.deepcopy(d)
        del original['modeling']
        before=self.garment(original)['pieces'][0]
        for seam in ('waist','hem'):
            self.assertAlmostEqual(size(p,seam)+size(q,seam),size(before,seam),places=4)
        self.assertAlmostEqual(area(shape(p))+area(shape(q)),area(shape(before)),places=7)
        self.assertTrue(all(any(s.c1 for s in shape(piece).segments) for piece in (p,q)))

    def test_spread_preserves_hinge_and_only_adds_the_opening_wedge(self):
        step={'type':'slash_spread','piece':'base','at':[anchor(0),anchor(2)],'angle_deg':12}
        g=self.garment(base(step))
        p,=g['pieces']
        self.assertAlmostEqual(area(shape(p))-44000,200**2*math.sin(math.radians(12))/2)
        self.assertAlmostEqual(g['modeling_results'][0]['opening_mm'],400*math.sin(math.radians(6)))
        self.assertTrue(any(s.start.x==110 and s.start.y==200 for s in shape(p).segments))

    def test_dart_transfer_preserves_angular_intake_and_equal_legs(self):
        step={'type':'transfer_dart','piece':'base','dart_segment':1,'target':anchor(4)}
        g=self.garment(base(step,[notch()]))
        p,=g['pieces']
        alpha=2*math.atan2(20,80)
        moved=g['modeling_results'][0]
        self.assertAlmostEqual(moved['angle_deg'],math.degrees(alpha))
        a,b=p['internal_lines']
        self.assertEqual(a[1],b[1])
        self.assertAlmostEqual(math.dist(*a),math.dist(*b))
        self.assertAlmostEqual(math.dist(a[0],b[0]),2*math.dist(*a)*math.sin(alpha/2))
        self.assertEqual(p['internal_line_kinds'],['dart_leg','dart_leg'])
        self.assertNotIn('edge_1',p['seams'])
        self.assertNotIn('edge_2',p['seams'])

    def test_princess_seam_absorbs_both_original_dart_legs(self):
        step={'type':'princess_seam','piece':'base','dart_segment':1,
              'at':[anchor(4),anchor(2,0)],'outputs':DETAILS,'controls':[[185,100],[146,90]]}
        g=self.garment(base(step,[notch()]))
        a,b=g['pieces']
        self.assertAlmostEqual(area(shape(a))+area(shape(b)),44000-1600,places=7)
        edge,=g['sewing_graph']
        left,curve_a=[shape(a).segments[i] for i in edge['a']['segments']]
        curve_b,right=[shape(b).segments[i] for i in edge['b']['segments']]
        self.assertEqual(curve_a,curve_b.reversed())
        self.assertAlmostEqual(left.length(),right.length())
        self.assertNotEqual(left.reversed(),right)
        self.assertAlmostEqual(g['modeling_results'][0]['dart_intake_angle_deg'],math.degrees(2*math.atan2(20,80)))
        self.assertTrue(g['qa_report']['assembly']['links'][0]['passed'])
        step['at'][1]['t']=.1
        with self.assertRaisesRegex(ValueError,'вершине'):
            build(PROFILE,base(step,[notch()]))

    def test_pleat_recalculates_guides_and_preserves_another_piece_on_revision(self):
        step={'type':'knife_pleat','piece':'base','at':[anchor(0),anchor(2)],'depth_mm':'p_depth'}
        d=base(step,[rectangle(),rectangle('other',60,90)])
        d['assembly_groups']=[['base'],['other']]
        d['parameters']={'depth':16}
        old=self.garment(d)
        d['parameters']['depth']=21
        revised=self.garment(d,old)
        old_by_role={p['role']:p for p in old['pieces']}
        new_by_role={p['role']:p for p in revised['pieces']}
        self.assertEqual(old_by_role['other'],new_by_role['other'])
        p=new_by_role['base']
        self.assertEqual(old_by_role['base']['id'],p['id'])
        self.assertAlmostEqual(area(shape(p)),(220+2*21)*200)
        self.assertEqual(p['internal_line_kinds'],['pleat_placement','fold','pleat_placement'])
        self.assertAlmostEqual(p['internal_lines'][2][0][0]-p['internal_lines'][0][0][0],42)
        tampered=copy.deepcopy(revised)
        tampered['modeling_results'][0]['takeup_mm']=99
        tampered['pieces'][1]['internal_line_kinds']=['fold']*3
        issues=audit(tampered)['issues']
        self.assertIn('DESIGN_MODELING',{i['code'] for i in issues})
        self.assertTrue(any(i['section']=='internal_line_kinds' for i in issues))

    def test_rejects_bad_geometry_ranges_and_duplicate_consumption(self):
        crooked=notch()
        crooked['points']['p3'][0]=140
        cases=[
            base({'type':'split','piece':'base','at':[anchor(0,.1),anchor(0,.9)],'outputs':DETAILS}),
            base({'type':'princess_seam','piece':'base','at':[anchor(0),anchor(2)],'outputs':DETAILS,'controls':[[-500,60],[-500,140]]}),
            base({'type':'merge','pieces':['a','b'],'seams':['right','left'],'output':{'role':'out','name':'Out'}},[rectangle('a'),rectangle('b',120,180)]),
            base({'type':'slash_spread','piece':'base','at':[anchor(0),anchor(2)],'angle_deg':46}),
            base({'type':'knife_pleat','piece':'base','at':[anchor(0,.2),anchor(2,.2)],'depth_mm':16}),
            base({'type':'knife_pleat','piece':'base','at':[anchor(0),anchor(2)],'depth_mm':81}),
            base({'type':'transfer_dart','piece':'base','dart_segment':1,'target':anchor(4)},[crooked]),
            base({'type':'transfer_dart','piece':'base','dart_segment':1,'target':anchor(1)},[notch()]),
        ]
        duplicated=base({'type':'slash_spread','piece':'base','at':[anchor(0),anchor(2)],'angle_deg':12})
        duplicated['modeling'].append(duplicated['modeling'][0])
        cases.append(duplicated)
        for design in cases:
            with self.subTest(step=design['modeling'][0]),self.assertRaises(ValueError):
                build(PROFILE,design)

    def test_operation_capabilities_match_builder(self):
        catalog=describe()
        self.assertIn('modeling',catalog['schema']['design']['allowed'])
        self.assertEqual({key for key,row in catalog['modeling'].items() if isinstance(row,dict)},
                         {'split','princess_seam','merge','slash_spread','transfer_dart','knife_pleat'})
