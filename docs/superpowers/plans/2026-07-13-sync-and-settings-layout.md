# 同步反馈与设置页布局修复 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让手动同步在请求期间提供不可重复点击的即时反馈，并修复英文语言选项与全屏设置页的横向布局。

**Architecture:** 保留 React Query `syncMutation` 作为同步请求状态的唯一来源，由 `AppShell` 将当前项目的 pending 状态传给 `ContentPage`。布局仅修改现有 CSS：扩大第一个语言分段的伸展比例，并让现有 760px 设置面板在详情区域内水平居中。

**Tech Stack:** React 18、TypeScript、TanStack React Query 5、Ant Design 5、Vitest、Testing Library、CSS Grid/Flexbox。

## Global Constraints

- 不修改后端同步流程、同步状态模型或命令签名。
- 不对项目同步状态做乐观缓存更新，也不在 `ContentPage` 内维护重复的请求状态。
- 同步期间按钮必须使用原生 `disabled` 语义，文案为现有本地化的“同步中” / “Syncing”。
- 保留完整的 “System default” 文案，三个语言选项保持单行。
- `.settings-panel` 与 `.settings-feedback` 继续使用 `width: min(760px, 100%)`；只做水平居中，顶部位置不变。
- 不新增依赖或响应式断点。
- Git 提交信息必须使用中文。

---

### Task 1: 手动同步按钮 pending 反馈

**Files:**
- Modify: `src/app/App.tsx:56-63`
- Modify: `src/features/releases/ContentPage.tsx:10-16,26,94`
- Modify: `src/styles.css:520-540`
- Test: `src/app/App.test.tsx:195-244`

**Interfaces:**
- Consumes: 共享 `syncProjectMutationKey` 与 `useIsMutating` 返回的项目级 pending mutation 数量。
- Produces: `ContentPage` 新增必填属性 `syncing: boolean`；为真时同步按钮显示 `t.syncStatus.syncing` 并禁用。

- [ ] **Step 1: 写出同步期间按钮反馈的失败测试**

在 `src/app/App.test.tsx` 的 `reading-first workbench redesign` 描述块中，紧接现有“visible project sync controls”测试后加入：

先将测试文件的类型导入改为：

```tsx
import type { GroupView, ProjectView } from '../models/release';
```

```tsx
  it('disables and relabels manual sync until the request settles', async () => {
    const syncRequest = (Promise as PromiseWithResolversConstructor).withResolvers<ProjectView>();
    const syncProject = vi.spyOn(commands, 'syncProject').mockReturnValueOnce(syncRequest.promise);
    renderApp();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: '立即同步' }));

    const syncingButton = await screen.findByRole('button', { name: '同步中' });
    expect(syncingButton).toBeDisabled();
    expect(syncProject).toHaveBeenCalledTimes(1);
    expect(syncProject).toHaveBeenCalledWith('github');
    await user.click(syncingButton);
    expect(syncProject).toHaveBeenCalledTimes(1);

    syncRequest.resolve({
      id: 'github',
      groupId: 'desktop',
      source: 'github',
      owner: 'cli',
      repo: 'cli',
      displayName: 'cli/cli',
      repoUrl: 'https://github.com/cli/cli',
      syncStatus: 'ready',
      syncMessage: null,
      lastSuccessAt: '2026-06-30T08:15:00Z',
      latestReleaseId: 'gh-rel',
    });
    await waitFor(() => expect(screen.getByRole('button', { name: '立即同步' })).toBeEnabled());
  });

  it('restores manual sync after the request fails', async () => {
    const syncRequest = (Promise as PromiseWithResolversConstructor).withResolvers<ProjectView>();
    vi.spyOn(commands, 'syncProject').mockReturnValueOnce(syncRequest.promise);
    renderApp();

    await userEvent.click(await screen.findByRole('button', { name: '立即同步' }));
    expect(await screen.findByRole('button', { name: '同步中' })).toBeDisabled();

    syncRequest.reject(new Error('sync failed'));
    await waitFor(() => expect(screen.getByRole('button', { name: '立即同步' })).toBeEnabled());
  });

  it('keeps each project disabled while its own sync remains pending', async () => {
    const githubSync = (Promise as PromiseWithResolversConstructor).withResolvers<ProjectView>();
    const giteeSync = (Promise as PromiseWithResolversConstructor).withResolvers<ProjectView>();
    const syncProject = vi.spyOn(commands, 'syncProject')
      .mockReturnValueOnce(githubSync.promise)
      .mockReturnValueOnce(giteeSync.promise);
    renderApp();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: '立即同步' }));
    expect(await screen.findByRole('button', { name: '同步中' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /mindspore\/mindspore/ }));
    await screen.findByText('Gitee release body');
    await user.click(screen.getByRole('button', { name: '立即同步' }));
    expect(await screen.findByRole('button', { name: '同步中' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: /cli\/cli/ }));
    expect(await screen.findByRole('button', { name: '同步中' })).toBeDisabled();
    expect(syncProject).toHaveBeenCalledTimes(2);

    githubSync.resolve({ id: 'github', groupId: 'desktop', source: 'github', owner: 'cli', repo: 'cli', displayName: 'cli/cli', repoUrl: 'https://github.com/cli/cli', syncStatus: 'ready', syncMessage: null, lastSuccessAt: '2026-06-30T08:15:00Z', latestReleaseId: 'gh-rel' });
    giteeSync.resolve({ id: 'gitee', groupId: 'desktop', source: 'gitee', owner: 'mindspore', repo: 'mindspore', displayName: 'mindspore/mindspore', repoUrl: 'https://gitee.com/mindspore/mindspore', syncStatus: 'ready', syncMessage: null, lastSuccessAt: '2026-06-30T08:15:00Z', latestReleaseId: 'gt-rel' });
    await waitFor(() => expect(screen.getByRole('button', { name: '立即同步' })).toBeEnabled());
  });
```

