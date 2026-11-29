import importlib.util
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
spec = importlib.util.spec_from_file_location('preflight', ROOT / 'tools/prepare_release.py')
preflight = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preflight)
build = preflight.build


class ReleasePreflightTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = pathlib.Path(self.tmp.name)
        self.candidate = self.root / 'candidate'
        self.payload = build.collect()
        manifest = json.loads(self.payload['module.json'])
        manifest['compatibility']['minimum'] = '14'
        self.payload['module.json'] = build.canonical(manifest)
        for name, data in self.payload.items():
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
        (self.root / 'manifest.json').write_bytes(build.canonical(manifest))
        self.git('init', '-q')
        self.git('add', '.')
        self.git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture')
        commit = self.git('rev-parse', 'HEAD').decode().strip()
        self.name = build.PRODUCT + '-' + manifest['version'] + '.zip'
        self.binary = build.make_zip(self.payload)
        self.inventory = dict(product=build.PRODUCT, version=manifest['version'], source_commit=commit,
                              sha256=build.sha(self.binary), files={n: build.sha(d) for n,d in self.payload.items()})
        self.candidate.mkdir()
        (self.candidate / self.name).write_bytes(self.binary)
        (self.candidate / (self.name + '.sha256')).write_text(build.sha(self.binary) + '  ' + self.name + '\n')
        self.save_inventory()

    def git(self, *args):
        return subprocess.check_output(['git', *args], cwd=self.root, stderr=subprocess.DEVNULL)

    def save_inventory(self):
        (self.candidate / 'inventory.json').write_text(json.dumps(self.inventory))

    def test_exact_candidate_prepares_without_authorizing_publication(self):
        plan = preflight.verify(self.candidate, self.root)
        self.assertFalse(plan['publication_authorized'])
        self.assertFalse(plan['tag_verified'])

    def test_modified_zip_rejected(self):
        (self.candidate / self.name).write_bytes(self.binary + b'changed')
        with self.assertRaisesRegex(ValueError, 'checksum mismatch'):
            preflight.verify(self.candidate, self.root)

    def test_forged_inventory_rejected(self):
        self.inventory['files'].pop('README.md')
        self.save_inventory()
        with self.assertRaisesRegex(ValueError, 'committed runtime'):
            preflight.verify(self.candidate, self.root)

    def test_missing_tag_rejected_when_required(self):
        with self.assertRaisesRegex(ValueError, 'tag does not exist'):
            preflight.verify(self.candidate, self.root, require_tag=True)

    def test_tag_at_wrong_commit_rejected(self):
        self.git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'other')
        self.git('tag', 'v' + self.inventory['version'])
        with self.assertRaisesRegex(ValueError, 'targets another'):
            preflight.verify(self.candidate, self.root)

    def test_matching_tag_accepted(self):
        self.git('tag', 'v' + self.inventory['version'])
        self.assertTrue(preflight.verify(self.candidate, self.root, require_tag=True)['tag_verified'])

    def test_v13_minimum_rejected(self):
        manifest = json.loads(self.payload['module.json'])
        manifest['compatibility']['minimum'] = '13'
        for name in ['module.json', 'manifest.json']:
            (self.root / name).write_bytes(build.canonical(manifest))
        self.git('add', 'module.json', 'manifest.json')
        self.git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'old minimum')
        self.inventory['source_commit'] = self.git('rev-parse', 'HEAD').decode().strip()
        self.save_inventory()
        with self.assertRaisesRegex(ValueError, 'v14 only'):
            preflight.verify(self.candidate, self.root)
