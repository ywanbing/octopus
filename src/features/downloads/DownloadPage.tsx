import { FolderOpenOutlined, FolderOutlined } from '@ant-design/icons';
import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import * as commands from '../../lib/commands';
import type { DownloadStatus, DownloadTask } from '../../models/download';
import {
  cacheDownloadCommandResult,
  downloadSpeedBytesPerSecond,
  downloadsQueryOptions,
} from './downloadQueries';

type DownloadFilter = 'all' | 'active' | 'completed' | 'failed';
type ControlAction = 'pause' | 'resume' | 'cancel' | 'retry' | 'open';
type ControlVariables = { taskId: string; action: ControlAction };
type TaskSpeedState = { task: DownloadTask; bytesPerSecond: number };

type Props = {
  onNavigateSettings(category: 'downloads'): void;
};

const activeStatuses: Record<DownloadStatus, boolean> = {
  queued: true,
  downloading: true,
  paused: true,
  completed: false,
  failed: false,
  canceled: false,
  interrupted: false,
};
const failedStatuses: Record<DownloadStatus, boolean> = {
  queued: false,
  downloading: false,
  paused: false,
  completed: false,
  failed: true,
  canceled: true,
  interrupted: true,
};
const downloadControlMutationKey = ['download-control'] as const;

function statusFilter(filter: DownloadFilter, task: DownloadTask): boolean {
  switch (filter) {
    case 'all': return true;
    case 'active': return activeStatuses[task.status];
    case 'completed': return task.status === 'completed';
    case 'failed': return failedStatuses[task.status];
  }
}

function percentComplete(task: DownloadTask): number | null {
  if (task.totalBytes === null) return null;
  if (task.totalBytes <= 0) return task.status === 'completed' ? 100 : 0;
  return Math.min(100, Math.max(0, Math.round(task.bytesWritten / task.totalBytes * 100)));
}

function legalActions(status: DownloadStatus): ControlAction[] {
  switch (status) {
    case 'queued': return [];
    case 'downloading': return ['pause', 'cancel'];
    case 'paused': return ['resume', 'cancel'];
    case 'completed': return ['open'];
    case 'failed':
    case 'canceled':
    case 'interrupted':
      return ['retry'];
  }
}

function SelectableValue({ value }: { value: string }) {
  const [expanded, setExpanded] = useState(false);
  return <span
    className="download-task__selectable"
    data-expanded={expanded ? 'true' : undefined}
    title={value}
    aria-label={value}
    tabIndex={0}
    onFocus={() => setExpanded(true)}
    onBlur={() => setExpanded(false)}
  >{value}</span>;
}

