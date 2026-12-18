import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { StrictMode, createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DownloadTask } from '../../models/download';

const eventBridge = vi.hoisted(() => ({
  handler: undefined as ((event: { payload: DownloadTask }) => void) | undefined,
  listen: vi.fn(),
  unlisten: vi.fn(),
}));
const { listDownloadsMock } = vi.hoisted(() => ({
  listDownloadsMock: vi.fn(),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: eventBridge.listen,
}));
vi.mock('../../lib/commands', () => ({
  listDownloads: listDownloadsMock,
}));

import {
  activeDownloadCount,
  cacheDownloadCommandResult,
  downloadsQueryKey,
  downloadsQueryOptions,
  downloadSpeedBytesPerSecond,
  mergeDownloadTask,
  useDownloadEvents,
} from './downloadQueries';

function task(overrides: Partial<DownloadTask> = {}): DownloadTask {
  return {
    id: 'task-1',
    assetId: 'asset-1',
    projectName: 'owner/repo',
    releaseTag: 'v1.0.0',
    fileName: 'octopus.zip',
    sourceId: 'source-1',
    sourceKind: 'github',
    sourceName: null,
    resolvedUrl: 'https://example.test/octopus.zip',
    destinationPath: 'C:\\Downloads\\octopus.zip',
    temporaryPath: 'C:\\Downloads\\.octopus.zip.part',
    status: 'queued',
    bytesWritten: 0,
    totalBytes: 1024,
    errorCode: null,
    errorMessage: null,
    createdAt: '2026-07-13T10:00:00.000Z',
    updatedAt: '2026-07-13T10:00:00.000Z',
    completedAt: null,
    ...overrides,
  };
}

function createClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

function wrapper(client: QueryClient, strict = false) {
  return function Wrapper({ children }: { children: ReactNode }) {
    const content = createElement(QueryClientProvider, { client }, children);
    return strict ? createElement(StrictMode, null, content) : content;
  };
}

beforeEach(() => {
  eventBridge.handler = undefined;
  eventBridge.listen.mockReset();
  eventBridge.unlisten.mockReset();
  eventBridge.listen.mockImplementation((_eventName, handler) => {
    eventBridge.handler = handler;
    return Promise.resolve(eventBridge.unlisten);
  });
  listDownloadsMock.mockReset();
});

describe('downloads query', () => {
  it('loads the initial snapshot with listDownloads and does not poll', async () => {
    const initial = [task()];
    listDownloadsMock.mockResolvedValueOnce(initial);
    const client = createClient();

    await expect(client.fetchQuery(downloadsQueryOptions)).resolves.toEqual(initial);
    expect(listDownloadsMock).toHaveBeenCalledOnce();
    expect(downloadsQueryKey).toEqual(['downloads']);
    expect(downloadsQueryOptions).not.toHaveProperty('refetchInterval');
  });

  it('preserves a newer event snapshot when the initial list resolves later', async () => {
    let resolveList!: (tasks: DownloadTask[]) => void;
    listDownloadsMock.mockReturnValueOnce(new Promise<DownloadTask[]>((resolve) => {
      resolveList = resolve;
    }));
    const client = createClient();
    const view = renderHook(() => useDownloadEvents(), { wrapper: wrapper(client) });
    await waitFor(() => expect(eventBridge.listen).toHaveBeenCalledOnce());

    const query = client.fetchQuery(downloadsQueryOptions);
    const changed = task({ status: 'downloading', bytesWritten: 20, updatedAt: '2026-07-13T10:00:01.000Z' });
    act(() => eventBridge.handler?.({ payload: changed }));
    resolveList([task({ status: 'queued', updatedAt: '2026-07-13T10:00:00.000Z' })]);

    await expect(query).resolves.toEqual([changed]);
    expect(client.getQueryData(downloadsQueryKey)).toEqual([changed]);
    view.unmount();
    await waitFor(() => expect(eventBridge.unlisten).toHaveBeenCalledOnce());
  });
});

