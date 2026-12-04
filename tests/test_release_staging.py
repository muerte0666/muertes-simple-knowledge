import importlib.util
import pathlib
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
spec = importlib.util.spec_from_file_location('stager', ROOT / 'tools/stage_release.py')
stager = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stager)


class FakeGitHub:
    def __init__(self):
        self.remote_commit = 'a' * 40
        self.exists = False
        self.created = False
        self.corrupt = False
        self.payload = {}

    def tag_commit(self, tag):
        return self.remote_commit

    def release_exists(self, tag):
        return self.exists

    def create_draft(self, tag, files, notes):
        self.created = True
        self.payload = {p.name: p.read_bytes() for p in files}

    def download(self, tag, destination):
        for name, data in self.payload.items():
            (destination / name).write_bytes(data + (b'changed' if self.corrupt else b''))


class ReleaseStagingTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = pathlib.Path(self.tmp.name)
        self.notes = self.root / 'notes.md'
        self.notes.write_text('Reviewed release notes')
        self.plan = dict(tag='v14.1.12', source_commit='a' * 40, zip='module.zip', sha256='b' * 64)
        for name in ['module.zip', 'module.zip.sha256', 'inventory.json']:
            (self.root / name).write_bytes(name.encode())
        self.client = FakeGitHub()
        self.verify = patch.object(stager.preflight, 'verify', return_value=self.plan)
        self.git = patch.object(stager.preflight, 'git', return_value=b'{"version":"14.1.12"}\n')
        self.verify.start()
        self.git.start()
        self.addCleanup(self.verify.stop)
        self.addCleanup(self.git.stop)

    def test_default_is_read_only(self):
        result = stager.stage(self.root, self.notes, client=self.client)
        self.assertFalse(self.client.created)
        self.assertFalse(result['published'])
        self.assertFalse(result['stable_manifest_changed'])

    def test_matching_assets_stage_as_draft(self):
        result = stager.stage(self.root, self.notes, True, self.client)
        self.assertTrue(result['authenticated_download_verified'])
        self.assertEqual(set(self.client.payload), {'module.zip', 'module.zip.sha256', 'inventory.json', 'manifest.json'})

    def test_existing_release_rejected_without_write(self):
        self.client.exists = True
        with self.assertRaisesRegex(ValueError, 'already exists'):
            stager.stage(self.root, self.notes, True, self.client)
        self.assertFalse(self.client.created)

    def test_remote_tag_mismatch_rejected_without_write(self):
        self.client.remote_commit = 'c' * 40
        with self.assertRaisesRegex(ValueError, 'tag/source mismatch'):
            stager.stage(self.root, self.notes, True, self.client)
        self.assertFalse(self.client.created)

    def test_download_corruption_fails_without_publication(self):
        self.client.corrupt = True
        with self.assertRaisesRegex(ValueError, 'bytes mismatch'):
            stager.stage(self.root, self.notes, True, self.client)

    def test_missing_notes_rejected_without_write(self):
        self.notes.write_text('')
        with self.assertRaisesRegex(ValueError, 'notes required'):
            stager.stage(self.root, self.notes, True, self.client)
        self.assertFalse(self.client.created)
