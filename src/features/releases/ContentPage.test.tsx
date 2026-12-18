import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18nProvider';
import * as commands from '../../lib/commands';
import type { DownloadTask } from '../../models/download';
import type { ProjectView, ReleaseView, SyncStatus } from '../../models/release';
import { ContentPage } from './ContentPage';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: vi.fn(() => true), invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));

vi.mock('../../lib/commands', () => ({
  startDownload: vi.fn(),
  translateRelease: vi.fn(),
  retranslateRelease: vi.fn(),
}));

const startDownload = vi.mocked(commands.startDownload);
const translateRelease = vi.mocked(commands.translateRelease);
const retranslateRelease = vi.mocked(commands.retranslateRelease);

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function downloadTask(assetId: string, sourceId: string, overrides: Partial<DownloadTask> = {}): DownloadTask {
  return {
    id: `task-${assetId}-${sourceId}`,
    assetId,
    projectName: project.displayName,
    releaseTag: releases[0].tagName,
    fileName: releases.flatMap(({ assets }) => assets).find(({ id }) => id === assetId)?.name ?? 'asset.bin',
    sourceId,
    sourceKind: sourceId === 'original' ? 'original' : 'mirror',
    sourceName: sourceId === 'original' ? null : sourceId,
    resolvedUrl: 'https://example.test/download',
    destinationPath: 'C:\\Downloads\\asset.bin',
    temporaryPath: 'C:\\Downloads\\.asset.bin.octopus-part',
    status: 'queued',
    bytesWritten: 0,
    totalBytes: null,
    errorCode: null,
    errorMessage: null,
    createdAt: '2026-07-13T10:00:00.000Z',
    updatedAt: '2026-07-13T10:00:00.000Z',
    completedAt: null,
    ...overrides,
  };
}
const project: ProjectView = {
  id: 'project-octopus',
  groupId: 'desktop-tools',
  source: 'github',
  owner: 'octocat-labs',
  repo: 'octopus-desktop',
  displayName: 'octocat-labs/octopus-desktop',
  repoUrl: 'https://github.com/octocat-labs/octopus-desktop',
  syncStatus: 'ready',
  syncMessage: null,
  latestReleaseId: 'release-241',
  lastSuccessAt: '2026-07-01T08:15:00Z',
};

const releases: ReleaseView[] = [
  {
    id: 'release-241',
    projectId: project.id,
    tagName: 'v2.4.1-東京',
    title: 'Édition 東京 — café fixes',
    originalBody: '### 修正原文\n- Keep café mode intact',
    publishedAt: '2026-06-30T08:15:00Z',
    sourceUrl: 'https://github.com/octocat-labs/octopus-desktop/releases/tag/v2.4.1-%E6%9D%B1%E4%BA%AC',
    authorName: 'Renée 原作者',
    isPrerelease: false,
    assets: [
      {
        id: 'asset-windows',
        name: '安装包-ß-x64.zip',
        contentType: 'application/zip',
        sizeBytes: null,
        downloadCount: null,
        downloadSources: [
          { id: 'original', kind: 'original', name: null },
          { id: 'mirror-fast', kind: 'mirror', name: 'Fast mirror' },
          { id: 'mirror-archive', kind: 'mirror', name: 'Archive mirror' },
        ],
      },
    ],
    translation: {
      language: 'zh-CN',
      providerId: 'unconfigured',
      status: 'blocked',
      blockedReason: 'provider_unconfigured',
      translatedBody: null,
    },
  },
  {
    id: 'release-250-rc1',
    projectId: project.id,
    tagName: 'v2.5.0-rc.1',
    title: 'Deuxième Δ preview',
    originalBody: '### Original preview\n- Experimental renderer',
    publishedAt: '2026-07-08T12:30:00Z',
    sourceUrl: 'https://gitee.com/octopus-labs/octopus/releases/tag/v2.5.0-rc.1',
    authorName: 'Miyuki 山田',
    isPrerelease: true,
    assets: [
      {
        id: 'asset-preview',
        name: 'octopus-preview.AppImage',
        contentType: 'application/vnd.appimage',
        sizeBytes: 98765432,
        downloadCount: 12345,
        downloadSources: [{ id: 'original', kind: 'original', name: null }],
      },
    ],
    translation: {
      language: 'zh-CN',
      providerId: 'translator-prod',
      status: 'ready',
      blockedReason: null,
      translatedBody: '### 已翻译预览\n- 实验性渲染器',
    },
  },
];

type ContentPageProps = React.ComponentProps<typeof ContentPage>;

function renderContentPage(overrides: Partial<ContentPageProps> = {}) {
  const props: ContentPageProps = {
    project,
    releases,
    selectedReleaseId: releases[0].id,
    syncing: false,
    canceling: false,

    onSelectRelease: vi.fn(),
    onRetry: vi.fn(),
    onCancel: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  if (props.project) client.setQueryData(['releases', props.project.id], props.releases);
  const Wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}><I18nProvider>{children}</I18nProvider></QueryClientProvider>
  );
  const view = render(<ContentPage {...props} />, { wrapper: Wrapper });
  const rerenderContentPage = (nextOverrides: Partial<ContentPageProps>) => {
    Object.assign(props, nextOverrides);
    view.rerender(<ContentPage {...props} />);
  };
  return { ...view, client, props, rerenderContentPage };
}

function useEnglishLocale() {
  localStorage.setItem('octopus.locale', 'en');
}

