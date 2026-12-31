# Release Checklist

This repo publishes five artifacts for each release:

- npm package: `@agegr/pi-web`, published by GitHub Actions (`.github/workflows/publish.yml`) when a `v*` tag is pushed
- Docker image: `ghcr.io/agegr/pi-web`, tagged `<version>`, `<major>.<minor>` and `latest`, published by the same workflow on the same tag (see [docker.md](./docker.md))
- macOS app: `Pi-Web-macos-arm64.zip` and `Pi-Web-macos-x64.zip`, built by `.github/workflows/macos-app.yml` on the same tag and attached to the GitHub Release (see [packaging/macos/build-app.sh](../packaging/macos/build-app.sh))
- Windows app: `Pi-Web-windows-x64.zip` and `Pi-Web-windows-arm64.zip`, built and started once by `.github/workflows/windows-app.yml` on the same tag and attached to the GitHub Release (see [packaging/windows/build-app.sh](../packaging/windows/build-app.sh))
- GitHub Release: `agegr/pi-web`

Use this checklist from a clean `main` checkout.

## 0. One-time Setup: npm Trusted Publishing

The publish workflow authenticates to npm with Trusted Publishing (OIDC). No npm token exists anywhere, so nothing expires or needs rotating.

On npmjs.com, open `@agegr/pi-web` → Settings → Trusted Publisher → GitHub Actions and enter:

