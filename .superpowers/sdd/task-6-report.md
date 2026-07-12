# Task 6 实施报告

## 结果

- 翻译服务商编辑器改为语义化 `tablist` / `tab` / `tabpanel`，标签与面板 ID 均基于 provider id。
- 标签无障碍名称包含服务商名称及凭据状态；仅渲染当前查看服务商的编辑器。
- 默认翻译服务商保持独立 radio group；切换查看标签不会改变默认服务商，切换默认服务商也不会改变当前标签。
- 保存请求继续携带全部四个服务商，并保留已有必填字段、凭据保留/替换/清除、独立保存及缓存失效行为。
- 客户端校验失败会切换到默认服务商标签并聚焦第一个无效字段，包括“保存并切换”对话框路径。
- 服务商导航使用四等分扁平分段样式；危险凭据清除操作与普通字段分隔。

## 无障碍自检

- 每个 tab 的 `aria-controls` 始终基于自身 provider id，当前唯一渲染的 tabpanel 与选中 tab 保持匹配的 `id` / `aria-labelledby` 双向关联。
- 使用 roving `tabIndex`；方向键循环切换，Home/End 跳转首尾，同时移动焦点并激活标签。
- `aria-selected`、视觉背景和字重共同表达选中状态；默认服务选择与查看状态彼此独立。
- 独立复审发现并通过回归测试锁定未选标签错误复用当前面板 ID 的问题；生产代码现已改为 provider 专属稳定关联。

## 验证

- `npm test -- src/features/settings/SettingsPage.test.tsx -t "provider|translation|credential"`
  - 通过：1 个测试文件，19 个测试通过，22 个跳过（过滤器未选中）。
- `npm test -- src/features/settings/SettingsPage.test.tsx src/features/settings/settingsDraft.test.ts src/i18n/messages.test.ts`
  - 通过：3 个测试文件，82 个测试全部通过，无跳过。
- `npm run build`
  - 通过：TypeScript 编译和 Vite 生产构建成功。
  - 已知提示：Vite 报告现有主 bundle 超过 500 kB；本任务未扩大范围处理代码拆分。

## 提交

- 提交信息：`功能：实现翻译服务分类编辑与保存`

## ARIA 回归测试修正（RED）

- 更正此前“所有 tab 都指向当前面板”的错误断言：四个 provider tab 现在分别要求稳定的 `aria-controls="translation-provider-panel-{providerId}"`。
- 初始选中 Baidu 时，测试同时确认 `translation-provider-panel-baidu` 存在且 `aria-labelledby` 指向 Baidu tab；切换到 Google 后，对应确认 `translation-provider-panel-google` 及其反向标注。测试不要求渲染未选 provider 的字段编辑器。
- 精确过滤命令：`npm test -- src/features/settings/SettingsPage.test.tsx -t "keeps each provider tab linked to its provider-specific panel across tab changes"`
- RED 结果：1 个测试失败，40 个跳过；唯一失败断言位于 `SettingsPage.test.tsx:603`：`expect.soft(tab).toHaveAttribute('aria-controls', `translation-provider-panel-${providerId}`)`。
- 失败仅来自未选 tab 仍指向当前选中面板：初始状态 LibreTranslate、Google、Microsoft 实际均为 `translation-provider-panel-baidu`；切换后 LibreTranslate、Baidu、Microsoft 实际均为 `translation-provider-panel-google`。两个选中 tab 的 provider 专属链接以及切换前后的 panel `id` / `aria-labelledby` 断言均未失败。
- 本次仅修改回归测试并记录 RED；未修改生产代码、样式、查看/默认服务商契约或凭据契约，未提交。

## ARIA 修复与验证（GREEN）

- `TranslationSettingsPanel.tsx` 中每个 tab 的 `aria-controls` 改由该 tab 自身的 `provider.providerId` 生成；当前选中面板的 `id` 与 `aria-labelledby` 逻辑保持不变，仍仅渲染当前查看服务商的编辑器。
- 精确 ARIA 测试：1 个通过，40 个跳过。
- Provider 过滤测试：19 个通过，22 个跳过。
- SettingsPage、settingsDraft 与 messages 完整相关套件：3 个测试文件，82 个测试全部通过。
- `npm run build`：通过；保留既有 Vite 主 bundle 超过 500 kB 提示。
