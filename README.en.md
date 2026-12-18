# Octopus

[简体中文](README.md)

Octopus is a local-first desktop release tracker for following version histories across software, open-source projects, and libraries you depend on.

## Core features

### Projects and synchronization

- Add public GitHub or Gitee repositories to local groups and move projects between groups.
- Synchronize immediately after adding a project, synchronize again manually, or cancel an in-progress synchronization.
- Fetch public releases and fall back to recent tags when a repository has no releases.
- See synchronization status, the last successful time, and failure details, then retry after a network error.

### Release reading

- Browse a release timeline per project and switch quickly between historical releases.
- View the version, title, publish date, author, prerelease marker, and original source link.
- Read the original release notes and inspect asset metadata such as file name, size, and download count.

### Chinese translation

- Translate release notes into Simplified Chinese, switch between the original and translated text, and request a fresh translation.
- Use LibreTranslate, Baidu, Google, or Microsoft translation services.
- Use OpenAI-compatible AI services with multiple profiles, a base URL, model, optional API key, custom headers, and a connection test before saving.

### Download management

- Download release assets from the original URL or a configured mirror.
- See live progress, transfer speed, destination path, and failure details.
- Pause, resume, cancel, or retry tasks; open the containing folder for a completed download.
- Filter tasks by all, active, completed, or failed state.

### Local settings

- Follow the system UI language or choose Simplified Chinese or English.
- Configure an HTTP(S) network proxy and the download directory.
- Add, edit, enable, disable, remove, and reorder custom download mirrors.
- Save network, download, mirror, and translation settings independently, with an unsaved-change prompt when switching categories.

### Local-first storage

- Groups, projects, releases, assets, synchronization state, translation results, and download tasks are stored in SQLite under the application data directory.
- Translation credentials, AI API keys, and sensitive custom headers are kept in the operating system credential store rather than SQLite.
- The frontend calls the Rust backend through Tauri commands and never accesses the database directly.

## Basic usage

1. Open **Projects**. Use Ctrl/Cmd + K to search and the project menu to pin, move or remove a project. Removal deletes local release and translation history but not downloaded files.
2. Paste a GitHub or Gitee URL or enter a repository manually to add and sync. Octopus JSON exports contain groups and repository names only. Import skips existing repositories without moving them.
3. Select a project in the sidebar and a release in the timeline. Use **Sync now** to refresh it; an active synchronization can be canceled.
4. Read the original release notes. After configuring translation, generate a Chinese translation, switch between the original and translated text, or translate again.
5. Choose the original source or a mirror beside an asset, then manage the task from **Downloads**.
6. Open **Updates** to filter releases by group, unread status and channel. Open any entry to read that version, or sync all projects (including new imports).

## Settings

### General

Choose the language and theme. Filter subscriptions by release channel and tag keywords without filtering project history. Periodic sync while running, notifications and closing to the system tray are opt-in. Quit from the tray menu to stop background work. An optional GitHub token is stored in the system keychain; no write permissions are needed for public projects.

### Network

Set an `http://` or `https://` proxy URL without embedded credentials. GitHub, Gitee, and translation requests use this proxy; mirror downloads connect directly.

### Downloads and mirrors

- Choose and open the default download directory.
- Configure mirrors with URL templates; `{url}` is replaced with the original asset URL.
- Enable, disable, and reorder mirrors independently. The original download source remains available so the user chooses the source for each asset.

### Translation

Choose between two modes:

- **Translation service**: LibreTranslate, Baidu, Google, or Microsoft. Depending on the service, configure an endpoint, app ID, project ID, region, or credential.
- **AI translation**: an OpenAI-compatible Chat Completions endpoint. Each profile has a name, base URL, model, optional API key, and custom headers; create multiple profiles and select the active one.

The translation target is currently fixed to Simplified Chinese. Credentials are managed by the operating system credential store; the UI reports when that service is unavailable.

## Local development

### Prerequisites

- Node.js and npm.
- The Rust toolchain.
- The [Tauri 2 system dependencies](https://v2.tauri.app/start/prerequisites/) for your platform.

### Install dependencies and start the desktop development environment

```bash
npm install
npm run tauri dev
```

### Tests and frontend build

```bash
npm run test
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
```

### Build desktop bundles

```bash
npm run tauri build
```

Tauri writes platform-specific bundles under `src-tauri/target/release/bundle/`.

## Architecture

- **Tauri 2**: desktop window, system dialogs, folder opening, and the frontend/backend command boundary.
- **React 18 + Vite 5 + TypeScript**: projects, releases, downloads, and settings UI.
- **TanStack Query + Zustand**: asynchronous service state and lightweight UI selection state.
- **Rust**: GitHub/Gitee providers, synchronization cancellation, translation providers, network routing, download management, and Tauri commands.
- **SQLite + SQLx**: local application data, synchronization state, translation results, and download task persistence.
- **Operating system credential store**: sensitive translation-service and AI-profile credentials.

Key directories:

```text
src/app/                 Application shell and top-level navigation
src/features/releases/  Release timeline, reading, translation, and asset entry points
src/features/downloads/ Download task UI and live events
src/features/settings/  Categorized settings and configuration validation
src/lib/commands.ts      Frontend wrappers for Tauri commands
src-tauri/src/           Rust business services and desktop commands
src-tauri/migrations/    SQLite database migrations
```

## Data and privacy

- Octopus does not require an account; application data stays on the local device by default.
- Sync, avatar lookups, connection tests, translations, summaries and downloads contact their respective services. AI translation and summarization send release content to the configured service when requested.
- There is currently no cloud or cross-device synchronization.

## Current boundaries

Octopus targets public GitHub and Gitee repositories. There is no account, cloud synchronization, additional package source such as npm or PyPI, or mobile app. Downloads can resume within a session only, and restart when the remote file identity cannot be verified.
