# Octopus Compact Flat UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将已确认的 `ui/option-a.html` 原生扁平分栏设计迁移到真实 React 应用，在 1200×800 窗口中提供项目/设置导航、连续四栏工作区、独立滚动、默认分组统一语义，以及内置中文/英文界面。

**Architecture:** `AppShell` 保留所有查询、mutation 和项目/Release 选择状态，并新增本地顶级页面状态。轻量 `I18nProvider` 集中解析系统语言、读取/写入语言偏好并提供类型化消息；`AppNavigation`、真实语言 `SettingsPage`、`Sidebar`、`ContentPage` 和对话框只消费本地化接口。分组归一化使用纯函数，在查询结果进入 UI 前把“未分组”项目合并进“默认”分组。

**Tech Stack:** React 18、TypeScript、Ant Design 5（含内置 `zh_CN`/`en_US` locale）、TanStack React Query、Zustand、Vitest、Testing Library、CSS Grid/Flexbox、Tauri 2、Web Storage API、Intl。

## Global Constraints

- 最终视觉基准仅为 `ui/option-a.html` 与 `ui/option-a.css`；`ui/option-b.*` 不迁移。
- 目标窗口为约 1200×800；项目、Release 时间线和正文同时可见。
- 应用内容铺满窗口，使用单色表面和 1px 分隔线；禁止外围渐变、独立大卡片、大间距和大容器阴影。
- 常驻应用菜单栏宽度约 56–60px，只提供“项目”和“设置”两个顶级页面。
- 设置页提供真实语言设置：系统默认、中文、English；不新增其他设置模型或后端能力。
- 项目列表、Release 时间线和 Release 正文独立纵向滚动；禁止整个页面额外滚动和水平滚动。
- UI 不显示“未分组”；无显式分组项目统一进入“默认分组”。
- 不改变现有 Tauri 命令接口、同步策略、Release 数据模型或翻译解析。
- 内置 `zh-CN` 与 `en`，首次跟随系统语言；用户覆盖选择立即生效并持久保存到 `localStorage` 键 `octopus.locale`。
- 所有应用固定文案、可访问名称、tooltip、状态、错误和对话框必须本地化；仓库名、版本、URL、代码、附件名和 Release 正文保持数据原文。
- 日期与数字必须使用当前 locale 的 `Intl` 格式化；切换语言不得重置页面、项目、Release 或查询缓存。
- 图标使用 Ant Design 图标或 SVG，不使用 emoji；交互目标至少 44×44px，保留焦点环并尊重 `prefers-reduced-motion`。
- Git 提交信息必须使用中文。

## File Structure

- Create `src/app/AppNavigation.tsx`: 顶级项目/设置菜单，只发出页面切换回调。
- Create `src/app/AppNavigation.test.tsx`: 菜单语义、当前状态和点击行为。
- Create `src/i18n/messages.ts`: 中文/英文类型化消息字典、locale 类型和系统语言解析。
- Create `src/i18n/messages.test.ts`: 语言解析和两套字典键一致性。
- Create `src/i18n/I18nProvider.tsx`: locale context、持久化模式、根元素 `lang` 和 Ant Design locale 映射。
- Create `src/i18n/I18nProvider.test.tsx`: 系统默认、即时切换、持久化和重新加载行为。
- Create `src/features/settings/SettingsPage.tsx`: 真实语言设置页面。
- Create `src/features/settings/SettingsPage.test.tsx`: 三种语言模式与切换行为。
- Create `src/features/groups/normalizeGroups.ts`: 合并“未分组”和“默认”分组的纯函数。
- Create `src/features/groups/normalizeGroups.test.ts`: 分组归一化不变量。
- Modify `src/app/App.tsx`: 引入页面状态、归一化分组、应用菜单和设置页；保留数据流。
- Modify `src/app/App.test.tsx`: 顶级页面切换、状态保持和默认分组整合行为。
- Modify `src/features/groups/CreateGroupDialog.tsx`: 本地化新建分组表单、验证和错误文案。
- Modify `src/features/groups/CreateGroupDialog.test.tsx`: 中文/英文对话框行为。
- Modify `src/features/projects/AddProjectDialog.tsx`: 本地化添加项目表单、提示和错误文案。
- Modify `src/features/projects/AddProjectDialog.test.tsx`: 中文/英文添加项目行为。
- Modify `src/features/sidebar/Sidebar.tsx`: 扁平项目导航结构和中文可访问名称。
- Modify `src/features/sidebar/Sidebar.test.tsx`: 选中态、管理入口和默认分组展示。
- Modify `src/features/releases/ContentPage.tsx`: 扁平项目工具栏、时间线和文档阅读器结构。
- Create `src/features/releases/ContentPage.test.tsx`: 时间线/阅读器区域、选择和空错误状态。
- Modify `src/features/releases/ReleaseNotes.tsx`: 本地化空发布说明文案。
- Modify `src/main.tsx`: 在应用根部挂载 `I18nProvider`。
- Modify `src/styles.css`: 完整迁移 `option-a` 的连续分栏、固定高度、独立滚动和控件状态。
- Modify `src/app/staticPrototype.test.ts`: 将静态基准切换为 `ui/option-a.html` 并验证主地标。

---

### Task 1: Normalize Default Group Semantics

**Files:**
- Create: `src/features/groups/normalizeGroups.ts`
- Create: `src/features/groups/normalizeGroups.test.ts`

**Interfaces:**
- Consumes: `GroupView` and `ProjectView` from `src/models/release.ts`.
- Produces: `normalizeGroups(groups: GroupView[]): GroupView[]` for `AppShell`.

- [ ] **Step 1: Write the failing normalization tests**

