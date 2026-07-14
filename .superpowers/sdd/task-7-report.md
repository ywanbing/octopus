# Task 7 实施报告

## 状态

- 完成：Task 7 主从式翻译设置实现、specification review 修正，以及 quality review 全部 Important 修正（包含复审新增的对称 validation routing 缺陷）。
- 提交：本轮代码、回归测试和本报告 amend 到中文提交 `界面：重设计翻译设置主从布局`。

## 本轮 Important 修正

- `src/features/settings/TranslationSettingsPanel.tsx`
  - 当受控错误的首项属于 AI profile 时，组件会先进入 provider 模式既有的内部 AI 管理工作台，再通过固定的 `onViewedAiProfileChange` 选择目标 profile，并把移动端视图切为 `detail`。
  - 上述路径只更新内部工作台/查看状态，不调用 `onChange`，因此 `value.mode` 始终保持 `provider`；目标编辑器会在父级延迟聚焦前挂载。
  - 当 provider 模式的首错从 AI scope 转为 provider scope 时，组件会退出内部 AI 管理、按需且仅一次调用 `onViewedProviderChange` 选择目标 provider，并保持移动端 `detail`；provider editor 会在延迟聚焦前重新挂载。
  - 对称路由不调用 `onChange`，不会改变 `value.mode`；受控 viewed-provider callback 有相等性 guard，effect 不依赖内部管理状态，避免额外 callback 和 layout-effect loop。
  - 固定纯受控 props 未变化；未接入 `SettingsPage` 或 Tauri 命令。
- `src/features/settings/translationValidation.ts`
  - 将 `clearValue: true` 视为明确的 Header 值操作意图，不再把该行当作空白占位行，也不再为清除意图误报 `header_value_required`。
  - 配置过的 Header 在名称为空且明确清除值时只报告 `header_name_required`，`controlId` 指向名称输入框。
  - 真正的新空白行仍满足“空名称、空值、无已存值、无清除意图”，继续由同一占位规则忽略。
- 回归覆盖
  - provider 模式受控 AI 首错会自动挂载并选择目标编辑器、切换 `data-mobile-view="detail"`，保持 provider radio 选中和 `onChange` 未调用，并允许首个无效控件获得焦点。
  - 新增 AI 首错 → provider 首错的受控 rerender 回归：先确认 AI workbench 已挂载，再确认 Baidu provider tab/editor/control 已挂载、provider mode 保持选中、`onChange` 未触发、viewed-provider callback 仅触发一次，并允许 App ID 控件接收延迟焦点。
  - 连接测试遇到“配置过、名称为空、值已明确清除”的 Header 时不会调用 `onTestAiProfile`，会显示名称内联错误并聚焦名称输入框。
  - validation 回归确认该 Header 只产生 `header_name_required`；save request 回归确认该明确清除行仍被序列化为 `name: ''`、`value: null`、`clearValue: true`，不会与真正空白的新行混淆。

## RED

本轮对称 validation routing 回归：

`npm test -- src/features/settings/TranslationSettingsPanel.test.tsx -t "leaves provider-mode AI management"`

- 修正测试装配断言后，1 个测试按预期失败：AI workbench 仍挂载，找不到 Baidu provider tab；失败直接证明 provider 首错的 editor/control 尚未进入 DOM。
- 最小生产修正后，同一命令通过：1 个测试通过，25 个测试跳过。

此前两项 Important 的 RED 记录：

`npm test -- src/features/settings/TranslationSettingsPanel.test.tsx`

- 25 个测试中有 3 个预期失败：provider 模式未挂载目标 AI editor；连接测试仍调用 `onTestAiProfile`；validation 对明确清除但名称为空的 Header 返回空 issue 列表。
- 失败均由两项 Important 缺陷触发，没有编译、环境或测试装配错误。

save request 的共享序列化约束先作为 characterization 运行：

`npm test -- src/features/settings/settingsDraft.test.ts`

- 47 个测试通过，确认 mapper 已保留明确清除行；生产修正只需对齐前端校验和 UI gating。

## GREEN

最终 focused regression：

`npm test -- src/features/settings/TranslationSettingsPanel.test.tsx src/features/settings/settingsDraft.test.ts src/lib/commands.test.ts src/i18n/messages.test.ts`

- 4 个测试文件通过。
- 87 个测试通过，0 个失败。
- 最终运行耗时 5.35s（Vitest 报告）。

聚焦 TypeScript 诊断：

`npx tsc --noEmit --target ES2020 --module ESNext --moduleResolution Node --jsx react-jsx --strict --skipLibCheck --esModuleInterop --allowSyntheticDefaultImports --lib DOM,DOM.Iterable,ES2020 src/features/settings/TranslationSettingsPanel.tsx src/features/settings/AiTranslationProfileEditor.tsx src/features/settings/TranslationProviderEditor.tsx src/features/settings/translationValidation.ts src/features/settings/settingsDraft.ts src/lib/commands.ts src/i18n/messages.ts`

- 通过，0 条诊断。

## 自检

- provider 模式的 AI 错误揭示只使用既有内部工作台；没有改变受控草稿 mode，也没有新增第二套编辑器。
- validation routing 在 provider 模式中保持对称：AI 首错进入内部 AI 管理，provider 首错退出内部 AI 管理并按需选择 provider；两条路径都在 focus routing 前挂载目标 editor/control。
- provider routing 的 viewed-ID callback 仅在目标变化时触发；effect 未增加内部状态依赖，不会形成 layout-effect loop 或额外受控 callback。
- Header 清除意图在 validation、save mapper 和 connection-test gate 中保持一致；真正空白的新 Header 行仍由共享 mapper 过滤。
- 固定 Task 7 props 未变化；没有修改 `SettingsPage.tsx` 或 `SettingsPage.test.tsx`。
- 未修改文案或样式；既有 i18n parity 与设计 token 路径保持不变。
- 未运行 formatter、linter、Rust、项目级、browser 或 E2E suite。

## 关注事项

- 按要求未处理 quality review 的 Minor 项；它们仍留作后续独立范围。
- Task 8 仍需按既定边界接入固定 props、页面级保存、validation viewed-ID 路由和 `testAiTranslation`；本 amendment 未提前集成。
- 工作区中 Task 1–6 报告的既有未提交修改不会包含在本次 Task 7 amend 暂存范围内。
