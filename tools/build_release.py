"""Validate and package MSK locally. No publishing, tagging, or manifest mutation."""
import argparse
import hashlib
import io
import json
import pathlib
import re
import shutil
import subprocess
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
PRODUCT = 'muertes-simple-knowledge'
REPO = 'https://github.com/muerte0666/muertes-simple-knowledge'
TOP = {'module.json', 'README.md', 'CHANGELOG.md'}
DIRS = {'scripts': {'.js'}, 'styles': {'.css'}, 'templates': {'.hbs'}}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def canonical(value):
    return (json.dumps(value, indent=2, sort_keys=True) + '\n').encode()


def collect(root=ROOT):
    payload = {}
    for path in sorted(root.rglob('*')):
        relative = path.relative_to(root)
        if any(p.startswith('.') or p in {'node_modules', 'dist', 'tests', 'tools', 'docs', '__pycache__'} for p in relative.parts):
            continue
        allowed = relative.as_posix() in TOP or (len(relative.parts) > 1 and path.suffix in DIRS.get(relative.parts[0], set()))
        allowed |= len(relative.parts) == 1 and bool(re.fullmatch(r'(?:LICENSE|COPYING|NOTICE)(?:[.\w-]*)', path.name, re.I))
        if not allowed:
            continue
        if path.is_symlink() or path.is_junction() or any(p.is_symlink() or p.is_junction() for p in path.parents if p != root and p.is_relative_to(root)):
            raise ValueError('Runtime source contains a link: ' + relative.as_posix())
        if not path.is_file():
            continue
        if not path.resolve().is_relative_to(root.resolve()):
            raise ValueError('Runtime path escapes source')
        payload[relative.as_posix()] = path.read_bytes().replace(b'\r\n', b'\n')
    if not TOP.issubset(payload):
        raise ValueError('Required module documents missing')
    return payload


def validate(payload, version, public_manifest, tag=None):
    manifest = json.loads(payload['module.json'].decode('utf-8-sig'))
    if not re.fullmatch(r'\d+(?:\.\d+){2,3}', version):
        raise ValueError('Expected numeric three- or four-component version')
    if manifest.get('id') != PRODUCT or manifest.get('version') != version:
        raise ValueError('Source module ID/version mismatch')
    if tag is not None and tag != 'v' + version:
        raise ValueError('Tag/source version mismatch')
    if manifest != public_manifest:
        raise ValueError('Public manifest and module manifest disagree')
    expected = dict(url=REPO, manifest='https://raw.githubusercontent.com/muerte0666/muertes-simple-knowledge/main/manifest.json',
                    download=REPO + '/releases/download/v' + version + '/' + PRODUCT + '-' + version + '.zip')
    if any(manifest.get(k) != v for k, v in expected.items()):
        raise ValueError('Canonical hosting metadata mismatch')
    if not manifest.get('compatibility', {}).get('minimum'):
        raise ValueError('Foundry minimum is required')
    if not re.search(r'^##\s+' + re.escape(version) + r'\s*$', payload['CHANGELOG.md'].decode('utf-8-sig'), re.M):
        raise ValueError('Version missing from changelog')
    if 'This package is the ' + version + ' release.' not in payload['README.md'].decode('utf-8-sig'):
        raise ValueError('README release version mismatch')
    references = manifest.get('esmodules', []) + manifest.get('scripts', []) + manifest.get('styles', [])
    references += [p['path'] for p in manifest.get('languages', [])]
    if any(p not in payload for p in references):
        raise ValueError('Declared manifest entry missing from package')
    for name, data in payload.items():
        if re.search(rb'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bgh[pousr]_[A-Za-z0-9]{30,}|\bsbp_[a-f0-9]{40,}', data):
            raise ValueError('Possible credential in ' + name + '; value redacted')
        if name.endswith('.json'):
            json.loads(data.decode('utf-8-sig'))
        if not name.endswith('.js'):
            continue
        text = data.decode('utf-8-sig')
        for ref in re.findall(r'(?:from\s*|import\s*\(?\s*)[\'\"](\.[^\'\"]+)[\'\"]', text):
            # Pure path resolution; membership check uses packaged bytes, not loose disk files.
            target = (ROOT / name).parent.joinpath(ref).resolve()
            if not target.is_relative_to(ROOT) or target.relative_to(ROOT).as_posix() not in payload:
                raise ValueError('Missing or escaping import in ' + name)
        for ref in re.findall(r'templates/[A-Za-z0-9_./-]+\.hbs', text):
            if ref not in payload:
                raise ValueError('Missing template: ' + ref)
    return manifest


def make_zip(payload):
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name, data in sorted(payload.items()):
            info = zipfile.ZipInfo(PRODUCT + '/' + name, (2020, 1, 1, 0, 0, 0))
            info.create_system = 3  # Fixed Unix metadata, independent of the build host.
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data)
    binary = stream.getvalue()
    with zipfile.ZipFile(io.BytesIO(binary)) as archive:
        if archive.testzip() is not None or set(archive.namelist()) != {PRODUCT + '/' + n for n in payload}:
            raise ValueError('ZIP CRC/inventory verification failed')
        if any(archive.read(PRODUCT + '/' + n) != data for n, data in payload.items()):
            raise ValueError('ZIP bytes differ from validated payload')
    return binary


def write_outputs(outputs):
    # Check all collisions before writing anything; exclusive creation prevents replacement races.
    for path, data in outputs:
        if path.exists() and (path.is_symlink() or path.read_bytes() != data):
            raise ValueError('Refusing different existing output: ' + path.name)
    for path, data in outputs:
        if path.exists():
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open('xb') as stream:
            stream.write(data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--version', required=True)
    parser.add_argument('--tag', help='Optional candidate tag; must equal v<source version>')
    args = parser.parse_args()
    payload = collect()
    validate(payload, args.version, json.loads((ROOT / 'manifest.json').read_text(encoding='utf-8-sig')), args.tag)
    node = shutil.which('node')
    if not node:
        raise ValueError('Node.js is required')
    for name, data in payload.items():
        if name.endswith('.js'):
            subprocess.run([node, '--input-type=module', '--check'], input=data, check=True, capture_output=True)
    subprocess.run([node, str(ROOT / 'tests/secret-rolls.mjs')], check=True)
    binary = make_zip(payload)
    source_commit = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
    runtime_paths = ['module.json', 'manifest.json', 'README.md', 'CHANGELOG.md', 'scripts', 'styles', 'templates']
    if subprocess.check_output(['git', 'status', '--porcelain', '--', *runtime_paths], cwd=ROOT, text=True).strip():
        raise ValueError('Runtime source has uncommitted changes')
    name = PRODUCT + '-' + args.version + '.zip'
    output = ROOT / 'dist' / args.version / source_commit
    inventory = dict(product=PRODUCT, version=args.version, source_commit=source_commit, tag_checked=args.tag,
                     sha256=sha(binary), files={n: sha(d) for n, d in payload.items()},
                     publication_authorized=False, runtime_acceptance='pending', rights_review='pending',
                     validation_scope='targeted static checks and mocked regressions; not full Foundry schema validation')
    write_outputs([(output / name, binary), (output / (name + '.sha256'), (sha(binary) + '  ' + name + '\n').encode()),
                   (output / 'inventory.json', canonical(inventory))])
    print('Validated local candidate:', name, sha(binary))


if __name__ == '__main__':
    main()