```ts
import { describe, expect, it } from 'vitest';
import type { GroupView, ProjectView } from '../../models/release';
import { normalizeGroups } from './normalizeGroups';

const project = (id: string, groupId: string): ProjectView => ({
  id,
  groupId,
  source: 'github',
  owner: 'octopus',
  repo: id,
  displayName: `octopus/${id}`,
  repoUrl: `https://github.com/octopus/${id}`,
  syncStatus: 'ready',
  syncMessage: null,
  latestReleaseId: null,
});

describe('normalizeGroups', () => {
  it('merges ungrouped projects into the existing default group', () => {
    const groups: GroupView[] = [
      { id: 'default', name: '默认', sortOrder: 0, projects: [project('one', 'default')] },
      { id: 'ungrouped', name: '未分组', sortOrder: 1, projects: [project('two', 'ungrouped')] },
    ];

    expect(normalizeGroups(groups)).toEqual([{
      id: 'default',
      name: '默认',
      sortOrder: 0,
      projects: [project('one', 'default'), { ...project('two', 'ungrouped'), groupId: 'default' }],
    }]);
  });

  it('renames a lone ungrouped group to default without losing its stable id', () => {
    const groups = [{ id: 'ungrouped', name: '未分组', sortOrder: 4, projects: [project('one', 'ungrouped')] }];

    expect(normalizeGroups(groups)).toEqual([{
      id: 'ungrouped', name: '默认', sortOrder: 4, projects: [project('one', 'ungrouped')],
    }]);
  });

  it('returns ordinary groups unchanged by value', () => {
    const groups = [{ id: 'desktop', name: '桌面工具', sortOrder: 2, projects: [project('one', 'desktop')] }];
    expect(normalizeGroups(groups)).toEqual(groups);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- src/features/groups/normalizeGroups.test.ts`

Expected: FAIL because `./normalizeGroups` does not exist.

- [ ] **Step 3: Implement the pure normalization function**

```ts
import type { GroupView } from '../../models/release';

const DEFAULT_NAME = '默认';
const UNGROUPED_NAMES = new Set(['未分组', 'Ungrouped']);

export function normalizeGroups(groups: GroupView[]): GroupView[] {
  const ungrouped = groups.filter((group) => UNGROUPED_NAMES.has(group.name));
  if (ungrouped.length === 0) return groups;

  const ordinary = groups.filter((group) => !UNGROUPED_NAMES.has(group.name));
  const defaultGroup = ordinary.find((group) => group.name === DEFAULT_NAME);
  if (!defaultGroup) {
    const [first, ...rest] = ungrouped;
    return [
      ...ordinary,
      { ...first, name: DEFAULT_NAME },
      ...rest.map((group) => ({ ...group, name: DEFAULT_NAME })),
    ].sort((left, right) => left.sortOrder - right.sortOrder);
  }

  const mergedProjects = ungrouped.flatMap((group) =>
    group.projects.map((project) => ({ ...project, groupId: defaultGroup.id })),
  );
  return ordinary.map((group) => group.id === defaultGroup.id
    ? { ...group, projects: [...group.projects, ...mergedProjects] }
    : group);
}
```

Then tighten the lone-ungrouped behavior if the test exposes ordering or identity differences; do not add a backend migration.

- [ ] **Step 4: Run the focused test**

Run: `npm test -- src/features/groups/normalizeGroups.test.ts`

Expected: 3 tests PASS.

- [ ] **Step 5: Commit the group normalization**

```bash
git add src/features/groups/normalizeGroups.ts src/features/groups/normalizeGroups.test.ts
git commit -m "功能：统一默认分组语义"
```

### Task 2: Build Typed Chinese and English Localization

**Files:**
- Create: `src/i18n/messages.ts`
- Create: `src/i18n/messages.test.ts`
- Create: `src/i18n/I18nProvider.tsx`
- Create: `src/i18n/I18nProvider.test.tsx`
- Modify: `src/main.tsx:1-11`

**Interfaces:**
- Produces: `type Locale = 'zh-CN' | 'en'`, `type LocaleMode = 'system' | Locale`, `resolveLocale(mode, systemLanguage): Locale`, and the complete `messages` dictionary.
- Produces: `useI18n(): { locale: Locale; mode: LocaleMode; setMode(mode: LocaleMode): void; t: MessageDictionary; formatDate(value: string | Date): string; formatNumber(value: number): string }`.
- Produces: `I18nProvider` wrapping `App`; all later UI tasks consume `useI18n` instead of hardcoded chrome strings.

- [ ] **Step 1: Write failing locale and dictionary tests**

```ts
import { describe, expect, it } from 'vitest';
import { messages, resolveLocale } from './messages';

describe('localization messages', () => {
  it('resolves system Chinese and all other system languages to the supported locales', () => {
    expect(resolveLocale('system', 'zh-CN')).toBe('zh-CN');
    expect(resolveLocale('system', 'zh-TW')).toBe('zh-CN');
    expect(resolveLocale('system', 'en-US')).toBe('en');
    expect(resolveLocale('system', 'fr-FR')).toBe('en');
    expect(resolveLocale('en', 'zh-CN')).toBe('en');
  });

  it('keeps Chinese and English dictionaries structurally identical', () => {
    expect(Object.keys(messages.en).sort()).toEqual(Object.keys(messages['zh-CN']).sort());
  });
});
```

- [ ] **Step 2: Write failing provider behavior tests**

```tsx
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it } from 'vitest';
import { I18nProvider, useI18n } from './I18nProvider';

function Probe() {
  const { locale, mode, setMode, t } = useI18n();
  return <><span>{locale}</span><span>{mode}</span><span>{t.settings}</span><button onClick={() => setMode('en')}>English</button></>;
}

beforeEach(() => localStorage.clear());

it('uses the system locale when no preference exists', () => {
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'zh-CN' });
  render(<I18nProvider><Probe /></I18nProvider>);
  expect(screen.getByText('设置')).toBeInTheDocument();
  expect(document.documentElement.lang).toBe('zh-CN');
});

it('switches immediately and persists the explicit locale mode', async () => {
  render(<I18nProvider><Probe /></I18nProvider>);
  await userEvent.click(screen.getByRole('button', { name: 'English' }));
  expect(screen.getByText('Settings')).toBeInTheDocument();
  expect(localStorage.getItem('octopus.locale')).toBe('en');
  expect(document.documentElement.lang).toBe('en');
});
```

- [ ] **Step 3: Run tests and verify failure**

Run: `npm test -- src/i18n/messages.test.ts src/i18n/I18nProvider.test.tsx`

Expected: FAIL because the localization modules do not exist.

- [ ] **Step 4: Implement the typed dictionary and locale resolver**

```ts
export type Locale = 'zh-CN' | 'en';
export type LocaleMode = 'system' | Locale;

export type MessageDictionary = {
  mainMenu: string; projects: string; settings: string; workspace: string; addProject: string;
  createGroup: string; searchProjects: string; defaultGroup: string; releases: string; syncNow: string;
  language: string; languageDescription: string; languageSystem: string; languageChinese: string; languageEnglish: string;
  versionCount(value: string): string;
};

export const messages: Record<Locale, MessageDictionary> = {
  'zh-CN': {
    mainMenu: '主菜单', projects: '项目', settings: '设置', workspace: '工作区', addProject: '添加项目', createGroup: '新建分组', searchProjects: '搜索项目', defaultGroup: '默认', releases: 'Release', syncNow: '立即同步', language: '语言', languageDescription: '选择 Octopus 的界面语言', languageSystem: '系统默认', languageChinese: '中文', languageEnglish: 'English', versionCount: (value) => `${value} 个版本`,
  },
  en: {
    mainMenu: 'Main menu', projects: 'Projects', settings: 'Settings', workspace: 'Workspace', addProject: 'Add project', createGroup: 'New group', searchProjects: 'Search projects', defaultGroup: 'Default', releases: 'Releases', syncNow: 'Sync now', language: 'Language', languageDescription: 'Choose the Octopus interface language', languageSystem: 'System default', languageChinese: '中文', languageEnglish: 'English', versionCount: (value) => `${value} versions`,
  },
};

export function resolveLocale(mode: LocaleMode, systemLanguage: string): Locale {
  if (mode !== 'system') return mode;
  return systemLanguage.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}
```

Before completion, expand both dictionaries with every fixed string used by `App`, navigation, settings, Sidebar, ContentPage, ReleaseNotes, AddProjectDialog and CreateGroupDialog. Keep identical keys; do not add component-local dictionaries.

- [ ] **Step 5: Implement the provider and Ant Design locale mapping**

```tsx
import { ConfigProvider } from 'antd';
import enUS from 'antd/locale/en_US';
import zhCN from 'antd/locale/zh_CN';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { messages, resolveLocale, type LocaleMode, type MessageDictionary } from './messages';

const STORAGE_KEY = 'octopus.locale';
type I18nValue = { locale: 'zh-CN' | 'en'; mode: LocaleMode; setMode(mode: LocaleMode): void; t: MessageDictionary; formatDate(value: string | Date): string; formatNumber(value: number): string };
const I18nContext = createContext<I18nValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<LocaleMode>(() => {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === 'zh-CN' || stored === 'en' ? stored : 'system';
  });
  const locale = resolveLocale(mode, navigator.language);
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  const setMode = (next: LocaleMode) => { if (next === 'system') localStorage.removeItem(STORAGE_KEY); else localStorage.setItem(STORAGE_KEY, next); setModeState(next); };
  const value = useMemo<I18nValue>(() => ({ locale, mode, setMode, t: messages[locale], formatDate: (value) => new Intl.DateTimeFormat(locale).format(new Date(value)), formatNumber: (value) => new Intl.NumberFormat(locale).format(value) }), [locale, mode]);
  return <I18nContext.Provider value={value}><ConfigProvider locale={locale === 'zh-CN' ? zhCN : enUS}>{children}</ConfigProvider></I18nContext.Provider>;
}

