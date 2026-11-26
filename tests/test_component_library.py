import copy
import json
import unittest
from pathlib import Path

from engineering.component_library import CATALOG
from garment_engine import deserialize
from parametric_design import audit, build


def fixture(collar=False):
    design = json.loads((Path(__file__).parent/'fixtures/component-library/open-top-v1.json').read_text(encoding='utf-8'))
    if collar:
        components=design['components']
        node=next(n for n in components['nodes'] if n['id']=='hood')
        node.update(id='collar',name='Стойка',roles=['collar_stand'])
        row=next(n for n in components['library'] if n['node']=='hood')
        row.update(node='collar',template='collar_stand_v1',roles={'collar':'collar_stand'},parameters={'height_mm':'collar_height_mm'})
        row['hosts']['right_back']['direction']='same'
        row['hosts']['right_front']['direction']='reverse'
        design['parameters']['collar_height_mm']=38
    return design


def profile(chest=920):
    return {'id':'synthetic-'+str(chest),'measurements':{'chest':{'value':chest,'unit':'mm','status':'verified'}}}


def by_role(garment):
    return {p['role']:p for p in garment['pieces']}


def add_cuff(design):
    design['pieces'].append({'role':'cuff_left','name':'Манжета','primitive':{
        'type':'rectangle','width':'p_cuff_left_mm','height':58
    }})
    c=design['components']
    c['nodes'].append({'id':'cuff','name':'Манжета','roles':['cuff_left'],'depends_on':['sleeve_left'],'parameters':['cuff_left_mm']})
    c['interfaces'].extend([{'id':'sleeve_opening','node':'sleeve_left','piece':'sleeve_left','seam':'hem'},
                           {'id':'cuff_opening','node':'cuff','piece':'cuff_left','seam':'top'}])
    c['connections'].append({'id':'cuff_join','a':'sleeve_opening','b':'cuff_opening','direction':'reverse','ease_mm':0,
                             'tolerance_mm':.05,'alignment':[0,.5,1]})


