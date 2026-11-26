import unittest
from tools.audit_jacket_components import audit


class JacketComponentAuditTests(unittest.TestCase):
    def test_real_constructor_is_audited_without_losing_unsupported_sewing_semantics(self):
        report=audit()
        self.assertEqual(report['piece_count'],24);self.assertEqual(report['node_count'],10)
        self.assertEqual(report['internal_line_connections'],9);self.assertEqual(len(report['multi_connection_segments']),5)
        self.assertEqual(len(report['seams']),38);self.assertTrue(all(s['passed'] for s in report['seams']))
        roles=[r for group in report['proposed_groups'].values() for r in group];self.assertEqual(len(roles),len(set(roles)))
        self.assertFalse(report['conversion_completed']);self.assertFalse(report['clo_changed']);self.assertFalse(report['sewing_ready'])
