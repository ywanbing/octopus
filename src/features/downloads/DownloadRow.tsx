import { CheckOutlined, CopyOutlined, DownOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { invoke } from '@tauri-apps/api/core';
import { memo, useEffect, useId, useMemo, useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import type { DownloadStatus, DownloadTask } from '../../models/download';
import type { DownloadSource } from '../../models/release';
import { DownloadError } from './DownloadError';
import { percentComplete, remainingTime, useByteFormatter } from './transferProgress';

const controls = {
  queued: [],
  downloading: ['pause', 'cancel'],
  paused: ['resume', 'cancel'],
  completed: ['open'],
  failed: ['retry'],
  canceled: ['retry'],
  interrupted: ['retry'],
} as const;

type Action = (typeof controls)[DownloadStatus][number];
export type ControlVariables = { taskId: string } & (
  | { action: Action }
  | { action: 'switch'; assetId: string; sourceId: string }
);

export const CopyValue = memo(function CopyValue({ label, value, expanded }: { label: string; value: string; expanded?: boolean }) {
  const { locale } = useI18n();
  const zh = locale.startsWith('zh');
  const [feedback, setFeedback] = useState<'copied' | 'failed' | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setFeedback('copied');
    } catch {
      setFeedback('failed');
    }
  };
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 3_000);
    return () => window.clearTimeout(timer);
  }, [feedback]);
  const title = zh ? `复制${label}` : `Copy ${label}`;
  return <div className="download-copy">
    <span className="download-task__selectable" title={value} tabIndex={0} data-expanded={expanded || undefined}>{value}</span>
    <button type="button" className="download-button download-button--ghost" onClick={() => void copy()} aria-label={title} title={title}>
      {feedback === 'copied' ? <CheckOutlined aria-hidden /> : <CopyOutlined aria-hidden />}
    </button>
    {feedback && <span className={feedback === 'copied' ? 'download-page__announcer' : 'download-copy__error'} role="status">
      {feedback === 'copied' ? (zh ? '已复制' : 'Copied') : (zh ? '复制失败，请选中文本手动复制。' : 'Copy failed. Select the text and copy it manually.')}
    </span>}
  </div>;
});

function AlternateSources({ task, pending, run }: Pick<RowProps, 'task' | 'pending' | 'run'>) {
  const { locale, t } = useI18n();
  const zh = locale.startsWith('zh');
  const { assetId } = task;
  const query = useQuery({
    queryKey: ['download-sources', assetId],
    queryFn: () => invoke<DownloadSource[]>('download_sources', { assetId }),
    retry: false,
  });
  if (query.isFetching) return <span role="status">{zh ? '正在加载下载源…' : 'Loading sources…'}</span>;
  if (query.isError) return <>
    <DownloadError error={query.error} fallback={zh ? '无法加载下载源。' : 'Could not load sources.'} />
    <button type="button" className="download-button download-button--secondary" onClick={() => void query.refetch()}>{t.retry}</button>
  </>;
  const alternatives = query.data?.filter(source => source.id !== task.sourceId);
  if (!alternatives?.length) return <span>{zh ? '没有其他下载源，可使用原下载源重新下载。' : 'No other sources available. Retry with the current source.'}</span>;
  return <>
    <span>{zh ? '选择下载源以重新下载' : 'Download again from'}</span>
    {alternatives.map(source => {
      const label = source.kind === 'original' ? t.originalDownloadSource : source.name || source.id;
      return <button type="button" key={source.id} className="download-button download-button--secondary" disabled={pending}
        aria-label={t.downloadFrom(task.fileName, label)}
        onClick={() => run({ action: 'switch', taskId: task.id, assetId, sourceId: source.id })}>{label}</button>;
    })}
  </>;
}

type RowProps = {
  task: DownloadTask;
  speed: number;
  stalled: boolean;
  pending: boolean;
  result?: { error: unknown } | { queued: true };
  run(variables: ControlVariables): void;
};