- Organization or user: `agegr`
- Repository: `pi-web`
- Workflow filename: `publish.yml`
- Environment: leave empty
- Permissions: `npm publish` only. The workflow publishes directly; `npm stage publish` (a staged version that waits for a maintainer's 2FA approval) is not used.

Renaming the workflow file breaks publishing until this entry is updated. Settings → Publishing access is set to "Require two-factor authentication and disallow bypass 2fa tokens": Trusted Publishing is not a token and keeps working, and a manual `npm publish` still works with a 2FA prompt.

## 1. Preflight

```bash
git fetch origin
git status --short --branch
git log --oneline --decorate -5
git rev-list --left-right --count main...origin/main
gh auth status
node -e "const p=require('./package.json'); console.log(p.version)"
gh run list --branch main --workflow ci.yml --limit 1
```

Expected:

- `git status` is clean: `npm version` refuses a dirty tree.
- `main` and `origin/main` are aligned (`0	0`), and every commit meant for this release is on `origin/main`. A commit merged only locally has had no CI run: push `main` first and wait for CI.
- GitHub is authenticated as an account that can push and create releases.
- CI on the commit you are releasing passed. The publish workflow only builds; it does not lint or test.

Nothing is built locally, so a running dev server on 30141 is safe, and a local `.next/server/route-cache/` cannot leak into the package: CI builds from a fresh checkout.

Before bumping, confirm the next version is free (replace `<version>`):

```bash
npm view @agegr/pi-web@<version> version --registry https://registry.npmjs.org/   # expect E404
git ls-remote --tags origin v<version>                                            # expect empty
```

## 2. Bump, Commit and Tag

Patch release:

```bash
npm run release
```

The release script runs:

```bash
npm version patch -m "Release v%s"
```

It bumps `package.json` and `package-lock.json`, commits them as `Release v<version>`, and creates the annotated tag `v<version>`. Nothing leaves your machine yet.

For a minor (or major) release, name the bump yourself:

```bash
npm version minor -m "Release v%s"
```

Choosing the bump: look at `git log --oneline v<previous>..HEAD`. A batch of `feat:` commits (new UI, new commands, new settings) is a minor; only fixes and small adjustments is a patch. Decide before pushing, since a published version cannot be reused.

Check the result before pushing:

```bash
git show --stat HEAD
git tag --points-at HEAD
```

## 3. Push: CI Publishes to npm and GHCR

```bash
git push origin main v<version>
```

Push the release tag by name. Do not use `git push --tags`: the local checkout holds tags fetched from contributor forks that are not on origin, and `--tags` publishes them (it leaked a stray `v0.10.5`, on a commit that is on no branch, during the v0.11.0 release). If you ever need `--tags`, compare `git tag` with `git ls-remote --tags origin` first.

The tag starts the Release workflow (`publish.yml`). Its `check-tag` job fails the run at once if the tag is not `v` + the `package.json` version; after it, two jobs run side by side:

- `npm` runs `npm ci`, `npm run build` and `npm publish --access public`. It takes about three minutes.
- `container` builds `linux/amd64` and `linux/arm64` images and pushes them to GHCR. The arm64 half runs under QEMU: the v0.14.1 build took 33 minutes of its 45-minute timeout.

The same tag starts the macOS App workflow (`macos-app.yml`). It builds the app for both architectures from the tagged commit, five to ten minutes, and attaches the two zips to the tag's GitHub Release. When the release does not exist yet it creates it as a draft, which step 5 publishes. The Windows App workflow (`windows-app.yml`) does the same for the two Windows zips, and also starts the x64 app on the runner and checks it; it takes about fifteen minutes. Whichever of the two gets there first creates the draft, and the other attaches to it. With each zip goes a small `.json` of the same name: its version, URL and sha256, which the installed apps read to find the update (`packaging/update-feed.mjs`). A zip replaced by hand needs its `.json` replaced too, or the Mac app refuses the download.

Follow them:

```bash
gh run list --workflow publish.yml --limit 1
gh run list --workflow macos-app.yml --limit 1
gh run list --workflow windows-app.yml --limit 1
gh run watch <run-id> --exit-status
```

The same push to `main` also redeploys the home page and the demo (`site-pages.yml`), since the release commit changes `package.json`.

Notes:

- `gh run watch` can return a non-zero exit while the run is still going (it did on the long container build). Check `gh run view <run-id>` before treating it as a failure.

- A newly published version may take a few minutes to show up. `npm view @agegr/pi-web@<version> version` can return E404 and `npm view @agegr/pi-web version` can show the previous version even though the workflow log printed `+ @agegr/pi-web@<version>`. This is registry propagation, not a failed publish: do not re-run the workflow. Poll the registry until the version appears:

```bash
curl -s https://registry.npmjs.org/@agegr%2Fpi-web/<version> | head -c 80   # JSON once it exists, "version not found" before
npm view @agegr/pi-web dist-tags --registry https://registry.npmjs.org/
npm view @agegr/pi-web versions --json --registry https://registry.npmjs.org/
```

- The package carries a provenance statement linking it to the workflow run; the npm page shows it.

If the workflow fails before `npm publish` succeeds, the version is still free:

- A passing cause (npm or GitHub outage): `gh run rerun <run-id>`.
- A code or config fix: land it on `main`, then move the tag to the fixed commit and push it again. This is safe only while npm does not have the version (check with the `curl` above):

```bash
git tag -d v<version>
git push origin :refs/tags/v<version>
git tag -a v<version> -m "Release v<version>"
git push origin main v<version>
```

- An `ENEEDAUTH` or 404 on `npm publish` means the Trusted Publisher entry (step 0) does not match this repository and `publish.yml`.

If the `container` job fails after npm has the version, the tag can no longer move. A passing cause: `gh run rerun <run-id> --failed`, which reruns that job only; image tags are overwritten, so a partial push does no harm. A rerun builds the tagged commit again, so a fix to the Dockerfile or the workflow reaches GHCR only with the next release.

The same holds for the macOS App and Windows App runs: a passing cause is `gh run rerun <run-id> --failed`, and the upload uses `--clobber`, so a rerun replaces any zip already attached. A fix to `packaging/` reaches the apps only with the next release. Until both runs have attached their zips, leave the release a draft (step 5).

### Pushed the tag too early

If the tag went out before the release was ready (a commit still missing, say), cancel the Release run before `npm publish` runs, and the two app runs with it:

```bash
gh run cancel <run-id>                                                        # Release, macOS App and Windows App
curl -s https://registry.npmjs.org/@agegr%2Fpi-web/<version> | head -c 80   # still "version not found"
gh release view v<version> --repo agegr/pi-web --json isDraft,assets         # a draft one of the app runs may have created
```

Then either move the tag once the fix is on `main`, as above, or release the next patch instead. Moving the tag starts the app runs again, and they replace the zips on the same draft. Releasing the next patch instead leaves an unpublished `v<version>` tag on origin, as `v0.14.0` was: delete its draft (`gh release delete v<version> --repo agegr/pi-web --yes`, which keeps the tag), base the next release notes on the last version that was published, and say there that the skipped tag was never released.

## 4. Generate Release Notes from Commits

Use the previous release tag as the base.

```bash
git log --oneline --decorate v<previous>..v<version>
git log --format='%h%x09%s%n%b' v<previous>..v<version>
git diff --stat v<previous>..v<version>
```

Write the release notes from those commits, not from memory. Include both Chinese and English sections. Keep commit hashes or PR numbers next to each item when useful.

- Check commands, flags and setting names against `README.md` and the code before writing them down.
- Thank outside contributors by name: `git log --format='%h %an | %s' v<previous>..v<version>` lists authors, and the previous release's notes show the style.
- Open with the install/upgrade command (`npm install -g @agegr/pi-web@latest`), as earlier releases did.
- Write the notes to a file outside the repo (for example `NOTES=$(mktemp)`), or pass them through stdin as shown below. A `release-notes.md` in the repo root is an untracked file in the next release's `git status`.

Suggested structure:

```markdown
## 中文

基于 `v<previous>..v<version>` 的提交整理。

### 新增

- ...

### 修复

- ...

### 改进

- ...

### 内部调整

- 发布 npm 包 `@agegr/pi-web@<version>`、镜像 `ghcr.io/agegr/pi-web:<version>`，以及 Mac 和 Windows 桌面应用（见下方 Assets）。

## English

Prepared from commits in `v<previous>..v<version>`.

### Added

- ...

### Fixed

- ...

### Improved

- ...

### Internal

- Published npm package `@agegr/pi-web@<version>`, image `ghcr.io/agegr/pi-web:<version>`, and the Mac and Windows desktop apps (see Assets below).
```

## 5. Create or Update the GitHub Release

The macOS App or Windows App workflow has normally created the release already, as a draft holding the app zips. Wait until both runs have succeeded and the draft lists all four zips, each with its `.json`:

```bash
gh release view v<version> --repo agegr/pi-web --json isDraft,assets -q '{draft: .isDraft, assets: [.assets[].name]}'
```

Then add the notes and publish it:

```bash
gh release edit v<version> \
  --repo agegr/pi-web \
  --draft=false \
  --notes-file "$NOTES"
```

Publishing is what releases the apps: Pi Web.app and Pi Web.exe offer an update only once its version is the latest published release, so a draft can wait for its notes. It also moves the README's download links (`releases/latest/download/Pi-Web-<platform>-<arch>.zip`) to this release, so a release published without all four zips breaks those links until they are attached. The apps cannot check for updates while the latest release lacks their `.json`.

If the workflow has not created it (it failed, or is still running), create the release yourself; the workflow attaches the zips to it when it gets there:

```bash
gh release create v<version> \
  --repo agegr/pi-web \
  --verify-tag \
  --title "v<version>" \
  --notes-file "$NOTES"
```

If the release is published and only the notes need updating:

```bash
gh release edit v<version> \
  --repo agegr/pi-web \
  --notes-file "$NOTES"
```

You can avoid a temporary file by passing notes through stdin:

```bash
gh release edit v<version> --repo agegr/pi-web --notes-file - <<'EOF'
## 中文

...

## English

...
EOF
```

## 6. Final Verification

```bash
gh release view v<version> --repo agegr/pi-web
gh run list --workflow publish.yml --limit 1
npm view @agegr/pi-web@<version> version --registry https://registry.npmjs.org/
npm view @agegr/pi-web dist-tags --registry https://registry.npmjs.org/
git status --short --branch
git log --oneline --decorate -3
git ls-remote --tags origin
```

Check that the image can be pulled without signing in:

```bash
T=$(curl -s "https://ghcr.io/token?scope=repository:agegr/pi-web:pull" | node -p 'JSON.parse(require("fs").readFileSync(0)).token')
for tag in <version> <major>.<minor> latest; do
  printf '%s: ' "$tag"
  curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $T" \
    -H 'Accept: application/vnd.oci.image.index.v1+json' \
    "https://ghcr.io/v2/agegr/pi-web/manifests/$tag"
done
```

Check that the desktop download links, which the README and the home page share, resolve:

```bash
for zip in macos-arm64 macos-x64 windows-x64 windows-arm64; do
  printf '%s: ' "$zip"
  curl -s -o /dev/null -w '%{http_code}\n' "https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-$zip.zip"
done
```

And that the installed apps find this version:

```bash
for app in macos-arm64 macos-x64 windows-x64 windows-arm64; do
  curl -sL "https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-$app.json"
done
```

Expected:

- GitHub Release exists and is not a draft unless intentionally published as one.
- The Release run for `v<version>` succeeded, both its `npm` and `container` jobs.
- The macOS App run for `v<version>` succeeded, and the release lists `Pi-Web-macos-arm64.zip` and `Pi-Web-macos-x64.zip`.
- The Windows App run for `v<version>` succeeded, and the release lists `Pi-Web-windows-x64.zip` and `Pi-Web-windows-arm64.zip`.
- npm exact version resolves and `latest` points at it (allow a few minutes, see step 3).
- Every image tag answers `200`.
- Every desktop download link answers `302` (a redirect to the zip), not `404`.
- Every app's `.json` names `<version>`.
- The home page (https://agegr.github.io/pi-web/) links “What's new in `v<version>`” above its title.
- `git ls-remote --tags origin` shows no tag you did not mean to publish.
- `main` is aligned with `origin/main`.
- `HEAD` points at the release commit and `v<version>` tag.

## Example Packages

The two web card examples are published to npm from their folders, so a user who installed Pi Web from npm can try them with one `pi install`: `@agegr/pi-ask-user` (`examples/pi-ask-user`) and `@agegr/pi-tic-tac-toe` (`examples/pi-tic-tac-toe`). They are not part of a Pi Web release and have their own versions. Publish one by hand, with npm's 2FA prompt, only when its folder changed since its last version.

```bash
cd examples/pi-ask-user          # or examples/pi-tic-tac-toe
npm view @agegr/pi-ask-user version --registry https://registry.npmjs.org/   # the last published version (E404 before the first)
npm version patch --no-git-tag-version                                         # not for the first publish, which is 0.1.0
npm pack --dry-run                                                             # the files: extension, TUI, first-run hint, web card, README
npm publish
```

Commit the version bump on `main` with the change it publishes. Check it from a scratch agent dir, which leaves your own pi setup alone:

```bash
PI_CODING_AGENT_DIR=$(mktemp -d) pi install npm:@agegr/pi-ask-user
```

`@agegr/pi-remote-desktop` (`examples/pi-remote-desktop`) carries compiled programs of macOS and Windows, so no computer packs it alone. The `Remote Desktop` workflow does, on a pull request that touches it or by hand. Raise the version in `package.json`, merge it, run the workflow on `main`, and publish what it packed:

```bash
gh workflow run remote-desktop.yml --ref main
gh run download <run id> --name pi-remote-desktop --dir /tmp/pi-remote-desktop
npm publish /tmp/pi-remote-desktop/agegr-pi-remote-desktop-<version>.tgz
```