export function useI18n() {
  const value = useContext(I18nContext);
  if (!value) throw new Error('useI18n must be used inside I18nProvider');
  return value;
}
```

- [ ] **Step 6: Mount the provider once in `main.tsx`**

```tsx
import { I18nProvider } from './i18n/I18nProvider';

<React.StrictMode>
  <I18nProvider><App /></I18nProvider>
</React.StrictMode>
```

Keep the existing Ant Design theme `ConfigProvider` inside `App`; nested providers merge locale and theme responsibilities without adding a package.

- [ ] **Step 7: Run focused localization tests**

Run: `npm test -- src/i18n/messages.test.ts src/i18n/I18nProvider.test.tsx`

Expected: all tests PASS.

- [ ] **Step 8: Commit localization foundation**

```bash
git add src/i18n src/main.tsx
git commit -m "功能：内置中英文界面基础"
```

### Task 3: Add Localized Application Navigation and Language Settings

**Files:**
- Create: `src/app/AppNavigation.tsx`
- Create: `src/app/AppNavigation.test.tsx`
- Create: `src/features/settings/SettingsPage.tsx`
- Create: `src/features/settings/SettingsPage.test.tsx`

**Interfaces:**
- Produces: `export type AppView = 'projects' | 'settings'` and localized `AppNavigation`.
- Produces: `SettingsPage` consuming `mode`, `setMode`, and localized labels from `useI18n`.

- [ ] **Step 1: Write failing localized navigation/settings tests**

```tsx
it('marks projects current and requests settings in Chinese', async () => {
  render(<I18nProvider><AppNavigation currentView="projects" onChange={onChange} /></I18nProvider>);
  expect(screen.getByRole('button', { name: '项目' })).toHaveAttribute('aria-current', 'page');
  await userEvent.click(screen.getByRole('button', { name: '设置' }));
  expect(onChange).toHaveBeenCalledWith('settings');
});

