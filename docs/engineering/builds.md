# Builds and releases

Agreed 2026-12-19. This is the policy for CI build jobs, artifacts and release files.

## What we agreed

1. Artifacts are scratch space inside one workflow run. Release assets are the product.
2. Every platform builds in its own job. Shared output is built once and passed on only when that
   is cheaper than rebuilding it.
3. Every pull request gets a testable pre-release. A version release comes from a merged commit.
4. Speed is a requirement. Jobs run in parallel, and nothing is built twice without a reason.

## Artifacts

An artifact is a file saved with `actions/upload-artifact`. Anyone who can read the repository
can download it. Never put signing keys, certificates, keystores or tokens in an artifact.

Keep an artifact only when it is:

- a file a later job in the same run needs: the frontend bundle, a platform binary waiting for
  publish, a checksum fragment;
- debug output from a failed job: Playwright traces, test reports, coverage diffs. Upload these
  only on failure.

| Kind | When it is uploaded | Retention |
|---|---|---|
| Handoff | A later job in the same run needs the file | `retention-days: 1` |
| Debug | Only when a job fails (`if: failure()`) | `retention-days: 3` |
| Deliverable | Never as an artifact. It goes to the release | Release asset, no expiry |

Rules:

- A test-only job uploads no artifacts on success.
- A job that uploads its deliverable straight to the release creates no artifact for it.
- A cleanup job runs after a successful publish and deletes every artifact of that run through
  the Actions API. It needs `actions: write` on that job only.
- A failed run skips cleanup. Its artifacts stay for a retry or a look, and the 1-day retention
  removes them after that.
- Set repository artifact and log retention to 14 days or less. That is the backstop, not the
  cleanup.
- Delete old artifacts with `gh api` or the Actions UI. Deleting a workflow run also deletes its
  artifacts.
- Delete the caches for a pull request when the pull request closes.

### Limits

| Item | Limit |
|---|---|
| Artifact storage | 500 MB on GitHub Free, shared with GitHub Packages; $0.25/GB-month above |
| Cache storage | 10 GB per repository by default; $0.07/GB-month above; can be raised up to 10 TB with a payment method |
| Cache eviction | Entries unused for 7 days are deleted; retention can be set up to 90 days on public repos |
| Artifact retention | 90 days by default; 1–90 days on a public repo; `retention-days` 1–90 per upload |
| Release assets | 1,000 files per release, under 2 GiB each; no total size or bandwidth limit |

GitHub says standard runner minutes are free for public repositories. The billing docs describe
storage charges under private repositories, but the limits page still lists the Free allowance
and says support cannot raise Actions storage limits. Design for the numbers above.

On 2026-12-19 the repository held 1.58 GiB in 206 artifacts from 42 old release runs (31 Oct to
12 Nov 2026, expiring 29 Jan to 10 Feb 2027) and 154.5 MiB in two caches. Those 206 artifacts
were deleted on 2026-12-19. The repository now holds no artifacts and two caches (154.5 MiB).
The cleanup job in `release.yml` stops new build-up.

## Platforms and jobs

| Target | Runner | Output |
|---|---|---|
| Linux desktop | `ubuntu-26.04` | AppImage, deb, rpm |
| Windows desktop | `windows-latest` | MSI or NSIS installer |
| macOS desktop | `macos-latest` (arm64) and `macos-15-intel` | `.app`, `.dmg` |
| Android | `ubuntu-26.04` with Android SDK/NDK and Java | APK for test builds; APK/AAB for release |
| iOS | macOS runner with Xcode | `.ipa` |

All of these are standard public-repository runners. They are free, with 20 concurrent jobs
total and 5 concurrent macOS jobs. Each job has 6 hours. Linux and Windows have 4 vCPU and
16 GB. macOS arm64 has 3 vCPU and 7 GB; the Intel runner has 4 vCPU and 14 GB.

Desktop and mobile builds do not run in CI yet (2026-12-19). The current workflows cover Go,
worker, frontend and browser tests, and `release.yml` ships the gateway binaries. Android has a
debug APK built locally; iOS has no build yet. Add build jobs as platform packaging lands.

Shape of the build workflow:

- One build workflow, one job per target. Use a matrix when targets share steps; use separate jobs
  when the toolchain or setup differs.
