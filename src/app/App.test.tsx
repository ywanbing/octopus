import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider';
import * as commands from '../lib/commands';
import type { DownloadTask } from '../models/download';
import type { GroupView, ProjectView, ReleaseView } from '../models/release';
import { App } from './App';

const downloadEventBridge = vi.hoisted(() => ({
  handler: undefined as ((event: { payload: DownloadTask }) => void) | undefined,
  listen: vi.fn(),
  unlisten: vi.fn(),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: downloadEventBridge.listen,
}));


type Deferred<T> = {
  promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(reason?: unknown): void;
};

interface PromiseWithResolversConstructor extends PromiseConstructor {
  withResolvers<T>(): Deferred<T>;
}
function renderApp() {
  return render(<I18nProvider><App /></I18nProvider>);
}



const githubRelease = {
  id: 'gh-rel', projectId: 'github', tagName: 'v2.4.1', title: 'Octopus 2.4.1', originalBody: 'GitHub release body',
  publishedAt: '2026-06-30T08:15:00Z', sourceUrl: 'https://github.com/cli/cli/releases/tag/v2.4.1', authorName: 'cli', isPrerelease: false, assets: [],
  translation: { language: 'zh-CN' as const, providerId: 'unconfigured', status: 'blocked' as const, blockedReason: 'provider_unconfigured', translatedBody: null },
};
const giteeRelease = { ...githubRelease, id: 'gt-rel', projectId: 'gitee', title: '八爪鱼 v1.8.0', tagName: 'v1.8.0', originalBody: 'Gitee release body', sourceUrl: 'https://gitee.com/mindspore/mindspore/releases/tag/v1.8.0' };
const giteePreviousRelease = { ...giteeRelease, id: 'gt-rel-previous', tagName: 'v1.7.0', title: '八爪鱼 v1.7.0', originalBody: 'Gitee previous release body' };

afterEach(() => {
  window.getSelection()?.removeAllRanges();
});

beforeEach(() => {
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'zh-CN' });
  localStorage.clear();
  downloadEventBridge.handler = undefined;
  downloadEventBridge.listen.mockReset();
  downloadEventBridge.unlisten.mockReset();
  downloadEventBridge.listen.mockImplementation((_eventName, handler) => {
    downloadEventBridge.handler = handler;
    return Promise.resolve(downloadEventBridge.unlisten);
  });
  vi.spyOn(commands, 'listGroups').mockResolvedValue([{
    id: 'desktop', name: 'Desktop Tools', sortOrder: 0, projects: [
      { id: 'github', groupId: 'desktop', source: 'github', owner: 'cli', repo: 'cli', displayName: 'cli/cli', repoUrl: 'https://github.com/cli/cli', syncStatus: 'ready', syncMessage: null, lastSuccessAt: '2026-06-30T08:15:00Z', latestReleaseId: 'gh-rel' },
      { id: 'gitee', groupId: 'desktop', source: 'gitee', owner: 'mindspore', repo: 'mindspore', displayName: 'mindspore/mindspore', repoUrl: 'https://gitee.com/mindspore/mindspore', syncStatus: 'ready', syncMessage: null, lastSuccessAt: '2026-06-30T08:15:00Z', latestReleaseId: 'gt-rel' },
    ],
  }]);
  vi.spyOn(commands, 'listReleases').mockImplementation(async (projectId) => projectId === 'gitee' ? [giteeRelease] : [githubRelease]);
  vi.spyOn(commands, 'getRelease').mockImplementation(async (releaseId) => releaseId === 'gt-rel' ? giteeRelease : githubRelease);
  vi.spyOn(commands, 'listDownloads').mockResolvedValue([]);
  vi.spyOn(commands, 'getSettings').mockResolvedValue({
    downloadDirectory: 'D:\\Release Downloads',
    proxyUrl: null,
    mirrors: [],
    translationMode: 'provider',
    activeAiProfileId: null,
    aiProfiles: [],
    activeTranslationProvider: 'google',
    translationProviders: [],
  });
});
it('shows project loading feedback while groups are still loading', () => {
  const groupsLoad = (Promise as PromiseWithResolversConstructor).withResolvers<GroupView[]>();
  (commands.listGroups as Mock).mockReturnValueOnce(groupsLoad.promise);

  renderApp();

  expect(screen.getByText('正在加载项目')).toBeInTheDocument();
  expect(screen.queryByText('选择一个项目')).not.toBeInTheDocument();
  groupsLoad.resolve([]);
});