it('renders all language modes and switches to English', async () => {
  render(<I18nProvider><SettingsPage /></I18nProvider>);
  expect(screen.getByRole('radio', { name: '系统默认' })).toBeChecked();
  await userEvent.click(screen.getByRole('radio', { name: 'English' }));
  expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();
  expect(localStorage.getItem('octopus.locale')).toBe('en');
});
```

Set `navigator.language = 'zh-CN'` and clear localStorage in `beforeEach` for deterministic Chinese initial assertions.

- [ ] **Step 2: Run the tests and verify failure**

Run: `npm test -- src/app/AppNavigation.test.tsx src/features/settings/SettingsPage.test.tsx`

Expected: FAIL because both components are missing.

- [ ] **Step 3: Implement navigation through `useI18n`**

Use the Task 2 `AppNavigation` structure, replacing fixed labels and `aria-label` with `t.mainMenu`, `t.projects`, and `t.settings`. Use semantic buttons and `aria-current="page"`.

- [ ] **Step 4: Implement the real language settings page**

```tsx
import { Radio, Typography } from 'antd';
import { useI18n } from '../../i18n/I18nProvider';
import type { LocaleMode } from '../../i18n/messages';

export function SettingsPage() {
  const { mode, setMode, t } = useI18n();
  return <section className="settings-page" aria-label={t.settings}>
    <header className="settings-page__header"><Typography.Title level={1}>{t.settings}</Typography.Title></header>
    <section className="settings-section" aria-labelledby="language-heading">
      <Typography.Title id="language-heading" level={2}>{t.language}</Typography.Title>
      <Typography.Paragraph>{t.languageDescription}</Typography.Paragraph>
      <Radio.Group value={mode} onChange={(event) => setMode(event.target.value as LocaleMode)} optionType="button" options={[
        { value: 'system', label: t.languageSystem }, { value: 'zh-CN', label: t.languageChinese }, { value: 'en', label: t.languageEnglish },
      ]} />
    </section>
  </section>;
}
```

- [ ] **Step 5: Run and commit**

Run: `npm test -- src/app/AppNavigation.test.tsx src/features/settings/SettingsPage.test.tsx`

Expected: all tests PASS in Chinese and after switching to English.

```bash
git add src/app/AppNavigation.tsx src/app/AppNavigation.test.tsx src/features/settings/SettingsPage.tsx src/features/settings/SettingsPage.test.tsx
git commit -m "功能：添加多语言主导航与设置"
```

### Task 4: Wire Top-Level Views Without Losing Selection or Locale

**Files:**
- Modify: `src/app/App.tsx:1-65`
- Modify: `src/app/App.test.tsx:1-156`

**Interfaces:**
- Consumes: localized `AppNavigation`, `SettingsPage`, `normalizeGroups`, and `useI18n` from Tasks 1–3.
- Preserves: existing command calls, `UiState` selection methods and React Query cache.

- [ ] **Step 1: Add failing App integration tests**

Add tests that: switch 项目 → 设置 → 项目; preserve the selected Gitee project and release; merge “未分组” into “默认”; switch Settings language to English and assert `Projects`, `Settings`, loading/error labels and sync action update while `Gitee release body` remains unchanged.

```tsx
it('changes application chrome to English without losing selected data', async () => {
  render(<I18nProvider><App /></I18nProvider>);
  await userEvent.click(await screen.findByRole('button', { name: /mindspore\/mindspore/ }));
  await userEvent.click(screen.getByRole('button', { name: '设置' }));
  await userEvent.click(screen.getByRole('radio', { name: 'English' }));
  expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Projects' }));
  expect(screen.getByRole('button', { name: /mindspore\/mindspore/ })).toHaveAttribute('aria-current', 'page');
  expect(screen.getByText('Gitee release body')).toBeInTheDocument();
});
```

- [ ] **Step 2: Run App tests and verify failure**

Run: `npm test -- src/app/App.test.tsx`

Expected: new navigation, normalization and locale assertions FAIL.

- [ ] **Step 3: Wire groups, view state and localized app status strings**

Use `normalizeGroups(rawGroups)`, local `currentView: AppView`, and `const { t } = useI18n()`. Replace every fixed loading/error/retry/default-group string in `App.tsx` with dictionary entries. Keep the backend bootstrap command `commands.createGroup('默认')` unchanged because it is stored domain data, not translated chrome.

- [ ] **Step 4: Render both page bodies under one mounted owner**

```tsx
return <main className="app-shell">
  <AppNavigation currentView={currentView} onChange={setCurrentView} />
  {currentView === 'projects' ? <div className="projects-view"><Sidebar ... />{content}</div> : <SettingsPage />}
  <CreateGroupDialog ... />
  {adding ? <AddProjectDialog ... /> : null}
