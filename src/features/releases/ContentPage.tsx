import { useMutation, useQueryClient } from '@tanstack/react-query';
import { message, Modal } from 'antd';
import { openUrl } from '@tauri-apps/plugin-opener';
import { isTauri } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';
import { cacheDownloadCommandResult } from '../downloads/downloadQueries';
import { useI18n } from '../../i18n/I18nProvider';
import { retranslateRelease, startDownload as startDownloadCommand, translateRelease } from '../../lib/commands';
import type { ProjectView, ReleaseAssetView, ReleaseView } from '../../models/release';
import { ReleaseNotes } from './ReleaseNotes';

const DOWNLOAD_SUCCESS_NOTICE_MS = 3_000;

type Props = {
  project: ProjectView | null;
  releases: ReleaseView[];
  selectedReleaseId: string | null;
  syncing: boolean;
  canceling: boolean;
  onSelectRelease(release: ReleaseView): void;
  onRetry(): void;
  onCancel(): Promise<void>;
};

type TranslationResultError = { code: 'translation_source_changed' | 'translation_failed' };

function ExternalLink({ href, children }: { href: string; children: React.ReactNode }) {
  const { t } = useI18n();
  const [messageApi, contextHolder] = message.useMessage();
  return <>
    {contextHolder}
    <a href={href} target="_blank" rel="noreferrer" onClick={(event) => {
      if (!isTauri()) return;
      event.preventDefault();
      void openUrl(href).catch(() => messageApi.error(t.openExternalLinkFailed));
    }}>{children}</a>
  </>;
}

function releaseFingerprint(release: ReleaseView | null): string {
  return release
    ? `${release.id}\u0000${release.originalBody}\u0000${release.translation.status}\u0000${release.translation.translatedBody ?? ''}`
    : '';
}

