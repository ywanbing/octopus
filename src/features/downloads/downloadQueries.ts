import { queryOptions, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { useEffect } from 'react';
import * as commands from '../../lib/commands';
import type { DownloadTask } from '../../models/download';

export const downloadsQueryKey = ['downloads'] as const;

function retainRangeRestartNotice(existing: DownloadTask, changed: DownloadTask): DownloadTask {
  const remainsActive = changed.status === 'downloading' || changed.status === 'paused';
  if (existing.errorCode !== 'range_restarted' || changed.errorCode !== null || !remainsActive) {
    return changed;
  }
  return {
    ...changed,
    errorCode: existing.errorCode,
    errorMessage: existing.errorMessage,
  };
}

export const downloadsQueryOptions = queryOptions({
  queryKey: downloadsQueryKey,
  // Both the reconciliation and event paths preserve unchanged task references.
  // Avoid deep comparisons against unrelated history rows after an insertion.
  structuralSharing: false,
  queryFn: async ({ client }) => {
    const listed = await commands.listDownloads();
    const cached = client.getQueryData<DownloadTask[]>(downloadsQueryKey);
    if (!cached?.length) return listed;

    const cachedById = new Map(cached.map((task) => [task.id, task]));
    const reconciled = listed.map((task) => {
      const cachedTask = cachedById.get(task.id);
      cachedById.delete(task.id);
      if (cachedTask && cachedTask.updatedAt.localeCompare(task.updatedAt) >= 0) return cachedTask;
      return cachedTask ? retainRangeRestartNotice(cachedTask, task) : task;
    });
    reconciled.push(...cachedById.values());
    return reconciled.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  },
});

export type DownloadMergeSource = 'event' | 'snapshot';

export function mergeDownloadTask(
  current: DownloadTask[] | undefined,
  changed: DownloadTask,
  source: DownloadMergeSource = 'event',
): DownloadTask[] {
  const tasks = current ?? [];
  const existingIndex = tasks.findIndex(({ id }) => id === changed.id);
  if (existingIndex >= 0) {
    const existing = tasks[existingIndex];
    if (changed.updatedAt < existing.updatedAt || (source === 'snapshot' && changed.updatedAt === existing.updatedAt)) {
      return tasks;
    }
    const replacement = retainRangeRestartNotice(existing, changed);
    if (existing === replacement || (existing.updatedAt === replacement.updatedAt &&
      (Object.keys(replacement) as Array<keyof DownloadTask>).every(key => existing[key] === replacement[key]))) return tasks;
    const next = tasks.slice();
    next[existingIndex] = replacement;
    return next;
  }

  const next = tasks.slice();
  const index = tasks.findIndex(task => task.createdAt < changed.createdAt);
  next.splice(index < 0 ? tasks.length : index, 0, changed);
  return next;
}

export function activeDownloadCount(tasks: readonly DownloadTask[] | undefined): number {
  return tasks?.reduce(
    (count, task) => count + (task.status === 'downloading' || task.status === 'paused' ? 1 : 0),
    0,
  ) ?? 0;
}

export function downloadSpeedBytesPerSecond(previous: DownloadTask, current: DownloadTask): number {
  const elapsedMilliseconds = Date.parse(current.updatedAt) - Date.parse(previous.updatedAt);
  const bytesWritten = current.bytesWritten - previous.bytesWritten;
  if (!Number.isFinite(elapsedMilliseconds) || elapsedMilliseconds <= 0 || bytesWritten <= 0) return 0;
  return bytesWritten * 1_000 / elapsedMilliseconds;
}

export async function cacheDownloadCommandResult(
  queryClient: QueryClient,
  commandResult: Promise<DownloadTask>,
): Promise<DownloadTask> {
  const task = await commandResult;
  updateCachedDownload(queryClient, task, 'snapshot');
  return task;
}

function updateCachedDownload(client: QueryClient, task: DownloadTask, source: DownloadMergeSource) {
  client.setQueryData<DownloadTask[]>(downloadsQueryKey, current => {
    const updated = mergeDownloadTask(current, task, source);
    return updated === current ? undefined : updated;
  });
}

const subscribers = new Map<QueryClient, number>();
let listenerPromise: Promise<UnlistenFn> | null = null;
let teardownVersion = 0;
let listenerRetryTimer: number | null = null;

function scheduleListenerRetry(): void {
  if (subscribers.size === 0 || listenerRetryTimer !== null) return;
  listenerRetryTimer = window.setTimeout(() => {
    listenerRetryTimer = null;
    if (subscribers.size > 0) void ensureDownloadListener().catch(() => undefined);
  }, 1_000);
}

function ensureDownloadListener(): Promise<UnlistenFn> {
  if (!listenerPromise) {
    listenerPromise = listen<DownloadTask>('download://changed', ({ payload }) => {
      for (const queryClient of subscribers.keys()) {
        updateCachedDownload(queryClient, payload, 'event');
      }
    }).catch((error) => {
      listenerPromise = null;
      scheduleListenerRetry();
      throw error;
    });
  }
  return listenerPromise;
}

function subscribeToDownloadEvents(queryClient: QueryClient): () => void {
  subscribers.set(queryClient, (subscribers.get(queryClient) ?? 0) + 1);
  teardownVersion += 1;
  void ensureDownloadListener().catch(() => undefined);

  return () => {
    const count = subscribers.get(queryClient) ?? 0;
    if (count <= 1) subscribers.delete(queryClient);
    else subscribers.set(queryClient, count - 1);

    const scheduledVersion = ++teardownVersion;
    queueMicrotask(() => {
      if (subscribers.size > 0 || scheduledVersion !== teardownVersion) return;
      if (listenerRetryTimer !== null) {
        window.clearTimeout(listenerRetryTimer);
        listenerRetryTimer = null;
      }
      const pendingListener = listenerPromise;
      if (!pendingListener) return;

      void pendingListener.then((unlisten) => {
        if (subscribers.size > 0 || scheduledVersion !== teardownVersion) return;
        if (listenerPromise === pendingListener) listenerPromise = null;
        unlisten();
      }, () => undefined);
    });
  };
}

export function useDownloadEvents(): void {
  const queryClient = useQueryClient();
  useEffect(() => subscribeToDownloadEvents(queryClient), [queryClient]);
}
