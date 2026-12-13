# AGENTS.md

## Overview

Cloudup Desktop is an Electron menu-bar app that wraps the Cloudup web app (cloudup.com) in a webview. Native code handles OS integration only (tray, screenshot detection, drag-and-drop, upload streaming to S3); auth and upload orchestration live in the web app. See README.md for architecture.

This repo was extracted from the private Cloudup server repo in August 2026. The backend services it talks to still live there.

## Public repository

This repo is **public**. Anything written to it or about it is world-readable, and stays in git history even if deleted or force-pushed later. That covers code, comments, tests and fixtures, commit messages, branch names, PR titles, descriptions and comments, and issues.

**Remind the user that the repo is public** whenever a task involves committing, pushing, or writing a PR, issue or comment, and whenever they ask for something that touches the points below. Check your own output against them before you commit or post it.

**No secrets or sensitive data.**
- Never include credentials, tokens, API keys, passwords, private keys, signing material or `.env` contents. Secrets stay in CI agent environment variables (see CI and releases below).
- Don't include personal or customer data, real production responses or logs, or internal infrastructure details beyond what the code needs.
- Describe security work in general terms, such as "hardening". Don't describe specific weaknesses, audits or findings, or point to issues that discuss them.

**Don't reference internal resources by accident.**
- Avoid mentioning internal docs, private repositories, paths in private repositories, issue or ticket numbers, private PR numbers, chat channels, internal hostnames and internal tools. Use plain words instead (for example, "the web app") and link only to public resources.
- Existing plain-text mentions of internal resources were added on purpose. Don't copy the pattern into new text.
- Call the private server repository "the Cloudup server repo". Don't use its internal name.
- Include an internal reference only if the user has explicitly asked for it knowing the repo is public. If a request seems to call for one, say so and confirm before adding it. When unsure, leave it out and ask.

## Conventions

- Commits: imperative mood, category prefix (`Fix:`, `Add:`, `Refactor:`, `Docs:`, `Housekeeping:`), subject under 72 chars
- Branches: based on `trunk`, prefix/kebab-case (`fix/`, `add/`, `feature/`, `update/`)
- Lint and tests MUST pass before merge: `make lint`, `make test`

## Development

- `make help` lists all targets; npm scripts in `package.json` are the source of truth
- Node version: `.nvmrc` (Node 25+ breaks electron-builder)
- Local development against `cloudup.test` requires the Cloudup server repo's dev stack running
- When adding or changing tests, run mutation testing (`make mutation-incremental`) — see `.agents/skills/desktop-mutation/SKILL.md` and `docs/desktop-mutation-workflow.md`

## CI and releases

- Buildkite (`.buildkite/`): production-config build (staging via `CLOUDUP_ENV=staging`), signing, notarization on a8c Mac agents. Ordinary CI only — production release lanes are a future, separate structure (`.buildkite/release-pipelines/`).
- GitHub Actions (`.github/workflows/desktop-build.yml`): lint + tests on Linux, unsigned production-config build on macOS (staging selectable on manual runs).
- **Distribution (decided, not yet live)**: builds go to the WordPress.com Apps CDN via Releases v2 and Buildkite release lanes, and the app updates with Electron's built-in `autoUpdater` (Squirrel.Mac) from a WordPress.com update endpoint, following WordPress Studio. Apps Infra hasn't set up Cloudup's endpoint yet, so `UPDATE_FEED_URL` is null and `AUTO_UPDATE_ENABLED` is off in `src/shared/config.ts`. Keep `publish: null` in `electron-builder.yml`: the CDN upload belongs in fastlane release lanes, not electron-builder. Do not publish artifacts anywhere (including GitHub Releases on this repo) or enable updates until that endpoint is tested end to end. Only macOS updates are supported; the Windows NSIS build can't be updated by the built-in updater.
- Signing secrets are Buildkite-agent env vars only. Never commit credentials, and never write credential files inside paths that electron-builder packages (`dist/`, `assets/`).

## Legacy client note

A legacy Objective-C Cloudup app (bundle ID `com.cloudup.Cloudup`, updates via `updates.cloudup.com`) still exists; migrating its users to this app (bundle ID `com.automattic.cloudup`) is a separate workstream, tracked internally.
