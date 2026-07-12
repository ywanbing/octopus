# Task 6 实施报告

## 结果

- 翻译服务商编辑器改为语义化 `tablist` / `tab` / `tabpanel`，标签与面板 ID 均基于 provider id。
- 标签无障碍名称包含服务商名称及凭据状态；仅渲染当前查看服务商的编辑器。
- 默认翻译服务商保持独立 radio group；切换查看标签不会改变默认服务商，切换默认服务商也不会改变当前标签。
- 保存请求继续携带全部四个服务商，并保留已有必填字段、凭据保留/替换/清除、独立保存及缓存失效行为。
- 客户端校验失败会切换到默认服务商标签并聚焦第一个无效字段，包括“保存并切换”对话框路径。
- 服务商导航使用四等分扁平分段样式；危险凭据清除操作与普通字段分隔。

## 无障碍自检

- 每个 tab 的 `aria-controls` 始终指向当前唯一渲染的 tabpanel；tabpanel 的 `aria-labelledby` 指向当前选中 tab。
- 使用 roving `tabIndex`；方向键循环切换，Home/End 跳转首尾，同时移动焦点并激活标签。
- `aria-selected`、视觉背景和字重共同表达选中状态；默认服务选择与查看状态彼此独立。
- 代码复审修复了对话框校验焦点和未选标签悬空 `aria-controls` 两项问题；复审结论为可提交，无剩余发现。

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
