import { useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import type { TimelineEntry } from '../../models/release';
import { translationStatus } from './translationStatus';

type TimelineProps = {
  id: string;
  releases: TimelineEntry[];
  selectedReleaseId: string | null;
  onSelectRelease(release: TimelineEntry): void;
  unreadIds?: ReadonlySet<string>;
  emptyMessage: string;
};

export function ReleaseTimeline({ id, releases, selectedReleaseId, onSelectRelease, unreadIds, emptyMessage }: TimelineProps) {
  const { t, formatNumber, formatDate, locale } = useI18n();
  const zh = locale.startsWith('zh');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const scroll = useRef<HTMLDivElement>(null);
  const token = query.trim().toLowerCase();
  const versions = releases.filter(release => {
    if (filter === 'unread' && !unreadIds?.has(release.id)) return false;
    if (filter === 'stable' && release.isPrerelease) return false;
    if (filter === 'preview' && !release.isPrerelease) return false;
    if (filter === 'assets' && !('assetCount' in release ? release.assetCount : release.assets.length)) return false;
    return !token || release.tagName.toLowerCase().includes(token) || release.title?.toLowerCase().includes(token);
  });
  const search = zh ? '搜索版本或标题' : 'Search versions';
  useLayoutEffect(() => {
    const list = scroll.current;
    if (!list) return;
    if (filter || query) list.scrollTop = 0;
    else list.querySelector('[aria-current]')?.scrollIntoView?.({ block: 'nearest' });
  }, [selectedReleaseId, filter, query]);

  return <section className="release-timeline" role="region" id={id} aria-label={t.releaseTimeline}>
    <header className="release-timeline__header">
      <h2>{t.releaseTimeline}</h2>
      <span aria-live="polite">{t.versionCount(formatNumber(versions.length))}</span>
    </header>
    {!!releases.length && <div className="rr-filters">
      <input type="search" aria-label={search} placeholder={search} value={query} onChange={event => setQuery(event.target.value)} />
      <select aria-label={zh ? '筛选版本' : 'Filter versions'} value={filter} onChange={event => setFilter(event.target.value)}>
        <option value="">{zh ? '全部' : 'All'}</option>
        {unreadIds && <option value="unread">{zh ? '未读' : 'Unread'}</option>}
        <option value="stable">{zh ? '正式版' : 'Stable'}</option>
        <option value="preview">{t.prerelease}</option>
        <option value="assets">{zh ? '含附件' : 'Has assets'}</option>
      </select>
    </div>}
    <div ref={scroll} className="release-timeline__scroll" role={versions.length ? 'list' : undefined}>
      {!releases.length ? <p>{emptyMessage}</p> : !versions.length ? <div className="rr-no-match">
        {zh ? '没有匹配的版本' : 'No matching versions'}
        <button type="button" className="rr-action" onClick={() => { setQuery(''); setFilter(''); }}>{zh ? '清除筛选' : 'Clear filters'}</button>
      </div> : versions.map(release => {
        const status = 'assetCount' in release && release.translation.status === 'ready'
          ? { ready: true, label: t.translationReady } : translationStatus(release.translation, t, zh);
        return <div role="listitem" key={release.id}>
          <button type="button" className="release-entry" aria-current={release.id === selectedReleaseId ? 'page' : undefined}
            onClick={() => onSelectRelease(release)}>
            <span className="release-entry__line">
              {unreadIds?.has(release.id) && <span className="rr-unread">{zh ? '未读' : 'Unread'}</span>}
              <strong title={release.tagName}>{release.tagName}</strong>
              {release.publishedAt && <time dateTime={release.publishedAt}>{formatDate(release.publishedAt)}</time>}
            </span>
            {release.title && release.title !== release.tagName && <span className="release-entry__title" title={release.title}>{release.title}</span>}
            <span className="rr-entry-status">
              {release.isPrerelease && <span>{t.prerelease}</span>}
              <span className={status.ready ? 'rr-ready' : undefined}>{status.label}</span>
            </span>
          </button>
        </div>;
      })}
    </div>
  </section>;
}

const MIN_WIDTH = 192;
const MAX_WIDTH = 440;
const WIDTH_KEY = 'octopus.timelineWidth';

export function TimelineSplitter({ controls }: { controls: string }) {
  const zh = useI18n().locale.startsWith('zh');
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; start: number; width: number } | null>(null);
  const [width, setWidth] = useState(254);
  const [limit, setLimit] = useState(MAX_WIDTH);
  useLayoutEffect(() => {
    const workspace = ref.current!.parentElement!;
    const timeline = document.getElementById(controls)!;
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    if (saved >= MIN_WIDTH && saved <= MAX_WIDTH) workspace.style.setProperty('--timeline-width', `${saved}px`);
    function measure() {
      if (workspace.clientWidth) setLimit(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, workspace.clientWidth - 330)));
      if (timeline.offsetWidth) setWidth(timeline.offsetWidth);
    }
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(workspace);
    observer.observe(timeline);
    return () => observer.disconnect();
  }, [controls]);
  function resize(request: number, persist: boolean) {
    const value = Math.max(MIN_WIDTH, Math.min(limit, Math.round(request)));
    ref.current!.parentElement!.style.setProperty('--timeline-width', `${value}px`);
    setWidth(value);
    if (persist) localStorage.setItem(WIDTH_KEY, String(value));
  }
  return <div ref={ref} className="rr-splitter" tabIndex={0} role="separator" aria-orientation="vertical"
    aria-controls={controls} aria-label={zh ? '调整时间线宽度' : 'Resize timeline'}
    aria-valuemin={MIN_WIDTH} aria-valuemax={limit} aria-valuenow={width} aria-valuetext={`${width} px`}
    title={zh ? '拖动或用左右键调整，双击重置' : 'Drag or use arrow keys to resize. Double-click to reset.'}
    onDoubleClick={() => resize(254, true)}
    onKeyDown={event => {
      const step = event.shiftKey ? 32 : 8;
      const values: Record<string, number> = { Home: MIN_WIDTH, End: limit, ArrowLeft: width - step, ArrowRight: width + step };
      if (!(event.key in values)) return;
      event.preventDefault();
      resize(values[event.key], true);
    }}
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { pointer: event.pointerId, start: event.clientX, width };
    }}
    onPointerMove={event => {
      const origin = drag.current;
      if (origin && origin.pointer === event.pointerId) resize(origin.width + event.clientX - origin.start, false);
    }}
    onLostPointerCapture={() => {
      drag.current = null;
      localStorage.setItem(WIDTH_KEY, String(width));
    }} />;
}
