import copy
import importlib.util
import io
import json
import pathlib
import tempfile
import unittest
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('builder', ROOT / 'tools/build_release.py')
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


class PackagingTests(unittest.TestCase):
    def setUp(self):
        self.payload = builder.collect()
        self.manifest = json.loads(self.payload['module.json'])
        self.version = self.manifest['version']

    def test_version_mismatch_rejected(self):
        with self.assertRaisesRegex(ValueError, 'version mismatch'):
            builder.validate(self.payload, '0.0.0', self.manifest)

    def test_tag_version_mismatch_rejected(self):
        with self.assertRaisesRegex(ValueError, 'Tag/source'):
            builder.validate(self.payload, self.version, self.manifest, 'v0.0.0')

    def test_drifted_public_manifest_rejected(self):
        public = copy.deepcopy(self.manifest)
        public['version'] = '0.0.0'
        with self.assertRaisesRegex(ValueError, 'manifest.*disagree'):
            builder.validate(self.payload, self.version, public)

    def test_changed_download_destination_rejected(self):
        m = copy.deepcopy(self.manifest)
        m['download'] = 'https://example.invalid/changed.zip'
        self.payload['module.json'] = builder.canonical(m)
        with self.assertRaisesRegex(ValueError, 'hosting metadata'):
            builder.validate(self.payload, self.version, m)

    def test_missing_import_rejected(self):
        del self.payload['scripts/utils/constants.js']
        with self.assertRaisesRegex(ValueError, 'Missing or escaping import'):
            builder.validate(self.payload, self.version, self.manifest)

    def test_escaping_import_rejected(self):
        self.payload['scripts/init.js'] = b"import '../../../outside.js';"
        with self.assertRaisesRegex(ValueError, 'Missing or escaping import'):
            builder.validate(self.payload, self.version, self.manifest)

    def test_missing_template_rejected(self):
        del self.payload['templates/chat/response-card.hbs']
        with self.assertRaisesRegex(ValueError, 'Missing template'):
            builder.validate(self.payload, self.version, self.manifest)

    def test_readme_version_drift_rejected(self):
        self.payload['README.md'] = b'# Unversioned guide'
        with self.assertRaisesRegex(ValueError, 'README'):
            builder.validate(self.payload, self.version, self.manifest)

    def test_dev_content_excluded_and_zip_reproducible(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            for n in builder.TOP:
                (root / n).write_bytes(self.payload[n])
            (root / 'scripts').mkdir()
            (root / 'scripts/main.js').write_bytes(b'// runtime\r\n')
            (root / 'scripts/.env').write_text('not a runtime file')
            (root / 'tests').mkdir()
            (root / 'tests/private.js').write_text('// never ship')
            payload = builder.collect(root)
            self.assertEqual(payload['scripts/main.js'], b'// runtime\n')
            self.assertNotIn('scripts/.env', payload)
            self.assertNotIn('tests/private.js', payload)
            first = builder.make_zip(payload)
            self.assertEqual(first, builder.make_zip(payload))
            with zipfile.ZipFile(io.BytesIO(first)) as archive:
                self.assertIsNone(archive.testzip())
                self.assertTrue(all(entry.create_system == 3 for entry in archive.infolist()))
                self.assertEqual(set(archive.namelist()), {builder.PRODUCT + '/' + n for n in payload})

    def test_existing_outputs_immutable_and_preflight_all(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            a, b = root / 'a.zip', root / 'inventory.json'
            builder.write_outputs([(b, b'original')])
            with self.assertRaisesRegex(ValueError, 'Refusing'):
                builder.write_outputs([(a, b'new'), (b, b'changed')])
            self.assertFalse(a.exists(), 'failed preflight must not create earlier outputs')
            self.assertEqual(b.read_bytes(), b'original')

    def test_credential_marker_is_redacted(self):
        self.payload['scripts/init.js'] += b'\n// -----BEGIN PRIVATE KEY-----'
        with self.assertRaisesRegex(ValueError, 'value redacted'):
            builder.validate(self.payload, self.version, self.manifest)


if __name__ == '__main__':
    unittest.main()