export function DownloadPage({ onNavigateSettings }: Props) {
  const { t, locale, formatDateTime, formatNumber } = useI18n();
  const queryClient = useQueryClient();
  const downloadsQuery = useQuery(downloadsQueryOptions);
  const settingsQuery = useQuery({ queryKey: ['settings'], queryFn: commands.getSettings });
  const tasks = downloadsQuery.data ?? [];
  const [filter, setFilter] = useState<DownloadFilter>('all');
  const [folderOpening, setFolderOpening] = useState(false);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [actionErrors, setActionErrors] = useState(() => new Map<string, string>());
  const [announcement, setAnnouncement] = useState('');
  const speedStateByTask = useRef(new Map<string, TaskSpeedState>());
  const pendingAnnouncement = useRef('');
  const announcementTimer = useRef<number | null>(null);
  const lastAnnouncementAt = useRef<number | null>(null);

  const numberFormatter = useMemo(() => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }), [locale]);
  const formatBytes = (bytes: number) => {
    if (bytes < 1024) return `${formatNumber(bytes)} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let value = bytes / 1024;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
      value /= 1024;
      unitIndex += 1;
    }
    return `${numberFormatter.format(value)} ${units[unitIndex]}`;
  };

  const speedState = useMemo(() => {
    const next = new Map(speedStateByTask.current);
    const currentTaskIds = new Set(tasks.map((task) => task.id));
    for (const taskId of next.keys()) {
      if (!currentTaskIds.has(taskId)) next.delete(taskId);
    }
    for (const task of tasks) {
      if (task.status !== 'downloading') {
        next.delete(task.id);
        continue;
      }
      const previous = next.get(task.id);
      if (!previous) {
        next.set(task.id, { task, bytesPerSecond: 0 });
        continue;
      }
      const bytesAdvanced = task.bytesWritten > previous.task.bytesWritten;
      const timestampAdvanced = Date.parse(task.updatedAt) > Date.parse(previous.task.updatedAt);
      if (!bytesAdvanced || !timestampAdvanced) continue;
      const bytesPerSecond = downloadSpeedBytesPerSecond(previous.task, task);
      if (bytesPerSecond > 0) next.set(task.id, { task, bytesPerSecond });
    }
    return {
      byTask: next,
      speeds: new Map([...next].map(([taskId, state]) => [taskId, state.bytesPerSecond])),
    };
  }, [tasks]);

  useEffect(() => {
    speedStateByTask.current = speedState.byTask;
  }, [speedState]);

  const totalSpeed = tasks.reduce((total, task) => total + (speedState.speeds.get(task.id) ?? 0), 0);
  const hasDownloadingTasks = tasks.some((task) => task.status === 'downloading');
  const announcementSummary = tasks.map((task) => {
    const status = `${task.fileName}：${t.downloadStatus[task.status]}`;
    if (task.status !== 'downloading') return status;
    const percent = percentComplete(task);
    const progress = percent === null ? formatBytes(task.bytesWritten) : `${formatNumber(percent)}%`;
    return `${status}，${progress}`;
  }).join('；');
  useEffect(() => {
    pendingAnnouncement.current = announcementSummary;
    const publish = () => {
      setAnnouncement(pendingAnnouncement.current);
      lastAnnouncementAt.current = Date.now();
      announcementTimer.current = null;
    };
    const elapsed = lastAnnouncementAt.current === null
      ? Number.POSITIVE_INFINITY
      : Date.now() - lastAnnouncementAt.current;
    if (elapsed >= 400) {
      if (announcementTimer.current !== null) window.clearTimeout(announcementTimer.current);
      publish();
    } else if (announcementTimer.current === null) {
      announcementTimer.current = window.setTimeout(publish, 400 - elapsed);
    }
  }, [announcementSummary]);
  useEffect(() => () => {
    if (announcementTimer.current !== null) window.clearTimeout(announcementTimer.current);
  }, []);

  const clearActionError = (taskId: string) => setActionErrors((current) => {
    if (!current.has(taskId)) return current;
    const next = new Map(current);
    next.delete(taskId);
    return next;
  });

  const controlMutation = useMutation({
    mutationKey: downloadControlMutationKey,
    mutationFn: async ({ taskId, action }: ControlVariables) => {
      switch (action) {
        case 'pause': return cacheDownloadCommandResult(queryClient, commands.pauseDownload(taskId));
        case 'resume': return cacheDownloadCommandResult(queryClient, commands.resumeDownload(taskId));
        case 'cancel': return cacheDownloadCommandResult(queryClient, commands.cancelDownload(taskId));
        case 'retry': return cacheDownloadCommandResult(queryClient, commands.retryDownload(taskId));
        case 'open':
          await commands.openDownloadFolder(taskId);
          return undefined;
      }
    },
    onMutate: ({ taskId }) => clearActionError(taskId),
    onError: (_error, { taskId }) => setActionErrors((current) => new Map(current).set(taskId, t.downloadActionFailed)),
    onSuccess: (_result, { taskId }) => clearActionError(taskId),
  });
  const pendingTaskIds = new Set(useMutationState<string | null>({
    filters: { mutationKey: downloadControlMutationKey, status: 'pending' },
    select: (mutation) => (mutation.state.variables as ControlVariables | undefined)?.taskId ?? null,
  }).filter((taskId): taskId is string => taskId !== null));

  const counts = {
    all: tasks.length,
    active: tasks.filter((task) => activeStatuses[task.status]).length,
    completed: tasks.filter((task) => task.status === 'completed').length,
    failed: tasks.filter((task) => failedStatuses[task.status]).length,
  };
  const visibleTasks = tasks.filter((task) => statusFilter(filter, task));
  const filters: Array<{ id: DownloadFilter; label: string }> = [
    { id: 'all', label: t.downloadFilterAll(formatNumber(counts.all)) },
    { id: 'active', label: t.downloadFilterActive(formatNumber(counts.active)) },
    { id: 'completed', label: t.downloadFilterCompleted(formatNumber(counts.completed)) },
    { id: 'failed', label: t.downloadFilterFailed(formatNumber(counts.failed)) },
  ];

  const openDownloadsFolder = async () => {
    if (folderOpening) return;
    setFolderOpening(true);
    setFolderError(null);
    try {
      await commands.openDownloadFolder(null);
    } catch {
      setFolderError(t.openDownloadDirectoryFailed);
    } finally {
      setFolderOpening(false);
    }
  };

  return <main className="download-page">
    <header className="download-page__header">
      <div className="download-page__title">
        <h1>{t.downloads}</h1>
        <p>{t.downloadPageDescription}</p>
      </div>
      <button className="download-button download-button--secondary" type="button" disabled={folderOpening} onClick={() => void openDownloadsFolder()}>
        <FolderOpenOutlined aria-hidden="true" />
        <span>{t.openDownloadsFolder}</span>
      </button>
    </header>

    <div className="download-page__directory-area">
      {settingsQuery.isPending && <div className="download-page__directory-state" role="status" aria-label={t.loadingSettings}>
        {t.loadingSettings}
      </div>}
      {settingsQuery.isError && <div className="download-page__directory-state download-page__directory-state--error" role="alert">
        <strong>{t.downloadDirectoryLoadFailed}</strong>
        <button className="download-button download-button--secondary" type="button" disabled={settingsQuery.isFetching} onClick={() => void settingsQuery.refetch()}>
          {settingsQuery.isFetching ? t.loadingSettings : t.retry}
        </button>
      </div>}
      {settingsQuery.isSuccess && <section className="download-page__directory" aria-label={t.downloadDirectory}>
        <FolderOutlined aria-hidden="true" />
        <SelectableValue value={settingsQuery.data.downloadDirectory ?? t.downloadDirectoryUnavailable} />
        <button className="download-button download-button--ghost" type="button" onClick={() => onNavigateSettings('downloads')}>
          {t.changeDownloadLocation}
        </button>
      </section>}
      {folderError && <div className="download-page__action-error" role="alert">{folderError}</div>}
    </div>

    <div className="download-page__filters">
      <div className="download-filter-group" aria-label={t.downloads}>
        {filters.map(({ id, label }) => <button
          key={id}
          className="download-filter"
          type="button"
          aria-pressed={filter === id}
          onClick={() => setFilter(id)}
        >{label}</button>)}
      </div>
      {hasDownloadingTasks && <span className="download-page__speed">
        {t.currentDownloadSpeed} <strong>{formatBytes(totalSpeed)}/s</strong>
      </span>}
    </div>

    <section className="download-task-list" aria-label={t.downloads} aria-busy={downloadsQuery.isFetching}>
      {downloadsQuery.isPending && <div className="download-task-list__state" role="status">{t.loadingDownloads}</div>}
      {downloadsQuery.isError && <div className="download-task-list__state download-task-list__state--error" role="alert">
        <strong>{t.downloadListLoadFailed}</strong>
        <span>{t.downloadListLoadFailedDescription}</span>
        <button className="download-button download-button--secondary" type="button" disabled={downloadsQuery.isFetching} onClick={() => void downloadsQuery.refetch()}>{t.retry}</button>
      </div>}
      {downloadsQuery.isSuccess && tasks.length === 0 && <div className="download-task-list__state">
        <strong>{t.noDownloads}</strong>
        <span>{t.noDownloadsDescription}</span>
      </div>}
      {downloadsQuery.isSuccess && tasks.length > 0 && visibleTasks.length === 0 && <div className="download-task-list__state">
        <strong>{t.noDownloadsForFilter}</strong>
      </div>}
      {visibleTasks.map((task) => {
        const percent = percentComplete(task);
        const pending = pendingTaskIds.has(task.id);
        const actions = legalActions(task.status);
        const showProgress = task.status === 'queued' || task.status === 'downloading' || task.status === 'paused';
        const taskSpeed = speedState.speeds.get(task.id) ?? 0;
        const progressText = percent === null
          ? formatBytes(task.bytesWritten)
          : `${percent}% · ${formatBytes(task.bytesWritten)} / ${formatBytes(task.totalBytes ?? 0)}`;
        const progressWithSpeed = task.status === 'downloading'
          ? `${progressText} · ${formatBytes(taskSpeed)}/s`
          : progressText;
        const progressStyle = percent === null
          ? undefined
          : { '--download-progress': `${percent}%` } as CSSProperties;

        return <article className="download-task" key={task.id} aria-label={task.fileName} aria-busy={pending}>
          <div className="download-task__main">
            <div className="download-task__head">
              <div className="download-task__file">
                <strong title={task.fileName}>{task.fileName}</strong>
                <span>{task.projectName} · {task.releaseTag} · {formatDateTime(task.updatedAt)}</span>
              </div>
              <span className={`download-task__status download-task__status--${task.status}`}>
                <span aria-hidden="true" />
                {t.downloadStatus[task.status]}
              </span>
            </div>

            {showProgress && <div className="download-task__progress-line">
              <div
                className={`download-task__progress${percent === null ? ' download-task__progress--indeterminate' : ''}`}
                role="progressbar"
                aria-label={`${task.fileName} ${t.downloadStatus[task.status]}`}
                aria-valuemin={percent === null ? undefined : 0}
                aria-valuemax={percent === null ? undefined : 100}
                aria-valuenow={percent ?? undefined}
                aria-valuetext={progressWithSpeed}
                style={progressStyle}
              ><span /></div>
              <span className="download-task__progress-text">{progressWithSpeed}</span>
            </div>}

            {task.errorCode === 'range_restarted' && (task.status === 'downloading' || task.status === 'paused') && (
              <div className="download-task__notice" role="note">{t.downloadRangeRestarted}</div>
            )}
            {task.status === 'failed' && <div className="download-task__error" role="alert">
              <strong>{task.errorMessage || t.downloadStatus.failed}</strong>
              <span>{t.downloadErrorRecovery}</span>
            </div>}
            {actionErrors.get(task.id) && <div className="download-task__error" role="alert">{actionErrors.get(task.id)}</div>}

            <dl className="download-task__meta">
              <dt>{t.downloadSourceLabel}</dt>
              <dd><span className={`download-task__source${task.sourceName ? '' : ' download-task__source--original'}`}>
                {task.sourceName || t.originalDownloadSource}
              </span></dd>
              <dt>{t.downloadAddressLabel}</dt>
              <dd><SelectableValue value={task.resolvedUrl} /></dd>
              {task.status === 'completed' && <>
                <dt>{t.downloadDestinationLabel}</dt>
                <dd><SelectableValue value={task.destinationPath} /></dd>
              </>}
            </dl>
          </div>

          {actions.length > 0 && <div className="download-task__actions">
            {actions.map((action) => <button
              key={action}
              className={`download-button ${action === 'cancel' ? 'download-button--danger' : action === 'resume' || action === 'retry' ? 'download-button--primary' : 'download-button--secondary'}`}
              type="button"
              disabled={pending}
              onClick={() => controlMutation.mutate({ taskId: task.id, action })}
            >{action === 'pause' ? t.pauseDownload
              : action === 'resume' ? t.resumeDownload
                : action === 'cancel' ? t.cancel
                  : action === 'retry' ? t.retryDownload
                    : t.openTaskFolder}</button>)}
          </div>}
        </article>;
      })}
    </section>

    <div className="download-page__announcer" role="status" aria-label={t.downloadStatusUpdates} aria-live="polite" aria-atomic="true">
      {announcement}
    </div>
  </main>;
}
