import copy
import json
import math
import unittest
from pathlib import Path

from parametric_design import audit, build
from patternmaking_recipes import catalog, make_recipe


FIXTURE=Path(__file__).parent/'fixtures/individual/reference-shapes-v1.json'
SKIRT='individual_skirt_v1'
TORSO='individual_sleeveless_v1'
QUARTERS=(('front','left'),('front','right'),('back','left'),('back','right'))


def examples():
    return json.loads(FIXTURE.read_text(encoding='utf-8'))['examples']


def raw_segment(piece,name):
    indices=piece['seams'][name]
    assert len(indices)==1
    return piece['seam_contour'][indices[0]]


def independent_length(edge):
    """Composite Simpson integration on the emitted controls."""
    a,d=edge['start'],edge['end']
    if 'c1' not in edge:
        return math.dist(a,d)
    b,c=edge['c1'],edge['c2']
    def speed(t):
        u=1-t
        return math.hypot(*(3*(u*u*(y-x)+2*u*t*(z-y)+t*t*(w-z)) for x,y,z,w in zip(a,b,c,d)))
    n=256
    return (speed(0)+speed(1)+sum((4 if i%2 else 2)*speed(i/n) for i in range(1,n)))/(3*n)


class IndividualFoundationsTests(unittest.TestCase):
    def checked(self,profile,key,overrides=None,previous=None):
        result=build(profile,make_recipe(key,overrides),previous)
        self.assertTrue(result['qa_report']['valid'],result.get('message'))
        self.assertFalse(result['garment']['readiness']['fit_verified'])
        return result['garment']

    def test_six_reference_builds_against_independently_measured_output(self):
        for case in examples().values():
            profile=case['profile'];target=case['targets']
            for key in (SKIRT,TORSO):
                with self.subTest(case=profile['id'],recipe=key):
                    g=self.checked(profile,key)
                    pieces={p['role']:p for p in g['pieces']}
                    for index,(region,side) in enumerate(QUARTERS):
                        if key==SKIRT:
                            piece=pieces['front' if region=='front' else 'back_'+side]
                            prefix=side+'_' if region=='front' else ''
                            reverse=region=='front' and side=='left'
                            hip=raw_segment(piece,prefix+'side_lower')['end' if reverse else 'start']
                            waist=raw_segment(piece,prefix+'side_upper')['end' if reverse else 'start']
                            center=raw_segment(piece,prefix+'waist_0')['end' if reverse else 'start']
                            side_i=0 if side=='left' else 1
                            self.assertAlmostEqual(abs(hip[0]),target['skirt_hip'][index],places=5)
                            self.assertAlmostEqual(hip[1]-waist[1],target['skirt_waist_heights'][2+side_i],places=5)
                            self.assertAlmostEqual(hip[1]-center[1],target['skirt_waist_heights'][region=='back'],places=5)
                            waist_length=sum(independent_length(raw_segment(piece,name)) for name in piece['seams'] if name.startswith(prefix+'waist_'))
                            self.assertAlmostEqual(waist_length,target['skirt_waist'][index],places=5)
                        else:
                            piece=pieces[region]
                            shoulder=raw_segment(piece,'shoulder_'+side);outer=raw_segment(piece,'side_'+side)
                            start,end=('end','start') if side=='left' else ('start','end')
                            neck,tip=shoulder[start],shoulder[end];armpit,waist=outer[start],outer[end]
                            side_i=0 if side=='left' else 1
                            self.assertAlmostEqual(waist[1]-neck[1],target['torso_balance'][index],places=6)
                            self.assertAlmostEqual(abs(armpit[0]),target['torso_chest'][index],places=6)
                            self.assertAlmostEqual(abs(waist[0]),target['torso_waist'][index],places=6)
                            self.assertAlmostEqual(math.degrees(math.atan2(tip[1]-neck[1],abs(tip[0]-neck[0]))),target['slope_degrees'][side_i],places=6)
                            self.assertAlmostEqual(independent_length(shoulder),target['shoulder_mm'][side_i],places=6)
                            self.assertAlmostEqual(independent_length(outer),target['torso_side_mm'][side_i],places=6)
                    self.assertTrue(all(link['passed'] for link in g['qa_report']['assembly']['links']))

    def test_same_total_girths_and_demographics_do_not_mask_body_distribution(self):
        a,b,c=[examples()[key]['profile'] for key in ('level','anterior','asymmetric')]
        for kind in ('waist','hip','chest'):
            sums=[sum(e['value'] for k,e in x['measurements'].items() if k.startswith(kind+'_arc_')) for x in (a,b,c)]
            self.assertEqual(len(set(sums)),1)
        for key in (SKIRT,TORSO):
            ga,gb=self.checked(a,key),self.checked(b,key)
            self.assertNotEqual(ga['pieces'][0]['seam_contour'],gb['pieces'][0]['seam_contour'])
            other=copy.deepcopy(a)
            other.update(name='Произвольное имя',metadata={'sex':'male','posture':'forward'})
            self.assertEqual(ga['pieces'][0]['seam_contour'],self.checked(other,key)['pieces'][0]['seam_contour'])

    def test_missing_and_inferred_measurements_are_never_filled_from_total_or_other_side(self):
        p=examples()['asymmetric']['profile']
        left='shoulder_slope_left';right='shoulder_slope_right';waist='waist_arc_front_left'
        del p['measurements'][right]
        p['measurements'][left]['source']='estimated'
        p['measurements'][waist]['status']='disputed'
        p['measurements']['shoulder_slope']={'value':18,'unit':'deg','status':'verified'}
        p['measurements']['waist']={'value':780,'unit':'mm','status':'verified'}
        original=copy.deepcopy(p)
        result=build(p,make_recipe(TORSO))
        self.assertNotIn('garment',result)
        self.assertEqual(result['needs_input']['missing_measurements'],[right])
        self.assertEqual(result['needs_input']['inferred_measurements'],[left])
        self.assertEqual(result['needs_input']['disputed_measurements'],[waist])
        self.assertEqual(p,original)

    def test_convert_units_and_recompute_only_changed_anchors_with_stable_identity(self):
        p=examples()['asymmetric']['profile']
        v=p['measurements']['torso_balance_front_right'];v.update(value=v['value']/10,unit='cm')
        before=self.checked(p,TORSO)
        self.assertEqual(before['measurement_snapshot']['torso_balance_front_right']['value'],466)
        p['measurements']['shoulder_slope_left']['value']=7
        after=self.checked(p,TORSO,previous=before)
        for old,new in zip(before['pieces'],after['pieces']):
            self.assertEqual(old['id'],new['id'])
            self.assertNotEqual(raw_segment(old,'shoulder_left'),raw_segment(new,'shoulder_left'))
            for seam in ('shoulder_right','waist_right','side_right'):
                self.assertEqual(raw_segment(old,seam),raw_segment(new,seam))

    def test_invalid_balance_units_and_forged_evidence_fail_closed(self):
        p=examples()['level']['profile']
        p['measurements']['shoulder_slope_left']['unit']='mm'
        with self.assertRaisesRegex(ValueError,'неверная размерность'):
            build(p,make_recipe(TORSO))
        p=examples()['level']['profile']
        p['measurements']['hip_balance_front']['value']=300
        with self.assertRaisesRegex(ValueError,'Разница высот'):
            build(p,make_recipe(SKIRT))
        g=self.checked(examples()['anterior']['profile'],TORSO)
        g['recipe_details']['quarters'][0]['balance_mm']+=10
        self.assertTrue(any(i['code']=='RECIPE_DETAILS' for i in audit(g)['issues']))
        self.assertTrue({SKIRT,TORSO}<={row['id'] for row in catalog()})
