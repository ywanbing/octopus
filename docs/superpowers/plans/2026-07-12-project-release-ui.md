# 项目列表与发布说明体验优化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为项目列表增加仓库账号头像，并完成同步时间、翻译交互和全局右键行为调整。

**Architecture:** 头像由独立的 `ProjectAvatar` 组件通过 TanStack Query 在前端按 `source + owner` 动态查询并提供无网络回退；日期时间能力保留在 `I18nProvider`；翻译提示继续复用现有 mutation 状态机，只把未配置服务分流到一次性 Ant Design 消息；右键在应用根节点统一阻止，并完整删除不再使用的剪贴板菜单与权限。

**Tech Stack:** React 18、TypeScript、TanStack Query 5、Ant Design 5、Vitest、Testing Library、Tauri 2、Rust

## Global Constraints

- 头像只做会话级查询缓存，不写 SQLite，不修改 `ProjectView`。
- GitHub 用户接口为 `https://api.github.com/users/{owner}`；Gitee 用户接口为 `https://gitee.com/api/v5/users/{owner}`。
- 最近同步按本地时区显示到分钟；版本发布日期仍只显示日期。
- 未配置翻译服务时，初始页面不得显示警告；用户点击翻译按钮后才提示。
- 所有区域完全禁用原生和自定义右键菜单，包括输入框。
- 所有 Git 提交信息使用中文。
- 每项行为按 RED → GREEN → REFACTOR 实施；没有观察到预期失败前不得写生产代码。

---

### Task 1: 动态加载仓库账号头像

**Files:**
- Create: `src/features/sidebar/ProjectAvatar.tsx`
- Create: `src/features/sidebar/ProjectAvatar.test.tsx`
- Modify: `src/features/sidebar/Sidebar.tsx:1-65`
- Modify: `src/features/sidebar/Sidebar.test.tsx:1-96`
- Modify: `src/i18n/messages.ts:6-117,119-238,239-357`
- Modify: `src/styles.css:355-370`

**Interfaces:**
- Consumes: `ProjectView['source']`, `ProjectView['owner']`, application-level `QueryClientProvider`, `useI18n()`.
- Produces: `ProjectAvatar({ source, owner }): JSX.Element`; query key `['owner-avatar', source, owner]`; localized `projectOwnerAvatar(owner: string): string`.

- [ ] **Step 1: Write failing avatar behavior tests**

Create `src/features/sidebar/ProjectAvatar.test.tsx` with a Query Client wrapper and real component rendering:

```tsx
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18nProvider';
import type { SourceKind } from '../../models/release';
import { ProjectAvatar } from './ProjectAvatar';

function renderAvatar(source: SourceKind, owner: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider><ProjectAvatar source={source} owner={owner} /></I18nProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'zh-CN' });
});

afterEach(() => vi.unstubAllGlobals());

describe('ProjectAvatar', () => {
  it.each([
    ['github' as const, 'octo cat', 'https://api.github.com/users/octo%20cat'],
    ['gitee' as const, 'octo cat', 'https://gitee.com/api/v5/users/octo%20cat'],
  ])('loads the %s owner avatar from its provider API', async (source, owner, endpoint) => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ avatar_url: `https://images.example/${source}.png` }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderAvatar(source, owner);

    const avatar = await screen.findByRole('img', { name: `${owner} 的账号头像` });
    expect(avatar).toHaveAttribute('src', `https://images.example/${source}.png`);
    expect(fetchMock).toHaveBeenCalledWith(endpoint, { headers: { Accept: 'application/json' } });
  });

  it.each([
    ['request failure', () => Promise.resolve({ ok: false, json: async () => ({}) })],
    ['missing avatar URL', () => Promise.resolve({ ok: true, json: async () => ({ avatar_url: '' }) })],
  ])('keeps the source fallback after %s', async (_name, response) => {
    vi.stubGlobal('fetch', vi.fn(response));
    renderAvatar('github', 'cli');

    expect(screen.getByText('GH')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('img')).not.toBeInTheDocument());
  });

  it('restores the source fallback when the returned image cannot load', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ avatar_url: 'https://images.example/broken.png' }),
    }));
    renderAvatar('gitee', 'mindspore');

    fireEvent.error(await screen.findByRole('img', { name: 'mindspore 的账号头像' }));

    expect(screen.getByText('GE')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
});
```

Update `Sidebar.test.tsx` so `renderSidebar` supplies a `QueryClientProvider`, and stub `fetch` to reject in `beforeEach`; this proves the existing project selection behavior survives avatar network failure:

```tsx
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const view = render(
  <QueryClientProvider client={client}>
    <I18nProvider><Sidebar {...props} /></I18nProvider>
  </QueryClientProvider>,
);
```

```tsx
vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
```

- [ ] **Step 2: Run avatar tests and verify RED**

Run:

```bash
npm test -- src/features/sidebar/ProjectAvatar.test.tsx src/features/sidebar/Sidebar.test.tsx
```

Expected: FAIL because `ProjectAvatar.tsx` and `projectOwnerAvatar` do not exist.

- [ ] **Step 3: Implement the minimal avatar query component**

Create `src/features/sidebar/ProjectAvatar.tsx`:

```tsx
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import type { SourceKind } from '../../models/release';

