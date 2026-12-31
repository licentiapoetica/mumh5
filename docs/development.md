# Development

[Back to the README](../README.md)

## Running from source

You need Node.js 22 or newer, npm and Git. CI uses Node.js 26. The clone command below uses the GitHub CLI (`gh`).

```bash
gh repo clone licentiapoetica/mumh5
cd mumh5
npm ci
npm run dev
```

To install what you built, with a `mumh5` command and a menu entry, run `build/linux/install.sh` from the checkout (Linux). It builds the app and installs it in `~/.local`; run it again after pulling to update.

On first start, mumh5 asks you to set up your identity. If you already use Mumble on this computer, pick "Use my Mumble desktop identity" to keep your registrations. Then add a server with the plus button.

## Building installers

```bash
npm run dist:linux   # AppImage, .deb and .tar.gz (with install.sh and uninstall.sh from build/linux)
npm run dist:win     # NSIS installer
npm run dist:mac     # .dmg
```

Installers are written to `release/`. The Windows installer also builds on Linux with Wine installed; the macOS one needs a Mac. Pushing a version tag (`git tag v0.2.0 && git push origin v0.2.0`) makes the Gitea workflow in `.gitea/workflows/release.yml` build the Linux and Windows files and attach them to a release.

The GitHub [build workflow](../.github/workflows/build.yml) runs type checks, unit tests and the gateway's Rust checks and tests on pushes to `main`, pull requests targeting `main`, and manual runs. Desktop packaging and Docker builds run only for pushes and manual runs; pull requests do not build installers or images.

The workflow skips what a change does not touch (`scripts/ci-changes.sh`): the Rust job runs for the gateway's files, the Android job for `android/`, and a change of only documentation runs neither tests nor builds. Pushes are compared with the `snapshot` tag, so changes from a failed or cancelled run are still built. Manual runs do everything; a weekly run does all checks without building installers or images.

Successful builds from `main` update the [latest snapshot prerelease](https://github.com/licentiapoetica/mumh5/releases/tag/snapshot), with stable installer filenames and SHA256 checksums. The `snapshot` tag points to the built commit. Desktop installers are also kept as workflow artifacts for 14 days, including manual builds from other branches.

The Android app has a release of its own, [`android`](https://github.com/licentiapoetica/mumh5/releases/tag/android), replaced only when `android/` differs from its tag. Gradle builds it unsigned; a separate job signs and publishes it (`scripts/publish-android.sh`) with a key that only `main` can use. The repository's owner creates that key once, with `scripts/android-key.sh <folder>`, and keeps a copy offline: without it no installed app can be updated. Until there is a key, CI builds the app and publishes nothing.

Snapshot versions are made unique in CI (`0.2.0-snapshot.<run number>`, set with `npm version` before the build), because the in-app updater (`electron/updater.ts`, `electron-updater` with a generic feed on the snapshot release) installs only a higher version. The packaged app reads its feed from `-c.publish.url`; `scripts/publish-snapshot.sh` uploads `latest.yml` and `latest-linux.yml` with the installer names rewritten to the stable ones, and adds the `.tar.gz` to `latest-linux.yml`, which a `.tar.gz` install updates from (`electron/tar-install.ts`). Set `MUMH5_UPDATE_FEED` to a local server in an unpackaged app to try it (the E2E does).

Pushes and manual runs publish `ghcr.io/licentiapoetica/mumh5:sha-<full-commit-sha>`. Builds from `main` also update `ghcr.io/licentiapoetica/mumh5:latest`. The workflow uses the built-in `GITHUB_TOKEN`; package visibility is configured separately in GitHub.

## Development

```bash
npm run dev          # app with hot reload
npm run check        # type check
npm test             # unit tests
```

Tests against a real Mumble server, including an end-to-end test that drives the app:

```bash
docker run -d --name mumh5-test-murmur -p 64739:64738 -p 64739:64738/udp \
  -e MUMBLE_CONFIG_AUTOBANATTEMPTS=0 -e MUMBLE_SUPERUSER_PASSWORD=testsuper mumblevoip/mumble-server
MUMBLE_TEST_HOST=localhost:64739 npm test
npm run build
MUMBLE_TEST_HOST=localhost:64739 MUMBLE_SUPERUSER_PASSWORD=testsuper npm run test:e2e
npm run build:web
MUMBLE_TEST_HOST=localhost:64739 npm run test:e2e:web   # browser build through the gateway (built with cargo)
```

The web gateway is Rust (version in `rust-toolchain.toml`; it needs `protoc` and the OpenSSL and Opus development files, and the workspace tests also libvpx):

```bash
cargo fmt --all --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace
MUMH5_TEST_HOST=127.0.0.1 MUMH5_TEST_PORT=64739 cargo test --locked -p mumh5-web --test mumpeer_gateway
```

On Linux the end-to-end test forces X11, so it can run on a virtual display: `Xvfb :99 & DISPLAY=:99 npm run test:e2e`. See [CLAUDE.md](../CLAUDE.md) for the architecture and project conventions.

```
electron/   main process: window, TLS sockets, identities, tray
crates/     web gateway (Rust): web/ serves dist-web and bridges WebSocket to TLS, platform/ STUN and TURN, core/ Mumble
src/core/   Mumble protocol: framing, codec, client state, voice packets
src/lib/    shared app state, actions and menus, voice engine, sanitizing, file transfers
src/ui/     interface components and dialogs
proto/      Mumble.proto and MumbleUDP.proto from upstream
test/       unit, server and end-to-end tests
```

## Design notes

- [mumpeer-relay.md](mumpeer-relay.md) covers desktop screen sharing through a community relay, its protocol, and the integration test.

## README screenshots

See [the screenshot guide](screenshots/README.md) to regenerate the visual tour with disposable test clients and a real local Mumble server.
