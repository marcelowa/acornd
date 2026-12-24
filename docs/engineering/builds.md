# Builds and releases

Agreed 2026-12-19; selective pull request builds agreed 2026-12-24. This is the policy for CI build jobs, artifacts and release files.

## What we agreed

1. Artifacts are scratch space inside one workflow run. Release assets are the product.
2. Every platform builds in its own job. Shared output is built once and passed on only when that
   is cheaper than rebuilding it.
3. Every pull request keeps the fast correctness gates in `ci.yml`. Native builds run only for
   the affected platforms, and a testable pre-release is opt-in. A version release comes from a
   merged commit.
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
The cleanup job in `build.yml` stops new build-up.

## Platforms and jobs

| Target | Runner | Output |
|---|---|---|
| Linux desktop | `ubuntu-26.04` | AppImage, deb, rpm |
| Windows desktop | `windows-latest` | MSI or NSIS installer |
| macOS desktop | `macos-latest` (arm64) and `macos-15-intel` | `.app`, `.dmg` |
| Android | `ubuntu-26.04` with Android SDK/NDK and Java | APK for test builds; APK/AAB for release |
| iOS | macOS runner with Xcode | unsigned simulator `.zip` (no Apple Developer Program account; `.ipa` only if signing secrets are added later) |

All of these are standard public-repository runners. They are free, with 20 concurrent jobs
total and 5 concurrent macOS jobs. Each job has 6 hours. Linux and Windows have 4 vCPU and
16 GB. macOS arm64 has 3 vCPU and 7 GB; the Intel runner has 4 vCPU and 14 GB.

One build workflow, `.github/workflows/build.yml`, runs on pull requests, pushes to `main`,
`v*` tags and manual dispatch. It builds the shared frontend, worker sources and four gateway
binaries when the full matrix is selected, then runs one job per selected platform target.
Pull request builds are selective and upload to a draft `pr-<n>` pre-release only when
`build:publish` is requested; the release is removed by `pr-close.yml` when the pull request
closes. Tag builds publish one release with `sha256sums.txt`. Main pushes run the full matrix
as validation and publish nothing. The gateway and worker release jobs are folded into the same
workflow; `release.yml` is gone. Unsigned and ad-hoc builds state their status in the release
notes. Owner decision (2026-12-23): there is no Apple Developer Program account, so macOS builds
use a self-signed code-signing certificate when its secrets exist, and iOS ships an unsigned
simulator `.zip`; signing secrets for other platforms are still collected. `gen/apple` is
generated by the iOS job with `tauri ios init` when it is absent.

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
- Use ad-hoc or debug signing for pull request builds where possible. macOS pull request builds
  sign with the self-signed certificate when its secrets exist, so the keychain identity can be
  tested. Keep full signing and notarization for version releases where available. Signing adds
  minutes and needs secrets.
- Skip builds when nothing client-related changed (for example, docs, Go-only or script changes).
- Re-run only the failed job. Keep jobs independent so this is possible.

## Pull request selection

Pull requests do not run the full platform matrix by default. The `select` job runs on every
pull request (the workflow has no path filter, so adding or removing a label re-runs selection,
even on a docs-only pull request). It reads the changed files and labels and emits one flag per
job. A `gate` job always reports: it passes when every selected job passed and unselected jobs
were skipped, and fails when any selected job failed. If build checks are ever required status
checks, require only the gate, never an individual platform job.

Changed paths select these jobs:

| Changed path | Selected build |
|---|---|
| `frontend/**`, `worker/**` | Linux desktop smoke |
| `desktop/**` except the platform-specific and shared mobile paths below | Linux desktop smoke |
| `desktop/core/src/mobile.rs`, `desktop/src-tauri/src/mobile_*.rs`, `desktop/src-tauri/capabilities/mobile.json` | Android and iOS |
| `desktop/src-tauri/gen/android/**`, `desktop/src-tauri/icons/android/**`, `desktop/src-tauri/src/android_jni.rs` | Android |
| `desktop/src-tauri/gen/apple/**`, `desktop/src-tauri/icons/ios/**` | iOS |
| `docs/**`, any `*.md`, `gateway/**`, `.github/**`, `scripts/**`, `Makefile`, any other path | none |

The Linux desktop smoke is one representative target: it builds the frontend and the Linux
desktop packages (AppImage, deb, rpm) without creating a release. Android and iOS build their
debug/unsigned validation artifacts the same way.

Labels add targets on any pull request:

