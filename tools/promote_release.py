"""Verify public assets anonymously, then optionally promote only manifest.json.

Never publishes releases. Default is read-only; execution requires an exact
previous manifest Git blob SHA and an acceptance record for the candidate ZIP.
"""
import argparse
import base64
import json
import pathlib
import urllib.request

import stage_release as staging

REPO = staging.REPOSITORY
BASE = 'https://github.com/' + REPO
STABLE = 'https://raw.githubusercontent.com/' + REPO + '/main/manifest.json'


def anonymous(url):
    request = urllib.request.Request(url, headers={'User-Agent': 'MSK-release-verifier'})
    with urllib.request.urlopen(request, timeout=60) as response:
        return response.read()


def verify_public(candidate, fetch=anonymous, client=None):
    client = client or staging.GitHub()
    plan = staging.preflight.verify(candidate, require_tag=True)
    if client.tag_commit(plan['tag']) != plan['source_commit']:
        raise ValueError('Remote tag/source mismatch')
    release = json.loads(fetch('https://api.github.com/repos/' + REPO + '/releases/tags/' + plan['tag']))
    if release.get('draft') is not False or release.get('prerelease') is not False or release.get('tag_name') != plan['tag']:
        raise ValueError('Expected a published stable release')
    expected = {name: (candidate / name).read_bytes()
                for name in [plan['zip'], plan['zip'] + '.sha256', 'inventory.json']}
    expected['manifest.json'] = staging.preflight.git(staging.preflight.build.ROOT, 'show', plan['source_commit'] + ':manifest.json').replace(b'\r\n', b'\n')
    assets = release.get('assets', [])
    if len(assets) != len(expected) or {a['name'] for a in assets} != set(expected):
        raise ValueError('Public asset inventory mismatch')
    for asset in assets:
        url = BASE + '/releases/download/' + plan['tag'] + '/' + asset['name']
        if asset.get('browser_download_url') != url:
            raise ValueError('Unexpected public asset URL')
        if fetch(url) != expected[asset['name']]:
            raise ValueError('Anonymous asset bytes mismatch')
    return plan, expected['manifest.json']


def acceptance(record, plan):
    if (record.get('product') != plan['product'] or record.get('version') != plan['version']
            or record.get('source_commit') != plan['source_commit'] or record.get('sha256') != plan['sha256']):
        raise ValueError('Acceptance record belongs to another candidate')
    if record.get('rights_reviewed') is not True or record.get('runtime_accepted') is not True:
        raise ValueError('Rights/runtime acceptance required')
    if not str(record.get('foundry', '')).startswith('14.'):
        raise ValueError('Acceptance requires exact Foundry v14 build')
    if not all(record.get(k) for k in ['pf2e', 'sf2e', 'evidence']):
        raise ValueError('System builds and evidence reference required')


def promote(candidate, expected_sha, record, execute=False, fetch=anonymous, client=None):
    client = client or staging.GitHub()
    plan, manifest = verify_public(candidate, fetch, client)
    acceptance(record, plan)
    endpoint = 'repos/' + REPO + '/contents/manifest.json'
    current = client.api(endpoint + '?ref=main')
    if current.get('sha') != expected_sha:
        raise ValueError('Stable manifest changed; review current state before retrying')
    old_bytes = base64.b64decode(current['content'])
    if fetch(STABLE) != old_bytes:
        raise ValueError('Stable endpoint differs from main; wait for propagation')
    old = json.loads(old_bytes)
    new = json.loads(manifest)
    if old.get('id') != new['id'] or old.get('manifest') != STABLE:
        raise ValueError('Stable product/endpoint mismatch')
    def version(value):
        parts = tuple(map(int, value.split('.')))
        return parts + (0,) * (4 - len(parts))
    if version(new['version']) <= version(old['version']):
        raise ValueError('Promotion must advance the stable version')
    if execute:
        # GitHub rejects stale blob SHA; this update touches manifest.json only.
        result = client.api(endpoint, '--method', 'PUT', '-f', 'branch=main',
                            '-f', 'message=Promote verified MSK ' + plan['version'],
                            '-f', 'sha=' + expected_sha,
                            '-f', 'content=' + base64.b64encode(manifest).decode())
        if not result.get('commit', {}).get('sha'):
            raise ValueError('Promotion response missing commit; inspect main before retrying')
        if fetch(STABLE) != manifest:
            raise ValueError('Main updated but stable endpoint not yet verified; inspect before announcing')
    return dict(version=plan['version'], sha256=plan['sha256'], public_assets_verified=True,
                stable_manifest_changed=execute, publication_performed=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--candidate', required=True, type=pathlib.Path)
    parser.add_argument('--expected-stable-sha', required=True)
    parser.add_argument('--acceptance', required=True, type=pathlib.Path)
    parser.add_argument('--execute', action='store_true')
    args = parser.parse_args()
    record = json.loads(args.acceptance.read_text(encoding='utf-8'))
    print(json.dumps(promote(args.candidate, args.expected_stable_sha, record, args.execute), indent=2))


if __name__ == '__main__':
    main()