it('shows a retryable error state when groups fail to load', async () => {
  (commands.listGroups as Mock).mockRejectedValueOnce(new Error('list failed'));

  renderApp();

  expect(await screen.findByText('项目加载失败')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
});


it('creates the default group when the group list is empty', async () => {
  (commands.listGroups as Mock).mockResolvedValueOnce([]);
  const createGroup = vi.spyOn(commands, 'createGroup').mockResolvedValue({ id: 'default', name: '默认', sortOrder: 0, projects: [] });

  renderApp();

  await waitFor(() => expect(createGroup).toHaveBeenCalledWith('默认'));
});

it('normalizes ungrouped projects before rendering the sidebar', async () => {
  (commands.listGroups as Mock).mockResolvedValueOnce([
    {
      id: 'default', name: '默认', sortOrder: 0, projects: [
        { id: 'one', groupId: 'default', source: 'github', owner: 'octopus', repo: 'one', displayName: 'octopus/one', repoUrl: 'https://github.com/octopus/one', syncStatus: 'ready', syncMessage: null, lastSuccessAt: null, latestReleaseId: null },
      ],
    },
    {
      id: 'ungrouped', name: '未分组', sortOrder: 1, projects: [
        { id: 'two', groupId: 'ungrouped', source: 'github', owner: 'octopus', repo: 'two', displayName: 'octopus/two', repoUrl: 'https://github.com/octopus/two', syncStatus: 'ready', syncMessage: null, lastSuccessAt: null, latestReleaseId: null },
      ],
    },
  ]);

  renderApp();

  const projectNavigation = await screen.findByRole('button', { name: /octopus\/one/ }).then((button) => button.closest('nav'));
  expect(projectNavigation).toHaveTextContent('octopus/one');
  expect(projectNavigation).toHaveTextContent('octopus/two');
  expect(screen.getAllByRole('heading', { name: '默认' })).toHaveLength(1);
  expect(screen.queryByRole('heading', { name: '未分组' })).not.toBeInTheDocument();
});

it('keeps project and group creation available after loading', async () => {
  renderApp();

  await screen.findByRole('button', { name: /cli\/cli/ });

  expect(screen.getByRole('button', { name: '添加项目' })).toBeEnabled();
  expect(screen.getByRole('button', { name: '新建分组' })).toBeEnabled();
});

it('loads only the selected article, even when two timeline entries have no body', async () => {
  const { originalBody, assets, ...summary } = githubRelease;
  vi.spyOn(commands, 'listReleases').mockResolvedValueOnce([
    { ...summary, assetCount: 0 },
    { ...summary, id: 'archive', tagName: 'v1.0', assetCount: 1 },
  ]);
  vi.spyOn(commands, 'getRelease').mockImplementation(async id => id === 'archive'
    ? { ...githubRelease, id, tagName: 'v1.0', originalBody: 'Older notes' } : githubRelease);
  renderApp();
  expect(await screen.findByText(originalBody)).toBeVisible();
  expect(commands.getRelease).not.toHaveBeenCalledWith('archive');
  await userEvent.click(screen.getByRole('button', { name: /v1\.0/ }));
  expect(await screen.findByText('Older notes')).toBeVisible();
  expect(screen.queryByText(originalBody)).toBeNull();
});

it('switches detail from GitHub release to Gitee release when clicking Gitee project', async () => {
  renderApp();

  expect(await screen.findByText('GitHub release body')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: /mindspore\/mindspore/ }));

  await waitFor(() => expect(screen.getByText('Gitee release body')).toBeInTheDocument());
  expect(screen.queryByText('GitHub release body')).not.toBeInTheDocument();
});

it('exposes exactly one non-nested main landmark in each top-level view', async () => {
  renderApp();

  const projectsMainLandmarks = screen.getAllByRole('main');
  expect(projectsMainLandmarks).toHaveLength(1);
  expect(projectsMainLandmarks[0].querySelector('main')).toBeNull();

  await userEvent.click(screen.getByRole('button', { name: '下载' }));
  const downloadsMainLandmarks = screen.getAllByRole('main');
  expect(downloadsMainLandmarks).toHaveLength(1);
  expect(downloadsMainLandmarks[0].querySelector('main')).toBeNull();

  await userEvent.click(screen.getByRole('button', { name: '设置' }));
  const settingsMainLandmarks = screen.getAllByRole('main');
  expect(settingsMainLandmarks).toHaveLength(1);
  expect(settingsMainLandmarks[0].querySelector('main')).toBeNull();
});