class ComponentLibraryTest(unittest.TestCase):
    def checked(self, design, chest=920, previous=None):
        result=build(profile(chest),design,previous)
        self.assertTrue(result['qa_report']['valid'],result.get('message'))
        return result['garment']

    def test_six_families_fit_two_host_sizes_and_keep_all_real_links(self):
        families=set()
        for chest in (920,1080):
            for collar in (False,True):
                with self.subTest(chest=chest,collar=collar):
                    d=fixture(collar)
                    g=self.checked(d,chest)
                    families.update(i['template'] for i in g['components']['library'])
                    self.assertEqual(len(g['pieces']),11 if collar else 12)
                    self.assertEqual(len(g['sewing_graph']),22 if collar else 23)
                    self.assertEqual(g['pattern_design'],d)
                    self.assertEqual(g['qa_report']['assembly']['component_count'],1)
                    self.assertTrue(all(link['passed'] and abs(link['residual_mm'])<=.05 for link in g['qa_report']['assembly']['links']))
                    self.assertFalse(g['readiness']['sewing_ready'])
                    p=by_role(g)
                    for side in ('left','right'):
                        sleeve=deserialize(p['sleeve_'+side]['seam_contour'])
                        self.assertAlmostEqual(sleeve.segments[0].start.distance(sleeve.segments[1].end),343,places=4)
                        self.assertAlmostEqual(sleeve.segments[3].length(),232,places=4)
                    self.assertEqual(p['patch_pocket']['internal_lines'],[[[115,0],[115,145],[0,145],[0,0]]])
                    self.assertEqual(p['waistband']['internal_line_kinds'],['fold'])
                    self.assertEqual(p['zip_facing_right']['mirror_cut'],True)
                    expected='collar_stand' if collar else 'hood_left'
                    self.assertIn(expected,p)
        self.assertEqual(families,set(CATALOG))

    def test_parameter_revision_recalculates_sleeve_and_dependent_cuff_only(self):
        design=fixture()
        add_cuff(design)
        first=self.checked(design)
        design['parameters']['cuff_left_mm']=247
        revised=self.checked(design,previous=first)
        statuses={n['id']:n['status'] for n in revised['components']['nodes']}
        self.assertEqual({name for name,status in statuses.items() if status=='rebuilt'},{'sleeve_left','cuff'})
        for role,old in by_role(first).items():
            new=by_role(revised)[role]
            self.assertEqual(old['id'],new['id'])
            if role in ('sleeve_left','cuff_left'):
                self.assertNotEqual(old['seam_contour'],new['seam_contour'])
            else:
                for key in ('seam_contour','cut_contour','internal_lines'):
                    self.assertEqual(old[key],new[key])
        cuff_link=next(link for link in revised['qa_report']['assembly']['links'] if link['ends'][1]['role']=='cuff_left')
        self.assertAlmostEqual(cuff_link['ends'][0]['length_mm'],247,places=4)

    def test_upstream_armhole_change_updates_curved_cap_lengths_automatically(self):
        design=fixture()
        before=self.checked(design)
        design['parameters']['armhole_depth_mm']+=14
        after=self.checked(design,previous=before)
        for side in ('left','right'):
            role='sleeve_'+side
            self.assertNotEqual(by_role(before)[role]['seam_contour'][:2],by_role(after)[role]['seam_contour'][:2])
            self.assertEqual(by_role(before)[role]['id'],by_role(after)[role]['id'])

    def test_selective_bridge_update_preserves_eleven_existing_native_ids(self):
        from clo_operations import dispatch
        from tests.test_clo_updates import PropertiesCLO

        design=fixture()
        add_cuff(design)
        api=PropertiesCLO()
        initial=build(profile(),design)
        native=dispatch(initial,api,api)
        self.assertNotIn('error',native)
        design['parameters']['cuff_left_mm']=247
        revision=build(profile(),design,initial['garment'])
        revision.update(previous_pieces=copy.deepcopy(initial['garment']['pieces']),
                        replace_targets=[{'pattern_id':p['clo_pattern_id'],'fingerprint':p['fingerprint']} for p in native['patterns']],
                        confirmed_replacement=True)
        result=dispatch(revision,api,api)
        self.assertNotIn('error',result)
        self.assertEqual(result['update_summary']['reused'],11)
        self.assertEqual(result['update_summary']['replaced'],2)
        stable=[i for i,piece in enumerate(initial['garment']['pieces']) if piece['role'] not in ('cuff_left','sleeve_left')]
        for i in stable:
            self.assertEqual(native['patterns'][i]['clo_pattern_id'],result['patterns'][i]['clo_pattern_id'])

    def test_invalid_input_and_attachment_contracts_fail_closed(self):
        cases=[
            (lambda d:d['parameters'].update(biceps_width_mm=600),'окат не согласуется'),
            (lambda d:d['parameters'].update(cuff_left_mm=400),'низ шире'),
            (lambda d:d['parameters'].update(hood_depth_mm=185),'глубина'),
            (lambda d:d['pieces'][1]['points']['f'].__setitem__(1,'p_body_length_mm-5'),'одинаковой длины'),
            (lambda d:d['pieces'][0]['internal_lines']['pocket_trace'][2].__setitem__(1,390),'прямоугольное П'),
            (lambda d:d['pieces'][0]['internal_lines']['pocket_trace'][3].__setitem__(0,-20),'прямоугольное П'),
            (lambda d:d['pieces'][0]['internal_lines'].update(pocket_trace=[[110,410],[110,610],[5,610],[5,410]]),'выходит за контур'),
            (lambda d:d['components']['library'][0]['hosts']['front'].update(interface='missing'),'внешний интерфейс'),
            (lambda d:d['components']['nodes'][0]['depends_on'].append('sleeve_left'),'цикл'),
        ]
        for mutate,message in cases:
            d=fixture();mutate(d)
            with self.subTest(message=message),self.assertRaisesRegex(ValueError,message):
                build(profile(),d)

    def test_measured_assembly_and_named_internal_line_cannot_be_forged(self):
        actual=self.checked(fixture())
        changed=copy.deepcopy(actual)
        by_role(changed)['front_left']['internal_line_names']['pocket_trace']=1
        report=audit(changed)
        self.assertFalse(report['valid'])
        self.assertTrue(any(row['section']=='internal_line_names' for row in report['issues']))
        changed=copy.deepcopy(actual)
        changed['components']['library'][0]['hosts']['front']['direction']='same'
        self.assertFalse(audit(changed)['valid'])