const ownerApiBase: Record<SourceKind, string> = {
  github: 'https://api.github.com/users',
  gitee: 'https://gitee.com/api/v5/users',
};

async function fetchOwnerAvatar(source: SourceKind, owner: string): Promise<string> {
  const response = await fetch(`${ownerApiBase[source]}/${encodeURIComponent(owner)}`, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`Owner lookup failed with HTTP ${response.status}`);

  const payload: unknown = await response.json();
  if (!payload || typeof payload !== 'object' || !('avatar_url' in payload)) {
    throw new Error('Owner response has no avatar URL');
  }
  const avatarUrl = (payload as { avatar_url?: unknown }).avatar_url;
  if (typeof avatarUrl !== 'string' || !avatarUrl.trim()) {
    throw new Error('Owner response has no avatar URL');
  }
  return avatarUrl;
}

export function ProjectAvatar({ source, owner }: { source: SourceKind; owner: string }) {
  const { t } = useI18n();
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const avatar = useQuery({
    queryKey: ['owner-avatar', source, owner],
    queryFn: () => fetchOwnerAvatar(source, owner),
    staleTime: Infinity,
  });
  const avatarUrl = avatar.data && avatar.data !== failedUrl ? avatar.data : null;

  return <span
    className={`project-row__source project-row__source--${source}`}
    role="img"
    aria-label={t.projectOwnerAvatar(owner)}
  >
    {avatarUrl
      ? <img src={avatarUrl} alt="" onError={() => setFailedUrl(avatarUrl)} />
      : source === 'github' ? 'GH' : 'GE'}
  </span>;
}
```

Add to `MessageDictionary` and both locales in `src/i18n/messages.ts`:

```ts
projectOwnerAvatar(owner: string): string;
```

```ts
projectOwnerAvatar: (owner) => `${owner} 的账号头像`,
```

```ts
projectOwnerAvatar: (owner) => `${owner} account avatar`,
```

Replace the current source badge in `Sidebar.tsx`:

```tsx
<ProjectAvatar source={project.source} owner={project.owner} />
```

Add the import:

```tsx
import { ProjectAvatar } from './ProjectAvatar';
```

Extend `src/styles.css` without changing the existing 27px layout box:

```css
.project-row__source {
  width: 27px;
  height: 27px;
  display: grid;
  flex: 0 0 27px;
  place-items: center;
  overflow: hidden;
  border-radius: var(--radius-sm);
  background: var(--surface-active);
  color: #414951;
  font-size: 10px;
  font-weight: 700;
}

