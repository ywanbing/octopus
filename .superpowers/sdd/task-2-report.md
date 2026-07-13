# Task 2 实施报告

## 状态

已完成 Tauri 与 TypeScript 设置分类命令契约，同时保留旧的整体保存 API，供 Task 4 迁移前兼容使用。

## RED / GREEN 证据

- RED：`npm test -- src/lib/commands.test.ts` 初始运行失败 3 项，原因分别为 `saveNetworkSettings`、`saveMirrorSettings`、`saveTranslationSettings` 不存在。
- GREEN：同一命令完成后通过，`1 passed`，`3 passed`。
- 前端构建：`npm run build` 通过；Vite 报告现有的大分块警告，不影响构建成功。
- Rust 命令桥接：`cargo check --manifest-path src-tauri/Cargo.toml --lib` 通过。

## 变更文件

- `src-tauri/src/lib.rs`
- `src/models/settings.ts`
- `src/lib/commands.ts`
- `src/lib/commands.test.ts`
- `.superpowers/sdd/task-2-report.md`

## 提交

提交信息：`重构：提供设置分类命令契约`

## 自审

- 三个 Tauri 命令及 TypeScript `invoke` 名称逐一匹配：`save_network_settings`、`save_mirror_settings`、`save_translation_settings`。
- 三个包装函数均以 `{ request }` 传递参数；请求字段保持 camelCase，由 Rust 请求类型的 `serde(rename_all = "camelCase")` 接收。
- 三个包装函数均返回 `Promise<Settings>`，对应 Rust 的 `Result<settings::SettingsView, CommandError>`。
- 复用了现有 `AppState`、保存锁、仓储、运行时和凭据存储，无重复桥接层抽象。
- 旧 `save_settings`、`SaveSettingsRequest` 与 `saveSettings` 保持可用，未迁移 SettingsPage、未删除旧 API、未修改 UI。

## 测试质量修正证据

- `src/lib/commands.test.ts` 现直接导入并调用 `saveNetworkSettings`、`saveMirrorSettings`、`saveTranslationSettings`，不再通过类型断言制造不存在的 API。
- 三个请求夹具分别标注为实际导出的 `SaveNetworkSettingsRequest`、`SaveMirrorSettingsRequest`、`SaveTranslationSettingsRequest`；三个调用结果均赋给 `Settings`，因此 `tsc` 会检查请求与返回签名漂移。
- `npm test -- src/lib/commands.test.ts`：通过，`1 passed (1)` 个测试文件，`3 passed (3)` 个测试。
- `npm run build`：通过；`tsc && vite build` 成功，Vite 转换 `3129` 个模块并在 `3.16s` 完成。仅报告现有的单个分块超过 500 kB 警告。

## 复核提交证据

- 复核确认测试直接导入三个命令，并使用实际导出的三个请求类型与 `Settings` 结果类型；返回值、调用次数、命令名及 `{ request }` 参数的运行时断言均保留。
- 提交前重新运行 `npm test -- src/lib/commands.test.ts`：`3 passed (3)`；重新运行 `npm run build`：成功。
- 提交范围仅含 `src/lib/commands.test.ts` 与本报告；未纳入生成目录 `src-tauri/gen/`。
- 提交信息：`测试：强化设置命令契约类型检查`。