- Keep the build workflow separate from `ci.yml`, so build jobs start in parallel with tests
  instead of waiting for them. The correctness gate stays in `ci.yml`.
- One workflow is easier than one per platform: one run status, one publish job, and a failed
  leg can be re-run on its own. A separate workflow is only worth it when the trigger or runner
  differs.
- Every job writes only its own files. The publish job combines checksums and creates the release.

Reuse output only when it is cheaper than rebuilding:

- Build `frontend/dist` once per run and pass that small artifact to the desktop and mobile jobs.
  It is the one shared input for every client.
- Cross-compile the Go gateway binaries on Ubuntu for the four OS/arch legs. Build
  `worker.tar.gz` once.
- Each platform compiles only its own Rust and native packaging.
- Cache toolchains and dependencies (Go modules, Go tools, Cargo registry, npm/bun), keyed by
  lockfile hash and OS. Never cache `desktop/src-tauri/target`, `node_modules` or
  `frontend/dist`. Never share a cache between OSes.
- Use native runners. Do not build through emulation.

Speed rules:

- Platform builds do not wait for test suites. Tests run on their own runners at the same time.
- Cancel an older build run when a new commit lands on the same pull request.
- Use ad-hoc or debug signing for pull request builds and keep full signing and notarization for
  version releases. Signing adds minutes and needs secrets.
- Skip builds when nothing client-related changed (for example, docs only).
- Re-run only the failed job. Keep jobs independent so this is possible.

## Release channels

### Pull request test build

Every pull request that changes a client input gets a test build for each platform.

- Trigger: `pull_request` opened, synchronized and reopened. Path filters skip changes that touch
  no client input.
- Tag: `pr-<number>`, marked as a pre-release and never as latest. The tag points at the pull
  request head commit.
- Version string: includes the pull request number and the short commit SHA, so a tester can say
  which build they ran.
- Upload the assets to a draft release. A final job publishes it only after every platform leg
  passes. A failed run leaves the draft for inspection; the next run replaces its assets.
- Test builds are unsigned or ad-hoc signed, and the release notes say so. macOS users may need
  to right-click and choose Open. Android uses a debug key. iOS uses a simulator or a test
  profile when signing is available.
- When the pull request closes, delete its pre-release and tag, and delete its caches.
- Publish only `.dmg`, `.exe`, `.apk`/`.aab`, `.ipa` and the checksum file. No logs or internal
  intermediates.

### Version release after merge

- Trigger: a version tag `v*` on `main`, created after the pull request is merged. The existing
  `make release V=...` creates this tag. Releasing stays a manual step; a merge does not cut a
  version by itself.
- A tag with a hyphen, such as `v0.35.0-rc.1`, is a pre-release. A plain version tag is the
  latest release.
- Build from the tagged commit. Build every platform and publish under one version.
- Sign and notarize where certificates and keys exist: macOS Developer ID and notarization,
  Windows code signing, iOS signing, Android release keystore. Signing material lives in GitHub
  Secrets. A missing key must fail the job or be stated in the release notes; never label an
  unsigned build as signed.
- Assets: the platform installers, `worker.tar.gz`, and `sha256sums.txt` covering every file.
  One release asset limit is 2 GiB per file and 1,000 files per release.
- Release notes come from the tag message, as they do today.
- Publish once, after every build leg passes. Cleanup deletes the run's handoff artifacts after
  the release is published.
- Old version releases stay. Only pull request pre-releases are deleted.

## Signing: what we need

Pull request builds stay unsigned or ad-hoc signed. Version releases need keys for the platforms
we sign. We will go through these one at a time.

- **macOS:** Apple Developer Program account (team ID). A Developer ID Application certificate
  for signing. An App Store Connect API key, or an Apple ID app-specific password, for
  notarization.
- **iOS:** the same Apple Developer account. An iOS Distribution certificate and a provisioning
  profile for the app ID `dev.acornd.console`, or an App Store Connect API key with automatic
  signing.
- **Android:** a release keystore. We can generate this ourselves for free. A Play Console
  account costs $25 once, only if we publish there.
- **Windows:** a code-signing certificate and its password or cloud signing access. We can ship
  unsigned builds at first; Windows shows a SmartScreen warning for them.
- **Tauri updater:** a signing key we generate ourselves for free.

All keys and passwords go into GitHub Actions secrets, never into the repository or an artifact.