it('preserves the selected Gitee project and release across downloads, settings, and locale changes', async () => {
  vi.spyOn(commands, 'listReleases').mockImplementation(async (projectId) => projectId === 'gitee' ? [giteePreviousRelease, giteeRelease] : [githubRelease]);
  renderApp();

  await userEvent.click(await screen.findByRole('button', { name: /mindspore\/mindspore/ }));
  await userEvent.click(await screen.findByRole('button', { name: /v1\.8\.0/ }));
  expect(await screen.findByText('Gitee release body')).toBeInTheDocument();

  await userEvent.click(screen.getByRole('button', { name: '下载' }));
  expect(screen.getByRole('heading', { name: '下载' })).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '设置' }));
  await userEvent.click(screen.getByRole('radio', { name: 'English' }));
  expect(screen.getByRole('heading', { name: 'General' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Projects' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');

  await userEvent.click(screen.getByRole('button', { name: 'Projects' }));
  expect(screen.getByRole('button', { name: /mindspore\/mindspore/ })).toHaveAttribute('aria-current', 'page');
  expect(screen.getByRole('button', { name: /v1\.8\.0/ })).toHaveAttribute('aria-current', 'page');
  expect(screen.getByText('Gitee release body')).toBeInTheDocument();
  expect(screen.queryByText('Gitee previous release body')).not.toBeInTheDocument();
  expect(screen.queryByText('GitHub release body')).not.toBeInTheDocument();
  expect(commands.listGroups).toHaveBeenCalledTimes(1);
  expect(commands.listReleases).toHaveBeenCalledTimes(2);
});

it('uses the downloads cache for the navigation badge and opens download settings from the page shortcut', async () => {
  (commands.listDownloads as Mock).mockResolvedValue([
    {
      id: 'downloading', assetId: 'asset-1', projectName: 'cli/cli', releaseTag: 'v2.4.1', fileName: 'one.zip',
      sourceId: 'source-1', sourceKind: 'github', sourceName: null, resolvedUrl: 'https://example.test/one.zip',
      destinationPath: 'D:\\Release Downloads\\one.zip', temporaryPath: 'D:\\Release Downloads\\.one.zip.part',
      status: 'downloading', bytesWritten: 20, totalBytes: 100, errorCode: null, errorMessage: null,
      createdAt: '2026-07-13T10:00:00Z', updatedAt: '2026-07-13T10:00:01Z', completedAt: null,
    },
    {
      id: 'paused', assetId: 'asset-2', projectName: 'cli/cli', releaseTag: 'v2.4.1', fileName: 'two.zip',
      sourceId: 'source-1', sourceKind: 'github', sourceName: null, resolvedUrl: 'https://example.test/two.zip',
      destinationPath: 'D:\\Release Downloads\\two.zip', temporaryPath: 'D:\\Release Downloads\\.two.zip.part',
      status: 'paused', bytesWritten: 40, totalBytes: 100, errorCode: null, errorMessage: null,
      createdAt: '2026-07-13T10:00:00Z', updatedAt: '2026-07-13T10:00:01Z', completedAt: null,
    },
  ]);
  renderApp();

  expect(await screen.findByRole('button', { name: '下载，2 个活动下载' })).toHaveTextContent('2');
  await userEvent.click(screen.getByRole('button', { name: '下载，2 个活动下载' }));
  await userEvent.click(screen.getByRole('button', { name: '修改位置' }));

  expect(screen.getByRole('button', { name: '设置' })).toHaveAttribute('aria-current', 'page');
  expect(await screen.findByRole('heading', { name: '下载设置' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '下载设置' })).toHaveAttribute('aria-current', 'page');
});