- [ ] **Step 2: 运行单个测试并确认按预期失败**

Run:

```bash
npm test -- src/app/App.test.tsx -t "manual sync|each project disabled"
```

Expected: 三个测试均 FAIL，因为按钮仍保持“立即同步”且没有按项目保留 `disabled` 状态。

- [ ] **Step 3: 将 mutation pending 状态传给内容页**

在 `src/app/App.tsx` 导入 `useIsMutating`，定义共享 mutation key，并按当前项目过滤所有 pending mutation：

```tsx
const syncProjectMutationKey = ['sync-project'] as const;

const syncMutation = useMutation({ mutationKey: syncProjectMutationKey, mutationFn: (projectId: string) => commands.syncProject(projectId), onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['groups'] }); await qc.invalidateQueries({ queryKey: ['releases', selectedProject?.id] }); } });
const selectedProjectIsSyncing = useIsMutating({
  mutationKey: syncProjectMutationKey,
  predicate: (mutation) => mutation.state.variables === selectedProject?.id,
}) > 0;
```

将 `content` 分支中的 `ContentPage` 改为：

```tsx
            : <ContentPage
                project={selectedProject}
                releases={releases}
                selectedReleaseId={selectedRelease?.id ?? null}
                syncing={selectedProjectIsSyncing}
                onSelectRelease={(release: ReleaseView) => ui.setRelease(release.id)}
                onRetry={() => selectedProject && syncMutation.mutate(selectedProject.id)}
              />;
```

- [ ] **Step 4: 为 ContentPage 实现禁用与本地化文案**

在 `src/features/releases/ContentPage.tsx` 更新属性类型与函数参数：

```tsx
type Props = {
  project: ProjectView | null;
  releases: ReleaseView[];
  selectedReleaseId: string | null;
  syncing: boolean;
  onSelectRelease(release: ReleaseView): void;
  onRetry(): void;
};
```

```tsx
export function ContentPage({ project, releases, selectedReleaseId, syncing, onSelectRelease, onRetry }: Props) {
```

将工具栏按钮替换为：

```tsx
      <button type="button" disabled={syncing} onClick={onRetry}>
        {syncing ? t.syncStatus.syncing : t.syncNow}
      </button>
```

在 `src/features/releases/ContentPage.test.tsx` 的 `renderContentPage` 默认属性中补上：

```tsx
    syncing: false,
```

- [ ] **Step 5: 补充禁用状态的稳定视觉反馈**

在 `src/styles.css` 将 hover 规则限制为可用按钮，并新增禁用态：

```css
.project-toolbar > button:hover:not(:disabled) {
  background: var(--accent-hover);
}

.project-toolbar > button:active:not(:disabled) {
  background: var(--accent-active);
}

.project-toolbar > button:disabled {
  cursor: wait;
  opacity: 0.55;
}
```

- [ ] **Step 6: 运行同步相关测试并确认通过**

Run:

```bash
npm test -- src/app/App.test.tsx src/features/releases/ContentPage.test.tsx
```

Expected: 两个测试文件全部 PASS，零失败。

- [ ] **Step 7: 提交同步反馈修改**

```bash
git add src/app/App.tsx src/app/App.test.tsx src/features/releases/ContentPage.tsx src/features/releases/ContentPage.test.tsx src/styles.css
git commit -m "修复：完善手动同步按钮反馈"
```

---

### Task 2: 语言选项宽度与设置内容居中

**Files:**
- Modify: `src/styles.css:1013-1027,1091-1112`
- Test: `src/features/settings/SettingsPage.test.tsx:1-10,94-121`