beforeEach(() => {
  vi.mocked(isTauri).mockReturnValue(true);
  vi.mocked(openUrl).mockReset().mockResolvedValue(undefined);
  localStorage.clear();
  sessionStorage.clear();
  vi.mocked(invoke).mockReset();
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'zh-CN' });
  translateRelease.mockReset();
  startDownload.mockReset();
  retranslateRelease.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('ContentPage release workspace', () => {
  it('exposes a named flat timeline region and a named release reader article', () => {
    useEnglishLocale();
    const { container } = renderContentPage();

    const workspace = container.querySelector('.release-workspace');
    const timeline = screen.getByRole('region', { name: 'Release timeline' });
    const reader = screen.getByRole('article', { name: 'Release reader' });

    expect(workspace).not.toBeNull();
    expect(timeline).toHaveClass('release-timeline');
    expect(reader).toHaveClass('release-reader');
    expect(timeline.parentElement).toBe(workspace);
    expect(reader.parentElement).toBe(workspace);
    expect(screen.getByRole('separator', { name: 'Resize timeline' })).toHaveAttribute('aria-controls', timeline.id);
    expect(within(timeline).getByRole('list')).toBeInTheDocument();
    expect(container.querySelector('.ant-card')).not.toBeInTheDocument();
    expect(container.querySelector('.ant-timeline')).not.toBeInTheDocument();
    expect(container.querySelector('.release-document')).toBeInTheDocument();
  });

  it('marks only the selected release as current', () => {
    useEnglishLocale();
    const { container } = renderContentPage({ selectedReleaseId: releases[1].id });

    const entries = container.querySelectorAll('button.release-entry');
    expect(entries).toHaveLength(2);
    expect(screen.getByRole('button', { name: /v2\.5\.0-rc\.1/ })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: /v2\.4\.1-東京/ })).not.toHaveAttribute('aria-current');
  });

  it('reports the exact full release object when another version is selected', async () => {
    useEnglishLocale();
    const user = userEvent.setup();
    const onSelectRelease = vi.fn();
    renderContentPage({ onSelectRelease });

    await user.click(screen.getByRole('button', { name: /v2\.5\.0-rc\.1/ }));

    expect(onSelectRelease).toHaveBeenCalledOnce();
    expect(onSelectRelease).toHaveBeenCalledWith(releases[1]);
    expect(onSelectRelease.mock.calls[0][0]).toBe(releases[1]);
  });

  it('localizes the no-project state from the deterministic system locale', () => {
    const { container } = renderContentPage({ project: null, releases: [], selectedReleaseId: null });

    const emptyPage = container.querySelector('.content-page--empty');
    expect(emptyPage).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '选择一个项目', level: 2 })).toBeInTheDocument();
    expect(screen.getByText('左侧按分组选择项目后，这里会显示版本更新内容。')).toBeInTheDocument();
    expect(container.querySelector('.release-workspace')).not.toBeInTheDocument();
  });

  it('honors an explicit English locale for the no-project state', () => {
    useEnglishLocale();
    renderContentPage({ project: null, releases: [], selectedReleaseId: null });

    expect(screen.getByRole('heading', { name: 'Select a project', level: 2 })).toBeInTheDocument();
    expect(screen.getByText('Select a grouped project on the left to see its release updates here.')).toBeInTheDocument();
  });

  it.each([
    {
      name: 'a completed sync with no versions',
      syncStatus: 'ready' as const,
      timelineMessage: 'No releases or tags found',
    },
    {
      name: 'a pending sync with no versions',
      syncStatus: 'syncing' as const,
      timelineMessage: 'Releases will appear here after syncing.',
    },
  ])('uses the fixed empty-state messages for $name', ({ syncStatus, timelineMessage }) => {
    useEnglishLocale();
    renderContentPage({
      project: { ...project, syncStatus },
      releases: [],
      selectedReleaseId: null,
    });


    const timeline = screen.getByRole('region', { name: 'Release timeline' });
    const reader = screen.getByRole('article', { name: 'Release reader' });
    expect(within(timeline).getByText(timelineMessage)).toBeInTheDocument();
    expect(within(reader).getByText('The latest original release content will appear after a successful sync.')).toBeInTheDocument();
    if (syncStatus === 'ready') expect(within(timeline).queryByRole('list')).not.toBeInTheDocument();
  });

  it('keeps the reader empty when versions exist but none is selected', () => {
    useEnglishLocale();
    renderContentPage({ selectedReleaseId: null });

    const reader = screen.getByRole('article', { name: 'Release reader' });
    expect(within(reader).getByText('The latest original release content will appear after a successful sync.')).toBeInTheDocument();
    expect(within(reader).queryByText(releases[0].title!)).not.toBeInTheDocument();
  });

  it.each([
    { name: 'backend detail', syncMessage: 'GitHub API quota exhausted', expected: 'GitHub API quota exhausted' },
    { name: 'localized fallback', syncMessage: null, expected: 'Please try again later.' },
  ])('surfaces the failed-sync $name', ({ syncMessage, expected }) => {
    useEnglishLocale();
    renderContentPage({ project: { ...project, syncStatus: 'failed', syncMessage } });

    const alert = screen.getByText(expected).closest('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(within(alert as HTMLElement).getByText('Sync failed')).toBeInTheDocument();
    const workspace = screen.getByRole('region', { name: 'Release timeline' }).parentElement;
    expect(alert?.nextElementSibling).toBe(workspace);
  });

  it('shows the localized last successful sync time in the project toolbar', () => {
    renderContentPage();
    const toolbar = screen.getByRole('region', { name: '项目版本内容' }).querySelector('.project-toolbar');
    const localizedTime = new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }).format(new Date(project.lastSuccessAt!));

    expect(toolbar).toHaveTextContent(`最近同步：${localizedTime}`);
  });

  it('shows the never-synced fallback when no successful sync time exists', () => {
    renderContentPage({ project: { ...project, syncStatus: 'idle', lastSuccessAt: null } });
    const toolbar = screen.getByRole('region', { name: '项目版本内容' }).querySelector('.project-toolbar');

    expect(toolbar).toHaveTextContent('最近同步：未同步');
  });

  it.each<[SyncStatus, string]>([
    ['idle', 'Not synced'],
    ['syncing', 'Syncing'],
    ['ready', 'Synced'],
    ['retrying', 'Awaiting retry'],
    ['blocked', 'Needs attention'],
    ['failed', 'Sync failed'],
  ])('localizes the %s project status as %s', (syncStatus, expectedStatus) => {
    useEnglishLocale();
    renderContentPage({ project: { ...project, syncStatus, syncMessage: syncStatus === 'failed' ? 'Backend unavailable' : null } });

    expect(screen.getAllByText(expectedStatus).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Sync now' })).toBeInTheDocument();
  });

  it('shows original content by default even when a matching translation is ready', () => {
    useEnglishLocale();
    renderContentPage({ selectedReleaseId: releases[1].id });

    expect(screen.getByRole('button', { name: /v2\.5\.0-rc\.1/ })).toHaveTextContent('Prerelease');
    expect(screen.getByText('Chinese translation ready')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Original preview', level: 3 })).toBeInTheDocument();
    expect(screen.getByText('Experimental renderer')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '已翻译预览' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /view translation/i })).toBeInTheDocument();
    expect(screen.getByText('94.2 MiB · 12,345 downloads')).toHaveAttribute('title', '98,765,432 B');
  });

  it('shows original content without a translation warning before the user requests translation', () => {
    useEnglishLocale();
    renderContentPage();

    expect(screen.getByText('Not translated')).toBeInTheDocument();
    expect(screen.queryByText('Chinese translation is not configured. Configure a translation service in Settings.')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '修正原文', level: 3 })).toBeInTheDocument();
  });

  it('opens translation settings without launching an unconfigured translation', async () => {
    useEnglishLocale();
    const configure = vi.fn();
    renderContentPage({ onConfigureTranslation: configure });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Configure translation' }));
    expect(configure).toHaveBeenCalledOnce();
    expect(translateRelease).not.toHaveBeenCalled();
  });

  it('lets the user add a project directly from the empty reader', async () => {
    useEnglishLocale();
    const add = vi.fn();
    renderContentPage({ project: null, releases: [], selectedReleaseId: null, onAddProject: add });
    await userEvent.setup().click(screen.getByRole('button', { name: /add project/i }));
    expect(add).toHaveBeenCalledOnce();
  });

  it('preserves and copies the last successful translation after a failed refresh in comparison', async () => {
    useEnglishLocale();
    const user = userEvent.setup();
    const release = releases[1];
    retranslateRelease.mockResolvedValue({ ...release, translation: { ...release.translation, status: 'retrying', blockedReason: 'provider_rate_limited' } });
    renderContentPage({ selectedReleaseId: release.id });
    await user.click(screen.getByRole('button', { name: 'Compare' }));
    await user.click(screen.getByRole('button', { name: 'Retranslate' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/rate limit.*last successful translation/i);
    expect(screen.getByText('Experimental renderer')).toBeInTheDocument();
    expect(screen.getByText('实验性渲染器')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry translation' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Copy translation' }));
    expect(await navigator.clipboard.readText()).toBe(release.translation.translatedBody);
  });

  it('rejects stale translations and unsafe project or release links', () => {
    useEnglishLocale();
    const release = { ...releases[1], sourceUrl: 'javascript:alert(1)', translation: { ...releases[1].translation, status: 'stale' as const } };
    renderContentPage({ project: { ...project, repoUrl: 'file:///tmp/test' }, releases: [release], selectedReleaseId: release.id });
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('The release changed. Translate again.');
    expect(screen.queryByRole('button', { name: 'View translation' })).not.toBeInTheDocument();
    expect(screen.getByText('Translation outdated')).toBeInTheDocument();
  });

  it('surfaces summary errors and retries only when requested, without leaking into other versions', async () => {
    useEnglishLocale();
    const user = userEvent.setup();
    vi.mocked(invoke).mockRejectedValueOnce({ message: 'Provider requires a key' }).mockResolvedValueOnce('**Two fixes**');
    const { rerenderContentPage } = renderContentPage();
    await user.click(screen.getByRole('button', { name: 'Summarize' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Provider requires a key');
    expect(invoke).toHaveBeenCalledWith('summarize_release', { releaseId: releases[0].id });
    expect(invoke).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: 'Retry summary' }));
    expect(await screen.findByText('Two fixes')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    rerenderContentPage({ selectedReleaseId: releases[1].id });
    expect(screen.queryByText('Two fixes')).not.toBeInTheDocument();
  });

  it('filters by unread and search without changing selection; restores scroll per version', async () => {
    useEnglishLocale();
    const user = userEvent.setup();
    const { rerenderContentPage } = renderContentPage({ unreadIds: new Set([releases[1].id]) });
    const timeline = within(screen.getByRole('region', { name: 'Release timeline' }));
    await user.selectOptions(timeline.getByRole('combobox'), 'Unread');
    expect(timeline.queryByText(releases[0].tagName)).not.toBeInTheDocument();
    expect(timeline.getByText(releases[1].tagName)).toBeInTheDocument();
    await user.type(timeline.getByRole('searchbox'), 'café');
    expect(timeline.getByText('No matching versions')).toBeInTheDocument();
    await user.selectOptions(timeline.getByRole('combobox'), 'Stable');
    expect(timeline.getByText(releases[0].tagName)).toBeInTheDocument();
    screen.getByRole('article').scrollTop = 210;
    rerenderContentPage({ selectedReleaseId: releases[1].id });
    expect(screen.getByRole('article').scrollTop).toBe(0);
    rerenderContentPage({ selectedReleaseId: releases[0].id });
    expect(screen.getByRole('article').scrollTop).toBe(210);
  });

  it('resizes from the keyboard and exits focus mode without losing the reader', async () => {
    useEnglishLocale();
    const user = userEvent.setup();
    renderContentPage();
    const handle = screen.getByRole('separator');
    handle.focus();
    await user.keyboard('{Home}');
    expect(handle.getAttribute('aria-valuenow')).toBe(handle.getAttribute('aria-valuemin'));
    await user.keyboard('{ArrowRight}');
    expect(Number(handle.getAttribute('aria-valuenow'))).toBeGreaterThan(Number(handle.getAttribute('aria-valuemin')));
    const reader = screen.getByRole('article');
    await user.click(screen.getByRole('button', { name: 'Focus mode' }));
    expect(screen.getByRole('button', { name: 'Exit focus mode' })).toHaveAttribute('aria-pressed', 'true');
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Focus mode' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('article')).toBe(reader);
  });

  it.each(['blocked', 'retrying'] as const)('shows actionable %s sync details and a manual retry', async status => {
    useEnglishLocale();
    const retry = vi.fn();
    renderContentPage({ project: { ...project, syncStatus: status, syncMessage: 'Access denied' }, onRetry: retry });
    expect(screen.getByRole('alert')).toHaveTextContent('Access denied');
    expect(screen.queryByText(/automatically/i)).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Sync now' }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it('uses fixed fallbacks for empty release notes and assets', () => {
    useEnglishLocale();
    const emptyRelease: ReleaseView = {
      ...releases[0],
      id: 'release-empty',
      title: null,
      originalBody: '   ',
      assets: [],
    };
    renderContentPage({ releases: [emptyRelease], selectedReleaseId: emptyRelease.id });

    expect(screen.getByText('This release has no notes.')).toBeInTheDocument();
    expect(screen.getByText('No assets')).toBeInTheDocument();
  });

  it('localizes English chrome, dates, and numbers without translating external release data', () => {
    useEnglishLocale();
    renderContentPage();

    const page = screen.getByRole('region', { name: 'Project release content' });
    const reader = within(page).getByRole('article', { name: 'Release reader' });
    const expectedDate = new Intl.DateTimeFormat('en').format(new Date(releases[0].publishedAt!));

    expect(within(page).getByText('Release timeline')).toBeInTheDocument();
    expect(within(page).getByText('2 versions')).toBeInTheDocument();
    expect(within(reader).getByText('Release notes')).toBeInTheDocument();
    expect(within(reader).getByText('Original release content')).toBeInTheDocument();
    expect(within(reader).getByText('Assets')).toBeInTheDocument();
    expect(within(reader).getAllByText(expectedDate).length).toBeGreaterThan(0);

    expect(within(page).getAllByText(project.displayName).length).toBeGreaterThan(0);
    expect(within(page).getByText(project.repoUrl)).toBeInTheDocument();
    expect(within(reader).getByRole('heading', { name: releases[0].title!, level: 2 })).toBeInTheDocument();
    expect(within(reader).getByText(releases[0].tagName)).toBeInTheDocument();
    expect(within(reader).getByText(releases[0].authorName!)).toBeInTheDocument();
    expect(within(reader).getByRole('heading', { name: '修正原文', level: 3 })).toBeInTheDocument();
    expect(within(reader).getByText('Keep café mode intact')).toBeInTheDocument();
    expect(within(reader).getByRole('button', { name: `Download ${releases[0].assets[0].name} from Original` })).toBeInTheDocument();
    expect(within(reader).getByRole('link', { name: 'View original release in browser' })).toHaveAttribute('href', releases[0].sourceUrl);
  });

  it('opens project and release URLs through the desktop browser opener', async () => {
    useEnglishLocale();
    renderContentPage();
    const user = userEvent.setup();

    await user.click(screen.getByRole('link', { name: project.repoUrl }));
    expect(openUrl).toHaveBeenNthCalledWith(1, project.repoUrl);
    await user.click(screen.getByRole('link', { name: 'View original release in browser' }));
    expect(openUrl).toHaveBeenNthCalledWith(2, releases[0].sourceUrl);
  });

  it('reports browser launch failures', async () => {
    useEnglishLocale();
    vi.mocked(openUrl).mockRejectedValue(new Error('browser unavailable'));
    renderContentPage();

    await userEvent.setup().click(screen.getByRole('link', { name: 'View original release in browser' }));
    expect(await screen.findByText('Could not open the browser. Check your system default browser settings.')).toBeInTheDocument();
  });

  it('keeps native link navigation in browser previews', () => {
    vi.mocked(isTauri).mockReturnValue(false);
    renderContentPage();
    const link = screen.getByRole('link', { name: project.repoUrl });
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(click);

    expect(click.defaultPrevented).toBe(false);
    expect(link).toHaveAttribute('target', '_blank');
    expect(openUrl).not.toHaveBeenCalled();
  });

  it('translates on first request, updates the release query cache, and displays the returned translation', async () => {
    useEnglishLocale();
    const translated: ReleaseView = {
      ...releases[0],
      translation: {
        language: 'zh-CN',
        providerId: 'google',
        status: 'ready',
        blockedReason: null,
        translatedBody: '### 已翻译修复\n- 保持咖啡模式',
      },
    };
    translateRelease.mockResolvedValue(translated);
    const { client } = renderContentPage();
    const user = userEvent.setup();

    expect(screen.getByRole('heading', { name: '修正原文', level: 3 })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /translate to chinese/i }));

    expect(await screen.findByRole('heading', { name: '已翻译修复', level: 3 })).toBeInTheDocument();
    expect(screen.getByText('保持咖啡模式')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '修正原文' })).not.toBeInTheDocument();
    const cached = client.getQueryData<ReleaseView[]>(['releases', project.id]);
    expect(cached?.find((release) => release.id === translated.id)).toEqual(translated);
  });

  it('toggles a ready cached translation locally without issuing a translation command', async () => {
    useEnglishLocale();
    renderContentPage({ selectedReleaseId: releases[1].id });
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: /view translation/i }));
    expect(screen.getByRole('heading', { name: '已翻译预览', level: 3 })).toBeInTheDocument();
    expect(translateRelease).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /view original/i }));
    expect(screen.getByRole('heading', { name: 'Original preview', level: 3 })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /view translation/i }));
    expect(screen.getByRole('heading', { name: '已翻译预览', level: 3 })).toBeInTheDocument();
    expect(translateRelease).not.toHaveBeenCalled();
  });

  it('shows ready controls, forces retranslation, and replaces the displayed translation', async () => {
    useEnglishLocale();
    const replacement: ReleaseView = {
      ...releases[1],
      translation: {
        ...releases[1].translation,
        translatedBody: '### Replacement translation\n- Updated by the current profile',
      },
    };
    const pending = deferred<ReleaseView>();
    retranslateRelease.mockReturnValue(pending.promise);
    renderContentPage({ selectedReleaseId: releases[1].id });
    const user = userEvent.setup();

    const toggle = screen.getByRole('button', { name: /view translation/i });
    const retranslate = screen.getByRole('button', { name: /retranslate/i });
    await user.click(retranslate);

    expect(toggle).toBeDisabled();
    expect(retranslate).toBeDisabled();
    expect(screen.getByRole('heading', { name: 'Original preview', level: 3 })).toBeInTheDocument();
    pending.resolve(replacement);

    expect(await screen.findByRole('heading', { name: 'Replacement translation', level: 3 })).toBeInTheDocument();
    expect(screen.getByText('Updated by the current profile')).toBeInTheDocument();
    expect(retranslateRelease).toHaveBeenCalledOnce();
    expect(retranslateRelease).toHaveBeenCalledWith(releases[1].id);
    expect(translateRelease).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(toggle).toBeEnabled();
      expect(retranslate).toBeEnabled();
    });
  });

  it('does not show a forced retranslation that resolves after selection changes', async () => {
    useEnglishLocale();
    const pending = deferred<ReleaseView>();
    retranslateRelease.mockReturnValue(pending.promise);
    const { rerenderContentPage } = renderContentPage({ selectedReleaseId: releases[1].id });
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: /retranslate/i }));
    rerenderContentPage({ selectedReleaseId: releases[0].id });
    pending.resolve({
      ...releases[1],
      translation: {
        ...releases[1].translation,
        translatedBody: '### Late forced translation\n- Must stay hidden',
      },
    });

    await waitFor(() => expect(retranslateRelease).toHaveBeenCalledOnce());
    expect(screen.getByRole('heading', { name: '修正原文', level: 3 })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Late forced translation' })).not.toBeInTheDocument();
    expect(translateRelease).not.toHaveBeenCalled();
  });

  it('resets to original content when selection changes and when the selected release refreshes', async () => {
    useEnglishLocale();
    const { rerenderContentPage } = renderContentPage({ selectedReleaseId: releases[1].id });
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: /view translation/i }));
    expect(screen.getByRole('heading', { name: '已翻译预览', level: 3 })).toBeInTheDocument();

    rerenderContentPage({ selectedReleaseId: releases[0].id });
    expect(screen.getByRole('heading', { name: '修正原文', level: 3 })).toBeInTheDocument();

    const refreshedReady = {
      ...releases[1],
      originalBody: '### Refreshed original\n- New source bytes',
      translation: { ...releases[1].translation, translatedBody: '### Refreshed translation\n- 新译文' },
    };
    rerenderContentPage({ releases: [releases[0], refreshedReady], selectedReleaseId: refreshedReady.id });
    expect(screen.getByRole('heading', { name: 'Refreshed original', level: 3 })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Refreshed translation' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /view translation/i }));
    expect(screen.getByRole('heading', { name: 'Refreshed translation', level: 3 })).toBeInTheDocument();
    const refreshedAgain = {
      ...refreshedReady,
      originalBody: '### Refreshed again original\n- Latest source bytes',
      translation: { ...refreshedReady.translation, translatedBody: '### Refreshed again translation\n- 最新译文' },
    };
    rerenderContentPage({ releases: [releases[0], refreshedAgain] });
    expect(screen.getByRole('heading', { name: 'Refreshed again original', level: 3 })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Refreshed again translation' })).not.toBeInTheDocument();
  });


  it('keeps newly selected release B original when release A translation resolves late', async () => {
    useEnglishLocale();
    let resolveA!: (release: ReleaseView) => void;
    translateRelease.mockReturnValue(new Promise<ReleaseView>((resolvePromise) => { resolveA = resolvePromise; }));
    const { rerenderContentPage } = renderContentPage({ selectedReleaseId: releases[0].id });
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: /translate to chinese/i }));
    rerenderContentPage({ selectedReleaseId: releases[1].id });
    expect(screen.getByRole('heading', { name: 'Original preview', level: 3 })).toBeInTheDocument();

    resolveA({
      ...releases[0],
      translation: {
        language: 'zh-CN',
        providerId: 'google',
        status: 'ready',
        blockedReason: null,
        translatedBody: '### Late translation for A\n- Must stay hidden',
      },
    });

    await waitFor(() => expect(translateRelease).toHaveBeenCalledOnce());
    expect(screen.getByRole('heading', { name: 'Original preview', level: 3 })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Late translation for A' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '已翻译预览' })).not.toBeInTheDocument();
  });
  it('keeps original content visible and disables translation controls while translation is pending', async () => {
    useEnglishLocale();
    let resolve!: (release: ReleaseView) => void;
    translateRelease.mockReturnValue(new Promise<ReleaseView>((resolvePromise) => { resolve = resolvePromise; }));
    renderContentPage();
    const user = userEvent.setup();

    const translate = screen.getByRole('button', { name: /translate to chinese/i });
    await user.click(translate);

    expect(translate).toBeDisabled();
    expect(screen.getByRole('heading', { name: '修正原文', level: 3 })).toBeInTheDocument();
    resolve(releases[0]);
    await waitFor(() => expect(translate).toBeEnabled());
  });

  it.each([
    {
      name: 'source changed',
      rejection: { code: 'source_changed', message: 'Release content changed during translation' },
      recovery: /release changed.*translate again/i,
    },
    {
      name: 'provider failure',
      rejection: { code: 'provider_transient', message: 'Translation service is temporarily unavailable' },
      recovery: /translation.*failed.*try again/i,
    },
  ])('keeps original content with nearby recovery text after $name', async ({ rejection, recovery }) => {
    useEnglishLocale();
    translateRelease.mockRejectedValue(rejection);
    renderContentPage();
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: /translate to chinese/i }));

    const reader = screen.getByRole('article', { name: 'Release reader' });
    const recoveryText = await within(reader).findByText(recovery);
    expect(recoveryText.closest('[role="alert"]')).not.toBeNull();
    expect(within(reader).getByRole('heading', { name: '修正原文', level: 3 })).toBeInTheDocument();
    expect(within(reader).getByRole('button', { name: 'Retry translation' })).toBeEnabled();
  });

  it.each([
    {
      name: 'blocked after the source changed',
      status: 'blocked' as const,
      blockedReason: 'source_changed',
      recovery: /release changed.*translate again/i,
    },
    {
      name: 'awaiting a manual provider retry',
      status: 'retrying' as const,
      blockedReason: 'provider_transient',
      recovery: /translation.*failed.*try again/i,
    },
    {
      name: 'failed at the provider',
      status: 'failed' as const,
      blockedReason: 'provider_failed',
      recovery: /translation.*failed.*try again/i,
    },
  ])('treats a resolved $name DTO as a retryable localized failure and caches it', async ({ status, blockedReason, recovery }) => {
    useEnglishLocale();
    const returned: ReleaseView = {
      ...releases[0],
      translation: {
        language: 'zh-CN',
        providerId: 'google',
        status,
        blockedReason,
        translatedBody: null,
      },
    };
    translateRelease.mockResolvedValue(returned);
    const { client } = renderContentPage();

    await userEvent.setup().click(screen.getByRole('button', { name: /translate to chinese/i }));
    await waitFor(() => expect(translateRelease).toHaveBeenCalledOnce());

    const reader = screen.getByRole('article', { name: 'Release reader' });
    expect(await within(reader).findByRole('alert')).toHaveTextContent(recovery);
    expect(within(reader).getByRole('heading', { name: '修正原文', level: 3 })).toBeInTheDocument();
    expect(within(reader).getByRole('button', { name: 'Retry translation' })).toBeEnabled();
    expect(client.getQueryData<ReleaseView[]>(['releases', project.id])?.find((release) => release.id === returned.id)).toEqual(returned);
  });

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

  it('clears a translation error and renders the translated release when the action is retried', async () => {
    useEnglishLocale();
    const translated: ReleaseView = {
      ...releases[0],
      translation: {
        language: 'zh-CN',
        providerId: 'google',
        status: 'ready',
        blockedReason: null,
        translatedBody: '### Retry translation\n- Recovery succeeded',
      },
    };
    translateRelease
      .mockRejectedValueOnce({ code: 'provider_transient', message: 'provider unavailable' })
      .mockResolvedValueOnce(translated);
    renderContentPage();
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: /translate to chinese/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/translation.*failed.*try again/i);

    await user.click(screen.getByRole('button', { name: 'Retry translation' }));

    expect(await screen.findByRole('heading', { name: 'Retry translation', level: 3 })).toBeInTheDocument();
    expect(screen.getByText('Recovery succeeded')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
  describe('asset downloads', () => {
    it('renders the original source before mirrors and preserves asset metadata', () => {
      useEnglishLocale();
      renderContentPage();
      const asset = screen.getByRole('listitem', { name: releases[0].assets[0].name });
      const select = within(asset).getByRole('combobox');
      expect(select).toHaveValue('original');
      expect(within(select).getAllByRole('option').map(option => option.textContent)).toEqual(['Original', 'Fast mirror', 'Archive mirror']);
      expect(within(asset).getByText('Unknown size · Unknown download count')).toBeInTheDocument();
    });

    it('renders only the original button when an asset has no mirrors', () => {
      useEnglishLocale();
      renderContentPage({ selectedReleaseId: releases[1].id });
      const asset = screen.getByRole('listitem', { name: releases[1].assets[0].name });

      expect(within(asset).getAllByRole('button')).toHaveLength(1);
      expect(within(asset).getByRole('button', { name: `Download ${releases[1].assets[0].name} from Original` })).toBeInTheDocument();
    });

    it.each([
      { label: 'Original', sourceId: 'original' },
      { label: 'Fast mirror', sourceId: 'mirror-fast' },
    ])('starts the $label source without a save dialog or leaving the release reader, then caches the task', async ({ label, sourceId }) => {
      useEnglishLocale();
      const queued = downloadTask('asset-windows', sourceId);
      startDownload.mockResolvedValue(queued);
      const { client } = renderContentPage();

      const user = userEvent.setup();
      await user.selectOptions(screen.getByRole('combobox', { name: /Download source:/ }), sourceId);
      await user.click(screen.getByRole('button', { name: `Download ${releases[0].assets[0].name} from ${label}` }));

      await waitFor(() => expect(startDownload).toHaveBeenCalledWith('asset-windows', sourceId));
      expect(client.getQueryData(['downloads'])).toEqual([queued]);
      expect(await screen.findByText('Added to downloads.')).toHaveAttribute('role', 'status');
      expect(screen.getByRole('article', { name: 'Release reader' })).toBeInTheDocument();
      expect(screen.getByText(project.displayName)).toBeInTheDocument();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('announces pending creation and disables only the pending asset row', async () => {
      useEnglishLocale();
      const pending = deferred<DownloadTask>();
      startDownload.mockReturnValue(pending.promise);
      const releaseWithTwoAssets = {
        ...releases[0],
        assets: [...releases[0].assets, releases[1].assets[0]],
      };
      renderContentPage({ releases: [releaseWithTwoAssets], selectedReleaseId: releaseWithTwoAssets.id });
      const firstAsset = screen.getByRole('listitem', { name: releases[0].assets[0].name });
      const secondAsset = screen.getByRole('listitem', { name: releases[1].assets[0].name });

      const user = userEvent.setup();
      await user.selectOptions(within(firstAsset).getByRole('combobox'), 'mirror-fast');
      await user.click(within(firstAsset).getByRole('button', { name: /from Fast mirror$/ }));
      expect(within(firstAsset).getByRole('combobox')).toBeDisabled();

      expect(await within(firstAsset).findByText('Adding to downloads…')).toHaveAttribute('role', 'status');
      within(firstAsset).getAllByRole('button').forEach((button) => expect(button).toBeDisabled());
      expect(within(secondAsset).getByRole('button', { name: /from Original$/ })).toBeEnabled();

      pending.resolve(downloadTask('asset-windows', 'mirror-fast'));
      await waitFor(() => within(firstAsset).getAllByRole('button').forEach((button) => expect(button).toBeEnabled()));
    });

    it('removes a successful creation notice after its short timeout', async () => {
      vi.useFakeTimers();
      useEnglishLocale();
      startDownload.mockResolvedValue(downloadTask('asset-windows', 'original'));
      renderContentPage();
      const asset = screen.getByRole('listitem', { name: releases[0].assets[0].name });

      fireEvent.click(within(asset).getByRole('button', { name: /from Original$/ }));
      await act(async () => { await Promise.resolve(); });
      expect(within(asset).getByText('Added to downloads.')).toBeInTheDocument();

      await act(async () => { await vi.advanceTimersByTimeAsync(2_999); });
      expect(within(asset).getByText('Added to downloads.')).toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(within(asset).queryByText('Added to downloads.')).not.toBeInTheDocument();
    });

    it('restarts an asset notice timeout on repeated creation and clears it on unmount', async () => {
      vi.useFakeTimers();
      useEnglishLocale();
      startDownload.mockResolvedValue(downloadTask('asset-windows', 'original'));
      const view = renderContentPage();
      const setTimeoutSpy = vi.spyOn(window, 'setTimeout');
      const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout');
      const asset = screen.getByRole('listitem', { name: releases[0].assets[0].name });
      const button = within(asset).getByRole('button', { name: /from Original$/ });

      fireEvent.click(button);
      await act(async () => { await Promise.resolve(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
      fireEvent.click(button);
      await act(async () => { await Promise.resolve(); });

      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(within(asset).getByText('Added to downloads.')).toBeInTheDocument();
      const successTimerCallIndex = setTimeoutSpy.mock.calls.map((call) => call[1]).lastIndexOf(3_000);
      expect(successTimerCallIndex).toBeGreaterThanOrEqual(0);
      const activeSuccessTimer = setTimeoutSpy.mock.results[successTimerCallIndex].value;

      view.unmount();
      expect(clearTimeoutSpy).toHaveBeenCalledWith(activeSuccessTimer);
      await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    });

    it.each(['resolve', 'reject'] as const)('does not update or schedule timers after an unmounted pending download %s', async (settlement) => {
      vi.useFakeTimers();
      useEnglishLocale();
      const pending = deferred<DownloadTask>();
      startDownload.mockReturnValue(pending.promise);
      const view = renderContentPage();
      const setTimeoutSpy = vi.spyOn(window, 'setTimeout');
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const asset = screen.getByRole('listitem', { name: releases[0].assets[0].name });

      fireEvent.click(within(asset).getByRole('button', { name: /from Original$/ }));
      expect(within(asset).getByText('Adding to downloads…')).toBeInTheDocument();
      view.unmount();

      await act(async () => {
        if (settlement === 'resolve') pending.resolve(downloadTask('asset-windows', 'original'));
        else pending.reject(new Error('download creation failed'));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(setTimeoutSpy.mock.calls.filter((call) => call[1] === 3_000)).toHaveLength(0);
      expect(consoleError).not.toHaveBeenCalled();
    });

    it('keeps successful creation notice timeouts independent between assets', async () => {
      vi.useFakeTimers();
      useEnglishLocale();
      startDownload.mockImplementation(async (assetId, sourceId) => downloadTask(assetId, sourceId));
      const releaseWithTwoAssets = {
        ...releases[0],
        assets: [...releases[0].assets, releases[1].assets[0]],
      };
      renderContentPage({ releases: [releaseWithTwoAssets], selectedReleaseId: releaseWithTwoAssets.id });
      const firstAsset = screen.getByRole('listitem', { name: releases[0].assets[0].name });
      const secondAsset = screen.getByRole('listitem', { name: releases[1].assets[0].name });

      fireEvent.click(within(firstAsset).getByRole('button', { name: /from Original$/ }));
      await act(async () => { await Promise.resolve(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      fireEvent.click(within(secondAsset).getByRole('button', { name: /from Original$/ }));
      await act(async () => { await Promise.resolve(); });

      await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
      expect(within(firstAsset).queryByText('Added to downloads.')).not.toBeInTheDocument();
      expect(within(secondAsset).getByText('Added to downloads.')).toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(within(secondAsset).queryByText('Added to downloads.')).not.toBeInTheDocument();
    });

    it('clears an accessible creation error and announces success when retried', async () => {
      useEnglishLocale();
      startDownload
        .mockRejectedValueOnce({ code: 'download_failed', message: 'upstream closed early' })
        .mockResolvedValueOnce(downloadTask('asset-preview', 'original'));
      renderContentPage({ selectedReleaseId: releases[1].id });
      const asset = screen.getByRole('listitem', { name: releases[1].assets[0].name });
      const button = within(asset).getByRole('button', { name: /from Original$/ });
      const user = userEvent.setup();

      await user.click(button);
      expect(await within(asset).findByText('Download failed. Try again.')).toHaveAttribute('role', 'alert');
      expect(button).toBeEnabled();

      await user.click(button);
      expect(await within(asset).findByText('Added to downloads.')).toHaveAttribute('role', 'status');
      expect(within(asset).queryByRole('alert')).not.toBeInTheDocument();
      expect(startDownload).toHaveBeenCalledTimes(2);
    });

    it('uses the configured mirror id while always copying the original URL', async () => {
      useEnglishLocale();
      userEvent.setup(); // Installs the clipboard for this test even when run in isolation.
      const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
      localStorage.setItem('octopus.defaultSource', 'mirror-archive');
      const asset = { ...releases[0].assets[0], downloadUrl: 'https://host.example/a.zip?original=1' };
      renderContentPage({ releases: [{ ...releases[0], assets: [asset] }] });
      expect(screen.getByRole('button', { name: `Download ${asset.name} from Archive mirror` })).toBeInTheDocument();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Copy original download URL/ })); });
      expect(write).toHaveBeenCalledWith(asset.downloadUrl);
      expect(startDownload).not.toHaveBeenCalled();
    });

    it('shortlists system files, expands the rest and combines platform and name filters', async () => {
      useEnglishLocale();
      vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
      const assets = ['one.deb', 'two.deb', 'three.rpm', 'four.apk', 'five.dmg', 'six.dmg', 'app_win_x64.zip']
        .map(name => ({ ...releases[0].assets[0], id: name, name }));
      renderContentPage({ releases: [{ ...releases[0], assets }] });
      fireEvent.click(screen.getByRole('button', { name: /Assets \(7\)/ }));
      const region = screen.getByRole('region', { name: 'Assets' });
      expect(region).toHaveFocus();
      const list = within(region);
      expect(list.getAllByRole('listitem')[0]).toHaveTextContent('app_win_x64.zip');
      expect(list.getByText('Recommended · Windows')).toBeInTheDocument();
      expect(list.queryByText('six.dmg')).not.toBeInTheDocument();
      fireEvent.click(list.getByRole('button', { name: /Show all/ }));
      expect(list.getByText('six.dmg')).toBeInTheDocument();
      fireEvent.change(list.getByRole('combobox', { name: 'Asset platform' }), { target: { value: 'macOS' } });
      expect(list.getAllByRole('listitem')).toHaveLength(2);
      fireEvent.change(list.getByRole('searchbox'), { target: { value: 'SIX' } });
      expect(list.getByRole('listitem')).toHaveTextContent('six.dmg');
    });
  });
});
