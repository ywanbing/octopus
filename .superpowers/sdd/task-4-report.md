# Task 4 实施报告

## 结果

已完成设置分类壳层、四个可用面板、未保存切换保护、分类独立保存、pending 保存响应对账，以及旧整体保存接口的原子切除。

## RED / GREEN

- RED：`npm test -- src/features/settings/SettingsPage.test.tsx src/features/settings/settingsDraft.test.ts`
  - 63 个测试中 31 个按预期失败：缺少分类导航/切换保护/分类命令，以及缺少保存成功对账函数。
- GREEN：同一命令最终通过，`63 passed (63)`，无跳过。
- 构建：`npm run build` 通过。
- Rust 持久化：`cargo test --manifest-path src-tauri/Cargo.toml --test settings_persistence -- --nocapture`，16 个测试通过。
- Rust 路由迁移：`cargo test --manifest-path src-tauri/Cargo.toml --test network_routing -- --nocapture`，4 个测试通过。
- 旧符号检查：在 `src` 与 `src-tauri` 中搜索 `saveSettings|SaveSettingsRequest|save_settings`，无匹配。

## 文件

- 新增设置组件：`SettingsCategoryNav.tsx`、`UnsavedSettingsDialog.tsx`、`GeneralSettingsPanel.tsx`、`NetworkSettingsPanel.tsx`、`MirrorSettingsPanel.tsx`、`TranslationSettingsPanel.tsx`。
- 重写保存编排：`SettingsPage.tsx`。
- 增加分类保存对账：`settingsDraft.ts`。
- 纳入既有 RED 合同：`SettingsPage.test.tsx`、`settingsDraft.test.ts`。
- 更新样式、消息、TS 模型与命令桥：`styles.css`、`messages.ts`、`models/settings.ts`、`commands.ts`。
- 删除 Rust/Tauri 整体保存命令，并将仓储持久化方法明确改名为 `persist_settings`：`settings/mod.rs`、`lib.rs`、`db/repository.rs` 及其测试调用方。

## 提交

- 提交信息：`功能：实现设置分类导航与独立保存`（本提交）。

## 自审

- 可访问性：分类使用具名 `nav`、原生按钮和 `aria-current`；错误同时提供图标与可读文本；所有导航/保存目标至少 44px；对话框具名、支持 Escape、首焦点落在“保存并切换”，取消后焦点回到原导航触发器；字段错误通过 `aria-invalid`/`aria-describedby` 精确关联。
- 竞态：输入在保存期间保持可编辑，但导航与重复保存保持禁用；每分类 revision 独立；响应使用提交快照逐字段对账，保留 pending 期间的新输入，同时采用 canonical baseline、凭据状态和新镜像 ID 等服务端元数据。
- 请求：网络、镜像、翻译分别调用独立命令；请求构建器只提交本分类字段，并保持 trim、凭据替换/清除互斥和镜像顺序。
- 缓存：所有成功响应更新 `['settings']`；网络与翻译使 `['releases']` 失效；镜像不做无关失效。
- 状态隔离：三个持久化分类分别维护 `status/errorMessage`，面板与导航只读取对应分类记录。
- 切换：干净分类立即切换；脏分类支持保存、放弃、取消；保存失败保留草稿并停留原分类；若保存期间继续编辑，成功后不自动切换。
- 切除：应用、Tauri 与测试调用方均不再定义或调用旧整体保存符号，没有别名、shim 或废弃导出。

## Important 评审回归测试（RED）

- 命令：`npm test -- src/features/settings/SettingsPage.test.tsx src/features/settings/settingsDraft.test.ts`
- 结果：`SettingsPage.test.tsx` 的 31 个测试中仅新增的 3 个 case 失败；`settingsDraft.test.ts` 全部通过。两个文件原有的 63 个测试保持绿色，无无关失败。
- 凭据清除竞态：`keeps a newer credential-clear cancellation dirty after the pending save returns canonical missing` 在 `expect(screen.getByRole('dialog', { name: /save translation settings/i })).toBeInTheDocument()` 失败；实际直接切换到 Network，说明 pending 期间取消清除的较新意图被 canonical `missing` 响应折叠进 clean baseline。
- 焦点恢复（保存并切换）：`focuses the target category after 'save and switch' closes the dirty-category dialog` 在 `await waitFor(() => expect(target).toHaveFocus())` 失败；期望焦点位于已激活的 Download sources 分类按钮，实际焦点位于 `document.body`。
- 焦点恢复（放弃更改）：`focuses the target category after 'discard changes' closes the dirty-category dialog` 在同一 `toHaveFocus()` 断言失败；期望焦点位于已激活的 Download sources 分类按钮，实际焦点位于 `document.body`。测试同时保留 `expect(document.body).not.toHaveFocus()`，用于修复后明确约束焦点不得回落到 body。

## Important 评审回归修复（GREEN）

