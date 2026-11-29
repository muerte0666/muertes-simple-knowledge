import base64
import importlib.util
import json
import pathlib
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
spec = importlib.util.spec_from_file_location('promotion', ROOT / 'tools/promote_release.py')
promotion = importlib.util.module_from_spec(spec)
spec.loader.exec_module(promotion)


class PromotionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.candidate = pathlib.Path(self.tmp.name)
        self.plan = dict(product='muertes-simple-knowledge', version='14.1.12', tag='v14.1.12',
                         source_commit='a'*40, zip='muertes-simple-knowledge-14.1.12.zip', sha256='b'*64)
        self.manifest = json.dumps(dict(id=self.plan['product'], version='14.1.12', manifest=promotion.STABLE)).encode()
        self.old = json.dumps(dict(id=self.plan['product'], version='14.1.11', manifest=promotion.STABLE)).encode()
        self.urls = {promotion.STABLE: self.old}
        self.assets = []
        for name in [self.plan['zip'], self.plan['zip']+'.sha256', 'inventory.json', 'manifest.json']:
            data = self.manifest if name == 'manifest.json' else name.encode()
            (self.candidate/name).write_bytes(data)
            url = promotion.BASE+'/releases/download/v14.1.12/'+name
            self.urls[url] = data
            self.assets.append(dict(name=name, browser_download_url=url))
        self.release_url = 'https://api.github.com/repos/'+promotion.REPO+'/releases/tags/v14.1.12'
        self.release = dict(draft=False, prerelease=False, tag_name='v14.1.12', assets=self.assets)
        self.save_release()
        self.record = dict(**{k:self.plan[k] for k in ['product','version','source_commit','sha256']},
                           rights_reviewed=True, runtime_accepted=True, foundry='14.371',
                           pf2e='8.7.2', sf2e='1.7.2', evidence='review-record.md')
        self.writes = []
        self.current_sha = 'old-blob'
        self.verify_patch = patch.object(promotion.staging.preflight, 'verify', return_value=self.plan)
        self.git_patch = patch.object(promotion.staging.preflight, 'git', return_value=self.manifest)
        self.verify_patch.start(); self.git_patch.start()
        self.addCleanup(self.verify_patch.stop); self.addCleanup(self.git_patch.stop)

    def save_release(self):
        self.urls[self.release_url] = json.dumps(self.release).encode()

    def tag_commit(self, tag):
        return self.plan['source_commit']

    def api(self, endpoint, *args):
        if args:
            self.writes.append((endpoint,args))
            self.urls[promotion.STABLE] = self.manifest
            return dict(commit=dict(sha='new-commit'))
        return dict(sha=self.current_sha, content=base64.b64encode(self.old).decode())

    def run_promotion(self, execute=False):
        return promotion.promote(self.candidate, 'old-blob', self.record, execute, self.urls.__getitem__, self)

    def test_default_verifies_without_writes(self):
        self.assertFalse(self.run_promotion()['stable_manifest_changed'])
        self.assertEqual(self.writes, [])

    def test_execute_updates_only_manifest_with_expected_sha(self):
        self.assertTrue(self.run_promotion(True)['stable_manifest_changed'])
        self.assertEqual(len(self.writes),1)
        endpoint,args=self.writes[0]
        self.assertTrue(endpoint.endswith('/contents/manifest.json'))
        self.assertIn('sha=old-blob',args)
        self.assertIn('branch=main',args)

    def test_corrupt_public_asset_blocks_promotion(self):
        self.urls[self.assets[0]['browser_download_url']] = b'corrupt'
        with self.assertRaisesRegex(ValueError,'asset bytes mismatch'):
            self.run_promotion(True)
        self.assertFalse(self.writes)

    def test_draft_release_blocks_promotion(self):
        self.release['draft']=True; self.save_release()
        with self.assertRaisesRegex(ValueError,'published stable'):
            self.run_promotion(True)
        self.assertFalse(self.writes)

    def test_stale_stable_sha_blocks_promotion(self):
        self.current_sha='changed'
        with self.assertRaisesRegex(ValueError,'Stable manifest changed'):
            self.run_promotion(True)
        self.assertFalse(self.writes)

    def test_wrong_candidate_acceptance_blocks_promotion(self):
        self.record['sha256']='wrong'
        with self.assertRaisesRegex(ValueError,'another candidate'):
            self.run_promotion(True)
        self.assertFalse(self.writes)

    def test_incomplete_acceptance_blocks_promotion(self):
        self.record['runtime_accepted']=False
        with self.assertRaisesRegex(ValueError,'acceptance required'):
            self.run_promotion(True)
        self.assertFalse(self.writes)

    def test_cached_stable_mismatch_blocks_promotion(self):
        self.urls[promotion.STABLE]=b'stale'
        with self.assertRaisesRegex(ValueError,'differs from main'):
            self.run_promotion(True)
        self.assertFalse(self.writes)

    def test_version_downgrade_blocks_promotion(self):
        self.old=json.dumps(dict(id=self.plan['product'],version='14.1.13',manifest=promotion.STABLE)).encode()
        self.urls[promotion.STABLE]=self.old
        with self.assertRaisesRegex(ValueError,'advance the stable'):
            self.run_promotion(True)
        self.assertFalse(self.writes)