describe('download snapshot merging', () => {
  it('replaces an existing task by id without duplicating it', () => {
    const existing = task({ status: 'downloading', bytesWritten: 10 });
    const changed = task({
      status: 'downloading',
      bytesWritten: 20,
      errorCode: 'range_restarted',
      errorMessage: 'server ignored Range; download restarted from zero',
    });

    expect(mergeDownloadTask([existing], changed)).toEqual([changed]);
    expect(mergeDownloadTask([existing], changed)[0]).toMatchObject({
      errorCode: 'range_restarted',
      errorMessage: 'server ignored Range; download restarted from zero',
    });
  });

  it('retains a range restart notice across later downloading progress snapshots', () => {
    const restarted = task({
      status: 'downloading',
      bytesWritten: 0,
      errorCode: 'range_restarted',
      errorMessage: 'server ignored Range; download restarted from zero',
      updatedAt: '2026-07-13T10:00:01.000Z',
    });
    const progress = task({
      status: 'downloading',
      bytesWritten: 20,
      errorCode: null,
      errorMessage: null,
      updatedAt: '2026-07-13T10:00:02.000Z',
    });

    expect(mergeDownloadTask([restarted], progress)[0]).toMatchObject({
      bytesWritten: 20,
      errorCode: 'range_restarted',
      errorMessage: 'server ignored Range; download restarted from zero',
    });
  });

  it('inserts new tasks in createdAt descending order', () => {
    const middle = task({ id: 'middle', createdAt: '2026-07-13T10:00:00.000Z' });
    const newest = task({ id: 'newest', createdAt: '2026-07-13T11:00:00.000Z' });
    const oldest = task({ id: 'oldest', createdAt: '2026-07-13T09:00:00.000Z' });

    expect(mergeDownloadTask([middle, oldest], newest).map(({ id }) => id)).toEqual([
      'newest',
      'middle',
      'oldest',
    ]);
  });

  it('rejects an event older than the cached snapshot without status ranking', () => {
    const cached = task({
      status: 'paused',
      bytesWritten: 20,
      updatedAt: '2026-07-13T10:00:01.000Z',
    });
    const staleEvent = task({
      status: 'downloading',
      bytesWritten: 10,
      updatedAt: '2026-07-13T10:00:00.000Z',
    });

    expect(mergeDownloadTask([cached], staleEvent)).toEqual([cached]);
  });

  it('leaves history untouched for stale or replayed events and shares unchanged rows', () => {
    const transfer = task({ status: 'downloading', bytesWritten: 42 });
    const history = task({ id: 'old', status: 'completed' });
    const current = [transfer, history];
    expect(mergeDownloadTask(current, { ...transfer })).toBe(current);
    expect(mergeDownloadTask(current, { ...transfer, updatedAt: '2026-07-12T10:00:00.000Z' })).toBe(current);
    const next = mergeDownloadTask(current, { ...transfer, bytesWritten: 77 });
    expect(next[0].bytesWritten).toBe(77);
    expect(current[0].bytesWritten).toBe(42);
    expect(next[1]).toBe(history);
  });
});