- 凭据对账：以提交快照为边界比较 `credential` 与 `clearCredential`；pending 期间产生的新凭据控制意图保留原草稿状态，与最新 canonical baseline 分离，因此仍为 dirty，且不构造或回填任何 secret。
- 焦点归属：保存并切换、放弃、取消与 Escape 均由 `SettingsPage` 捕获并恢复尝试切换的分类按钮；关闭前保留按钮引用，渲染完成后显式聚焦，并关闭 Ant Modal 自带的 trigger 恢复，避免多焦点所有者竞态及 `body` 回退。
- 自审：其他 pending 文本、provider 与镜像编辑仍按提交快照逐字段保留；保存期间 revision 改变时保持当前分类；取消与 Escape 共用同一关闭和焦点恢复路径。
- 测试：`npm test -- src/features/settings/SettingsPage.test.tsx src/features/settings/settingsDraft.test.ts`，结果 `2 passed`、`66 passed (66)`。
- 构建：`npm run build`，`tsc` 与 Vite 构建成功；仅保留既有的大 chunk 警告。
- 提交信息：`修复：保持凭据意图并恢复分类焦点`。

## 保存并切换失败焦点恢复回归（RED）

- 命令：`npm test -- src/features/settings/SettingsPage.test.tsx -t "stays in the dirty category with its draft when save-and-switch fails"`
- 结果：`1 failed`、`30 skipped`；唯一失败位于新增的 `await waitFor(() => expect(target).toHaveFocus())`。
- 已保留并先通过既有合同：保存错误显示 `Proxy could not be stored`，当前分类仍为 Network，草稿仍为 `https://still-dirty.example`，且未保存对话框已卸载。
- 焦点合同：尝试切换的 Translation 分类按钮应在对话框卸载后重新获得焦点；实际焦点为 `document.body`。因此该 focused run 仅暴露预期的焦点恢复 RED，不包含无关失败。

## 保存并切换失败焦点恢复修复（GREEN）

- 根因：保存拒绝分支先卸载对话框并清空 `pendingTrigger`，却没有像取消、Escape、保存成功和放弃更改路径一样安排关闭渲染后的显式焦点恢复，导致焦点回落到 `document.body`。
- 修复：保存拒绝时复用 `closeDialogAndRestoreFocus`；该单一机制先捕获原尝试目标按钮，再清除 pending 状态，并在关闭渲染后显式聚焦该按钮。当前分类、草稿和分类错误状态保持不变。
- 聚焦回归：`npm test -- src/features/settings/SettingsPage.test.tsx -t "stays in the dirty category with its draft when save-and-switch fails"`，结果 `1 passed`、`30 skipped`。
- 完整设置测试：`npm test -- src/features/settings/SettingsPage.test.tsx src/features/settings/settingsDraft.test.ts`，结果 `2 passed`、`66 passed (66)`；覆盖取消、Escape、保存并切换、放弃更改及保存拒绝的焦点路径。
- 构建：`npm run build` 通过；`tsc` 与 Vite 构建成功，仅保留既有的大 chunk 警告。
- 提交信息：`修复：恢复保存失败后的分类焦点`。

## 放弃无效草稿后的校验状态回归（RED）

- 在 `SettingsPage.test.tsx` 增加 Network 与 Translation 两条组合路径回归：先创建无效且脏的草稿，通过“保存并切换”触发字段校验，再次切换并“放弃更改”，返回原分类检查 canonical 字段与校验状态。
- Network 路径先确认无效 `ftp://` 草稿仍停留在 Network、显示代理 URL 校验；放弃后确认已切换到 Translation，返回 Network 时代理值恢复为 `http://proxy.example:8080`，且未调用 `saveNetworkSettings`。
- Translation 路径先确认清空的 Baidu app ID 仍停留在 Translation、显示必填校验；放弃后确认已切换到 Network，返回 Translation 时 app ID 恢复为 `baidu-app`，且未调用 `saveTranslationSettings`。
- 聚焦命令：`npm test -- src/features/settings/SettingsPage.test.tsx -t "clears stale"`。结果：`2 failed`、`31 skipped`；两条测试都只在恢复后的字段仍带 `aria-invalid="true"` 且旧错误文本仍存在处失败。
- 文件级隔离命令：`npm test -- src/features/settings/SettingsPage.test.tsx`。结果：`33` 条测试中仅新增的 `2` 条失败，既有 `31` 条通过；四个 soft assertion 精确报告 Network 的 `proxy-url-error` 与 Translation 的 `translation-baidu-appId-error` 未被清除。
- 本轮仅修改测试与本报告；未修改生产代码、未格式化、未运行项目级测试、未提交。

## 放弃无效草稿后的校验状态修复（GREEN）

- 根因：`discardAndSwitch` 只重置分类草稿与保存状态，没有同步清除该分类的本地字段校验状态，因此恢复 canonical 草稿后仍沿用旧的 `proxyError` 或 `providerErrors`。
- 修复：放弃 Network 时仅清除 `proxyError`；放弃 Translation 时仅清除 `providerErrors`。其他分类的校验状态不受影响，草稿重置、分类切换、焦点恢复与保存状态重置顺序保持不变。
- 聚焦回归：`npm test -- src/features/settings/SettingsPage.test.tsx -t "clears stale"`，结果 `2 passed`、`31 skipped`。
- 完整设置测试：`npm test -- src/features/settings/SettingsPage.test.tsx src/features/settings/settingsDraft.test.ts`，结果 `2 passed`、`68 passed (68)`。
- 构建：`npm run build` 通过；`tsc` 与 Vite 构建成功，仅保留既有的大 chunk 警告。
- 提交信息：`修复：清除放弃分类的校验错误`。
