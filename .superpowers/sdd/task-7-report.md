# Task 7 实施报告

## 变更

- 未保存设置对话框使用单一 Escape 取消路径，关闭 Ant Design 的键盘与自动回焦，交由 `SettingsPage` 显式恢复到尝试切换的分类按钮。
- 网络代理校验失败后，在错误提示渲染和对话框卸载后聚焦代理输入框；重复提交及“保存并切换”校验失败均保持同一焦点合同。
- `<= 1020px` 时分类栏保持 176px，详情 padding 为 18px，双列设置、镜像摘要及语言布局退化为单列，翻译服务商标签退化为两列；详情滚动区预留底部滚动间距。
- 设置操作按钮和镜像操作按钮显式使用不小于 44px 的命中尺寸；reduced-motion 下关闭镜像编辑区与对话框自定义过渡，不修改焦点样式。

## 自动化验证

- `npm test -- src/features/settings/SettingsPage.test.tsx src/features/settings/settingsDraft.test.ts src/i18n/messages.test.ts`
  - PASS：3 个测试文件，84 个测试全部通过。
- `cargo test --manifest-path src-tauri/Cargo.toml --test settings_persistence -- --nocapture`
  - PASS：1 个目标套件，16 个测试全部通过。
- `npm run build`
  - PASS：TypeScript 与 Vite 构建成功，3136 个模块完成转换。
  - Vite 保留既有的大于 500 kB chunk 警告；不影响构建退出状态。
- 在 `src` 中检索 `saveSettings` / `SaveSettingsRequest`
  - 无匹配。

## 审查

- 首轮静态审查发现代理校验与导航触发按钮之间存在焦点竞争；已改为校验失败时直接清除待切换状态，并在每次校验后调度代理输入框焦点。
- 复审未发现 Critical、Important 或 Minor 问题，确认 Escape、取消、重复无效保存和“保存并切换”失败均使用确定的单一焦点路径。
- 小窗口自查：设置页面和详情列均使用 `minmax(0, 1fr)` / `min-width: 0`，详情为唯一主滚动区，分类栏独立纵向滚动；镜像摘要、字段网格和语言区在断点内不再维持多列最小宽度，最后字段可通过底部 `scroll-padding` 滚动到操作区上方。

## 待控制器原生检查

按任务约定，本代理未代替控制器执行原生窗口视觉检查。控制器仍需在真实 Tauri 窗口确认小窗口无水平溢出、最后字段/操作区无遮挡，以及分类、保存、镜像操作按钮的实际边界框均不小于 44px。

## 小窗口横向溢出修复与原生浏览器复验

- 根因复现：`760 × 600` 时 `innerWidth = 760`，但 `document.documentElement.scrollWidth = 900`；设置页自身已按断点正确收缩，额外宽度来自全局 `body { min-width: 900px; }`。
- 最小修复：仅在既有 `@media (max-width: 1020px)` 内覆盖 `body { min-width: 0; }`。`1021px` 视口下计算值仍为 `900px`，保留默认桌面最小宽度行为。
- `760 × 600`：`scrollWidth = innerWidth = 760`；全局导航宽 `58px`、分类导航宽 `176px` 且均完整可见；翻译输入框为单列；详情从 `scrollTop = 0` 滚至 `43` 后，保存按钮边界为 `554.33, 538.38, 187.67 × 44px`，完整可见且中心命中元素为按钮本身，无覆盖层。
- `900 × 650`：`scrollWidth = innerWidth = 900`；全局导航宽 `58px`、分类导航宽 `176px` 且均完整可见；翻译输入框为单列；保存按钮边界为 `694.33, 581.38, 187.67 × 44px`，完整可见且中心无覆盖。
- 两个视口的四个分类按钮高度均为 `44px`；保存按钮高度均为 `44px`。已在 `settings-qa` 浏览器标签分别截屏确认布局。
- `npm test -- src/features/settings/SettingsPage.test.tsx src/features/settings/settingsDraft.test.ts src/i18n/messages.test.ts`：PASS，3 个测试文件、84/84 个测试通过。
- `npm run build`：PASS，TypeScript 与 Vite 构建成功，3136 个模块完成转换；仅保留既有的大于 500 kB chunk 警告。
