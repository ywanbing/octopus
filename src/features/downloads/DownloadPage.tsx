import { FolderOpenOutlined, FolderOutlined, SearchOutlined } from '@ant-design/icons';
import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import * as commands from '../../lib/commands';
import type { DownloadTask } from '../../models/download';
import { DownloadError } from './DownloadError';
import { CopyValue, DownloadRow, type ControlVariables } from './DownloadRow';
import { DownloadAnnouncements, useByteFormatter, useTransferRates } from './transferProgress';
import {
  cacheDownloadCommandResult,
  downloadsQueryOptions,
} from './downloadQueries';
import './downloads.css';

type DownloadFilter = 'all' | 'active' | 'completed' | 'failed';
type ControlResult = { error: unknown } | { queued: true };
const historyPageSize = 20;
const emptyTasks: DownloadTask[] = [];
const searchIndex = new WeakMap<DownloadTask, string>();

type Props = {
  onNavigateSettings(category: 'downloads'): void;
};

function matches(task: DownloadTask, term: string) {
  if (!term) return true;
  let fields = searchIndex.get(task);
  if (!fields) {
    fields = [task.fileName, task.projectName, task.releaseTag, task.sourceName, task.sourceKind,
      task.resolvedUrl, task.destinationPath].join('\n').toLowerCase();
    searchIndex.set(task, fields);
  }
  return fields.includes(term);
}

const downloadControlMutationKey = ['download-control'] as const;