.project-row__source img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
```

- [ ] **Step 4: Run avatar tests and verify GREEN**

Run:

```bash
npm test -- src/features/sidebar/ProjectAvatar.test.tsx src/features/sidebar/Sidebar.test.tsx src/i18n/messages.test.ts
```

Expected: PASS; no unhandled network requests or warnings.

- [ ] **Step 5: Commit avatar behavior**

```bash
git add src/features/sidebar/ProjectAvatar.tsx src/features/sidebar/ProjectAvatar.test.tsx src/features/sidebar/Sidebar.tsx src/features/sidebar/Sidebar.test.tsx src/i18n/messages.ts src/styles.css
git commit -m "功能：显示仓库账号头像"
```

---

### Task 2: 最近同步显示本地日期和分钟

**Files:**
- Modify: `src/i18n/I18nProvider.tsx:9-46`
- Modify: `src/i18n/I18nProvider.test.tsx:7-109`
- Modify: `src/features/releases/ContentPage.tsx:25-26,81-85`
- Modify: `src/features/releases/ContentPage.test.tsx:303-309,370-394`

**Interfaces:**
- Consumes: current `Locale`, ISO timestamp or `Date`.
- Produces: `formatDateTime(value: string | Date): string`; `formatDate` remains unchanged.

- [ ] **Step 1: Write failing date-time tests**

Update `Probe` in `I18nProvider.test.tsx`:

```tsx
const { locale, mode, setMode, t, formatDate, formatDateTime, formatNumber } = useI18n();
```

```tsx
<span data-testid="date-time">{formatDateTime('2026-07-08T13:04:59Z')}</span>
```

Extend the locale formatting test:

```tsx
const input = new Date('2026-07-08T13:04:59Z');
const zhDateTime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
}).format(input);
expect(screen.getByTestId('date-time')).toHaveTextContent(zhDateTime);

await userEvent.click(screen.getByRole('button', { name: 'English' }));
const enDateTime = new Intl.DateTimeFormat('en', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
}).format(input);
expect(screen.getByTestId('date-time')).toHaveTextContent(enDateTime);
```

Change the ContentPage sync assertion to use the minute formatter while preserving the release date assertion:

```tsx
const localizedTime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
}).format(new Date(project.lastSuccessAt!));
expect(toolbar).toHaveTextContent(`最近同步：${localizedTime}`);
```

Keep the existing `expectedDate = new Intl.DateTimeFormat('en')...` release-date assertion unchanged.

- [ ] **Step 2: Run date-time tests and verify RED**

Run:

```bash
npm test -- src/i18n/I18nProvider.test.tsx src/features/releases/ContentPage.test.tsx
```

Expected: FAIL because `formatDateTime` is missing and the toolbar still uses `formatDate`.

- [ ] **Step 3: Add the dedicated formatter and switch only last-sync output**

Add to `I18nValue` in `I18nProvider.tsx`:

```ts
formatDateTime(value: string | Date): string;
```

Add to the memoized context value:

```ts
formatDateTime: (input) => new Intl.DateTimeFormat(locale, {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
}).format(new Date(input)),
```

Update only the top-level `ContentPage` destructuring and sync label:

```tsx
const { t, formatDate, formatDateTime, formatNumber } = useI18n();
```

```tsx
<span>{t.lastSynced(project.lastSuccessAt ? formatDateTime(project.lastSuccessAt) : t.neverSynced)}</span>
```

Do not change the `ReleaseArticle` formatter or timeline release dates.

- [ ] **Step 4: Run date-time tests and verify GREEN**

Run:

```bash
npm test -- src/i18n/I18nProvider.test.tsx src/features/releases/ContentPage.test.tsx
```

Expected: PASS; “最近同步” contains date, hour, and minute while release dates remain date-only.

- [ ] **Step 5: Commit date-time behavior**

```bash
git add src/i18n/I18nProvider.tsx src/i18n/I18nProvider.test.tsx src/features/releases/ContentPage.tsx src/features/releases/ContentPage.test.tsx
git commit -m "功能：最近同步显示本地时间"
```

---

### Task 3: 调整翻译按钮和未配置提示

**Files:**
- Modify: `src/features/releases/ContentPage.tsx:25-64,144-207`
- Modify: `src/features/releases/ContentPage.test.tsx:181-190,333-353,396-610`
- Modify: `src/i18n/messages.ts:79,193,312`
- Modify: `src/styles.css:718-725,770-801`

**Interfaces:**
- Consumes: `ReleaseView.translation.status`, `blockedReason`, existing `translateRelease` mutation.
- Produces: one Ant Design warning for `blocked/provider_unconfigured`; title-row translation button; all other error paths unchanged.

- [ ] **Step 1: Write failing button-order and unconfigured-provider tests**

Replace the untranslated fallback test with an assertion that no persistent warning appears before the click:

```tsx
it('shows original content without a translation warning before the user requests translation', () => {
  useEnglishLocale();
  renderContentPage();

  expect(screen.getByText('Chinese translation not configured')).toBeInTheDocument();
  expect(screen.queryByText('Chinese translation is not configured. Configure a translation service in Settings.')).not.toBeInTheDocument();
  expect(screen.getByRole('heading', { name: '修正原文', level: 3 })).toBeInTheDocument();
});
```

Add a DOM-order test:

```tsx
it('places the translation action immediately after the Release notes label', () => {
  useEnglishLocale();
  const { container } = renderContentPage();
  const eyebrow = container.querySelector('.release-document__eyebrow');
  const label = within(eyebrow as HTMLElement).getByText('Release notes');
  const action = within(eyebrow as HTMLElement).getByRole('button', { name: 'Translate to Chinese' });

  expect(label.nextElementSibling).toBe(action);
});
```

Add a resolved-unconfigured test next to the existing resolved failure DTO table:

```tsx
it('prompts once and keeps the original body when translation is not configured', async () => {
  useEnglishLocale();
  const unconfigured: ReleaseView = {
    ...releases[0],
    translation: {
      language: 'zh-CN',
      providerId: 'unconfigured',
      status: 'blocked',
      blockedReason: 'provider_unconfigured',
      translatedBody: null,
    },
  };
  translateRelease.mockResolvedValue(unconfigured);
  renderContentPage();

  await userEvent.setup().click(screen.getByRole('button', { name: /translate to chinese/i }));

  expect(await screen.findByText('Chinese translation is not configured. Configure a translation service in Settings.')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: '修正原文', level: 3 })).toBeInTheDocument();
  expect(screen.queryByText(/translation.*failed.*try again/i)).not.toBeInTheDocument();
});
```

Update the CSS target assertion:

```tsx
expect.soft(declarationFor('.release-document__translation-control', 'min-height')).toBe('44px');
```

- [ ] **Step 2: Run translation tests and verify RED**

Run:

```bash
npm test -- src/features/releases/ContentPage.test.tsx src/i18n/messages.test.ts
```

Expected: FAIL because the warning is rendered eagerly, the button is outside the eyebrow row, and `provider_unconfigured` becomes a generic error.

- [ ] **Step 3: Implement one-time prompt and title-row controls**

Import Ant Design message support in `ContentPage.tsx`:

```tsx
import { message } from 'antd';
```

Create the message API inside `ContentPage`:

```tsx
const [messageApi, messageContextHolder] = message.useMessage();
```

In `translationMutation.onSuccess`, separate the unconfigured result from real errors:

```tsx
const translatedBody = translated.translation.status === 'ready' && translated.translation.translatedBody?.trim();
const isUnconfigured = translated.translation.status === 'blocked'
  && translated.translation.blockedReason === 'provider_unconfigured';
