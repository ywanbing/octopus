import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n/I18nProvider';
import * as commands from '../../lib/commands';
import type { DownloadStatus, DownloadTask } from '../../models/download';
import { downloadsQueryKey } from './downloadQueries';
import { DownloadPage } from './DownloadPage';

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

function renderPage(tasks: DownloadTask[], onNavigateSettings = vi.fn()) {
  vi.spyOn(commands, 'listDownloads').mockResolvedValue(tasks);
  vi.spyOn(commands, 'getSettings').mockResolvedValue(settings);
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

    await userEvent.click(screen.getByRole('button', { name: '修改位置' }));
    expect(navigate).toHaveBeenCalledWith('downloads');

    await userEvent.click(screen.getByRole('button', { name: '打开下载文件夹' }));
    expect(openFolder).toHaveBeenCalledWith(null);
    expect(await screen.findByRole('alert')).toHaveTextContent('无法打开下载文件夹，请重试。');
  });

  it('renders all seven backend statuses with only their legal actions', async () => {
    const tasks = (['queued', 'downloading', 'paused', 'completed', 'failed', 'canceled', 'interrupted'] as const).map((status) => task(status));
    renderPage(tasks);

    await screen.findByRole('article', { name: 'queued.zip' });
    const queued = screen.getByRole('article', { name: 'queued.zip' });
    expect(queued).toHaveTextContent('排队中');
    expect(within(queued).queryByRole('button')).not.toBeInTheDocument();

    const downloading = screen.getByRole('article', { name: 'downloading.zip' });
    expect(downloading).toHaveTextContent('下载中');
    expect(within(downloading).getAllByRole('button').map((button) => button.textContent)).toEqual(['暂停', '取消']);

    const paused = screen.getByRole('article', { name: 'paused.zip' });
    expect(paused).toHaveTextContent('已暂停');
    expect(within(paused).getAllByRole('button').map((button) => button.textContent)).toEqual(['继续', '取消']);

    const completed = screen.getByRole('article', { name: 'completed.zip' });
    expect(completed).toHaveTextContent('已完成');
    expect(within(completed).getByRole('button', { name: '打开文件夹' })).toBeInTheDocument();

    for (const [status, label] of [['failed', '下载失败'], ['canceled', '已取消'], ['interrupted', '已中断']] as const) {
      const article = screen.getByRole('article', { name: `${status}.zip` });
      expect(article).toHaveTextContent(label);
      expect(within(article).getByRole('button', { name: '重新下载' })).toBeInTheDocument();
    }
    expect(screen.getByRole('article', { name: 'failed.zip' })).toHaveTextContent('镜像返回 HTTP 502');
    expect(screen.getByRole('article', { name: 'failed.zip' })).toHaveTextContent('请重新下载，或在项目页选择其他下载源。');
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
    expect(within(screen.getByRole('article', { name: 'failed.zip' })).queryByRole('button')).not.toBeInTheDocument();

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
    const completedPath = within(completed).getByText('C:\\Users\\octopus\\Downloads\\completed.zip');
    expect(completedPath).toHaveAttribute('title', 'C:\\Users\\octopus\\Downloads\\completed.zip');
    expect(completedPath).toHaveClass('download-task__selectable');

    await userEvent.click(screen.getByRole('button', { name: '失败与取消 3' }));
    expect(screen.getAllByRole('article')).toHaveLength(3);
    const fullUrl = within(screen.getByRole('article', { name: 'failed.zip' })).getByText('https://downloads.example.test/releases/failed.zip?token=complete-value');
    expect(fullUrl).toHaveAttribute('title', 'https://downloads.example.test/releases/failed.zip?token=complete-value');
    expect(fullUrl).toHaveClass('download-task__selectable');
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
});
