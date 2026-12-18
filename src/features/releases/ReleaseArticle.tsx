import { FileTextOutlined, PaperClipOutlined } from '@ant-design/icons';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { invoke } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';
import { ExternalLink } from '../../components/ExternalLink';
import { useI18n } from '../../i18n/I18nProvider';
import { retranslateRelease, translateRelease } from '../../lib/commands';
import type { ReleaseView, TimelineEntry } from '../../models/release';
import { CopyButton, webUrl } from './ReaderActions';
import { ReleaseAssets } from './ReleaseAssets';
import { ReleaseNotes } from './ReleaseNotes';
import { translationStatus } from './translationStatus';

type Mode = 'original' | 'translation' | 'compare';

type Props = {
  release: ReleaseView;
  onConfigureTranslation?: () => void;
};

export function ReleaseArticle({ release, onConfigureTranslation }: Props) {
  const { t, locale, formatDate, formatNumber } = useI18n();
  const zh = locale.startsWith('zh');
  const [mode, setMode] = useState<Mode>('original');
  const assets = useRef<HTMLElement>(null);
  const client = useQueryClient();
  const url = webUrl(release.sourceUrl);
  const translation = useMutation({
    retry: false,
    mutationFn: ({ source, force }: { source: ReleaseView; force: boolean }) =>
      force ? retranslateRelease(source.id) : translateRelease(source.id),
    onSuccess: (result, { source }) => {
      // A sync may have replaced the source or refreshed download mirrors in flight.
      const key = ['releases', source.projectId, 'detail', source.id];
      client.setQueryData<ReleaseView>(key, current => current?.originalBody === result.originalBody && current.title === result.title
        ? { ...current, translation: result.translation } : current);
      client.setQueryData<TimelineEntry[]>(['releases', source.projectId], current => current?.map(item => {
        if (item.id !== result.id || item.title !== result.title) return item;
        if ('assetCount' in item) return { ...item, translation: { ...result.translation, translatedBody: null } };
        return item.originalBody === result.originalBody ? { ...item, translation: result.translation } : item;
      }));
    },
  });
  const summary = useMutation({
    retry: false,
    mutationFn: async () => {
      const text = await invoke<string>('summarize_release', { releaseId: release.id });
      if (!text.trim()) throw new Error(zh ? '服务返回了空摘要。' : 'The service returned an empty summary.');
      return text;
    },
  });
  const [showSummary, setShowSummary] = useState(true);
  const summaryError = summary.error as unknown;
  const detail = summaryError && typeof summaryError === 'object' && 'message' in summaryError
    ? String(summaryError.message) : typeof summaryError === 'string' ? summaryError : '';

  // The article is keyed by release. A refresh of that same release can still
  // invalidate both operations, even when the backing query is structurally shared.
  useEffect(() => {
    setMode('original');
    translation.reset();
    summary.reset();
    setShowSummary(true);
  }, [release.originalBody, release.title]);

  const result = translation.data;
  const current = result && result.originalBody === release.originalBody && result.title === release.title
    && translation.variables?.source.translation === release.translation ? result.translation : release.translation;
  const status = translationStatus(current, t, zh, translation.error);
  const { body, warning, unconfigured } = status;
  const pending = translation.isPending || status.busy;
  const showWarning = warning && !pending && (!unconfigured || !!body || !translation.isIdle);
  const retry = !!showWarning && !unconfigured;
  function translate() {
    translation.mutate({ source: release, force: !!body || current.status === 'ready' }, {
      onSuccess(next) {
        if (next.translation.status === 'ready' && next.translation.translatedBody?.trim()) setMode('translation');
      },
    });
  }

  const views: [Mode, string][] = [
    ['original', t.viewOriginal], ['translation', t.viewTranslation], ['compare', zh ? '双语对照' : 'Compare'],
  ];
  const translated = body && mode !== 'original';
  const compare = translated && mode === 'compare';
  const summarize = zh ? '生成摘要' : 'Summarize';
  return <div className={`release-document${compare ? ' rr-comparison' : ''}`}>
    <header className="release-document__header">
      <div className="rr-meta">
        <span>{release.tagName}</span>
        {release.publishedAt && <time dateTime={release.publishedAt}>{formatDate(release.publishedAt)}</time>}
        {release.authorName && <span>{release.authorName}</span>}
        {url && <ExternalLink href={url}>{t.viewOriginalRelease}</ExternalLink>}
      </div>
      <h2>{release.title || release.tagName}</h2>
      <div className="rr-reading-tools">
        <span className="rr-sr">{t.releaseNotes}</span>
        {body && <div role="group" aria-label={t.releaseNotes} className="rr-switch">
          {views.map(([value, label]) => <button type="button" className="rr-action" key={value}
            aria-pressed={mode === value} disabled={pending} onClick={() => setMode(value)}>{label}</button>)}
        </div>}
        <button type="button" className="rr-action" disabled={pending || !release.originalBody.trim()} onClick={translate}>
          {pending ? t.translatingToChinese : retry ? (zh ? '重试翻译' : 'Retry translation') : body ? t.retranslate : t.translateToChinese}
        </button>
        {onConfigureTranslation && status.configure && <button type="button" className="rr-action" onClick={onConfigureTranslation}>
          {zh ? '配置翻译' : 'Configure translation'}
        </button>}
        <button type="button" className="rr-action" disabled={summary.isPending || !release.originalBody.trim()}
          aria-expanded={summary.data ? showSummary : undefined} onClick={() => {
            if (summary.data) setShowSummary(!showSummary);
            else summary.mutate();
          }}>
          <FileTextOutlined aria-hidden="true" />
          {summary.isPending ? (zh ? '正在生成摘要…' : 'Summarizing…') : summary.data
            ? (showSummary ? (zh ? '收起摘要' : 'Hide summary') : (zh ? '查看摘要' : 'Show summary'))
            : summary.isError ? (zh ? '重试摘要' : 'Retry summary') : summarize}
        </button>
        {!!release.assets.length && <button type="button" className="rr-action rr-jump" onClick={() => {
          assets.current?.focus({ preventScroll: true });
          assets.current?.scrollIntoView?.({ block: 'start' });
        }}>
          <PaperClipOutlined aria-hidden="true" />{t.assets} ({formatNumber(release.assets.length)})
        </button>}
      </div>
    </header>
    {showWarning && <div className="rr-warning" role="alert">
      <span>{warning}</span>{body && <span>{zh ? '已保留上次成功的译文。' : 'The last successful translation is still available.'}</span>}
    </div>}
    {summary.isError && <div className="rr-warning" role="alert">
      {zh ? '无法生成摘要。' : 'Could not generate summary.'} {detail}
    </div>}
    {summary.data && showSummary && <section className="rr-summary" aria-live="polite">
      <h3>{zh ? '版本摘要' : 'Release summary'}</h3>
      <ReleaseNotes body={summary.data} />
    </section>}
    <div className="rr-texts">
      {(!translated || compare) && <section key="original">
        <div className="rr-section-head">
          <h3>{t.originalContent}</h3>
          {!!release.originalBody.trim() && <CopyButton text={release.originalBody} label={zh ? '复制原文' : 'Copy original'} />}
        </div>
        <ReleaseNotes body={release.originalBody} />
      </section>}
      {body && translated && <section key="translation">
        <div className="rr-section-head">
          <h3>{t.translatedContent}</h3>
          <CopyButton text={body} label={zh ? '复制译文' : 'Copy translation'} />
        </div>
        <div lang="zh-CN"><ReleaseNotes body={body} /></div>
      </section>}
    </div>
    <section className="rr-assets" ref={assets} tabIndex={-1} aria-label={t.assets}>
      <h3>{t.assets}</h3>
      <ReleaseAssets assets={release.assets} />
    </section>
  </div>;
}