it('caches a queued release download without counting it, then updates the badge from the downloading event', async () => {
  const releaseWithAsset: ReleaseView = {
    ...githubRelease,
    assets: [{
      id: 'asset-octopus',
      name: 'octopus.zip',
      contentType: 'application/zip',
      sizeBytes: 1024,
      downloadCount: 7,
      downloadSources: [{ id: 'original', kind: 'original', name: null }],
    }],
  };
  const returnedTask: DownloadTask = {
    id: 'task-octopus',
    assetId: 'asset-octopus',
    projectName: 'cli/cli',
    releaseTag: 'v2.4.1',
    fileName: 'octopus.zip',
    sourceId: 'original',
    sourceKind: 'original',
    sourceName: null,
    resolvedUrl: 'https://example.test/octopus.zip',
    destinationPath: 'D:\\Release Downloads\\octopus.zip',
    temporaryPath: 'D:\\Release Downloads\\.octopus.zip.part',
    status: 'queued',
    bytesWritten: 0,
    totalBytes: 1024,
    errorCode: null,
    errorMessage: null,
    createdAt: '2026-07-13T10:00:00Z',
    updatedAt: '2026-07-13T10:00:00Z',
    completedAt: null,
  };
  vi.spyOn(commands, 'listReleases').mockResolvedValue([releaseWithAsset]);
  const startDownload = vi.spyOn(commands, 'startDownload').mockResolvedValue(returnedTask);
  renderApp();
  const user = userEvent.setup();

  await user.click(await screen.findByRole('button', { name: '从 原始地址 下载 octopus.zip' }));

  await waitFor(() => expect(startDownload).toHaveBeenCalledWith('asset-octopus', 'original'));
  expect(screen.getByRole('button', { name: '下载' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '项目' })).toHaveAttribute('aria-current', 'page');
  expect(await screen.findByText('已加入下载。')).toBeInTheDocument();

  await user.click(screen.getByRole('button', { name: '下载' }));
  expect(await screen.findByText('octopus.zip')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: '项目' }));
  await waitFor(() => expect(downloadEventBridge.handler).toBeTypeOf('function'));
  act(() => downloadEventBridge.handler?.({
    payload: { ...returnedTask, status: 'downloading', updatedAt: '2026-07-13T10:00:01Z' },
  }));

  expect(await screen.findByRole('button', { name: '下载，1 个活动下载' })).toHaveTextContent('1');
  expect(screen.getByRole('article', { name: 'Release reader' })).toBeInTheDocument();
});

it('refetches the current release after saving mirrors so its new source appears when returning to Projects', async () => {
  const releaseWithOriginal: ReleaseView = {
    ...githubRelease,
    assets: [{
      id: 'asset-octopus',
      name: 'octopus.zip',
      contentType: 'application/zip',
      sizeBytes: 1024,
      downloadCount: 7,
      downloadSources: [{ id: 'original', kind: 'original', name: null }],
    }],
  };
  const releaseWithMirror: ReleaseView = {
    ...releaseWithOriginal,
    assets: [{
      ...releaseWithOriginal.assets[0],
      downloadSources: [
        ...releaseWithOriginal.assets[0].downloadSources,
        { id: 'mirror-live', kind: 'mirror', name: 'Live mirror' },
      ],
    }],
  };
  const listReleases = vi.spyOn(commands, 'listReleases')
    .mockResolvedValueOnce([releaseWithOriginal])
    .mockResolvedValue([releaseWithMirror]);
  vi.spyOn(commands, 'saveMirrorSettings').mockResolvedValue({
    downloadDirectory: 'D:\\Release Downloads',
    proxyUrl: null,
    mirrors: [{ id: 'mirror-live', name: 'Live mirror', urlTemplate: 'https://mirror.example/{url}', enabled: true, sortOrder: 0 }],
    translationMode: 'provider',
    activeAiProfileId: null,
    aiProfiles: [],
    activeTranslationProvider: 'google',
    translationProviders: [],
  });
  renderApp();
  const user = userEvent.setup();

  expect(await screen.findByRole('button', { name: '从 原始地址 下载 octopus.zip' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: '设置' }));
  await user.click(screen.getByRole('radio', { name: 'English' }));
  await user.click(screen.getByRole('button', { name: 'Download sources' }));
  await user.click(screen.getByRole('button', { name: /add mirror/i }));
  await user.type(screen.getByRole('textbox', { name: /mirror 1 name/i }), 'Live mirror');
  await user.type(screen.getByRole('textbox', { name: /mirror 1 url template/i }), 'https://mirror.example/{url}');
  await user.click(screen.getByRole('button', { name: /save download sources/i }));

  expect(await screen.findByText('Settings saved')).toBeInTheDocument();
  await waitFor(() => expect(listReleases).toHaveBeenCalledTimes(2));
  await user.click(screen.getByRole('button', { name: 'Projects' }));

  await user.selectOptions(await screen.findByRole('combobox', { name: 'Download source: octopus.zip' }), 'Live mirror');
  expect(await screen.findByRole('button', { name: 'Download octopus.zip from Live mirror' })).toBeInTheDocument();
});