export function ContentPage({ project, releases, selectedReleaseId, syncing, canceling, onSelectRelease, onRetry, onCancel }: Props) {
  const { t, formatDate, formatDateTime, formatNumber } = useI18n();
  const [messageApi, messageContextHolder] = message.useMessage();
  const [modalApi, modalContextHolder] = Modal.useModal();
  const selectedRelease = releases.find((release) => release.id === selectedReleaseId) ?? null;
  const queryClient = useQueryClient();
  const [showTranslation, setShowTranslation] = useState(false);
  const [translatedRelease, setTranslatedRelease] = useState<ReleaseView | null>(null);
  const [translationResultError, setTranslationResultError] = useState<TranslationResultError | null>(null);
  const selectedReleaseIdRef = useRef(selectedReleaseId);
  const mutationResultFingerprintRef = useRef<string | null>(null);
  selectedReleaseIdRef.current = selectedReleaseId;
  const selectedReleaseFingerprint = releaseFingerprint(selectedRelease);


  const translationMutation = useMutation({
    mutationFn: ({ releaseId, force }: { releaseId: string; force: boolean }) =>
      force ? retranslateRelease(releaseId) : translateRelease(releaseId),
    onSuccess: (translated) => {
      if (selectedReleaseIdRef.current === translated.id) {
        const translatedBody = translated.translation.status === 'ready' && translated.translation.translatedBody?.trim();
        const isUnconfigured = translated.translation.status === 'blocked'
          && translated.translation.blockedReason === 'provider_unconfigured';
        mutationResultFingerprintRef.current = releaseFingerprint(translated);
        setTranslatedRelease(translated);
        setTranslationResultError(translatedBody || isUnconfigured ? null : {
          code: translated.translation.blockedReason === 'source_changed'
            ? 'translation_source_changed'
            : 'translation_failed',
        });
        setShowTranslation(Boolean(translatedBody));
        if (isUnconfigured) messageApi.warning(t.translationUnavailable);
      }
      queryClient.setQueryData<ReleaseView[]>(['releases', translated.projectId], (current) =>
        current?.map((release) => release.id === translated.id ? translated : release));
    },
  });
  const requestTranslation = (releaseId: string, force: boolean) => {
    setShowTranslation(false);
    setTranslationResultError(null);
    translationMutation.reset();
    translationMutation.mutate({ releaseId, force });
  };
  useEffect(() => {
    if (mutationResultFingerprintRef.current === selectedReleaseFingerprint) {
      mutationResultFingerprintRef.current = null;
      return;
    }
    mutationResultFingerprintRef.current = null;
    setShowTranslation(false);
    setTranslatedRelease(null);
    setTranslationResultError(null);
    translationMutation.reset();
  }, [selectedReleaseFingerprint]);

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
    </section>;
  }

  const timelineEmptyMessage = project.syncStatus === 'ready' ? t.noReleases : t.releasesAfterSync;

  return <section className="content-page" data-testid="content-page" aria-label={t.projectReleaseContent}>
    {messageContextHolder}
    {modalContextHolder}
    <header className="project-toolbar">
      <div className="project-toolbar__repository">
        <strong>{project.displayName}</strong>
        <ExternalLink href={project.repoUrl}>{project.repoUrl}</ExternalLink>
      </div>
      <span className="project-toolbar__status">
        <span className="project-toolbar__status">{t.syncStatus[project.syncStatus]}</span>
        <span aria-hidden="true"> · </span>
        <span>{t.lastSynced(project.lastSuccessAt ? formatDateTime(project.lastSuccessAt) : t.neverSynced)}</span>
      </span>
      {syncing ? <button type="button" disabled={canceling} onClick={confirmCancel}>
        {canceling ? t.cancelingSync : t.cancelSync}
      </button> : <button type="button" onClick={onRetry}>{t.syncNow}</button>}

    </header>

    {project.syncStatus === 'failed' ? <div className="project-sync-error" role="alert">
      <strong>{t.syncFailed}</strong>
      <span>{project.syncMessage || t.tryAgainLater}</span>
    </div> : null}

    <div className="release-workspace">
      <section className="release-timeline" role="region" aria-label={t.releaseTimeline}>
        <header className="release-timeline__header">
          <h2>{t.releaseTimeline}</h2>
          <span>{t.versionCount(formatNumber(releases.length))}</span>
        </header>
        <div className="release-timeline__scroll" role={releases.length > 0 ? 'list' : undefined}>
          {releases.length === 0 ? <p>{timelineEmptyMessage}</p> : releases.map((release) => <div role="listitem" key={release.id}>
            <button
              type="button"
              className="release-entry"
              aria-current={release.id === selectedReleaseId ? 'page' : undefined}
              onClick={() => onSelectRelease(release)}
            >
              <span className="release-entry__line">
                <strong>{release.tagName}</strong>
                {release.publishedAt ? <time dateTime={release.publishedAt}>{formatDate(release.publishedAt)}</time> : null}
              </span>
              <span className="release-entry__title">{release.title || release.tagName}</span>
              <span className="release-entry__badges">
                {release.isPrerelease ? <span>{t.prerelease}</span> : null}
                <span>{release.translation.status === 'ready' ? t.translationReady : t.translationNotConfigured}</span>
              </span>
            </button>
          </div>)}
        </div>
      </section>

      <article className="release-reader" aria-label={t.releaseReader}>
        {selectedRelease
          ? <ReleaseArticle
              release={translatedRelease?.id === selectedRelease.id ? translatedRelease : selectedRelease}
              showTranslation={showTranslation}
              isTranslating={translationMutation.isPending}
              translationError={translationMutation.error ?? translationResultError}
              onShowTranslation={() => setShowTranslation(true)}
              onShowOriginal={() => setShowTranslation(false)}
              onTranslate={() => requestTranslation(selectedRelease.id, false)}
              onRetranslate={() => requestTranslation(selectedRelease.id, true)}
            />
          : <p className="release-reader__empty">{t.readerAfterSync}</p>}
      </article>
    </div>
  </section>;
}

