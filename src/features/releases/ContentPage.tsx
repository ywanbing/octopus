import { FullscreenExitOutlined, FullscreenOutlined } from '@ant-design/icons';
import { message, Modal } from 'antd';
import { ExternalLink } from '../../components/ExternalLink';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import type { ProjectView, TimelineEntry } from '../../models/release';
import { useQuery } from '@tanstack/react-query';
import { getRelease } from '../../lib/commands';
import { webUrl } from './ReaderActions';
import { ReleaseArticle } from './ReleaseArticle';
import { ReleaseTimeline, TimelineSplitter } from './ReleaseTimeline';
import './reader.css';

type Props = {
  project: ProjectView | null;
  releases: TimelineEntry[];
  selectedReleaseId: string | null;
  syncing: boolean;
  canceling: boolean;
  onSelectRelease(release: TimelineEntry): void;
  onRetry(): void;
  onCancel(): Promise<void>;
  onConfigureTranslation?: () => void;
  unreadIds?: ReadonlySet<string>;
  onRead?(ids: string[]): void;
  onAddProject?: () => void;
};

export function ContentPage({ project, releases, selectedReleaseId, syncing, canceling, onSelectRelease,
  onRetry, onCancel, onConfigureTranslation, unreadIds, onRead, onAddProject }: Props) {
  const { t, formatDateTime, locale } = useI18n();
  const zh = locale.startsWith('zh');
  const [messageApi, messageContextHolder] = message.useMessage();
  const [modalApi, modalContextHolder] = Modal.useModal();
  const selectedRelease = releases.find((release) => release.id === selectedReleaseId) ?? null;
  const detail = useQuery({
    queryKey: ['releases', project?.id, 'detail', selectedReleaseId],
    enabled: !!selectedRelease && 'assetCount' in selectedRelease,
    queryFn: () => getRelease(selectedReleaseId!),
    staleTime: Infinity,
  });
  const article = selectedRelease && 'originalBody' in selectedRelease ? selectedRelease : detail.data;
  const unread = article && !detail.isError && unreadIds?.has(article.id);
  useEffect(() => {
    if (!article || !unread || !onRead) return;
    const id = article.id;
    let timer: number | undefined;
    const watch = () => {
      window.clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(() => onRead([id]), 1000);
    };
    watch();
    document.addEventListener('visibilitychange', watch);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', watch);
    };
  }, [article?.id, unread, onRead]);
  const timelineId = useId();
  const reader = useRef<HTMLElement>(null);
  const [focused, setFocused] = useState(false);
  const focusLabel = focused ? (zh ? '退出专注模式' : 'Exit focus mode') : (zh ? '专注模式' : 'Focus mode');
  useEffect(() => {
    if (!focused) return;
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('[role="dialog"]')) setFocused(false);
    }
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [focused]);
  const scrollKey = article && `octopus.readerScroll:${article.projectId}:${article.id}`;
  useLayoutEffect(() => {
    const element = reader.current;
    if (!element || !scrollKey) return;
    element.scrollTop = Number(sessionStorage.getItem(scrollKey)) || 0;
    return () => {
      if (element.scrollTop) sessionStorage.setItem(scrollKey, String(element.scrollTop));
      else sessionStorage.removeItem(scrollKey);
    };
  }, [scrollKey]);

  const confirmCancel = () => {
    modalApi.confirm({
      title: t.cancelSyncTitle,
      content: t.cancelSyncDescription,
      okText: t.cancelSync,
      cancelText: t.continueSync,
      okButtonProps: { danger: true },
      async onOk() {
        try {
          await onCancel();
        } catch {
          messageApi.error(t.cancelSyncFailed);
        }
      },
    });
  };

  if (!project) {
    return <section className="content-page content-page--empty" data-testid="content-page">
      <h2>{t.selectProject}</h2>
      <p>{t.selectProjectDescription}</p>
      {onAddProject && <button className="rr-action" type="button" onClick={onAddProject}>{t.addProject}</button>}
    </section>;
  }

  const timelineEmptyMessage = project.syncStatus === 'ready' ? t.noReleases : t.releasesAfterSync;
  const repoUrl = webUrl(project.repoUrl);
  const status = syncing ? 'syncing' : project.syncStatus;
  const problem = status === 'failed' || status === 'blocked' || status === 'retrying';
  const recovery = status === 'blocked'
    ? (zh ? '请检查仓库地址和访问权限，然后重新同步。' : 'Check the repository address and access, then sync again.')
    : status === 'retrying' ? (zh ? '请稍后手动重新同步。' : 'Use Sync now to try again later.') : t.tryAgainLater;

  return <section className={`content-page rr-page${focused ? ' release-reader-focus' : ''}`} data-testid="content-page" aria-label={t.projectReleaseContent}>
    {messageContextHolder}
    {modalContextHolder}
    <header className="project-toolbar">
      <div className="project-toolbar__repository">
        <strong>{project.displayName}</strong>
        {repoUrl && <ExternalLink href={repoUrl}>{repoUrl}</ExternalLink>}
      </div>
      <div className="rr-sync" aria-live="polite">
        <span className="project-toolbar__status" data-status={status}>{t.syncStatus[status]}</span>
        <span>{t.lastSynced(project.lastSuccessAt ? formatDateTime(project.lastSuccessAt) : t.neverSynced)}</span>
      </div>
      {syncing ? <button type="button" disabled={canceling} onClick={confirmCancel}>
        {canceling ? t.cancelingSync : t.cancelSync}
      </button> : <button type="button" onClick={onRetry}>{t.syncNow}</button>}
      <button type="button" className="rr-action" aria-pressed={focused} aria-label={focusLabel} title={focusLabel} onClick={() => setFocused(!focused)}>
        {focused ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
      </button>
    </header>

    {problem ? <div className="project-sync-error" role="alert" data-status={status}>
      <strong>{t.syncStatus[status]}</strong>
      <span>{project.syncMessage?.trim() || recovery}</span>
    </div> : null}

    <div className="release-workspace">
      <ReleaseTimeline key={project.id} id={timelineId} releases={releases} selectedReleaseId={selectedReleaseId}
        onSelectRelease={onSelectRelease} unreadIds={unreadIds} emptyMessage={timelineEmptyMessage} />
      <TimelineSplitter key={`splitter:${project.id}`} controls={timelineId} />
      <article key={scrollKey} ref={reader} className="release-reader" aria-label={t.releaseReader} tabIndex={0}>
        {detail.isError ? <div role="alert">{t.releasesLoadFailed} <button className="rr-action" type="button" onClick={() => void detail.refetch()}>{t.retry}</button></div>
          : article ? <ReleaseArticle release={article} onConfigureTranslation={onConfigureTranslation} />
          : <p className="release-reader__empty">{selectedRelease ? t.loadingReleases : t.readerAfterSync}</p>}
      </article>
    </div>
  </section>;
}