</main>;
```

Do not key or remount `AppShell` by locale; this preserves selection and query state.

- [ ] **Step 5: Run and commit**

Run: `npm test -- src/app/App.test.tsx`

Expected: all App tests PASS in both locale states.

```bash
git add src/app/App.tsx src/app/App.test.tsx
git commit -m "功能：接入多语言扁平应用壳层"
```

### Task 5: Convert and Localize Sidebar Project Explorer

**Files:**
- Modify: `src/features/sidebar/Sidebar.tsx:1-59`
- Modify: `src/features/sidebar/Sidebar.test.tsx:1-30`

**Interfaces:**
- Preserves the existing `Sidebar` props exactly.
- Consumes normalized `GroupView[]` and `useI18n`; it must not contain merge logic or local message dictionaries.
- Produces a localized project navigation with project buttons and management actions.

- [ ] **Step 1: Update sidebar tests before implementation**

Replace/extend assertions with:

```tsx
it('renders a flat project navigation and marks the selected project', () => {
  render(<Sidebar groups={groups} selectedProjectId="gitee" onSelectProject={() => {}} onAddProject={() => {}} onCreateGroup={() => {}} />);
  expect(screen.getByRole('navigation', { name: '项目导航' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Desktop Tools' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /mindspore\/mindspore/ })).toHaveAttribute('aria-current', 'page');
  expect(screen.getByText('同步重试中')).toBeInTheDocument();
});

it('exposes both project management actions', async () => {
  const onAddProject = vi.fn();
  const onCreateGroup = vi.fn();
  render(<Sidebar groups={groups} selectedProjectId={null} onSelectProject={() => {}} onAddProject={onAddProject} onCreateGroup={onCreateGroup} />);
  await userEvent.click(screen.getByRole('button', { name: '添加项目' }));
  await userEvent.click(screen.getByRole('button', { name: '新建分组' }));
  expect(onAddProject).toHaveBeenCalledOnce();
  expect(onCreateGroup).toHaveBeenCalledOnce();
});
```

Add an English render after setting `octopus.locale = 'en'`; assert `Project navigation`, `Workspace`, `Projects`, `Add project`, `New group`, and localized sync status while repository/group data names remain unchanged.

- [ ] **Step 2: Run the sidebar tests and verify failure**

Run: `npm test -- src/features/sidebar/Sidebar.test.tsx`

Expected: FAIL on the new flat semantics and English labels.

- [ ] **Step 3: Replace Ant Design List nesting with focused flat markup**

Use this shape while preserving status/source data:

```tsx
import { Button, Tag, Typography } from 'antd';

export function Sidebar(props: Props) {
  const { t, formatNumber } = useI18n();
  const { groups, selectedProjectId, onSelectProject, onAddProject, onCreateGroup } = props;
  return <nav className="project-navigation" aria-label={t.projectNavigation}>
    <header className="project-navigation__header">
      <div><Typography.Text className="eyebrow">{t.workspace}</Typography.Text><Typography.Title level={1}>{t.projects}</Typography.Title></div>
      <div className="project-navigation__actions">
        <Button type="primary" onClick={onAddProject}>{t.addProject}</Button>
        <Button onClick={onCreateGroup}>{t.createGroup}</Button>
      </div>
    </header>
    <div className="project-navigation__scroll">
      {groups.map((group) => <section className="project-group" key={group.id}>
        <header className="project-group__header"><Typography.Title level={2}>{group.name === '默认' ? t.defaultGroup : group.name}</Typography.Title><span>{formatNumber(group.projects.length)}</span></header>
        {group.projects.length === 0 ? <p className="project-group__empty">{t.emptyGroup}</p> : group.projects.map((project) =>
          <button className="project-row" key={project.id} aria-current={selectedProjectId === project.id ? 'page' : undefined} onClick={() => onSelectProject(project)}>
            <span className={`project-source project-source--${project.source}`}>{project.source === 'github' ? 'GH' : 'GE'}</span>
            <span className="project-row__copy"><strong>{project.displayName}</strong><small>{t.syncStatus[project.syncStatus]}</small></span>
            <span className={`status-dot status-dot--${project.syncStatus}`} aria-hidden="true" />
          </button>)}
      </section>)}
    </div>
  </nav>;
}
```

Remove obsolete `Badge`, `Flex`, and `List` imports; do not keep old class aliases.

- [ ] **Step 4: Run the focused sidebar tests**

Run: `npm test -- src/features/sidebar/Sidebar.test.tsx`

Expected: all sidebar tests PASS.

- [ ] **Step 5: Commit sidebar structure**

```bash
git add src/features/sidebar/Sidebar.tsx src/features/sidebar/Sidebar.test.tsx
git commit -m "界面：重构扁平项目导航"
```

### Task 6: Convert and Localize Content Page Panes

**Files:**
- Modify: `src/features/releases/ContentPage.tsx:1-116`
- Create: `src/features/releases/ContentPage.test.tsx`

**Interfaces:**
- Preserves the existing `ContentPage` props exactly.
- Consumes `useI18n` for every chrome string, accessible name, date and number.
- Produces localized named timeline and reader panes inside one `.release-workspace`; `onSelectRelease` and `onRetry` remain the only outbound interactions.

- [ ] **Step 1: Write focused failing content tests**

```tsx
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { ContentPage } from './ContentPage';
import type { ProjectView, ReleaseView } from '../../models/release';

const project: ProjectView = { id: 'p', groupId: 'default', source: 'github', owner: 'octopus', repo: 'octopus', displayName: 'octopus/octopus', repoUrl: 'https://github.com/octopus/octopus', syncStatus: 'ready', syncMessage: null, latestReleaseId: 'r1' };
const releases: ReleaseView[] = [
  { id: 'r1', projectId: 'p', tagName: 'v2', title: 'Second', originalBody: 'Second body', publishedAt: '2026-07-08T00:00:00Z', sourceUrl: null, authorName: null, isPrerelease: false, assets: [], translation: { language: 'zh-CN', providerId: 'unconfigured', status: 'blocked', blockedReason: null, translatedBody: null } },
  { id: 'r2', projectId: 'p', tagName: 'v1', title: 'First', originalBody: 'First body', publishedAt: null, sourceUrl: null, authorName: null, isPrerelease: false, assets: [], translation: { language: 'zh-CN', providerId: 'unconfigured', status: 'blocked', blockedReason: null, translatedBody: null } },
];

it('renders flat timeline and reader regions', () => {
  render(<ContentPage project={project} releases={releases} selectedReleaseId="r1" onSelectRelease={() => {}} onRetry={() => {}} />);
  expect(screen.getByRole('region', { name: 'Release timeline' })).toHaveClass('release-timeline');
  expect(screen.getByRole('article', { name: 'Release reader' })).toHaveTextContent('Second body');
  expect(screen.getByRole('button', { name: /v2/ })).toHaveAttribute('aria-current', 'page');
});

it('selects another release from the timeline', async () => {
  const onSelectRelease = vi.fn();
  render(<ContentPage project={project} releases={releases} selectedReleaseId="r1" onSelectRelease={onSelectRelease} onRetry={() => {}} />);
  await userEvent.click(screen.getByRole('button', { name: /v1/ }));
  expect(onSelectRelease).toHaveBeenCalledWith(releases[1]);
});

it('shows a truthful empty release state', () => {
  render(<ContentPage project={project} releases={[]} selectedReleaseId={null} onSelectRelease={() => {}} onRetry={() => {}} />);
  expect(screen.getByText('没有找到 Release 或 Tag')).toBeInTheDocument();
  expect(screen.getByText('同步成功后会显示最新版本的原始更新内容。')).toBeInTheDocument();
});
```

Render once in English and assert `Project release content`, `Release timeline`, `Release reader`, `Sync now`, English empty/error labels and an English-formatted date. Assert release title/body and asset names are unchanged data.

- [ ] **Step 2: Run the focused content tests and verify failure**

Run: `npm test -- src/features/releases/ContentPage.test.tsx`

Expected: at least the flat class/region assertions FAIL against the card-based implementation.

- [ ] **Step 3: Replace Card/Timeline composition with continuous panes**

Use native sections and buttons rather than Ant Design `Card`/`Timeline` wrappers:
At component start use `const { t, formatDate, formatNumber } = useI18n();`. Every literal below is illustrative and must be replaced by its dictionary key.

```tsx
return <section className="content-page" data-testid="content-page" aria-label={t.projectReleaseContent}>
  <header className="project-toolbar">
    <div className="repo-title">
      <span className={`project-source project-source--${project.source}`}>{project.source === 'github' ? 'GH' : 'GE'}</span>
      <div><strong>{project.displayName}</strong><small>{project.repoUrl}</small></div>
    </div>
    <div className="project-toolbar__actions">
      <span className="sync-status"><i aria-hidden="true" />{t.syncStatus[project.syncStatus]}</span>
      <Button type="primary" onClick={onRetry}>{t.syncNow}</Button>
    </div>
  </header>
  {project.syncStatus === 'failed' ? <Alert type="error" showIcon message={t.syncFailed} description={project.syncMessage || t.tryAgainLater} /> : null}
  <div className="release-workspace">
    <section className="release-timeline" aria-label={t.releaseTimeline} role="region">
      <header className="release-timeline__header"><strong>{t.releases}</strong><span>{t.versionCount(formatNumber(releases.length))}</span></header>
      <div className="release-timeline__scroll" role="list">
        {releases.length === 0 ? <Empty description={project.syncStatus === 'ready' ? t.noReleases : t.releasesAfterSync} image={Empty.PRESENTED_IMAGE_SIMPLE} /> : releases.map((release) =>
          <button role="listitem" className="release-entry" key={release.id} aria-current={selectedRelease?.id === release.id ? 'page' : undefined} onClick={() => onSelectRelease(release)}>
            <span className="release-entry__line"><strong>{release.tagName}</strong>{release.publishedAt ? <time>{formatDate(release.publishedAt)}</time> : null}</span>
            <span>{release.title || release.tagName}</span>
          </button>)}
      </div>
    </section>
    <section className="release-reader">
      {selectedRelease ? <article aria-label={t.releaseReader}><ReleaseArticle release={selectedRelease} /></article> : <Empty description={t.readerAfterSync} image={Empty.PRESENTED_IMAGE_SIMPLE} />}
    </section>
  </div>
</section>;
```

Keep `ReleaseArticle` behavior, translation selection, source link and assets. Remove unused `Card`, `Space`, `Tag`, and `Timeline` imports only after replacing their usages.

- [ ] **Step 4: Give the document semantic flat structure**

Replace the outer `Space` in `ReleaseArticle` with `.release-document`; use shared messages for Release notes, source-link, translation warning, original content, assets, unknown size/download count and no-assets. Use `formatDate`, `formatNumber`, and current `locale`; keep `release.title`, body, URL and asset names untouched.

```tsx
return <div className="release-document">
  <header className="release-document__header">...</header>
  {translatedBody ? null : <Alert message={t.translationUnavailable} />}
  <section className="document-section"><Typography.Title level={3}>{t.originalContent}</Typography.Title><ReleaseNotes body={body} /></section>
  <section className="document-section"><Typography.Title level={3}>{t.assets}</Typography.Title>{/* localized metadata, original asset names */}</section>
</div>;
```

- [ ] **Step 5: Run content and App tests**

Run: `npm test -- src/features/releases/ContentPage.test.tsx src/app/App.test.tsx`

Expected: all tests PASS in Chinese and English. Preserve the assertion that a visible localized sync control exists.

- [ ] **Step 6: Commit content structure**

```bash
git add src/features/releases/ContentPage.tsx src/features/releases/ContentPage.test.tsx src/app/App.test.tsx
git commit -m "界面：改造版本时间线与阅读器"
```

### Task 7: Apply the Flat Desktop Visual System

**Files:**
- Modify: `src/styles.css:1-205`

**Interfaces:**
- Consumes class names created in Tasks 2–5.
- Produces layout-only behavior; no component API changes.

- [ ] **Step 1: Establish the fixed application geometry**

Replace the gradient/card root rules with the prototype tokens and shell geometry:

```css
:root {
  color: #171a1f;
  background: #f7f8fa;
  --color-primary: #2f6fb3;
  --color-text: #171a1f;
  --color-muted: #68717d;
  --color-line: #dde1e6;
  --color-line-strong: #c9ced5;
  --surface: #f7f8fa;
  --surface-raised: #ffffff;
  --surface-subtle: #eef0f3;
  --surface-selected: #dce9f8;
  --rail: #20242b;
  --focus-ring: #5a91ca;
}
* { box-sizing: border-box; }
html, body, #root { width: 100%; height: 100%; overflow: hidden; }
body { margin: 0; min-width: 900px; min-height: 620px; background: var(--surface); }
.app-shell { width: 100vw; height: 100vh; display: grid; grid-template-columns: 58px minmax(0, 1fr); overflow: hidden; }
.projects-view { min-width: 0; min-height: 0; display: grid; grid-template-columns: 220px minmax(0, 1fr); }
```

- [ ] **Step 2: Style the application rail and settings page**

```css
.app-navigation { min-height: 0; display: flex; flex-direction: column; align-items: stretch; color: #aeb7c3; background: var(--rail); border-right: 1px solid #15181d; }
.app-navigation__brand { width: 36px; height: 36px; margin: 10px auto 12px; display: grid; place-items: center; color: #fff; font-weight: 800; }
.app-navigation__item { min-height: 58px; display: grid; place-items: center; align-content: center; gap: 3px; border: 0; border-left: 2px solid transparent; color: inherit; background: transparent; }
.app-navigation__item[aria-current="page"] { color: #fff; border-left-color: #6ea5dd; background: #2a3038; }
.settings-page { min-width: 0; min-height: 0; display: grid; grid-template-rows: 74px minmax(0, 1fr); background: var(--surface); }
.settings-page__header { padding: 16px 24px; border-bottom: 1px solid var(--color-line); background: var(--surface-raised); }
.settings-page__empty { align-self: center; justify-self: center; text-align: center; }
```

- [ ] **Step 3: Style the project explorer and continuous content panes**

Translate the exact spacing, separators, typography and selection colors from `ui/option-a.css` for these selectors:

```css
.project-navigation
.project-navigation__header
.project-navigation__actions
.project-navigation__scroll
.project-group
.project-group__header
.project-row
.project-row[aria-current="page"]
.project-source
.project-row__copy
.status-dot
.content-page
.project-toolbar
.release-workspace
.release-timeline
.release-timeline__header
.release-timeline__scroll
.release-entry
.release-entry[aria-current="page"]
.release-reader
.release-reader > article
.release-document
```

The non-negotiable layout declarations are:

```css
.content-page { min-width: 0; min-height: 0; display: grid; grid-template-rows: 64px minmax(0, 1fr); }
.release-workspace { min-width: 0; min-height: 0; display: grid; grid-template-columns: 272px minmax(0, 1fr); }
.project-navigation__scroll, .release-timeline__scroll, .release-reader { min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
.project-navigation, .release-timeline { border-right: 1px solid var(--color-line-strong); }
.release-reader > article { width: min(100%, 760px); margin: 0 auto; padding: 34px 42px 48px; }
```

Do not copy prototype-only titlebar/window controls; Tauri already owns the actual window frame.

- [ ] **Step 4: Add compact-size and motion rules**

```css
@media (max-width: 1020px) {
  .projects-view { grid-template-columns: 200px minmax(0, 1fr); }
  .release-workspace { grid-template-columns: 250px minmax(0, 1fr); }
  .release-reader > article { padding-inline: 28px; }
}

@media (prefers-reduced-motion: no-preference) {
  button { transition: color 150ms ease-out, background-color 150ms ease-out, border-color 150ms ease-out; }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition-duration: .01ms !important; scroll-behavior: auto !important; }
}
```

- [ ] **Step 5: Run modified UI behavior tests**

Run: `npm test -- src/app/App.test.tsx src/app/AppNavigation.test.tsx src/features/sidebar/Sidebar.test.tsx src/features/releases/ContentPage.test.tsx src/features/settings/SettingsPage.test.tsx src/features/groups/normalizeGroups.test.ts`

Expected: all tests PASS; CSS must not change accessible roles or visible strings.

- [ ] **Step 6: Commit the visual system**

```bash
git add src/styles.css
git commit -m "界面：应用原生扁平视觉系统"
```

### Task 8: Localize Project and Group Dialogs

**Files:**
- Modify: `src/features/groups/CreateGroupDialog.tsx:1-62`
- Modify: `src/features/groups/CreateGroupDialog.test.tsx:1-82`
- Modify: `src/features/projects/AddProjectDialog.tsx:1-65`
- Modify: `src/features/projects/AddProjectDialog.test.tsx:1-54`
- Modify: `src/features/releases/ReleaseNotes.tsx:1-53`

**Interfaces:**
- Consumes `useI18n` and the shared dictionary from Task 2.
- Preserves all dialog props, validation behavior, parsing, submission payloads, and ReleaseNotes parsing.

- [ ] **Step 1: Add failing Chinese/English behavior tests**

For each dialog, render under `I18nProvider` with deterministic `zh-CN`, assert existing Chinese behavior, switch persisted mode to `en`, rerender, and assert English title, labels, validation, cancel/submit, loading/error and helper text. Preserve payload assertions such as:

```tsx
expect(onSubmit).toHaveBeenCalledWith('default', 'gitee', 'oschina', 'gitee');
```

Add a ReleaseNotes test that empty content renders `该版本没有发布说明` in Chinese and `This release has no notes.` in English.

- [ ] **Step 2: Run tests and verify failure**

Run: `npm test -- src/features/groups/CreateGroupDialog.test.tsx src/features/projects/AddProjectDialog.test.tsx src/features/releases/ReleaseNotes.test.tsx`

Expected: English assertions FAIL because the fixed strings are still hardcoded.

- [ ] **Step 3: Replace every fixed dialog and empty-state string with dictionary messages**

In both dialogs and `ReleaseNotes`, call `useI18n()`. Translate modal titles, visible labels, placeholders where linguistic, validation errors, recognized-repository hint, loading text, cancel/confirm/submit labels, generic failure fallback and empty release notes. Keep `Owner`, `Repo`, GitHub, Gitee, URLs and backend error messages unchanged.

The default group shown in UI uses `t.defaultGroup`; the backend group name and selected `group.id` remain the actual data values.

- [ ] **Step 4: Run focused tests**

Run: `npm test -- src/features/groups/CreateGroupDialog.test.tsx src/features/projects/AddProjectDialog.test.tsx src/features/releases/ReleaseNotes.test.tsx`

Expected: Chinese and English behavior tests PASS with unchanged callback payloads.

- [ ] **Step 5: Commit dialog localization**

```bash
git add src/features/groups/CreateGroupDialog.tsx src/features/groups/CreateGroupDialog.test.tsx src/features/projects/AddProjectDialog.tsx src/features/projects/AddProjectDialog.test.tsx src/features/releases/ReleaseNotes.tsx src/features/releases/ReleaseNotes.test.tsx
git commit -m "功能：本地化项目与分组交互"
```

### Task 9: Align the Localized Static Prototype Contract

**Files:**
- Modify: `src/app/staticPrototype.test.ts:1-27`

**Interfaces:**
- Consumes: `ui/option-a.html` as the approved visual contract.
- Produces: a test that guards top-level landmarks and forbids the old prototype from acting as the source of truth.

- [ ] **Step 1: Point the test at the approved prototype**

Replace the import and assertions:

```ts
import { describe, expect, it } from 'vitest';
import prototypeHtml from '../../ui/option-a.html?raw';

function renderPrototype() {
  document.body.innerHTML = prototypeHtml;
}

describe('approved flat desktop prototype', () => {
  it('publishes localized application navigation, project explorer, timeline, reader and language controls', () => {
    renderPrototype();
    expect(document.body.querySelector('nav[aria-label="应用菜单"]')).not.toBeNull();
    expect(document.body.querySelector('nav[aria-label="项目导航"]')).not.toBeNull();
    expect(document.body.querySelector('section[aria-label="Release timeline"]')).not.toBeNull();
    expect(document.body.querySelector('article[aria-label="Release reader"]')).not.toBeNull();
    expect(document.body).toHaveTextContent('默认分组');
    expect(document.body).not.toHaveTextContent('未分组');
    expect(document.body.querySelector('[data-locale-mode="system"]')).not.toBeNull();
    expect(document.body.querySelector('[data-locale-mode="zh-CN"]')).not.toBeNull();
    expect(document.body.querySelector('[data-locale-mode="en"]')).not.toBeNull();
  });
});
```

Match selectors to the already committed `ui/option-a.html` exactly; do not edit the prototype merely to satisfy an incorrect selector.

- [ ] **Step 2: Run the static contract test**

Run: `npm test -- src/app/staticPrototype.test.ts`

Expected: PASS against `ui/option-a.html`.

- [ ] **Step 3: Commit the prototype contract**

```bash
git add src/app/staticPrototype.test.ts
git commit -m "测试：锁定扁平界面原型契约"
```

### Task 10: Verify the End-to-End Compact Window

**Files:**
- Modify only if verification finds a defect in files already listed above.

**Interfaces:**
- Verifies the complete contract; produces no new API.

- [ ] **Step 1: Run all modified frontend tests**

Run:

```bash
npm test -- src/features/groups/normalizeGroups.test.ts src/i18n/messages.test.ts src/i18n/I18nProvider.test.tsx src/app/AppNavigation.test.tsx src/features/settings/SettingsPage.test.tsx src/features/sidebar/Sidebar.test.tsx src/features/releases/ContentPage.test.tsx src/features/groups/CreateGroupDialog.test.tsx src/features/projects/AddProjectDialog.test.tsx src/features/releases/ReleaseNotes.test.tsx src/app/App.test.tsx src/app/staticPrototype.test.ts
```

Expected: all named test files PASS with zero failed tests in deterministic Chinese and English cases.

- [ ] **Step 2: Build the production frontend**

Run: `npm run build`

Expected: TypeScript and Vite complete successfully and emit `dist/` without errors.

- [ ] **Step 3: Launch the application at the target size**

Run: `npm run tauri dev`

In the real Tauri window, resize to 1200×800 and verify:

- The application surface touches the client edges; no gradient gutter, floating panel gaps or horizontal scrollbar exists.
- Project, Release timeline and reader are simultaneously visible.
- Mouse-wheel scrolling over the timeline moves only the timeline.
- Mouse-wheel scrolling over the reader moves only the reader.
- 项目/设置切换可用；设置页提供系统默认、中文、English，选择立即生效。
- 首次无偏好时分别模拟中文与非中文系统语言，解析结果正确；重启后恢复手动选择。
- 切换语言后当前项目、Release、滚动位置和查询数据不重置。
- 中文和英文下所有应用 chrome、错误、状态、tooltip、对话框和可访问名称都切换；外部 Release 数据保持原文。
- 界面包含本地化的默认分组名称，不出现“未分组”/“Ungrouped”。
- 两种语言下项目选择、Release 选择、添加项目、新建分组和同步仍可用。
- 中文和英文在 1200×800 都无关键文案遮挡、栏宽跳变或水平滚动；键盘焦点清晰。

- [ ] **Step 4: Capture target-size evidence**

Capture one 1200×800 screenshot of the projects view and one screenshot of the settings view. Compare the project view against `ui/option-a.html`: column widths, separators, selection states, typography hierarchy and document measure must match the prototype’s model; exact text content may reflect live data.

- [ ] **Step 5: Commit verification fixes if required**

If verification required code changes, run the affected focused tests again and commit only those fixes:

```bash
git add src/app src/features src/styles.css
git commit -m "修复：完善紧凑窗口交互"
```

If no defect was found, do not create an empty commit.