it('reports a mirror refresh failure and does not present stale release buttons as refreshed', async () => {
  const releaseWithOriginal: ReleaseView = {
    ...githubRelease,
    assets: [{
      id: 'asset-octopus',
      name: 'octopus.zip',
      contentType: 'application/zip',
      sizeBytes: 1024,
      downloadCount: 7,
      downloadSources: [{ id: 'original', kind: 'original', name: null }],
    }],
  };
  const listReleases = vi.spyOn(commands, 'listReleases')
    .mockResolvedValueOnce([releaseWithOriginal])
    .mockRejectedValueOnce(new Error('release refresh failed'));
  vi.spyOn(commands, 'saveMirrorSettings').mockResolvedValue({
    downloadDirectory: 'D:\\Release Downloads',
    proxyUrl: null,
    mirrors: [{ id: 'mirror-live', name: 'Live mirror', urlTemplate: 'https://mirror.example/{url}', enabled: true, sortOrder: 0 }],
    translationMode: 'provider',
    activeAiProfileId: null,
    aiProfiles: [],
    activeTranslationProvider: 'google',
    translationProviders: [],
  });
  renderApp();
  const user = userEvent.setup();

  expect(await screen.findByRole('button', { name: '从 原始地址 下载 octopus.zip' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: '设置' }));
  await user.click(screen.getByRole('radio', { name: 'English' }));
  await user.click(screen.getByRole('button', { name: 'Download sources' }));
  await user.click(screen.getByRole('button', { name: /add mirror/i }));
  await user.type(screen.getByRole('textbox', { name: /mirror 1 name/i }), 'Live mirror');
  await user.type(screen.getByRole('textbox', { name: /mirror 1 url template/i }), 'https://mirror.example/{url}');
  await user.click(screen.getByRole('button', { name: /save download sources/i }));

  expect(await screen.findByRole('alert')).toHaveTextContent('Could not save settings. Try again.');
  expect(screen.queryByText('Settings saved')).not.toBeInTheDocument();
  expect(screen.queryByText('Download sources has unsaved changes')).not.toBeInTheDocument();
  expect(listReleases).toHaveBeenCalledTimes(2);

  await user.click(screen.getByRole('button', { name: 'Projects' }));
  expect(await screen.findByText('Could not load releases')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Download octopus.zip from Live mirror' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Download octopus.zip from Original' })).not.toBeInTheDocument();
});

it('switches project loading chrome to English without remounting AppShell', async () => {
  const groupsLoad = (Promise as PromiseWithResolversConstructor).withResolvers<GroupView[]>();
  (commands.listGroups as Mock).mockReturnValueOnce(groupsLoad.promise);
  renderApp();

  expect(screen.getByText('正在加载项目')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '设置' }));
  await userEvent.click(screen.getByRole('radio', { name: 'English' }));
  await userEvent.click(screen.getByRole('button', { name: 'Projects' }));
  expect(screen.getByText('Loading projects')).toBeInTheDocument();

  groupsLoad.resolve([]);
});

it('switches project error and retry chrome to English', async () => {
  (commands.listGroups as Mock).mockRejectedValueOnce(new Error('list failed'));
  renderApp();

  expect(await screen.findByText('项目加载失败')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '设置' }));
  await userEvent.click(screen.getByRole('radio', { name: 'English' }));
  await userEvent.click(screen.getByRole('button', { name: 'Projects' }));
  expect(screen.getByText('Could not load projects')).toBeInTheDocument();
  expect(screen.getByText('Could not read project groups. Please try again.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
});

it('renders one unified right content page instead of separate release list and detail columns', async () => {
  renderApp();

  expect(await screen.findByTestId('content-page')).toBeInTheDocument();
  expect(screen.queryByTestId('split-release-list')).not.toBeInTheDocument();
  expect(screen.queryByTestId('split-release-detail')).not.toBeInTheDocument();
});

