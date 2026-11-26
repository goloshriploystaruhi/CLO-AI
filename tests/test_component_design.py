import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import parametric_design as engine


def fixture():
    return json.loads((Path(__file__).parent/'component-design.json').read_text(encoding='utf-8'))


def profile():
    return {'id':'synthetic-components','metadata':{'sex':'female'},'measurements':{}}


class ComponentDesignTests(unittest.TestCase):
    def test_partition_interfaces_and_full_qa(self):
        r=engine.build(profile(),fixture());self.assertTrue(r['qa_report']['valid'],r.get('message'))
        g=r['garment'];self.assertEqual(len(g['pieces']),3);self.assertEqual(len(g['sewing_graph']),1)
        self.assertEqual(g['components']['order'],['body','pocket','sleeve'])
        self.assertTrue(all(n['status']=='rebuilt' for n in g['components']['nodes']))
        self.assertFalse(g['readiness']['sewing_ready'])

    def test_local_edit_reuses_unaffected_geometry_but_uncached_qa_reconstructs_every_piece(self):
        first=engine.build(profile(),fixture())['garment'];d=fixture();d['parameters']['pocket_width_mm']=95
        with patch.object(engine,'contour_for',wraps=engine.contour_for) as construct:
            r=engine.build(profile(),d,first)
        self.assertTrue(r['qa_report']['valid']);self.assertEqual(construct.call_count,4)  # 1 rebuild + 3 independent checks
        second=r['garment'];self.assertEqual([p['id'] for p in first['pieces']],[p['id'] for p in second['pieces']])
        self.assertEqual({n['id']:n['status'] for n in second['components']['nodes']},{'body':'reused','sleeve':'reused','pocket':'rebuilt'})
        for a,b in zip(first['pieces'][:2],second['pieces'][:2]):
            for key in ('seam_contour','cut_contour','seams','grainline'):self.assertEqual(a[key],b[key])

    def test_upstream_and_shared_parameter_changes_invalidate_dependents(self):
        first=engine.build(profile(),fixture())['garment'];d=fixture();d['parameters']['height_mm']=220
        r=engine.build(profile(),d,first);self.assertTrue(r['qa_report']['valid'])
        self.assertTrue(all(n['status']=='rebuilt' for n in r['garment']['components']['nodes']))

    def test_invalid_contracts_fail_closed(self):
        mutations=[lambda d:d['components']['nodes'][0]['depends_on'].append('sleeve'),
                   lambda d:d['components']['nodes'][1]['parameters'].remove('height_mm'),
                   lambda d:d['components']['nodes'][1]['roles'].append('body'),
                   lambda d:d['components']['interfaces'][0].update(seam='missing'),
                   lambda d:d['components']['interfaces'][0].update(node='sleeve'),
                   lambda d:d['components']['connections'][0].update(direction='invented'),
                   lambda d:d['components']['connections'][0].update(alignment=[0,.8,.2,1]),
                   lambda d:d['pieces'][1]['primitive'].update(height=100)]
        for change in mutations:
            d=fixture();change(d)
            with self.subTest(change=change),self.assertRaises(ValueError):engine.build(profile(),d)

    def test_cache_and_metadata_tampering_cannot_bypass_independent_reconstruction(self):
        g=engine.build(profile(),fixture())['garment'];g['components']['nodes'][0]['name']='Подмена'
        self.assertFalse(engine.audit(g)['valid'])
        g=engine.build(profile(),fixture())['garment']
        for key in ('seam_contour','cut_contour'):
            for segment in g['pieces'][0][key]:
                for point in ('start','end','c1','c2'):
                    if segment.get(point):segment[point][0]+=10
        result=engine.build(profile(),fixture(),g)
        self.assertTrue(result['qa_blocked']);self.assertFalse(result['qa_report']['valid'])

    def test_legacy_designs_do_not_gain_composite_metadata(self):
        d=fixture();d.pop('components');d['relations']=[{'a':{'piece':'body','seam':'right'},'b':{'piece':'sleeve','seam':'left'}}]
        r=engine.build(profile(),d);self.assertTrue(r['qa_report']['valid']);self.assertNotIn('components',r['garment'])

    def test_interrupted_large_build_reuses_completed_nodes_and_verifies_all_global_seams(self):
        from engineering.component_cache import ComponentCache
        count, stop = 24, 6
        ids = ['panel_{:02d}'.format(i) for i in range(count)]
        design = {'version': 1, 'name': 'Стенд возобновления', 'category': 'custom', 'parameters': {},
                  'measurements': [], 'pieces': [
                     {'role': role, 'name': role, 'translate': [i*120,0],
                      'primitive': {'type': 'rectangle', 'width': 100, 'height': 180}} for i,role in enumerate(ids)],
                  'components': {'version': 1, 'nodes': [
                     {'id': role, 'name': role, 'roles': [role], 'parameters': [],
                      'depends_on': [ids[0]] if i else []} for i,role in enumerate(ids)],
                     'interfaces': [{'id': role+'_'+side, 'node': role, 'piece': role, 'seam': side}
                                    for role in ids for side in ('left','right')],
                     'connections': [{'id':'join_'+str(i),'a':a+'_right','b':b+'_left','direction':'reverse',
                                      'ease_mm':0,'tolerance_mm':.1,'alignment':[0,.5,1]}
                                     for i,(a,b) in enumerate(zip(ids,ids[1:]))]}}
        original = engine.contour_for
        drafted = []
        def interrupt(spec, env):
            if len(drafted) == stop:
                raise KeyboardInterrupt
            drafted.append(spec['role'])
            return original(spec, env)

        with tempfile.TemporaryDirectory() as folder:
            location = Path(folder)/'component-calculations'
            with patch.object(engine, 'contour_for', side_effect=interrupt), self.assertRaises(KeyboardInterrupt):
                engine.build(profile(), design, component_cache=ComponentCache(location))
            self.assertEqual(len(list(location.glob('*.json'))), stop)
            with patch.object(engine, 'contour_for', wraps=original) as reconstruct:
                resumed = engine.build(profile(), design, component_cache=ComponentCache(location))
            self.assertEqual(reconstruct.call_count, count*2-stop)
            proof = resumed['qa_report']['construction_manifest']
            self.assertTrue(proof['complete'])
            self.assertEqual(proof['node_order'], ids)
            self.assertEqual(sum(row['status']=='reused' for row in proof['nodes']), stop)
            self.assertEqual(len(proof['cross_node_seams']), count-1)
            self.assertTrue(all(row['passed'] for row in proof['cross_node_seams']))
            self.assertEqual(proof['declared_seams'], proof['checked_seams'])
            self.assertEqual(proof['quality_fingerprint'], engine.build(profile(),design)['qa_report']['quality']['quality_fingerprint'])
            invalid = copy.deepcopy(design)
            invalid['components']['connections'][-1]['ease_mm'] = 5
            with self.assertRaises(ValueError):
                engine.build(profile(), invalid, component_cache=ComponentCache(location))

    def test_disk_checkpoint_corruption_forces_reconstruction(self):
        from engineering.component_cache import ComponentCache
        with tempfile.TemporaryDirectory() as folder:
            location = Path(folder)/'component-calculations'
            first = engine.build(profile(), fixture(), component_cache=ComponentCache(location))
            signature = first['garment']['components']['nodes'][0]['signature']
            (location/(signature+'.json')).write_text('{', encoding='ascii')
            resumed = engine.build(profile(), fixture(), component_cache=ComponentCache(location))
            self.assertTrue(resumed['qa_report']['valid'])
            self.assertEqual({row['id']:row['status'] for row in resumed['garment']['components']['nodes']},
                             {'body':'rebuilt','pocket':'reused','sleeve':'reused'})
            self.assertFalse(engine.audit(resumed['garment'], reconstruct=False)['construction_manifest']['complete'])

    def test_cache_signature_is_not_a_certificate_or_a_portability_requirement(self):
        g=engine.build(profile(),fixture())['garment'];g['components']['nodes'][0]['signature']='other-installed-source'
        self.assertTrue(engine.audit(g)['valid'])
        second=engine.build(profile(),fixture(),g);self.assertTrue(second['qa_report']['valid'])
        self.assertEqual(second['garment']['components']['nodes'][0]['status'],'rebuilt')

    def test_native_selective_update_preserves_other_piece_ids_and_can_restore_previous_geometry(self):
        from tests.test_clo_updates import PropertiesCLO
        from clo_operations import dispatch
        api=PropertiesCLO();first=engine.build(profile(),fixture());result=dispatch(first,api,api)
        def job_for(d,old,native):
            job=engine.build(profile(),d,old['garment'])
            job.update(previous_pieces=copy.deepcopy(old['garment']['pieces']),
                       replace_targets=[{'pattern_id':p['clo_pattern_id'],'fingerprint':p['fingerprint']} for p in native['patterns']],confirmed_replacement=True)
            return job
        d=fixture();d['parameters']['pocket_width_mm']=95;second=job_for(d,first,result);updated=dispatch(second,api,api)
        self.assertEqual(updated['update_summary']['reused'],2);self.assertEqual(updated['update_summary']['replaced'],1)
        for i in (0,1): self.assertEqual(result['patterns'][i]['clo_pattern_id'],updated['patterns'][i]['clo_pattern_id'])
        self.assertEqual(api.GetPatternCount(),3)
        restored=dispatch(job_for(fixture(),second,updated),api,api)
        self.assertEqual(restored['update_summary']['reused'],2);self.assertEqual(api.GetPatternCount(),3)