**Interfaces:**
- Consumes: 现有 `.settings-detail`、`.settings-panel`、`.settings-feedback` 与 `.settings-section--language` DOM 类名。
- Produces: 设置面板最大宽度仍为 760px并水平居中；第一个语言选项 `flex-grow: 1.5`，其余选项保持 `flex: 1`。

- [ ] **Step 1: 写出布局契约的失败测试**

在 `src/features/settings/SettingsPage.test.tsx` 顶部加入与现有测试约定一致的 CSS 读取：

```tsx
// @ts-expect-error -- Vitest runs in Node, while the production TypeScript project intentionally omits Node declarations.
import { readFileSync } from 'node:fs';
```

在 `loadedSettings` 后加入：

```tsx
const stylesCss = readFileSync('src/styles.css', 'utf8') as string;

function declarationFor(selector: string, property: string) {
  const ruleStart = stylesCss.indexOf(`\n${selector} {`);
  const declarationStart = stylesCss.indexOf('{', ruleStart) + 1;
  const declarationEnd = stylesCss.indexOf('}', declarationStart);
  if (ruleStart < 0 || declarationStart === 0 || declarationEnd < 0) throw new Error(`Missing CSS rule for ${selector}`);

  const declaration = stylesCss.slice(declarationStart, declarationEnd)
    .split(';')
    .map((part: string) => part.trim())
    .find((part: string) => part.startsWith(`${property}:`));
  return declaration?.slice(property.length + 1).trim() ?? '';
}
```

在 `SettingsPage categorized settings` 描述块开头加入：

```tsx
  it('centers the fixed-width settings content and gives System default more room', async () => {
    getSettings.mockResolvedValue(loadedSettings);
    localStorage.setItem('octopus.locale', 'en');
    renderSettings();

    expect(await screen.findByRole('radio', { name: 'System default' })).toBeInTheDocument();
    expect(declarationFor('.settings-detail', 'justify-items')).toBe('center');
    expect(declarationFor('.settings-panel,\n.settings-feedback', 'width')).toBe('min(760px, 100%)');
    expect(declarationFor('.settings-section--language .ant-radio-wrapper', 'flex')).toBe('1');
    expect(declarationFor('.settings-section--language .ant-radio-wrapper:first-child', 'flex-grow')).toBe('1.5');
  });
```

- [ ] **Step 2: 运行单个测试并确认按预期失败**

Run:

```bash
npm test -- src/features/settings/SettingsPage.test.tsx -t "centers the fixed-width settings content"
```

Expected: FAIL，缺少 `.settings-detail` 的 `justify-items: center` 与第一项语言按钮的 `flex-grow: 1.5`。

- [ ] **Step 3: 保持现有宽度并水平居中设置内容**

在 `src/styles.css` 的 `.settings-detail` 规则中加入 `justify-items`，不修改 padding、滚动或顶部对齐：

```css
.settings-detail {
  min-width: 0;
  min-height: 0;
  display: grid;
  align-content: start;
  justify-items: center;
  gap: 20px;
  padding: 24px;
  overflow-y: auto;
  scroll-padding-block: 18px 72px;
}
```

保留现有宽度规则不变：

```css
.settings-panel,
.settings-feedback {
  width: min(760px, 100%);
}
```

- [ ] **Step 4: 提升 System default 分段宽度**

在通用语言单选项规则之后加入：

```css
.settings-section--language .ant-radio-wrapper:first-child {
  flex-grow: 1.5;
}
```

不修改现有 `white-space: nowrap`、44px 最小高度及 `@media (max-width: 1020px)` 下按钮组占满宽度的规则。

- [ ] **Step 5: 运行设置页测试并确认通过**

Run:

```bash
npm test -- src/features/settings/SettingsPage.test.tsx
```

Expected: 该测试文件全部 PASS，零失败。

- [ ] **Step 6: 运行受影响前端测试与生产构建**

Run:

```bash
npm test -- src/app/App.test.tsx src/features/releases/ContentPage.test.tsx src/features/settings/SettingsPage.test.tsx
npm run build
```

Expected: 三个测试文件全部 PASS；TypeScript 与 Vite 构建 exit 0。

- [ ] **Step 7: 在真实页面完成宽屏与交互验收**

启动应用前端：

```bash
npm run dev -- --host 127.0.0.1
```

在浏览器中检查：

1. 英文设置页的 “System default” 完整显示，三个选项保持一行。
2. 右侧设置面板仍为最大 760px，宽屏下水平居中且顶部位置不变。
3. 中文和英文界面下，点击同步后按钮立即变为“同步中” / “Syncing”并禁用，请求结束后恢复。
4. 将视口缩窄至 1020px 以下，确认设置内容无横向滚动，语言组占满可用宽度。

- [ ] **Step 8: 提交布局修改**

```bash
git add src/styles.css src/features/settings/SettingsPage.test.tsx
git commit -m "修复：优化设置页宽屏与语言布局"
```