describe('reading-first workbench redesign', () => {
  it('exposes the release timeline and reader as named regions with visible project sync controls', async () => {
    renderApp();

    const projectNavigation = await screen.findByRole('button', { name: /cli\/cli/ }).then((button) => button.closest('nav'));
    expect(projectNavigation).toHaveTextContent('Desktop Tools');
    expect(projectNavigation).toHaveTextContent('cli/cli');

    const timeline = await screen.findByRole('region', { name: /release timeline/i });
    expect(within(timeline).getByRole('list')).toBeInTheDocument();
    expect(timeline).toHaveTextContent('v2.4.1');

    const reader = screen.getByRole('article', { name: /release reader/i });
    expect(reader).toHaveTextContent('Octopus 2.4.1');
    expect(reader).toHaveTextContent('GitHub release body');

    expect(screen.getByText('已同步', { selector: '.project-toolbar__status' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '立即同步' })).toBeInTheDocument();
  });
  it('requires confirmation before canceling the current project sync', async () => {
    const syncRequest = (Promise as PromiseWithResolversConstructor).withResolvers<ProjectView>();
    const syncProject = vi.spyOn(commands, 'syncProject').mockReturnValueOnce(syncRequest.promise);
    const cancelSync = vi.spyOn(commands, 'cancelSyncProject').mockResolvedValue({
      id: 'github', groupId: 'desktop', source: 'github', owner: 'cli', repo: 'cli',
      displayName: 'cli/cli', repoUrl: 'https://github.com/cli/cli', syncStatus: 'ready',
      syncMessage: null, lastSuccessAt: '2026-06-30T08:15:00Z', latestReleaseId: 'gh-rel',
    });
    renderApp();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: '立即同步' }));
    expect(syncProject).toHaveBeenCalledWith('github');
    await user.click(await screen.findByRole('button', { name: '取消同步' }));
    expect(cancelSync).not.toHaveBeenCalled();
    expect(screen.getByText('将停止本次同步，已有版本数据和上次同步时间不会改变。')).toBeInTheDocument();

    let dialog = screen.getByRole('dialog', { name: '确认取消同步？' });
    await user.click(within(dialog).getByRole('button', { name: '继续同步' }));
    expect(cancelSync).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '取消同步' }));
    dialog = await screen.findByRole('dialog', { name: '确认取消同步？' });
    await user.click(within(dialog).getByRole('button', { name: '取消同步' }));
    await waitFor(() => expect(cancelSync).toHaveBeenCalledWith('github'));

    syncRequest.resolve({
      id: 'github', groupId: 'desktop', source: 'github', owner: 'cli', repo: 'cli',
      displayName: 'cli/cli', repoUrl: 'https://github.com/cli/cli', syncStatus: 'ready',
      syncMessage: null, lastSuccessAt: '2026-06-30T08:15:00Z', latestReleaseId: 'gh-rel',
    });
    await waitFor(() => expect(screen.getByRole('button', { name: '立即同步' })).toBeEnabled());
  });

  it('prevents duplicate cancellation and reports a cancellation failure', async () => {
    const syncRequest = (Promise as PromiseWithResolversConstructor).withResolvers<ProjectView>();
    const cancelRequest = (Promise as PromiseWithResolversConstructor).withResolvers<ProjectView>();
    vi.spyOn(commands, 'syncProject').mockReturnValueOnce(syncRequest.promise);
    vi.spyOn(commands, 'cancelSyncProject').mockReturnValueOnce(cancelRequest.promise);
    renderApp();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: '立即同步' }));
    await user.click(await screen.findByRole('button', { name: '取消同步' }));
    const dialog = await screen.findByRole('dialog', { name: '确认取消同步？' });
    await user.click(within(dialog).getByRole('button', { name: '取消同步' }));

    expect(await screen.findByRole('button', { name: '正在取消同步…' })).toBeDisabled();
    cancelRequest.reject(new Error('cancel failed'));
    expect(await screen.findByText('取消同步失败，请重试。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '取消同步' })).toBeEnabled();

    syncRequest.reject(new Error('sync stopped'));
    await waitFor(() => expect(screen.getByRole('button', { name: '立即同步' })).toBeEnabled());
  });

  it('restores manual sync after the request fails', async () => {
    const syncRequest = (Promise as PromiseWithResolversConstructor).withResolvers<ProjectView>();
    vi.spyOn(commands, 'syncProject').mockReturnValueOnce(syncRequest.promise);
    renderApp();

    await userEvent.click(await screen.findByRole('button', { name: '立即同步' }));
    expect(await screen.findByRole('button', { name: '取消同步' })).toBeEnabled();

    syncRequest.reject(new Error('sync failed'));
    await waitFor(() => expect(screen.getByRole('button', { name: '立即同步' })).toBeEnabled());
  });

  it('keeps each project cancelable while its own sync remains pending', async () => {
    const githubSync = (Promise as PromiseWithResolversConstructor).withResolvers<ProjectView>();
    const giteeSync = (Promise as PromiseWithResolversConstructor).withResolvers<ProjectView>();
    const syncProject = vi.spyOn(commands, 'syncProject')
      .mockReturnValueOnce(githubSync.promise)
      .mockReturnValueOnce(giteeSync.promise);
    renderApp();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: '立即同步' }));
    expect(await screen.findByRole('button', { name: '取消同步' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: /mindspore\/mindspore/ }));
    await screen.findByText('Gitee release body');
    await user.click(screen.getByRole('button', { name: '立即同步' }));
    expect(await screen.findByRole('button', { name: '取消同步' })).toBeEnabled();
    expect(syncProject).toHaveBeenNthCalledWith(2, 'gitee');

    await user.click(screen.getByRole('button', { name: /cli\/cli/ }));
    expect(await screen.findByRole('button', { name: '取消同步' })).toBeEnabled();
    expect(syncProject).toHaveBeenCalledTimes(2);

    githubSync.resolve({
      id: 'github', groupId: 'desktop', source: 'github', owner: 'cli', repo: 'cli',
      displayName: 'cli/cli', repoUrl: 'https://github.com/cli/cli', syncStatus: 'ready',
      syncMessage: null, lastSuccessAt: '2026-06-30T08:15:00Z', latestReleaseId: 'gh-rel',
    });
    giteeSync.resolve({
      id: 'gitee', groupId: 'desktop', source: 'gitee', owner: 'mindspore', repo: 'mindspore',
      displayName: 'mindspore/mindspore', repoUrl: 'https://gitee.com/mindspore/mindspore', syncStatus: 'ready',
      syncMessage: null, lastSuccessAt: '2026-06-30T08:15:00Z', latestReleaseId: 'gt-rel',
    });
    await waitFor(() => expect(screen.getByRole('button', { name: '立即同步' })).toBeEnabled());
  });
  it('closes a successful add dialog and starts its first sync through the shared project mutation', async () => {
    const created: ProjectView = {
      id: 'new-project', groupId: 'desktop', source: 'github', owner: 'acme', repo: 'new-repo',
      displayName: 'acme/new-repo', repoUrl: 'https://github.com/acme/new-repo', syncStatus: 'idle',
      syncMessage: null, lastSuccessAt: null, latestReleaseId: null,
    };
    const existingGroups = await commands.listGroups();
    (commands.listGroups as Mock)
      .mockResolvedValueOnce(existingGroups)
      .mockResolvedValue([{ ...existingGroups[0], projects: [...existingGroups[0].projects, created] }]);
    vi.spyOn(commands, 'addProject').mockResolvedValue(created);
    const firstSync = (Promise as PromiseWithResolversConstructor).withResolvers<ProjectView>();
    const syncProject = vi.spyOn(commands, 'syncProject').mockReturnValueOnce(firstSync.promise);
    renderApp();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: '添加项目' }));
    await user.type(screen.getByLabelText('仓库地址'), 'acme/new-repo');
    await user.click(screen.getByRole('button', { name: '添加并同步' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: '添加项目' })).not.toBeInTheDocument());
    expect(syncProject).toHaveBeenCalledWith('new-project');
    expect(await screen.findByRole('button', { name: /acme\/new-repo/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '取消同步' })).toBeEnabled();

    firstSync.resolve({ ...created, syncStatus: 'ready', lastSuccessAt: '2026-07-17T04:00:00Z' });
    await waitFor(() => expect(screen.getByRole('button', { name: '立即同步' })).toBeEnabled());
  });
  it('moves an existing repository in the cached groups without duplicating it', async () => {
    const currentGroups = await commands.listGroups();
    const targetGroup: GroupView = { id: 'ai-labs', name: 'AI Labs', sortOrder: 1, projects: [] };
    const existingGroups = [...currentGroups, targetGroup];
    const moved = { ...existingGroups[0].projects[0], groupId: targetGroup.id };
    (commands.listGroups as Mock)
      .mockResolvedValueOnce(existingGroups)
      .mockRejectedValue(new Error('refresh failed'));
    vi.spyOn(commands, 'addProject').mockResolvedValue(moved);
    vi.spyOn(commands, 'syncProject').mockResolvedValue({ ...moved, syncStatus: 'ready' });
    renderApp();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: '添加项目' }));
    await user.click(screen.getByLabelText('分组'));
    await user.click(await screen.findByRole('option', { name: 'AI Labs' }));
    await user.type(screen.getByLabelText('仓库地址'), 'cli/cli');
    await user.click(screen.getByRole('button', { name: '添加并同步' }));
    await user.click(await screen.findByRole('button', { name: '确认移动' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: '添加项目' })).not.toBeInTheDocument());
    expect(screen.getAllByRole('button', { name: /cli\/cli/ })).toHaveLength(1);
  });
  it('keeps populated project navigation discoverable when release loading fails', async () => {
    vi.spyOn(commands, 'listReleases').mockRejectedValueOnce(new Error('release load failed'));

    renderApp();

    const projectNavigation = await screen.findByRole('button', { name: /cli\/cli/ }).then((button) => button.closest('nav'));
    expect(projectNavigation).toHaveTextContent('Desktop Tools');
    expect(projectNavigation).toHaveTextContent('cli/cli');
  });

  it('shows a retryable release-load error instead of an empty release state when releases fail to load', async () => {
    vi.spyOn(commands, 'listReleases').mockRejectedValueOnce(new Error('release load failed'));

    renderApp();

    expect(await screen.findByText('版本加载失败')).toBeInTheDocument();
    expect(screen.getByText('无法读取项目版本，请重试。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
    expect(screen.queryByText('没有找到 Release 或 Tag')).not.toBeInTheDocument();
  });

  it('attempts default group bootstrap once and shows feedback when creation fails', async () => {
    (commands.listGroups as Mock).mockResolvedValue([]);
    const createGroup = vi.spyOn(commands, 'createGroup').mockRejectedValue(new Error('create failed'));

    renderApp();

    expect(await screen.findByText('默认分组创建失败')).toBeInTheDocument();
    expect(screen.getByText('无法创建默认分组，请重试。')).toBeInTheDocument();
    await waitFor(() => expect(createGroup).toHaveBeenCalledTimes(1));
  });

  it('shows original ready release notes until the user chooses View translation', async () => {
    const translatedRelease = {
      ...githubRelease,
      originalBody: 'Original release notes only in English',
      translation: {
        language: 'zh-CN' as const,
        providerId: 'manual-translator',
        status: 'ready' as const,
        blockedReason: null,
        translatedBody: '已翻译的中文发布说明',
      },
    };
    vi.spyOn(commands, 'listReleases').mockResolvedValueOnce([translatedRelease]);

    renderApp();

    const reader = await screen.findByRole('article', { name: /release reader/i });
    expect(reader).toHaveTextContent('Original release notes only in English');
    expect(reader).not.toHaveTextContent('已翻译的中文发布说明');
    expect(screen.queryByText('中文翻译未配置，当前显示原文更新内容。')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '查看译文' }));

    expect(reader).toHaveTextContent('已翻译的中文发布说明');
    expect(reader).not.toHaveTextContent('Original release notes only in English');
  });

  it('keeps a command-returned translation visible after the parent rerenders from the releases cache', async () => {
    const translatedRelease = {
      ...githubRelease,
      translation: {
        language: 'zh-CN' as const,
        providerId: 'google',
        status: 'ready' as const,
        blockedReason: null,
        translatedBody: '### 缓存后的译文\n- 父级重渲染后仍然可见',
      },
    };
    const translate = vi.spyOn(commands, 'translateRelease').mockResolvedValueOnce(translatedRelease);
    renderApp();

    await screen.findByText('GitHub release body');
    await userEvent.setup().click(screen.getByRole('button', { name: '翻译为中文' }));

    await waitFor(() => expect(translate).toHaveBeenCalledWith(githubRelease.id));
    await screen.findByText('中文已翻译');
    const reader = screen.getByRole('article', { name: /release reader/i });
    expect(within(reader).getByRole('heading', { name: '缓存后的译文', level: 3 })).toBeInTheDocument();
    expect(within(reader).getByText('父级重渲染后仍然可见')).toBeInTheDocument();
    expect(within(reader).queryByText('GitHub release body')).not.toBeInTheDocument();
  });
});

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

