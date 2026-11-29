"""Stage an exact candidate as a GitHub draft; never publish or promote main.

Default mode performs read-only checks. --execute creates a NEW draft only.
Requires an existing local and remote release tag at the verified source commit.
"""
import argparse
import json
import pathlib
import subprocess
import tempfile

import prepare_release as preflight

REPOSITORY = 'muerte0666/muertes-simple-knowledge'


class GitHub:
    def run(self, *args):
        return subprocess.check_output(['gh', *args])

    def api(self, endpoint, *args):
        return json.loads(self.run('api', endpoint, *args))

    def tag_commit(self, tag):
        obj = self.api('repos/' + REPOSITORY + '/git/ref/tags/' + tag)['object']
        for _ in range(8):
            if obj['type'] == 'commit':
                return obj['sha']
            if obj['type'] != 'tag':
                break
            obj = self.api('repos/' + REPOSITORY + '/git/tags/' + obj['sha'])['object']
        raise ValueError('Remote tag does not resolve to a commit')

    def release_exists(self, tag):
        pages = self.api('repos/' + REPOSITORY + '/releases', '--paginate', '--slurp')
        return any(release['tag_name'] == tag for page in pages for release in page)

    def create_draft(self, tag, files, notes):
        self.run('release', 'create', tag, *[str(p) for p in files], '--repo', REPOSITORY,
                 '--verify-tag', '--draft', '--latest=false', '--title', tag, '--notes-file', str(notes))

    def download(self, tag, destination):
        self.run('release', 'download', tag, '--repo', REPOSITORY, '--dir', str(destination))


def stage(candidate, notes, execute=False, client=None):
    client = client or GitHub()
    plan = preflight.verify(candidate, require_tag=True)
    if not notes.is_file() or not notes.read_text(encoding='utf-8').strip():
        raise ValueError('Nonempty reviewed release notes required')
    if client.tag_commit(plan['tag']) != plan['source_commit']:
        raise ValueError('Remote tag/source mismatch')
    if client.release_exists(plan['tag']):
        raise ValueError('Release already exists; never overwrite or adopt an existing release')
    files = [candidate / plan['zip'], candidate / (plan['zip'] + '.sha256'), candidate / 'inventory.json']
    with tempfile.TemporaryDirectory(prefix='msk-stage-') as temporary:
        workspace = pathlib.Path(temporary)
        manifest = workspace / 'manifest.json'
        manifest.write_bytes(preflight.git(preflight.build.ROOT, 'show', plan['source_commit'] + ':manifest.json').replace(b'\r\n', b'\n'))
        files.append(manifest)
        if execute:
            client.create_draft(plan['tag'], files, notes)
            download = workspace / 'download'
            download.mkdir()
            client.download(plan['tag'], download)
            if {p.name for p in download.iterdir()} != {p.name for p in files}:
                raise ValueError('Draft asset inventory mismatch; leave draft unpublished for investigation')
            if any((download / p.name).read_bytes() != p.read_bytes() for p in files):
                raise ValueError('Draft downloaded bytes mismatch; leave draft unpublished for investigation')
    return dict(tag=plan['tag'], source_commit=plan['source_commit'], sha256=plan['sha256'],
                draft_created=execute, authenticated_download_verified=execute,
                published=False, stable_manifest_changed=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--candidate', required=True, type=pathlib.Path)
    parser.add_argument('--notes-file', required=True, type=pathlib.Path)
    parser.add_argument('--execute', action='store_true')
    args = parser.parse_args()
    print(json.dumps(stage(args.candidate, args.notes_file, args.execute), indent=2))


if __name__ == '__main__':
    main()