| Label | Effect |
|---|---|
| `build:all` | Full matrix: Linux, Windows, macOS arm64, macOS Intel, Android, iOS, gateway and worker |
| `build:desktop` | Linux desktop smoke |
| `build:android` | Android |
| `build:ios` | iOS |
| `build:publish` | Upload the selected build to the draft `pr-<n>` pre-release and publish it |

`build:publish` needs at least one selected platform, from changed paths or another build label.
Without it, selective pull request builds compile and validate without creating a release or
tag. Adding `build:publish` to a docs-only pull request does nothing.

Trigger summary:

| Event | Selection | Release behavior |
|---|---|---|
| `pull_request` opened, synchronized, reopened, labeled, unlabeled | Paths and labels above | No release unless `build:publish` and a platform are selected |
| Push to `main` | Full matrix | Validation only; no draft, release assets or version release |
| Push of a `v*` tag | Full matrix | Publishes one version release with `sha256sums.txt` and runs cleanup |
| `workflow_dispatch` | `platform` input: `all` (default), `desktop`, `android`, `ios` or `none` | Validation only; use a `v*` tag to release |

## Release channels

### Pull request test build

A pull request runs only the targets selected by changed paths or labels. Routine selective
builds validate compilation and packaging and upload nothing to a release.

- Trigger: `pull_request` opened, synchronized, reopened, labeled and unlabeled. The selection
  job applies the path and label rules; there is no separate workflow path filter.
- Upload and publish only when the `build:publish` label is present and at least one platform
  is selected. The version includes the pull request number and short commit SHA, and the
  release is tagged `pr-<number>`, marked as a pre-release and never as latest. The tag points
  at the pull request head commit.
- Upload the selected assets to a draft release. A final job publishes it only after every
  selected platform leg passes. A failed run leaves the draft for inspection; the next run
  replaces its assets.
- Test builds are unsigned or ad-hoc signed, and the release notes say so. macOS test builds
  also sign with the self-signed certificate when its secrets exist. macOS users may still need
  to right-click and choose Open because the certificate is self-signed and not notarized.
  Android uses a debug key. iOS uses an unsigned simulator build because there is no Apple
  Developer Program account.
- When the pull request closes, delete its pre-release and tag, and delete its caches.
- Publish only `.dmg`, `.exe`, `.apk`/`.aab`, `.ipa` and the checksum file. No logs or internal
  intermediates.

### Main push validation

- Trigger: a push to `main`, once per merge.
- Runs the full matrix (frontend, worker, gateway, every desktop target, Android and iOS) to
  catch packaging breakage after merge.
- Builds use the `main` channel with a `<base>-main.<sha>` version label. No draft release is
  created and no release assets are uploaded. Handoff artifacts keep their 1-day retention.

### Version release after merge

- Trigger: a version tag `v*` on `main`, created after the pull request is merged. The existing
  `make release V=...` creates this tag. Releasing stays a manual step; a merge does not cut a
  version by itself.
- A tag with a hyphen, such as `v0.35.0-rc.1`, is a pre-release. A plain version tag is the
  latest release.
- Build from the tagged commit. Build every platform and publish under one version.
- Sign where certificates and keys exist: macOS with the self-signed certificate, Windows code
  signing, iOS signing, Android release keystore. Notarization needs an Apple Developer Program
  account; macOS builds are signed but not notarized. Signing material lives in GitHub Secrets.
  A missing key must fail the job or be stated in the release notes; never label an unsigned
  build as signed. iOS stays unsigned simulator-only until an Apple Developer Program account
  exists.
- Assets: the platform installers, `worker.tar.gz`, and `sha256sums.txt` covering every file.
  One release asset limit is 2 GiB per file and 1,000 files per release.
- Release notes come from the tag message, as they do today.
- Publish once, after every build leg passes. Cleanup deletes the run's handoff artifacts after
  the release is published.
- Old version releases stay. Only pull request pre-releases are deleted.

## Signing: what we need

Pull request builds are unsigned or ad-hoc signed, except macOS when the self-signed signing
secrets exist. Version releases need keys for the platforms we sign. We will go through these
one at a time.

Owner decision (2026-12-23): there is no Apple Developer Program account. macOS signs with a
self-signed code-signing certificate so its code identity stays stable across launches and
updates. This keeps access to the OS keychain trusted: macOS ties a keychain item's ACL (the
list of apps allowed to read it) to the signing identity. A new unsigned or ad-hoc build has a
new identity, so macOS asks for keychain access again. A self-signed certificate needs no Apple
account. Gatekeeper still warns on first open, and the certificate cannot be notarized. iOS
stays unsigned simulator-only until an Apple account exists. Other platforms can still be signed
one at a time.