mutationResultFingerprintRef.current = releaseFingerprint(translated);
setTranslatedRelease(translated);
setTranslationResultError(translatedBody || isUnconfigured ? null : {
  code: translated.translation.blockedReason === 'source_changed'
    ? 'translation_source_changed'
    : 'translation_failed',
});
setShowTranslation(Boolean(translatedBody));
if (isUnconfigured) messageApi.warning(t.translationUnavailable);
```

Render the message context at the start of the non-empty page section:

```tsx
return <section className="content-page" data-testid="content-page" aria-label={t.projectReleaseContent}>
  {messageContextHolder}
```

Replace the header label and separate controls with one direct-child title row:

```tsx
<div className="release-document__eyebrow">
  <span>{t.releaseNotes}</span>
  {translatedBody
    ? <button
        className="release-document__translation-control"
        type="button"
        disabled={isTranslating}
        onClick={showTranslation ? onShowOriginal : onShowTranslation}
      >
        {showTranslation ? t.viewOriginal : t.viewTranslation}
      </button>
    : <button
        className="release-document__translation-control"
        type="button"
        disabled={isTranslating}
        onClick={onTranslate}
      >
        {isTranslating ? t.translatingToChinese : t.translateToChinese}
      </button>}
</div>
```

Delete the eager warning entirely:

```tsx
{!translatedBody && !translationError ? ... : null}
```

Keep the existing `translationError` alert for source changes and real failures.

Change the localized prompt text:

```ts
translationUnavailable: '中文翻译未配置，请先在设置中配置翻译服务。',
```

```ts
translationUnavailable: 'Chinese translation is not configured. Configure a translation service in Settings.',
```

Replace the old header/control styles:

```css
.release-document__eyebrow {
  display: flex;
  align-items: center;
  gap: 12px;
}

.release-document__eyebrow > span {
  color: var(--muted);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: .08em;
  text-transform: uppercase;
}