export const DownloadRow = memo(function DownloadRow({ task, speed, stalled, pending, result, run }: RowProps) {
  const { t, locale, formatDateTime } = useI18n();
  const zh = locale.startsWith('zh');
  const formatBytes = useByteFormatter();
  const [details, setDetails] = useState(false);
  const [sources, setSources] = useState(false);
  const detailsId = useId();
  const sourcesId = useId();
  const actions: readonly Action[] = controls[task.status];
  const retryable = actions.includes('retry');
  const canSwitch = retryable && Boolean(task.assetId);
  const downloading = task.status === 'downloading';
  const active = downloading || task.status === 'paused' || task.status === 'queued';
  const percent = percentComplete(task);
  const eta = remainingTime(task, speed, zh);
  const size = formatBytes(task.bytesWritten);
  const progress = percent === null || task.totalBytes === null ? size : `${percent}% · ${size} / ${formatBytes(task.totalBytes)}`;
  const stats = downloading ? `${progress} · ${formatBytes(speed)}/s${eta && ` · ${eta}`}` : progress;
  const source = task.sourceName || (task.sourceKind === 'mirror' ? task.sourceId : t.originalDownloadSource);
  const metadata = `${task.projectName} · ${task.releaseTag} · ${source}`;
  const completed = task.status === 'completed' && task.completedAt;
  const date = completed || task.createdAt;
  const label = completed ? (zh ? '完成' : 'Completed') : (zh ? '创建' : 'Created');
  const dateText = useMemo(() => formatDateTime(date), [date, formatDateTime]);
  const labels = { pause: t.pauseDownload, resume: t.resumeDownload, cancel: t.cancel, retry: t.retryDownload, open: t.openTaskFolder };
  const detailsLabel = zh ? '下载详情' : 'Download details';

  return <article className="download-task" aria-label={task.fileName} aria-busy={pending}>
    <div className="download-task__main">
      <div className="download-task__head">
        <div className="download-task__file">
          <strong title={task.fileName}>{task.fileName}</strong>
          <span title={metadata}>{metadata}</span>
        </div>
        <div className="download-task__stamp">
          <span className={`download-task__status download-task__status--${stalled ? 'paused' : task.status}`}>
            <span aria-hidden="true" />{stalled ? (zh ? '下载停滞' : 'Stalled') : t.downloadStatus[task.status]}
          </span>
          <time dateTime={date}>{label} {dateText}</time>
        </div>
      </div>
      {active && <div className="download-task__progress-line">
        <div className={`download-task__progress${percent === null && downloading && !stalled ? ' download-task__progress--indeterminate' : ''}`}
          role="progressbar" aria-label={`${task.fileName} ${t.downloadStatus[task.status]}`}
          aria-valuenow={percent ?? undefined} aria-valuetext={stats}>
          <span style={percent === null ? undefined : { width: `${percent}%` }} />
        </div>
        <span className="download-task__progress-text">{stats}</span>
      </div>}
    </div>

    <div className="download-task__actions">
      {actions.map(action => <button key={action} type="button" disabled={pending}
        className={`download-button download-button--${action === 'cancel' ? 'danger' : action === 'resume' ? 'primary' : 'secondary'}`}
        onClick={() => run({ taskId: task.id, action })}>{labels[action]}</button>)}
      {canSwitch && <button type="button" className="download-button download-button--secondary" disabled={pending}
        aria-expanded={sources} aria-controls={sourcesId} onClick={() => setSources(!sources)}>{zh ? '更换下载源' : 'Change source'}</button>}
      <button type="button" className="download-button download-button--ghost download-task__toggle" aria-label={detailsLabel} title={detailsLabel}
        aria-expanded={details} aria-controls={detailsId} onClick={() => setDetails(!details)}><DownOutlined aria-hidden /></button>
    </div>

    {task.errorCode === 'range_restarted' && (downloading || task.status === 'paused') &&
      <div className="download-task__notice" role="note">{t.downloadRangeRestarted}</div>}
    {(task.status === 'failed' || (task.status === 'interrupted' && (task.errorCode || task.errorMessage))) &&
      <DownloadError history error={{ code: task.errorCode, message: task.errorMessage }} fallback={canSwitch
        ? (zh ? '请重新下载或更换下载源。' : 'Retry the download or change source.') : t.downloadErrorRecovery} />}
    {canSwitch && sources && <div id={sourcesId} className="download-task__sources" role="group" aria-label={t.downloadSources}>
      <AlternateSources task={task} pending={pending} run={run} />
    </div>}
    {result && ('error' in result
      ? <DownloadError error={result.error} fallback={task.status === 'completed' ? t.openDownloadDirectoryFailed : t.downloadActionFailed} />
      : retryable && <span className="download-task__queued" role="status">{t.downloadQueued}</span>)}
    <dl className="download-task__meta" hidden={!details} id={detailsId}>
      <dt>{t.downloadSourceLabel}</dt><dd>{metadata}</dd>
      {details && completed && <><dt>{zh ? '创建' : 'Created'}</dt><dd><time dateTime={task.createdAt}>{formatDateTime(task.createdAt)}</time></dd></>}
      {!active && <><dt>{zh ? '已下载' : 'Downloaded'}</dt><dd>{size}</dd></>}
      <dt>{t.downloadAddressLabel}</dt><dd><CopyValue label={t.downloadAddressLabel} value={task.resolvedUrl} expanded /></dd>
      <dt>{t.downloadDestinationLabel}</dt><dd><CopyValue label={zh ? '保存路径' : 'path'} value={task.destinationPath} expanded /></dd>
    </dl>
  </article>;
});
