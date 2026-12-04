# Current distribution status - December 4, 2026

The public stable release is 14.1.12. Source module metadata and changelog now match that published version. Runtime scripts, styles and templates are unchanged. Historical tags and release assets remain intact. This tooling change does not publish or replace a release.

The published canonical 14.1.12 ZIP was built and verified separately during MMDS launch. CI candidates are validation output and must never overwrite it: their build metadata, README and ZIP encoding may differ. The release-staging adapter rejects existing release identities. Use a genuinely new version for future releases, then follow asset-first publication and stable-manifest promotion.

The instructions below describe the tooling and historical pilot checks. Use the source manifest version for current validation (14.1.12), rather than rebuilding the old 14.1.11 baseline.

# MSK release preparation

This adds new validation/build tooling to the existing repository. Module ID, existing manifest endpoint, runtime code and historical releases remain unchanged.

## Validate locally

Requires Python 3.12+ and Node.js 22+. No Python or npm dependencies to install.

```text
python -m unittest discover -s tests -p "test_*.py" -v
python tools/build_release.py --version 14.1.11
```

Use the actual source version for future builds; 14.1.11 is the current audited baseline, not a new release. Candidate output goes under dist/<version>/<source-commit> and never replaces an existing different artifact. Normalize text line endings, fix ZIP timestamps/platform metadata, and include an exact file-hash inventory and SHA-256 sidecar. Repeatable bytes are expected within the same toolchain; byte-for-byte ZIP identity across differing Python/zlib versions is not guaranteed. Candidates from different source commits remain separate; an actual published version must still be immutable.

The runtime source must be committed and clean. Public manifest and module manifest must agree, README/changelog must identify the version, and URLs must target the existing canonical repository. An optional --tag v<version> validates tag text. Before an actual release, separately verify that the tag resolves to the exact tested source commit; the script does not create or move tags.

## What CI does

The new workflow runs packaging failure tests, JS syntax and 96 mocked privacy cases, then uploads the candidate ZIP/checksum/inventory as a workflow artifact. It has read-only repository permission and does not publish a release, create a tag, advance a stable pointer, edit a post, or deploy anything. The GitHub-hosted Linux image supplies Python/Node; local prerequisites are checked by tool invocation. The push and PR workflows passed on GitHub for commit 5011417e88ddea9e9fb0198d84346739028d9bf0; later changes require fresh CI.

## Remaining release gates

- Review licensing/third-party notices; no license grant is invented by this change.
- Validate the manifest against the actual supported Foundry schema and test fresh install, update, restart and rollback in supported PF2e/SF2e worlds.
- Review packaging scope, dynamic references and secrets beyond the targeted static scans.
- Choose a genuinely new release version after reviewing changes; update module/README/changelog consistently.
- Stage release assets before stable manifest promotion. The main manifest currently doubles as source metadata and the installed stable endpoint: do not merge a future-version manifest before that version's immutable asset exists. Design asset-first promotion separately.
- Bind source commit, tag target, embedded manifest and ZIP identity. Existing v14.1.11 tag contains a 14.1.9 manifest; this historical mismatch is recorded, not repaired.
- Generate new Patreon post copy only after verified links and runtime acceptance. Existing posts remain untouched.

No publish workflow is supplied yet because the first pilot's runtime/rights gates and asset-first promotion have not been completed. Do not upload the local 14.1.11 candidate over the historical release asset: its packaging metadata differs even though runtime behavior is unchanged.

## Local release preflight

Run `python tools/prepare_release.py --candidate dist/<version>/<commit> --output <new-plan.json>` against the exact retained candidate. Add `--require-tag` after creating a new immutable tag. This verifies the artifact and inventory against committed runtime files, checksum and tag target. It writes a local ordered release plan; it never creates releases, publishes assets or promotes the stable manifest. New release metadata must specify minimum Foundry 14. The historical 14.1.11 candidate intentionally fails this new policy and must not replace historical assets.

The source branch should remain separate from main until new assets are public and anonymously verified. Promote only the stable manifest after asset publication; merge remaining source metadata afterward. A full automated publisher and remote collision/idempotency verification remain to be implemented.

## Draft asset staging

`python tools/stage_release.py --candidate dist/<version>/<commit> --notes-file <reviewed-notes.md>` runs local preflight and reads remote tag/release state. Add `--execute` only for an approved new candidate to create a new draft and upload/download-verify its ZIP, checksum, inventory and versioned manifest. Existing releases are always rejected, including drafts; a failed attempt remains unpublished for inspection rather than overwriting or deleting assets. Both local and remote tags must already target the exact source commit. The command cannot publish or change main.

Before using credentials, inspect the local candidate and notes. GitHub authentication is through the installed `gh` client, not stored in this repository. Draft download verification requires network access. This adapter has mocked failure-path coverage; no real draft release has been created or tested. Public asset retrieval, native installation and stable promotion are separate pending phases.

## Public verification and stable promotion

After a separately reviewed release publication, run `python tools/promote_release.py --candidate <exact-candidate-directory> --expected-stable-sha <reviewed-main-manifest-blob-sha> --acceptance <acceptance.json>`. Default mode is read-only. It verifies the published release and all four assets anonymously against the retained candidate, checks the remote tag, and requires matching source/version/ZIP acceptance evidence for exact Foundry v14 and PF2e/SF2e builds.

The acceptance JSON must contain product, version, source_commit, sha256, rights_reviewed=true, runtime_accepted=true, foundry, pf2e, sf2e and evidence. These are operator attestations referring to recorded tests, not automatically proven assertions; never copy baseline acceptance to a future version.

Only after inspecting the successful read-only result, add `--execute` to advance main/manifest.json. The API update supplies the reviewed old blob SHA, so a concurrent manifest change fails. No other source file is merged or changed. The stable URL is checked afterward. If cache propagation has not finished, the command reports that main changed but verification remains pending; inspect/recheck before announcements, rather than blindly repeating a write. Branch protection may require a reviewed PR instead; do not bypass it.

This command does not publish a release, create/move tags or claim native installer acceptance. Both staging and promotion adapters currently have mocked tests; live release testing is still required.
