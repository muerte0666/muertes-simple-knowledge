"""Verify a built candidate against Git and write a local asset-first release plan.

Read-only toward GitHub: never creates tags/releases or changes a stable manifest.
"""
import argparse
import json
import pathlib
import re
import subprocess
import zipfile

import build_release as build


def git(root, *args):
    return subprocess.check_output(['git', *args], cwd=root)


def verify(candidate, root=build.ROOT, require_tag=False):
    inventory = json.loads((candidate / 'inventory.json').read_text())
    version, commit = inventory['version'], inventory['source_commit']
    if not re.fullmatch(r'[0-9a-f]{40}', commit):
        raise ValueError('Expected full source commit')
    if not re.fullmatch(r'\d+(?:\.\d+){2,3}', version):
        raise ValueError('Invalid version')
    if inventory['product'] != build.PRODUCT:
        raise ValueError('Wrong product')
    resolved = git(root, 'rev-parse', '--verify', commit + '^{commit}').decode().strip()
    if resolved != commit:
        raise ValueError('Source commit mismatch')
    names = git(root, 'ls-tree', '-r', '--name-only', commit).decode().splitlines()
    payload = {}
    for name in names:
        p = pathlib.PurePosixPath(name)
        allowed = name in build.TOP or (len(p.parts) > 1 and p.suffix in build.DIRS.get(p.parts[0], set()))
        allowed |= len(p.parts) == 1 and bool(re.fullmatch(r'(?:LICENSE|COPYING|NOTICE)(?:[.\w-]*)', name, re.I))
        if allowed:
            mode = git(root, 'ls-tree', commit, '--', name).decode().split()[0]
            if mode not in {'100644', '100755'}:
                raise ValueError('Non-file runtime entry')
            payload[name] = git(root, 'show', commit + ':' + name).replace(b'\r\n', b'\n')
    public = json.loads(git(root, 'show', commit + ':manifest.json'))
    manifest = build.validate(payload, version, public, 'v' + version)
    if manifest.get('compatibility', {}).get('minimum') != '14':
        raise ValueError('New releases must target Foundry v14 only')
    expected = {n: build.sha(data) for n, data in payload.items()}
    if inventory.get('files') != expected:
        raise ValueError('Inventory differs from committed runtime source')
    name = build.PRODUCT + '-' + version + '.zip'
    binary = (candidate / name).read_bytes()
    digest = build.sha(binary)
    if digest != inventory['sha256']:
        raise ValueError('Artifact checksum mismatch')
    if (candidate / (name + '.sha256')).read_text().strip() != digest + '  ' + name:
        raise ValueError('Checksum sidecar mismatch')
    with zipfile.ZipFile(candidate / name) as archive:
        entries = [build.PRODUCT + '/' + n for n in payload]
        if len(archive.namelist()) != len(entries) or set(archive.namelist()) != set(entries):
            raise ValueError('Unexpected or duplicate ZIP entries')
        if archive.testzip() is not None:
            raise ValueError('ZIP CRC failed')
        if any(archive.read(build.PRODUCT + '/' + n) != data for n, data in payload.items()):
            raise ValueError('ZIP differs from committed runtime source')
    tag = 'v' + version
    tag_exists = subprocess.run(['git', 'show-ref', '--verify', '--quiet', 'refs/tags/' + tag], cwd=root).returncode == 0
    if tag_exists and git(root, 'rev-parse', 'refs/tags/' + tag + '^{commit}').decode().strip() != commit:
        raise ValueError('Existing tag targets another source commit; never move it')
    if require_tag and not tag_exists:
        raise ValueError('Release tag does not exist')
    return dict(product=build.PRODUCT, version=version, source_commit=commit, tag=tag,
                tag_verified=tag_exists, zip=name, sha256=digest,
                publication_authorized=False,
                pending=['rights review', 'runtime evidence for this exact release',
                         'remote tag and existing release collision checks', 'anonymous asset retrieval'],
                sequence=['Create an unused tag at the verified source commit; never move a tag',
                          'Create a draft release; upload this exact ZIP, checksum, inventory and versioned manifest',
                          'Download draft assets with authentication and compare all bytes',
                          'Publish the release without changing the main stable manifest',
                          'Retrieve public versioned manifest and ZIP anonymously; verify hashes and installer',
                          'Promote only main manifest.json to the verified versioned manifest bytes',
                          'Verify stable URL and native update before announcing'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--candidate', required=True, type=pathlib.Path)
    parser.add_argument('--require-tag', action='store_true')
    parser.add_argument('--output', required=True, type=pathlib.Path)
    args = parser.parse_args()
    plan = verify(args.candidate, require_tag=args.require_tag)
    build.write_outputs([(args.output, build.canonical(plan))])
    print('Verified candidate; wrote local release plan. Publication remains disabled.')


if __name__ == '__main__':
    main()
