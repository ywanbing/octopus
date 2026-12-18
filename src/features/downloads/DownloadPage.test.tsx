import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as core from '@tauri-apps/api/core';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18nProvider';
import * as commands from '../../lib/commands';
import type { DownloadStatus, DownloadTask } from '../../models/download';
import type { Settings } from '../../models/settings';
import { downloadsQueryKey } from './downloadQueries';
import { DownloadPage } from './DownloadPage';

vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof core>(),
  invoke: vi.fn(),
}));

type Deferred<T> = {
  promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(reason?: unknown): void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: Deferred<T>['resolve'];
  let reject!: Deferred<T>['reject'];
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

function task(status: DownloadStatus, overrides: Partial<DownloadTask> = {}): DownloadTask {
  return {
    id: `task-${status}`,
    assetId: `asset-${status}`,
    projectName: 'octocat/octopus',
    releaseTag: 'v2.4.1',
    fileName: `${status}.zip`,
    sourceId: 'source-1',
    sourceKind: 'mirror',
    sourceName: 'GHProxy',
    resolvedUrl: `https://downloads.example.test/releases/${status}.zip?token=complete-value`,
    destinationPath: `C:\\Users\\octopus\\Downloads\\${status}.zip`,
    temporaryPath: `C:\\Users\\octopus\\Downloads\\.${status}.zip.part`,
    status,
    bytesWritten: 512,
    totalBytes: 1024,
    errorCode: status === 'failed' ? 'http_status' : null,
    errorMessage: status === 'failed' ? '镜像返回 HTTP 502' : null,
    createdAt: '2026-07-13T10:00:00.000Z',
    updatedAt: '2026-07-13T10:00:01.000Z',
    completedAt: status === 'completed' ? '2026-07-13T10:00:01.000Z' : null,
    ...overrides,
  };
}

const settings = {
  downloadDirectory: 'D:\\Release Downloads',
  proxyUrl: null,
  mirrors: [],
  translationMode: 'provider' as const,
  activeAiProfileId: null,
  aiProfiles: [],
  activeTranslationProvider: 'google' as const,
  translationProviders: [],
};

function createClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

function Providers({ client, children }: { client: QueryClient; children: ReactNode }) {
  return <I18nProvider><QueryClientProvider client={client}>{children}</QueryClientProvider></I18nProvider>;
}

function renderPage(
  tasks: DownloadTask[],
  onNavigateSettings = vi.fn(),
  settingsLoader: () => Promise<Settings> = () => Promise.resolve(settings),
) {
  vi.spyOn(commands, 'listDownloads').mockResolvedValue(tasks);
  vi.spyOn(commands, 'getSettings').mockImplementation(settingsLoader);
  const client = createClient();
  const view = render(
    <Providers client={client}>
      <DownloadPage onNavigateSettings={onNavigateSettings} />
    </Providers>,
  );
  return { ...view, client, onNavigateSettings };
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.mocked(core.invoke).mockReset();
  localStorage.clear();
  Object.defineProperty(navigator, 'language', { configurable: true, value: 'zh-CN' });
});

