# AGENTS.md

## Overview

Cloudup Desktop is an Electron menu-bar app that wraps the Cloudup web app (cloudup.com) in a webview. Native code handles OS integration only (tray, screenshot detection, drag-and-drop, upload streaming to S3); auth and upload orchestration live in the web app. See README.md for architecture.

This repo was extracted from the internal Cloudup monorepo, `cloudup-mono` (`apps/desktop`, August 2026). The backend services it talks to still live there.

## Conventions

- Commits: imperative mood, category prefix (`Fix:`, `Add:`, `Refactor:`, `Docs:`, `Housekeeping:`), subject under 72 chars
- Branches: based on `trunk`, prefix/kebab-case (`fix/`, `add/`, `feature/`, `update/`)
- Lint and tests MUST pass before merge: `make lint`, `make test`

## Development

- `make help` lists all targets; npm scripts in `package.json` are the source of truth
- Node version: `.nvmrc` (Node 25+ breaks electron-builder)
- Local development against `cloudup.test` requires the cloudup-mono dev stack running
- When adding or changing tests, run mutation testing (`make mutation-incremental`) — see `.agents/skills/desktop-mutation/SKILL.md` and `docs/desktop-mutation-workflow.md`

## CI and releases

- Buildkite (`.buildkite/pipeline.yml`): production-config build (staging via `CLOUDUP_ENV=staging`), signing, notarization on a8c Mac agents.
- Releases: Releases V2 triggers `.buildkite/release-pipelines/`, which run the fastlane lanes in `fastlane/Fastfile`. Builds go to the Apps CDN as `Cloudup Desktop`, Internal until `publish_release` makes them External. `DRY_RUN=true` makes the lanes log what they would push, upload, tag or trigger instead. `make test-fastlane` runs the release helper tests.
- GitHub Actions (`.github/workflows/desktop-build.yml`): lint + tests on Linux, unsigned production-config build on macOS (staging selectable on manual runs).
- **Apps CDN is the only distribution channel**: `electron-builder.yml` sets `publish: null`, and auto-updates stay off (`AUTO_UPDATE_ENABLED` in `src/shared/config.ts`) until the update feed exists. Do not add a publish target, enable updates, or publish artifacts anywhere else (including GitHub Releases on this repo) without an explicit decision.
- Signing secrets are Buildkite-agent env vars only. Never commit credentials, and never write credential files inside paths that electron-builder packages (`dist/`, `assets/`).

## Legacy client note

A legacy Objective-C Cloudup app (bundle ID `com.cloudup.Cloudup`, updates via `updates.cloudup.com`) still exists; migrating its users to this app (bundle ID `com.automattic.cloudup`) is a separate workstream, tracked internally.