- **macOS:** a self-signed Code Signing certificate, not an Apple Developer Program certificate.
  Three GitHub Actions secrets:
  - `APPLE_CERTIFICATE`: single-line base64 of the exported `.p12` file.
  - `APPLE_CERTIFICATE_PASSWORD`: password set when exporting the `.p12`.
  - `APPLE_SIGNING_IDENTITY`: certificate Common Name, used to select the identity.
  Pull request, main-push and version release macOS builds sign when `APPLE_CERTIFICATE` exists.
  No notarization is done, because a self-signed certificate cannot be notarized. The workflow
  still exports the optional Apple notarization secrets when set, but none are needed.
- **iOS:** the same Apple Developer account. An iOS Distribution certificate and a provisioning
  profile for the app ID `dev.acornd.console`, or an App Store Connect API key with automatic
  signing.
- **Android:** done. The release keystore is PKCS12 (`acornd-release.p12`), alias `acornd`,
  certificate SHA-256 `32:3B:54:2E:FB:79:36:B9:89:DF:19:5A:80:B2:02:DC:A1:10:4D:CE:99:2E:8F:BD:05:7E:6C:28:3F:97:B5:E1`.
  A Play Console account costs $25 once, only if we publish there.
- **Windows:** a code-signing certificate and its password or cloud signing access. We can ship
  unsigned builds at first; Windows shows a SmartScreen warning for them.
- **Tauri updater:** a signing key we generate ourselves for free.

All keys and passwords go into GitHub Actions secrets, never into the repository or an artifact.

### macOS self-signed signing

Secrets: `APPLE_CERTIFICATE` (single-line base64 of the exported `.p12`),
`APPLE_CERTIFICATE_PASSWORD` (the `.p12` export password) and `APPLE_SIGNING_IDENTITY` (the
certificate Common Name). The build imports the certificate into a temporary keychain and signs
the `.app` and `.dmg`. Pull request, main-push and version release builds sign when
`APPLE_CERTIFICATE` exists. Never commit the certificate or password, upload them as artifacts,
or print them in logs.

One-time setup on a Mac with Keychain Access:

1. Open Keychain Access, select the login keychain, then choose Keychain Access -> Certificate
   Assistant -> Create a Certificate.
2. Set Name to the identity name (this becomes the Common Name), choose `Code Signing` as the
   certificate type, tick "Let me override defaults", and set a long validity such as 3650 days
   (10 years). Create the certificate.
3. Find the new certificate in My Certificates, select it, and export it as a `.p12` file with a
   password.
4. Encode the `.p12` as one line of base64: `base64 < acornd-code-signing.p12 | tr -d '\n'`.
   Put the result in `APPLE_CERTIFICATE`, the export password in
   `APPLE_CERTIFICATE_PASSWORD`, and the certificate Common Name in `APPLE_SIGNING_IDENTITY`.
5. Delete the exported `.p12` file from disk when done.

On a Mac, check a built app with `codesign -dv --verbose=4 path/to/acornd.app` and
`codesign --verify --deep --strict path/to/acornd.app`. The first prints the signing identity
(`Authority`) and bundle identifier. CI runs both checks after every signed macOS build.

Local Mac builds need the same certificate in the login keychain, with `APPLE_SIGNING_IDENTITY`
set to its Common Name (or the same identity in the Tauri macOS signing config), to keep the
same identity and keychain access. Otherwise macOS sees a different identity and asks again.

### Android release signing

Secrets: `ANDROID_KEYSTORE_BASE64` (base64 of the PKCS12 keystore), `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS` (`acornd`) and `ANDROID_KEY_PASSWORD`. The build decodes the keystore to a
temporary file under `$RUNNER_TEMP`, passes it to Gradle through `ANDROID_KEYSTORE_PATH`,
`ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`, and deletes the file
in an always step. Never commit the keystore or password, upload them as artifacts, or print them
in logs.

Tag builds sign the release APK and AAB with the release keystore when all four secrets are
present. If they are missing, the release build falls back to the debug key so the APK stays
installable, and the release notes say `debug-signed (release keystore not configured)`. Pull
request builds stay debug-signed. Keep a backup of the keystore and its password in a password
manager: losing the key means new builds cannot replace an installed release build or keep the
same signing identity in Play.