describe('download event lifecycle', () => {
  it('uses one app-lifecycle listener to merge event updates and unlistens on unmount', async () => {
    const client = createClient();
    const existing = task({ status: 'downloading', bytesWritten: 10 });
    client.setQueryData(downloadsQueryKey, [existing]);
    const view = renderHook(() => useDownloadEvents(), { wrapper: wrapper(client) });

    await waitFor(() => expect(eventBridge.listen).toHaveBeenCalledOnce());
    expect(eventBridge.listen).toHaveBeenCalledWith('download://changed', expect.any(Function));

    const changed = task({ status: 'paused', bytesWritten: 20 });
    act(() => eventBridge.handler?.({ payload: changed }));
    expect(client.getQueryData(downloadsQueryKey)).toEqual([changed]);

    const newest = task({ id: 'task-2', createdAt: '2026-07-13T11:00:00.000Z' });
    act(() => eventBridge.handler?.({ payload: newest }));
    expect((client.getQueryData<DownloadTask[]>(downloadsQueryKey) ?? []).map(({ id }) => id)).toEqual([
      'task-2',
      'task-1',
    ]);

    view.unmount();
    await waitFor(() => expect(eventBridge.unlisten).toHaveBeenCalledOnce());
  });

  it('does not leave duplicate listeners under React Strict Mode', async () => {
    const client = createClient();
    const view = renderHook(() => useDownloadEvents(), { wrapper: wrapper(client, true) });

    await waitFor(() => expect(eventBridge.listen).toHaveBeenCalledOnce());
    expect(eventBridge.unlisten).not.toHaveBeenCalled();

    view.unmount();
    await waitFor(() => expect(eventBridge.unlisten).toHaveBeenCalledOnce());
  });

  it('retries a transient listener registration failure while the app remains mounted', async () => {
    vi.useFakeTimers();
    eventBridge.listen
      .mockRejectedValueOnce(new Error('listener unavailable'))
      .mockImplementationOnce((_eventName, handler) => {
        eventBridge.handler = handler;
        return Promise.resolve(eventBridge.unlisten);
      });
    const client = createClient();
    const view = renderHook(() => useDownloadEvents(), { wrapper: wrapper(client) });

    await act(async () => {
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(eventBridge.listen).toHaveBeenCalledTimes(2);

    view.unmount();
    await act(async () => {
      vi.runAllTicks();
      await Promise.resolve();
    });
    expect(eventBridge.unlisten).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });
});

describe('download command cache bridge', () => {
  it('writes a successful command result immediately and event replay remains idempotent', async () => {
    const client = createClient();
    const result = task({ status: 'paused', bytesWritten: 20 });

    await expect(cacheDownloadCommandResult(client, Promise.resolve(result))).resolves.toEqual(result);

    expect(client.getQueryData(downloadsQueryKey)).toEqual([result]);

    client.setQueryData<DownloadTask[]>(downloadsQueryKey, (current) => mergeDownloadTask(current, result));
    expect(client.getQueryData(downloadsQueryKey)).toEqual([result]);
  });

  it.each([
    ['downloading at the same timestamp', 'downloading', '2026-07-13T10:00:00.000Z'],
    ['completed at a later timestamp', 'completed', '2026-07-13T10:00:01.000Z'],
  ] as const)('does not let a late queued command result overwrite an event that is %s', async (_case, status, updatedAt) => {
    let resolveCommand!: (result: DownloadTask) => void;
    const commandResult = new Promise<DownloadTask>((resolve) => {
      resolveCommand = resolve;
    });
    const client = createClient();
    const command = cacheDownloadCommandResult(client, commandResult);
    const eventTask = task({ status, updatedAt });

    client.setQueryData<DownloadTask[]>(downloadsQueryKey, (current) => mergeDownloadTask(current, eventTask));
    resolveCommand(task({ status: 'queued', updatedAt: '2026-07-13T10:00:00.000Z' }));
    await command;

    expect(client.getQueryData(downloadsQueryKey)).toEqual([eventTask]);
  });
});

describe('active download count', () => {
  it('counts only downloading and paused tasks', () => {
    const tasks: DownloadTask[] = [
      task({ id: 'queued', status: 'queued' }),
      task({ id: 'downloading', status: 'downloading' }),
      task({ id: 'paused', status: 'paused' }),
      task({ id: 'completed', status: 'completed' }),
      task({ id: 'failed', status: 'failed' }),
      task({ id: 'canceled', status: 'canceled' }),
      task({ id: 'interrupted', status: 'interrupted' }),
    ];

    expect(activeDownloadCount(tasks)).toBe(2);
  });
});

describe('download speed', () => {
  it('calculates bytes per second from adjacent complete snapshots', () => {
    const previous = task({ bytesWritten: 100, updatedAt: '2026-07-13T10:00:00.000Z' });
    const current = task({ bytesWritten: 1_124, updatedAt: '2026-07-13T10:00:00.500Z' });

    expect(downloadSpeedBytesPerSecond(previous, current)).toBe(2_048);
  });

  it('returns zero when time does not advance or bytes move backwards', () => {
    const previous = task({ bytesWritten: 100, updatedAt: '2026-07-13T10:00:00.500Z' });

    expect(downloadSpeedBytesPerSecond(
      previous,
      task({ bytesWritten: 200, updatedAt: '2026-07-13T10:00:00.500Z' }),
    )).toBe(0);
    expect(downloadSpeedBytesPerSecond(
      previous,
      task({ bytesWritten: 50, updatedAt: '2026-07-13T10:00:01.000Z' }),
    )).toBe(0);
  });
});
