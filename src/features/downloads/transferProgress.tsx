import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import type { DownloadTask } from '../../models/download';
import { downloadSpeedBytesPerSecond } from './downloadQueries';

const stallAfter = 3_000;
const announcementInterval = 400;
const units = ['B', 'KB', 'MB', 'GB', 'TB'];

export function useByteFormatter() {
  const { locale } = useI18n();
  return useMemo(() => {
    const formatter = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
    return (bytes: number) => {
      let unit = 0;
      while (bytes >= 1024 && unit < units.length - 1) {
        bytes /= 1024;
        unit++;
      }
      return `${formatter.format(bytes)} ${units[unit]}`;
    };
  }, [locale]);
}

export function percentComplete(task: DownloadTask) {
  if (!task.totalBytes || task.totalBytes < 0) return null;
  return Math.max(0, Math.min(100, Math.floor(task.bytesWritten * 100 / task.totalBytes)));
}

export function remainingTime(task: DownloadTask, speed: number, zh: boolean) {
  if (!task.totalBytes || speed <= 0 || task.bytesWritten >= task.totalBytes) return '';
  const seconds = Math.ceil((task.totalBytes - task.bytesWritten) / speed);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  if (zh) {
    const time = hours ? `${hours} 小时 ${minutes} 分` : minutes ? `${minutes} 分 ${seconds % 60} 秒` : `${seconds} 秒`;
    return `预计剩余 ${time}`;
  }
  const time = hours ? `${hours}h ${minutes}m` : minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
  return `${time} left`;
}

type Sample = { task: DownloadTask; speed: number; expires: number; stalled: boolean };

// Snapshot timestamps measure throughput; local elapsed time detects a silent worker.
// Neither events for another task nor metadata-only updates extend this deadline.
export function useTransferRates(downloading: DownloadTask[]) {
  const previous = useRef(new Map<string, Sample>());
  const [tick, setTick] = useState(0);
  const rates = useMemo(() => {
    const now = Date.now();
    const samples = new Map<string, Sample>();
    let total = 0;
    let nextExpiry = Infinity;
    for (const task of downloading) {
      const last = previous.current.get(task.id);
      const changed = last?.task.bytesWritten !== task.bytesWritten;
      const expires = !last || changed ? now + stallAfter : last.expires;
      const stalled = expires <= now;
      const sameReading = !changed && last?.task.updatedAt === task.updatedAt;
      const speed = !last || stalled ? 0 : sameReading ? last.speed : downloadSpeedBytesPerSecond(last.task, task);
      if (!stalled) nextExpiry = Math.min(nextExpiry, expires);
      total += speed;
      samples.set(task.id, { task, speed, expires, stalled });
    }
    return { samples, total, nextExpiry };
  }, [downloading, tick]);

  useEffect(() => { previous.current = rates.samples; }, [rates]);
  useEffect(() => {
    if (!Number.isFinite(rates.nextExpiry)) return;
    const timer = window.setTimeout(() => setTick(value => value + 1), rates.nextExpiry - Date.now());
    return () => window.clearTimeout(timer);
  }, [rates.nextExpiry, tick]);
  return rates;
}

export const DownloadAnnouncements = memo(function DownloadAnnouncements({ tasks, samples }: {
  tasks: DownloadTask[] | undefined;
  samples: Map<string, Sample>;
}) {
  const { t, locale } = useI18n();
  const formatBytes = useByteFormatter();
  const [announcement, setAnnouncement] = useState('');
  const previous = useRef(new Map<string, DownloadTask>());
  const previousRates = useRef(samples);
  const pending = useRef(new Map<string, string>());
  const lastPublished = useRef(Date.now());
  const initialized = useRef(false);
  const timer = useRef<number>();

  useEffect(() => {
    if (!tasks) return;
    const zh = locale.startsWith('zh');
    const snapshots = previous.current;
    const initial = !initialized.current;
    initialized.current = true;
    for (const task of tasks) {
      const old = snapshots.get(task.id);
      const stalled = samples.get(task.id)?.stalled ?? false;
      const wasStalled = previousRates.current.get(task.id)?.stalled ?? false;
      if (old === task && stalled === wasStalled) continue;
      snapshots.set(task.id, task);
      if (initial) continue;
      const progress = (item: DownloadTask) => {
        const percent = percentComplete(item);
        return percent === null ? formatBytes(item.bytesWritten) : `${percent}%`;
      };
      const downloading = task.status === 'downloading';
      if (old?.status === task.status && stalled === wasStalled && (!downloading || progress(old) === progress(task))) continue;
      const status = stalled ? (zh ? '下载停滞' : 'Stalled') : t.downloadStatus[task.status];
      pending.current.set(task.id, `${task.fileName}: ${status}${downloading ? ` ${progress(task)}` : ''}`);
    }
    previousRates.current = samples;
    if (snapshots.size > tasks.length) {
      const ids = new Set(tasks.map(task => task.id));
      for (const id of snapshots.keys()) {
        if (!ids.has(id)) {
          snapshots.delete(id);
          pending.current.delete(id);
        }
      }
    }
    if (!pending.current.size || timer.current !== undefined) return;
    const publish = () => {
      timer.current = undefined;
      setAnnouncement([...pending.current.values()].join(zh ? '；' : '; '));
      pending.current.clear();
      lastPublished.current = Date.now();
    };
    const delay = lastPublished.current + announcementInterval - Date.now();
    if (delay <= 0) publish();
    else timer.current = window.setTimeout(publish, Math.ceil(delay));
  }, [tasks, samples, formatBytes, t, locale]);

  useEffect(() => () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  }, []);

  return <div className="download-page__announcer" role="status" aria-label={t.downloadStatusUpdates} aria-live="polite" aria-atomic="true">
    {announcement}
  </div>;
});