describe('DownloadPage', () => {
  it('shows the page header, default directory, settings shortcut, and controlled folder opening errors', async () => {
    const navigate = vi.fn();
    const openFolder = vi.spyOn(commands, 'openDownloadFolder')
      .mockRejectedValueOnce(new Error('opener unavailable'));
    renderPage([], navigate);

    expect(await screen.findByRole('heading', { name: '下载' })).toBeInTheDocument();
    expect(screen.getByText('管理 Release 文件下载、进度与历史记录')).toBeInTheDocument();
    expect(await screen.findByText('D:\\Release Downloads')).toBeInTheDocument();
    expect(await screen.findByText('暂无下载任务')).toBeInTheDocument();
    expect(screen.getByText('从项目 Release 文件中选择下载源后，任务会显示在这里。')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '修改位置' }));
    expect(navigate).toHaveBeenCalledWith('downloads');

    await userEvent.click(screen.getByRole('button', { name: '打开下载文件夹' }));
    expect(openFolder).toHaveBeenCalledWith(null);
    expect(await screen.findByRole('alert')).toHaveTextContent('无法打开下载文件夹，请重试。');
  });

  it('separates settings loading, retryable error, and successful directory states', async () => {
    const settingsRequest = deferred<Settings>();
    const settingsLoader = vi.fn(() => settingsRequest.promise);
    renderPage([], vi.fn(), settingsLoader);

    expect(screen.getByRole('status', { name: '正在加载设置' })).toBeInTheDocument();
    expect(screen.queryByText('默认下载目录不可用')).not.toBeInTheDocument();

    settingsRequest.reject(new Error('settings unavailable'));
    expect(await screen.findByRole('alert')).toHaveTextContent('无法加载下载目录');
    settingsLoader.mockResolvedValueOnce(settings);
    await userEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: '重试' }));

    expect(await screen.findByText('D:\\Release Downloads')).toBeInTheDocument();
    expect(settingsLoader).toHaveBeenCalledTimes(2);
  });

  it('renders all seven backend statuses with only their legal actions', async () => {
    const tasks = (['queued', 'downloading', 'paused', 'completed', 'failed', 'canceled', 'interrupted'] as const).map((status) => task(status));
    renderPage(tasks);

    await screen.findByRole('article', { name: 'queued.zip' });
    const queued = screen.getByRole('article', { name: 'queued.zip' });
    expect(queued).toHaveTextContent('排队中');
    expect(within(queued).getAllByRole('button')).toEqual([within(queued).getByRole('button', { name: '下载详情' })]);

    const downloading = screen.getByRole('article', { name: 'downloading.zip' });
    expect(downloading).toHaveTextContent('下载中');
    expect(within(downloading).getAllByRole('button').map(button => button.textContent).filter(Boolean)).toEqual(['暂停', '取消']);

    const paused = screen.getByRole('article', { name: 'paused.zip' });
    expect(paused).toHaveTextContent('已暂停');
    expect(within(paused).getAllByRole('button').map(button => button.textContent).filter(Boolean)).toEqual(['继续', '取消']);

    const completed = screen.getByRole('article', { name: 'completed.zip' });
    expect(completed).toHaveTextContent('已完成');
    expect(within(completed).getByRole('button', { name: '打开文件夹' })).toBeInTheDocument();

    for (const [status, label] of [['failed', '下载失败'], ['canceled', '已取消'], ['interrupted', '已中断']] as const) {
      const article = screen.getByRole('article', { name: `${status}.zip` });
      expect(article).toHaveTextContent(label);
      expect(within(article).getByRole('button', { name: '重新下载' })).toBeInTheDocument();
      expect(within(article).getByRole('button', { name: '更换下载源' })).toBeEnabled();
    }
    expect(screen.getByRole('article', { name: 'failed.zip' })).toHaveTextContent('镜像返回 HTTP 502');
    expect(screen.getByRole('article', { name: 'failed.zip' })).toHaveTextContent('请检查网络后重试，或更换下载源。');
  });

  it('invokes status-specific commands, caches their newer snapshots, and opens only the completed task directory', async () => {
    const tasks = [
      task('downloading', { id: 'pause-target', fileName: 'pause-target.zip' }),
      task('downloading', { id: 'cancel-target', fileName: 'cancel-target.zip' }),
      task('paused', { id: 'resume-target', fileName: 'resume-target.zip' }),
      task('completed'),
      task('failed'),
    ];
    const newer = { updatedAt: '2026-07-13T10:00:02.000Z' };
    const pause = vi.spyOn(commands, 'pauseDownload').mockResolvedValue(task('paused', { id: 'pause-target', fileName: 'pause-target.zip', ...newer }));
    const resume = vi.spyOn(commands, 'resumeDownload').mockResolvedValue(task('downloading', { id: 'resume-target', fileName: 'resume-target.zip', ...newer }));
    const cancel = vi.spyOn(commands, 'cancelDownload').mockResolvedValue(task('canceled', { id: 'cancel-target', fileName: 'cancel-target.zip', ...newer }));
    const retry = vi.spyOn(commands, 'retryDownload').mockResolvedValue(task('queued', { id: 'task-failed', fileName: 'failed.zip', ...newer }));
    const openFolder = vi.spyOn(commands, 'openDownloadFolder').mockResolvedValue();
    renderPage(tasks);

    await screen.findByRole('article', { name: 'pause-target.zip' });
    await userEvent.click(within(screen.getByRole('article', { name: 'pause-target.zip' })).getByRole('button', { name: '暂停' }));
    await waitFor(() => expect(pause).toHaveBeenCalledWith('pause-target'));
    expect(await within(screen.getByRole('article', { name: 'pause-target.zip' })).findByRole('button', { name: '继续' })).toBeEnabled();

    await userEvent.click(within(screen.getByRole('article', { name: 'resume-target.zip' })).getByRole('button', { name: '继续' }));
    await waitFor(() => expect(resume).toHaveBeenCalledWith('resume-target'));
    expect(await within(screen.getByRole('article', { name: 'resume-target.zip' })).findByRole('button', { name: '暂停' })).toBeEnabled();

    await userEvent.click(within(screen.getByRole('article', { name: 'cancel-target.zip' })).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(cancel).toHaveBeenCalledWith('cancel-target'));
    expect(await within(screen.getByRole('article', { name: 'cancel-target.zip' })).findByRole('button', { name: '重新下载' })).toBeEnabled();

    await userEvent.click(within(screen.getByRole('article', { name: 'failed.zip' })).getByRole('button', { name: '重新下载' }));
    await waitFor(() => expect(retry).toHaveBeenCalledWith('task-failed'));
    await waitFor(() => expect(within(screen.getByRole('article', { name: 'failed.zip' })).getAllByRole('button')).toHaveLength(1));

    await userEvent.click(within(screen.getByRole('article', { name: 'completed.zip' })).getByRole('button', { name: '打开文件夹' }));
    expect(openFolder).toHaveBeenCalledWith('task-completed');
  });

  it('filters by status and preserves full selectable URLs and completed paths', async () => {
    const tasks = [
      task('queued'),
      task('downloading'),
      task('paused'),
      task('completed'),
      task('failed'),
      task('canceled'),
      task('interrupted'),
    ];
    renderPage(tasks);
    await screen.findByRole('article', { name: 'queued.zip' });

    await userEvent.click(screen.getByRole('button', { name: '进行中 3' }));
    expect(screen.getAllByRole('article')).toHaveLength(3);
    expect(screen.queryByRole('article', { name: 'completed.zip' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '已完成 1' }));
    const completed = screen.getByRole('article', { name: 'completed.zip' });
    await userEvent.click(within(completed).getByRole('button', { name: '下载详情' }));
    const completedPath = within(completed).getByText('C:\\Users\\octopus\\Downloads\\completed.zip');
    expect(completedPath).toHaveAttribute('title', 'C:\\Users\\octopus\\Downloads\\completed.zip');
    expect(completedPath).toHaveClass('download-task__selectable');

    await userEvent.click(screen.getByRole('button', { name: '失败与取消 3' }));
    expect(screen.getAllByRole('article')).toHaveLength(3);
    await userEvent.click(within(screen.getByRole('article', { name: 'failed.zip' })).getByRole('button', { name: '下载详情' }));
    const fullUrl = within(screen.getByRole('article', { name: 'failed.zip' })).getByText('https://downloads.example.test/releases/failed.zip?token=complete-value');
    expect(fullUrl).toHaveAttribute('title', 'https://downloads.example.test/releases/failed.zip?token=complete-value');
    expect(fullUrl).toHaveClass('download-task__selectable');
    expect(fullUrl).toBeVisible();
    expect(fullUrl).toHaveAttribute('tabindex', '0');
    expect(fullUrl).toHaveAttribute('data-expanded', 'true');
  });

  it('distinguishes a filter with no matches from an empty download history', async () => {
    renderPage([task('downloading')]);
    await screen.findByRole('article', { name: 'downloading.zip' });

    await userEvent.click(screen.getByRole('button', { name: '已完成 0' }));

    expect(screen.getByText('当前筛选条件下没有下载任务')).toBeInTheDocument();
    expect(screen.queryByText('暂无下载任务')).not.toBeInTheDocument();
    expect(screen.queryByText('从项目 Release 文件中选择下载源后，任务会显示在这里。')).not.toBeInTheDocument();
  });

  it('shows determinate percentages, unknown byte progress without a fake percent, speed only while downloading, and one polite live region', async () => {
    const known = task('downloading', { id: 'known', fileName: 'known.zip', bytesWritten: 512, totalBytes: 1024 });
    const unknown = task('queued', { id: 'unknown', fileName: 'unknown.zip', bytesWritten: 1536, totalBytes: null });
    const { client } = renderPage([known, unknown]);

    const knownArticle = await screen.findByRole('article', { name: 'known.zip' });
    expect(within(knownArticle).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
    expect(knownArticle).toHaveTextContent('50%');

    const unknownArticle = screen.getByRole('article', { name: 'unknown.zip' });
    const unknownProgress = within(unknownArticle).getByRole('progressbar');
    expect(unknownProgress).not.toHaveAttribute('aria-valuenow');
    expect(unknownProgress).toHaveAttribute('aria-valuetext', expect.stringContaining('1.5 KB'));
    expect(unknownArticle).not.toHaveTextContent('%');

    expect(screen.getByText(/当前速度/)).toHaveTextContent('0 B/s');
    const announcer = screen.getByRole('status', { name: '下载状态更新' });
    expect(announcer).toHaveAttribute('aria-live', 'polite');
    expect(screen.getAllByRole('status', { name: '下载状态更新' })).toHaveLength(1);

    act(() => {
      client.setQueryData(downloadsQueryKey, [
        { ...known, bytesWritten: 2 * 1024 * 1024 + 512, updatedAt: '2026-07-13T10:00:02.000Z' },
        unknown,
      ]);
    });
    await waitFor(() => expect(screen.getByText(/当前速度/)).toHaveTextContent('2 MB/s'));

    act(() => {
      client.setQueryData(downloadsQueryKey, [{ ...known, status: 'paused' }, unknown]);
    });
    await waitFor(() => expect(screen.queryByText(/当前速度/)).not.toBeInTheDocument());
  });

  it('preserves each downloading task latest speed across interleaved task events', async () => {
    const megabyte = 1024 * 1024;
    const first = task('downloading', { id: 'first-speed', fileName: 'first-speed.zip', bytesWritten: 0, totalBytes: 10 * megabyte });
    const second = task('downloading', { id: 'second-speed', fileName: 'second-speed.zip', bytesWritten: 0, totalBytes: 10 * megabyte });
    const { client } = renderPage([first, second]);
    await screen.findByRole('article', { name: 'first-speed.zip' });

    const firstProgress = { ...first, bytesWritten: megabyte, updatedAt: '2026-07-13T10:00:02.000Z' };
    act(() => client.setQueryData(downloadsQueryKey, [firstProgress, second]));
    await waitFor(() => expect(screen.getByText(/当前速度/)).toHaveTextContent('1 MB/s'));

    const secondProgress = { ...second, bytesWritten: 2 * megabyte, updatedAt: '2026-07-13T10:00:02.000Z' };
    act(() => client.setQueryData(downloadsQueryKey, [firstProgress, secondProgress]));
    await waitFor(() => expect(screen.getByText(/当前速度/)).toHaveTextContent('3 MB/s'));

    const firstNext = { ...firstProgress, bytesWritten: 3 * megabyte, updatedAt: '2026-07-13T10:00:03.000Z' };
    act(() => client.setQueryData(downloadsQueryKey, [firstNext, secondProgress]));
    await waitFor(() => expect(screen.getByText(/当前速度/)).toHaveTextContent('4 MB/s'));

    act(() => client.setQueryData(downloadsQueryKey, [firstNext, { ...secondProgress, status: 'paused' }]));
    await waitFor(() => expect(screen.getByText(/当前速度/)).toHaveTextContent('2 MB/s'));

    act(() => client.setQueryData(downloadsQueryKey, [{ ...firstNext, status: 'paused' }, { ...secondProgress, status: 'paused' }]));
    await waitFor(() => expect(screen.queryByText(/当前速度/)).not.toBeInTheDocument());
  });

  it('shows a retained range restart notice on the active task', async () => {
    renderPage([task('downloading', {
      id: 'range-restarted',
      fileName: 'range-restarted.zip',
      errorCode: 'range_restarted',
      errorMessage: 'server ignored Range; download restarted from zero',
    })]);

    const article = await screen.findByRole('article', { name: 'range-restarted.zip' });
    expect(within(article).getByText('无法安全续传，下载已从头重新开始。')).toBeInTheDocument();
  });

  it('announces bounded progress during a continuous event stream without postponing forever', async () => {
    vi.useFakeTimers();
    try {
      const initial = task('downloading', {
        id: 'announced-progress',
        fileName: 'announced-progress.zip',
        bytesWritten: 0,
        totalBytes: 100,
      });
      const { client } = renderPage([initial]);
      await act(async () => {});
      const announcer = screen.getByRole('status', { name: '下载状态更新' });

      for (let step = 1; step <= 6; step += 1) {
        act(() => {
          client.setQueryData(downloadsQueryKey, [{
            ...initial,
            bytesWritten: step * 10,
            updatedAt: `2026-07-13T10:00:0${step}.000Z`,
          }]);
          vi.advanceTimersByTime(200);
        });
      }

      expect(announcer).toHaveTextContent('50%');
    } finally {
      vi.useRealTimers();
    }
  });

  it('disables only the task whose command is pending', async () => {
    const first = task('downloading', { id: 'first', fileName: 'first.zip' });
    const second = task('downloading', { id: 'second', fileName: 'second.zip' });
    const pauseRequest = deferred<DownloadTask>();
    const pause = vi.spyOn(commands, 'pauseDownload').mockReturnValueOnce(pauseRequest.promise);
    renderPage([first, second]);

    const firstArticle = await screen.findByRole('article', { name: 'first.zip' });
    await userEvent.click(within(firstArticle).getByRole('button', { name: '暂停' }));

    expect(within(firstArticle).getByRole('button', { name: '暂停' })).toBeDisabled();
    expect(within(firstArticle).getByRole('button', { name: '取消' })).toBeDisabled();
    expect(within(screen.getByRole('article', { name: 'second.zip' })).getByRole('button', { name: '暂停' })).toBeEnabled();
    expect(pause).toHaveBeenCalledWith('first');

    pauseRequest.resolve(task('paused', { id: 'first', fileName: 'first.zip', updatedAt: '2026-07-13T10:00:02.000Z' }));
    await waitFor(() => expect(within(screen.getByRole('article', { name: 'first.zip' })).getByRole('button', { name: '继续' })).toBeEnabled());
  });

  it('keeps concurrent command errors per task and clears only the retried task error', async () => {
    const first = task('downloading', { id: 'first-error', fileName: 'first-error.zip' });
    const second = task('downloading', { id: 'second-error', fileName: 'second-error.zip' });
    const firstRequest = deferred<DownloadTask>();
    const secondRequest = deferred<DownloadTask>();
    const retryRequest = deferred<DownloadTask>();
    vi.spyOn(commands, 'pauseDownload')
      .mockReturnValueOnce(firstRequest.promise)
      .mockReturnValueOnce(secondRequest.promise)
      .mockReturnValueOnce(retryRequest.promise);
    renderPage([first, second]);

    const firstArticle = await screen.findByRole('article', { name: 'first-error.zip' });
    const secondArticle = screen.getByRole('article', { name: 'second-error.zip' });
    await userEvent.click(within(firstArticle).getByRole('button', { name: '暂停' }));
    await userEvent.click(within(secondArticle).getByRole('button', { name: '暂停' }));
    act(() => {
      firstRequest.reject(new Error('first failed'));
      secondRequest.reject(new Error('second failed'));
    });

    expect(await within(firstArticle).findByText('下载操作失败，请重试。')).toBeInTheDocument();
    expect(await within(secondArticle).findByText('下载操作失败，请重试。')).toBeInTheDocument();

    await userEvent.click(within(firstArticle).getByRole('button', { name: '暂停' }));
    expect(within(firstArticle).queryByText('下载操作失败，请重试。')).not.toBeInTheDocument();
    expect(within(secondArticle).getByText('下载操作失败，请重试。')).toBeInTheDocument();

    retryRequest.resolve(task('paused', { id: 'first-error', fileName: 'first-error.zip', updatedAt: '2026-07-13T10:00:02.000Z' }));
    await waitFor(() => expect(within(firstArticle).getByRole('button', { name: '继续' })).toBeEnabled());
  });

  it('copies full addresses and paths and uses creation and completion rather than update time', async () => {
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const item = task('completed', {
      resolvedUrl: `https://example.test/${'a'.repeat(500)}?token=abc`,
      destinationPath: `D:\\${'archive'.repeat(50)}\\app.zip`,
      updatedAt: '2026-07-20T10:00:00.000Z',
    });
    renderPage([item, task('paused')]);
    const row = await screen.findByRole('article', { name: item.fileName });
    expect(row.querySelector('time')).toHaveAttribute('datetime', item.completedAt);
    expect(screen.getByRole('article', { name: 'paused.zip' }).querySelector('time')).toHaveAttribute('datetime', item.createdAt);
    expect(within(row).getByText(item.resolvedUrl)).not.toBeVisible();
    await user.click(within(row).getByRole('button', { name: '下载详情' }));
    await user.click(within(row).getByRole('button', { name: '复制地址' }));
    expect(write).toHaveBeenCalledWith(item.resolvedUrl);
    await user.click(within(row).getByRole('button', { name: '复制保存路径' }));
    expect(write).toHaveBeenCalledWith(item.destinationPath);
    write.mockRejectedValueOnce(new Error('denied'));
    await user.click(within(row).getByRole('button', { name: '复制地址' }));
    expect(await within(row).findByText(/复制失败/)).toBeVisible();
  });

  it('starts and caches an alternate source for the same asset without replacing retry', async () => {
    const failed = task('failed');
    const started = task('queued', { id: 'new-transfer', assetId: failed.assetId, sourceId: 'original' });
    const load = vi.mocked(core.invoke).mockResolvedValue([
      { id: 'original', kind: 'original', name: null },
      { id: failed.sourceId, kind: 'mirror', name: failed.sourceName },
    ]);
    const start = vi.spyOn(commands, 'startDownload').mockResolvedValue(started);
    const { client } = renderPage([failed]);
    const row = await screen.findByRole('article', { name: failed.fileName });
    expect(load).not.toHaveBeenCalled();
    await userEvent.click(within(row).getByRole('button', { name: '更换下载源' }));
    const alternative = await within(row).findByRole('button', { name: /从 原始地址 下载/ });
    expect(load).toHaveBeenCalledWith('download_sources', { assetId: failed.assetId });
    expect(within(row).queryByRole('button', { name: /GHProxy/ })).toBeNull();
    await userEvent.click(alternative);
    expect(start).toHaveBeenCalledWith(failed.assetId, 'original');
    await screen.findByRole('article', { name: started.fileName });
    expect(client.getQueryData(downloadsQueryKey)).toEqual(expect.arrayContaining([failed, started]));
    expect(within(row).getByRole('button', { name: '重新下载' })).toBeEnabled();
  });

  it('keeps ordinary retry usable if sources are unavailable and explains integrity failures', async () => {
    vi.mocked(core.invoke).mockRejectedValueOnce({ code: 'asset_not_found' }).mockResolvedValueOnce([]);
    renderPage([task('failed', { errorCode: 'digest_mismatch', errorMessage: 'https://secret.example/?token=private' })]);
    const row = await screen.findByRole('article', { name: 'failed.zip' });
    expect(within(row).getByRole('note')).toHaveTextContent('文件完整性校验失败');
    expect(within(row).getByRole('note')).not.toHaveTextContent('token=private');
    await userEvent.click(within(row).getByRole('button', { name: '更换下载源' }));
    expect(await within(row).findByRole('alert')).toHaveTextContent('找不到此文件');
    await userEvent.click(within(row).getByRole('button', { name: '重试' }));
    expect(await within(row).findByText(/没有其他下载源/)).toBeVisible();
    expect(within(row).getByRole('button', { name: '重新下载' })).toBeEnabled();
  });

  it('searches across history pages, keeps active rows on each page and resets paging on a new search', async () => {
    const history = Array.from({ length: 21 }, (_, i) => task('completed', {
      id: String(i), fileName: `app-${i}.zip`, projectName: i === 0 ? 'Example/Needle' : 'Example/Other',
    }));
    renderPage([...history, task('downloading')]);
    await userEvent.click(await screen.findByRole('button', { name: '下一页' }));
    expect(screen.getByRole('article', { name: 'app-20.zip' })).toBeVisible();
    expect(screen.getByRole('article', { name: 'downloading.zip' })).toBeVisible();
    const search = screen.getByRole('searchbox', { name: '搜索下载' });
    await userEvent.type(search, 'needle');
    expect(screen.getByRole('article', { name: 'app-0.zip' })).toBeVisible();
    expect(screen.getByRole('button', { name: '已完成 1' })).toBeInTheDocument();
    expect(screen.queryByRole('article', { name: 'app-20.zip' })).toBeNull();
    await userEvent.clear(search);
    expect(screen.getByRole('button', { name: '上一页' })).toBeDisabled();
  });

  it('expires idle speed and ETA without a new event, then recovers without announcing unchanged history', async () => {
    const item = task('downloading', { bytesWritten: 0, totalBytes: 4096 });
    const history = task('completed');
    const { client } = renderPage([item, history]);
    const row = await screen.findByRole('article', { name: item.fileName });
    const announcer = screen.getByRole('status', { name: '下载状态更新' });
    expect(announcer).toBeEmptyDOMElement();
    vi.useFakeTimers();
    try {
      vi.advanceTimersByTime(10);
      const progress = { ...item, bytesWritten: 1024, updatedAt: '2026-07-13T10:00:02.000Z' };
      act(() => { client.setQueryData(downloadsQueryKey, [progress, history]); vi.advanceTimersByTime(1); });
      expect(row).toHaveTextContent('1 KB/s · 预计剩余 3 秒');
      act(() => { vi.advanceTimersByTime(500); });
      expect(announcer).toHaveTextContent('downloading.zip: 下载中 25%');
      expect(announcer).not.toHaveTextContent(history.fileName);
      act(() => { vi.advanceTimersByTime(3_100); });
      expect(row).toHaveTextContent('下载停滞');
      expect(row).not.toHaveTextContent('预计剩余');
      expect(screen.getByText(/当前速度/)).toHaveTextContent('0 B/s');
      expect(announcer).not.toHaveTextContent(history.fileName);
      const resumed = { ...progress, bytesWritten: 2048, updatedAt: '2026-07-13T10:00:06.000Z' };
      act(() => { client.setQueryData(downloadsQueryKey, [resumed, history]); vi.advanceTimersByTime(1); });
      expect(row).toHaveTextContent('256 B/s');
      expect(row).not.toHaveTextContent('下载停滞');
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops stale speed on non-advancing and restarted byte counters and never estimates unknown sizes', async () => {
    const item = task('downloading', { bytesWritten: 0, totalBytes: null });
    const { client } = renderPage([item]);
    const row = await screen.findByRole('article', { name: item.fileName });
    const update = (bytesWritten: number, second: number) => {
      act(() => { client.setQueryData(downloadsQueryKey, [{ ...item, bytesWritten, updatedAt: `2026-07-13T10:00:0${second}.000Z` }]); });
    };
    update(1024, 2);
    await waitFor(() => expect(row).toHaveTextContent('1 KB/s'));
    expect(row).not.toHaveTextContent('预计剩余');
    update(1024, 3);
    await waitFor(() => expect(row).toHaveTextContent('0 B/s'));
    update(1536, 4);
    await waitFor(() => expect(row).toHaveTextContent('512 B/s'));
    update(0, 5);
    await waitFor(() => expect(row).toHaveTextContent('0 B/s'));
    update(256, 6);
    await waitFor(() => expect(row).toHaveTextContent('256 B/s'));
  });
});