function ReleaseArticle({
  release,
  showTranslation,
  isTranslating,
  translationError,
  onShowTranslation,
  onShowOriginal,
  onTranslate,
  onRetranslate,
}: {
  release: ReleaseView;
  showTranslation: boolean;
  isTranslating: boolean;
  translationError: unknown;
  onShowTranslation(): void;
  onShowOriginal(): void;
  onTranslate(): void;
  onRetranslate(): void;
}) {
  const { t, formatDate, formatNumber } = useI18n();
  const translatedBody = release.translation.status === 'ready' ? release.translation.translatedBody?.trim() : null;
  const body = showTranslation && translatedBody ? translatedBody : release.originalBody.trim();
  const errorCode = typeof translationError === 'object' && translationError !== null && 'code' in translationError
    ? String(translationError.code).replace(/^translation_/, '')
    : null;

  return <div className="release-document">
    <header className="release-document__header">
      <div className="release-document__eyebrow">
        <span>{t.releaseNotes}</span>
        {translatedBody
          ? <>
              <button
                className="release-document__translation-control"
                type="button"
                disabled={isTranslating}
                onClick={showTranslation ? onShowOriginal : onShowTranslation}
              >
                {showTranslation ? t.viewOriginal : t.viewTranslation}
              </button>
              <button
                className="release-document__translation-control"
                type="button"
                disabled={isTranslating}
                onClick={onRetranslate}
              >
                {t.retranslate}
              </button>
            </>
          : <button
              className="release-document__translation-control"
              type="button"
              disabled={isTranslating}
              onClick={onTranslate}
            >
              {isTranslating ? t.translatingToChinese : t.translateToChinese}
            </button>}
      </div>
      <h2>{release.title || release.tagName}</h2>
      <div className="release-document__meta">
        <span>{release.tagName}</span>
        {release.publishedAt ? <time dateTime={release.publishedAt}>{formatDate(release.publishedAt)}</time> : null}
        {release.authorName ? <span>{release.authorName}</span> : null}
      </div>
      {release.sourceUrl ? <ExternalLink href={release.sourceUrl}>{t.viewOriginalRelease}</ExternalLink> : null}
    </header>

    {translationError ? <div className="release-document__translation-warning" role="alert">
      {errorCode === 'source_changed' ? t.translationSourceChanged : t.translationFailedRecovery}
    </div> : null}


    <section className="release-section">
      <h3>{showTranslation && translatedBody ? t.translatedContent : t.originalContent}</h3>
      {body ? <ReleaseNotes body={body} /> : <p>{t.emptyReleaseNotes}</p>}
    </section>

    <section className="release-section">
      <h3>{t.assets}</h3>
      {release.assets.length ? <ul className="release-assets">
        {release.assets.map((asset) => <AssetDownloadRow key={asset.id} asset={asset} formatNumber={formatNumber} />)}
      </ul> : <p>{t.noAssets}</p>}
    </section>
  </div>;
}

function AssetDownloadRow({ asset, formatNumber }: { asset: ReleaseAssetView; formatNumber(value: number): string }) {
  const { t } = useI18n();
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'pending' | 'success' | 'error'; text: string } | null>(null);
  const queryClient = useQueryClient();
  const successNoticeTimer = useRef<number | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (successNoticeTimer.current !== null) {
        window.clearTimeout(successNoticeTimer.current);
        successNoticeTimer.current = null;
      }
    };
  }, []);
  const startDownload = async (sourceId: string) => {
    if (successNoticeTimer.current !== null) {
      window.clearTimeout(successNoticeTimer.current);
      successNoticeTimer.current = null;
    }
    setCreating(true);
    setNotice({ kind: 'pending', text: t.downloadStarting });
    try {
      await cacheDownloadCommandResult(queryClient, startDownloadCommand(asset.id, sourceId));
      if (!mounted.current) return;
      setNotice({ kind: 'success', text: t.downloadQueued });
      successNoticeTimer.current = window.setTimeout(() => {
        successNoticeTimer.current = null;
        if (mounted.current) setNotice((current) => current?.kind === 'success' ? null : current);
      }, DOWNLOAD_SUCCESS_NOTICE_MS);
    } catch {
      if (mounted.current) setNotice({ kind: 'error', text: t.downloadFailed });
    } finally {
      if (mounted.current) setCreating(false);
    }
  };
  return <li aria-label={asset.name}>
    <div className="release-asset__details">
      <strong>{asset.name}</strong>
      <span>{asset.sizeBytes == null ? t.unknownSize : `${formatNumber(asset.sizeBytes)} bytes`} · {asset.downloadCount == null ? t.unknownDownloadCount : t.downloadCount(formatNumber(asset.downloadCount))}</span>
      {notice ? <span className={`release-asset__notice release-asset__notice--${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>{notice.text}</span> : null}
    </div>
    <div className="release-asset__sources">
      {asset.downloadSources.map((source) => {
        const name = source.kind === 'original' ? t.originalDownloadSource : source.name ?? source.id;
        return <button key={source.id} type="button" disabled={creating} aria-label={t.downloadFrom(asset.name, name)} onClick={() => void startDownload(source.id)}>{name}</button>;
      })}
    </div>
  </li>;
}