.release-document__translation-control {
  min-height: 44px;
  padding: 7px 13px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
  color: var(--accent);
  font-size: 11px;
  font-weight: 650;
}

.release-document__translation-control:disabled {
  cursor: wait;
  opacity: .6;
}
```

- [ ] **Step 4: Run translation tests and verify GREEN**

Run:

```bash
npm test -- src/features/releases/ContentPage.test.tsx src/i18n/messages.test.ts
```

Expected: PASS; unconfigured translation shows one post-click message, real errors still show recovery alerts, and the button remains a 44px direct sibling of `RELEASE NOTES`.

- [ ] **Step 5: Commit translation behavior**

```bash
git add src/features/releases/ContentPage.tsx src/features/releases/ContentPage.test.tsx src/i18n/messages.ts src/styles.css
git commit -m "功能：优化中文翻译入口与未配置提示"
```

---

### Task 4: 全局禁用右键菜单并删除剪贴板菜单依赖

**Files:**
- Modify: `src/app/App.tsx:1-75`
- Modify: `src/app/App.test.tsx:1-15,40-57,308-332`
- Delete: `src/features/context-menu/CopyContextMenu.tsx`
- Delete: `src/features/context-menu/CopyContextMenu.test.tsx`
- Modify: `src/styles.css:1264-1295`
- Modify: `src/i18n/messages.ts:67-68,181-182,300-301`
- Modify: `package.json:14-27`
- Modify: `package-lock.json`
- Modify: `src-tauri/Cargo.toml:32-33`
- Modify: `src-tauri/Cargo.lock`
- Modify: `src-tauri/src/lib.rs:92-96`
- Modify: `src-tauri/capabilities/default.json:1-8`
- Modify: `src-tauri/tests/asset_download.rs:63-87`
- Regenerate: `src-tauri/gen/schemas/acl-manifests.json`
- Regenerate: `src-tauri/gen/schemas/capabilities.json`
- Regenerate: `src-tauri/gen/schemas/desktop-schema.json`
- Regenerate: `src-tauri/gen/schemas/windows-schema.json`

**Interfaces:**
- Consumes: bubbling React `contextmenu` event at `.app-shell`.
- Produces: every in-app context-menu event has `defaultPrevented === true`; no menu component, clipboard permission, JS package, or Rust plugin remains.

- [ ] **Step 1: Replace the old copy-menu test with a failing global-block test**

Remove the clipboard mock and `writeTextMock` setup from `App.test.tsx`. Replace the old final test with:

```tsx
it.each([
  ['release content', () => screen.getByText('GitHub release body')],
  ['project button', () => screen.getByRole('button', { name: /cli\/cli/ })],
])('prevents the context menu on %s without rendering a replacement', async (_name, target) => {
  renderApp();
  await screen.findByText('GitHub release body');
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });

  fireEvent(target(), event);

  expect(event.defaultPrevented).toBe(true);
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
});
```

Update the Rust capability test before production cleanup:

```rust
#[test]
fn desktop_capability_grants_only_core_and_save_access() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities/default.json");
    let contents = fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("missing desktop capability {}: {error}", path.display()));
    let capability: serde_json::Value = serde_json::from_str(&contents).unwrap();

    assert_eq!(capability["windows"], serde_json::json!(["main"]));
    assert_eq!(capability["permissions"], serde_json::json!([
        "core:default",
        "dialog:allow-save",
    ]));

    let manifest = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml")).unwrap();
    assert!(!manifest.contains("tauri-plugin-clipboard-manager"));
    let builder = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("src/lib.rs")).unwrap();
    assert!(!builder.contains("tauri_plugin_clipboard_manager"));
}
```

- [ ] **Step 2: Run right-click and capability tests and verify RED**

Run:

```bash
npm test -- src/app/App.test.tsx
cargo test --manifest-path src-tauri/Cargo.toml desktop_capability_grants_only_core_and_save_access
```

Expected: frontend FAIL because the custom menu still renders; Rust FAIL because clipboard permission and plugin remain.

- [ ] **Step 3: Move context-menu prevention to the app root**

Remove the `CopyContextMenu` import and render from `App.tsx`. Change the root element:

```tsx
return <div className="app-shell" onContextMenu={(event) => event.preventDefault()}>
```

Delete:

- `src/features/context-menu/CopyContextMenu.tsx`
- `src/features/context-menu/CopyContextMenu.test.tsx`
- `.copy-context-menu`, `.copy-context-menu__item`, `.copy-context-menu__item:hover:not(:disabled)`, and `.copy-context-menu__error` rules from `src/styles.css`
- `copy` and `copyFailed` from `MessageDictionary` and both locale objects
- the obsolete `.copy-context-menu__item` 44px assertion from `ContentPage.test.tsx`

- [ ] **Step 4: Remove unused clipboard packages and desktop permissions**

Run:

```bash
npm uninstall @tauri-apps/plugin-clipboard-manager
```

Remove from `src-tauri/Cargo.toml`:

```toml
tauri-plugin-clipboard-manager = "2"
```

Remove from `src-tauri/src/lib.rs`:

```rust
.plugin(tauri_plugin_clipboard_manager::init())
```

Set `src-tauri/capabilities/default.json` permissions to:

```json
"permissions": ["core:default", "dialog:allow-save"]
```

Run the targeted Rust test so Cargo updates `src-tauri/Cargo.lock`:

```bash
cargo test --manifest-path src-tauri/Cargo.toml desktop_capability_grants_only_core_and_save_access
```

Regenerate Tauri schema artifacts from the reduced plugin set:

```bash
npm run tauri -- build --debug
```

Expected: generated capability schemas no longer include clipboard-manager permissions, and the debug bundle completes.

- [ ] **Step 5: Run right-click tests and verify GREEN**

Run:

```bash
npm test -- src/app/App.test.tsx src/features/releases/ContentPage.test.tsx src/i18n/messages.test.ts
cargo test --manifest-path src-tauri/Cargo.toml desktop_capability_grants_only_core_and_save_access
```

Expected: PASS; context menu is prevented with no replacement UI, and no clipboard dependency or permission remains.

- [ ] **Step 6: Commit right-click cleanup**

```bash
git add src/app/App.tsx src/app/App.test.tsx src/features/context-menu src/features/releases/ContentPage.test.tsx src/styles.css src/i18n/messages.ts package.json package-lock.json src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/src/lib.rs src-tauri/capabilities/default.json src-tauri/tests/asset_download.rs src-tauri/gen/schemas
git commit -m "功能：全局禁用鼠标右键菜单"
```

---

### Task 5: End-to-end focused verification

**Files:**
- Verify only; no planned production changes.

**Interfaces:**
- Consumes: all four completed feature slices.
- Produces: evidence that the requested UI behavior works together and the TypeScript/Tauri builds remain valid.

- [ ] **Step 1: Run the complete affected frontend test set**

Run:

```bash
npm test -- src/features/sidebar/ProjectAvatar.test.tsx src/features/sidebar/Sidebar.test.tsx src/i18n/I18nProvider.test.tsx src/i18n/messages.test.ts src/features/releases/ContentPage.test.tsx src/app/App.test.tsx
```

Expected: all selected Vitest files PASS with no warnings or unhandled rejections.

- [ ] **Step 2: Verify the frontend production build**

Run:

```bash
npm run build
```

Expected: TypeScript and Vite build complete successfully.

- [ ] **Step 3: Verify the affected Rust integration test**

Run:

```bash
cargo test --manifest-path src-tauri/Cargo.toml --test asset_download
```

Expected: all `asset_download` integration tests PASS, including the reduced capability assertion.

- [ ] **Step 4: Perform the desktop smoke scenarios**

Run:

```bash
npm run tauri -- dev
```

Verify in the Tauri window:

1. GitHub and Gitee project rows show account avatars when their APIs succeed; disconnecting the network leaves `GH` / `GE` without a broken image.
2. “最近同步” includes local date plus hour and minute; release dates remain date-only.
3. The translation action is immediately after `RELEASE NOTES`.
4. With no translation provider configured, the initial reader has no warning; clicking “翻译为中文” shows only the configuration prompt and preserves the original body.
5. Right-clicking release text, project buttons, links, and an input opens neither a native nor custom menu.

Stop the development process after all five scenarios pass.

- [ ] **Step 5: Commit any verification-only fixture correction if required**

No commit is expected. If a fixture must change to reflect the already-approved behavior, rerun the exact affected test before committing with:

```bash
git commit -m "测试：完善发布界面体验验证"
```
