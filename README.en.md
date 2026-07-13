# Octopus

Octopus is a desktop-first local app for tracking release history of open source software and libraries you care about.

## First release scope

- Add GitHub or Gitee repositories to local groups.
- Switch by “group → project”.
- View release version, publish time, source link, attachments, and original release notes.
- Store all data locally in SQLite: groups, projects, releases, assets, sync state, and translation placeholders.
- Chinese translation is a placeholder in this version. The UI always shows the original text and states that Chinese translation is not configured.
- Configure UI language, network proxy, ordered download mirrors, and translation provider credentials in categorized local settings; sensitive credentials stay on the device.

## Stack

- Tauri 2 desktop shell.
- React + Vite + TypeScript renderer.
- Rust backend owns SQLite, GitHub/Gitee providers, sync state, and Tauri commands.
- The frontend renders UI state and calls commands; it does not connect to SQLite directly.

## Development

```bash
npm install
npm run test
npm run build
npm run tauri dev
```

Rust backend tests:

```bash
cd src-tauri
cargo test
```

## Boundaries

This version does not include accounts, cloud sync, private repositories, npm/PyPI sources, system notifications, tray background mode, real AI/machine translation, or a mobile app. Multi-platform readiness is limited to the React/Rust command boundary, provider abstraction, and responsive CSS.