export function DownloadPage({ onNavigateSettings }: Props) {
  const { t, locale } = useI18n();
  const zh = locale.startsWith('zh');
  const formatBytes = useByteFormatter();
  const queryClient = useQueryClient();
  const downloadsQuery = useQuery(downloadsQueryOptions);
  const settingsQuery = useQuery({ queryKey: ['settings'], queryFn: commands.getSettings });
  const tasks = downloadsQuery.data ?? emptyTasks;
  const [filter, setFilter] = useState<DownloadFilter>('all');
  const [folderOpening, setFolderOpening] = useState(false);
  const [folderError, setFolderError] = useState<{ error: unknown } | null>(null);
  const [results, setResults] = useState(() => new Map<string, ControlResult>());
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const list = useRef<HTMLElement>(null);
  const changePage = (next: number) => {
    setPage(next);
    if (list.current) list.current.scrollTop = 0;
  };
  const downloading = useMemo(() => tasks.filter(task => task.status === 'downloading'), [tasks]);
  const rates = useTransferRates(downloading);
  const term = search.trim().toLowerCase();
  const { counts, visibleTasks, currentPage, pages } = useMemo(() => {
    const counts = { all: 0, active: 0, completed: 0, failed: 0 };
    const active: DownloadTask[] = [];
    let historyCount = 0;
    const start = (page - 1) * historyPageSize;
    const history: DownloadTask[] = [];
    for (const task of tasks) {
      if (!matches(task, term)) continue;
      const category = task.status === 'completed' ? 'completed'
        : task.status === 'queued' || task.status === 'downloading' || task.status === 'paused' ? 'active' : 'failed';
      counts.all++;
      counts[category]++;
      if (filter !== 'all' && category !== filter) continue;
      if (category === 'active') active.push(task);
      else if (historyCount++ >= start && history.length < historyPageSize) history.push(task);
    }
    const pages = Math.max(1, Math.ceil(historyCount / historyPageSize));
    const currentPage = Math.min(page, pages);
    return { counts, visibleTasks: active.concat(history), currentPage, pages };
  }, [tasks, term, filter, page]);
  if (page !== currentPage) setPage(currentPage);
  const formatNumber = useMemo(() => new Intl.NumberFormat(locale).format, [locale]);

  const clearResult = (taskId: string) => setResults((current) => {
    if (!current.has(taskId)) return current;
    const next = new Map(current);
    next.delete(taskId);
    return next;
  });

  const controlMutation = useMutation({
    mutationKey: downloadControlMutationKey,
    mutationFn: async (variables: ControlVariables) => {
      const { taskId, action } = variables;
      switch (action) {
        case 'pause': return cacheDownloadCommandResult(queryClient, commands.pauseDownload(taskId));
        case 'resume': return cacheDownloadCommandResult(queryClient, commands.resumeDownload(taskId));
        case 'cancel': return cacheDownloadCommandResult(queryClient, commands.cancelDownload(taskId));
        case 'retry': return cacheDownloadCommandResult(queryClient, commands.retryDownload(taskId));
        case 'switch': return cacheDownloadCommandResult(queryClient, commands.startDownload(variables.assetId, variables.sourceId));
        case 'open':
          await commands.openDownloadFolder(taskId);
          return undefined;
      }
    },
    onMutate: ({ taskId }) => clearResult(taskId),
    onError: (error, { taskId }) => setResults(current => new Map(current).set(taskId, { error })),
    onSuccess: (result, { taskId, action }) => {
      if ((action === 'retry' || action === 'switch') && result?.id !== taskId) {
        setResults(current => new Map(current).set(taskId, { queued: true }));
      }
    },
  });
  const pendingTaskIds = new Set(useMutationState<string | null>({
    filters: { mutationKey: downloadControlMutationKey, status: 'pending' },
    select: (mutation) => (mutation.state.variables as ControlVariables | undefined)?.taskId ?? null,
  }).filter((taskId): taskId is string => taskId !== null));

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
    } catch (error) {
      setFolderError({ error });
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
        <DownloadError error={settingsQuery.error} fallback={t.downloadDirectoryLoadFailed} history />
        <button className="download-button download-button--secondary" type="button" disabled={settingsQuery.isFetching} onClick={() => void settingsQuery.refetch()}>
          {settingsQuery.isFetching ? t.loadingSettings : t.retry}
        </button>
      </div>}
      {settingsQuery.isSuccess && <section className="download-page__directory" aria-label={t.downloadDirectory}>
        <FolderOutlined aria-hidden="true" />
        {settingsQuery.data.downloadDirectory
          ? <CopyValue value={settingsQuery.data.downloadDirectory} label={t.downloadDirectory} />
          : <span>{t.downloadDirectoryUnavailable}</span>}
        <button className="download-button download-button--ghost" type="button" onClick={() => onNavigateSettings('downloads')}>
          {t.changeDownloadLocation}
        </button>
      </section>}
      {folderError && <DownloadError error={folderError.error} fallback={t.openDownloadDirectoryFailed} />}
    </div>

    <div className="download-page__filters">
      <div className="download-filter-group" role="group" aria-label={t.downloads}>
        {filters.map(({ id, label }) => <button
          key={id}
          className="download-filter"
          type="button"
          aria-pressed={filter === id}
          onClick={() => { setFilter(id); changePage(1); }}
        >{label}</button>)}
      </div>
      <label className="download-search">
        <SearchOutlined aria-hidden />
        <input type="search" value={search} aria-label={zh ? '搜索下载' : 'Search downloads'}
          placeholder={zh ? '搜索文件、项目或路径' : 'File, project or path'}
          onChange={event => { setSearch(event.target.value); changePage(1); }} />
      </label>
      {downloading.length > 0 && <span className="download-page__speed">
        {t.currentDownloadSpeed} <strong>{formatBytes(rates.total)}/s</strong>
      </span>}
    </div>

    <section ref={list} className="download-task-list" aria-label={t.downloads} aria-busy={downloadsQuery.isFetching}>
      {downloadsQuery.isPending && <div className="download-task-list__state" role="status">{t.loadingDownloads}</div>}
      {downloadsQuery.isError && <div className="download-task-list__state download-task-list__state--error">
        <strong>{t.downloadListLoadFailed}</strong>
        <DownloadError error={downloadsQuery.error} fallback={t.downloadListLoadFailedDescription} />
        <button className="download-button download-button--secondary" type="button" disabled={downloadsQuery.isFetching} onClick={() => void downloadsQuery.refetch()}>{t.retry}</button>
      </div>}
      {downloadsQuery.isSuccess && tasks.length === 0 && <div className="download-task-list__state">
        <strong>{t.noDownloads}</strong>
        <span>{t.noDownloadsDescription}</span>
      </div>}
      {downloadsQuery.isSuccess && tasks.length > 0 && visibleTasks.length === 0 && <div className="download-task-list__state">
        <strong>{t.noDownloadsForFilter}</strong>
        {term && <button type="button" className="download-button download-button--secondary" onClick={() => { setSearch(''); changePage(1); }}>
          {zh ? '清除搜索' : 'Clear search'}
        </button>}
      </div>}
      {visibleTasks.map((task) => {
        const sample = rates.samples.get(task.id);
        return <DownloadRow key={task.id} task={task} speed={sample?.speed ?? 0} stalled={sample?.stalled ?? false}
          pending={pendingTaskIds.has(task.id)} result={results.get(task.id)} run={controlMutation.mutate} />;
      })}
    </section>

    {pages > 1 && <nav className="download-pagination" aria-label={zh ? '下载历史' : 'Download history'}>
      <button type="button" className="download-button download-button--ghost" disabled={currentPage === 1}
        onClick={() => changePage(currentPage - 1)}>{zh ? '上一页' : 'Previous'}</button>
      <span>{zh ? '历史记录' : 'History'} · {formatNumber(currentPage)} / {formatNumber(pages)}</span>
      <button type="button" className="download-button download-button--ghost" disabled={currentPage === pages}
        onClick={() => changePage(currentPage + 1)}>{zh ? '下一页' : 'Next'}</button>
    </nav>}
    <DownloadAnnouncements tasks={downloadsQuery.data} samples={rates.samples} />
  </main>;
}
