import { DownloadOutlined } from '@ant-design/icons';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import { startDownload as startDownloadCommand } from '../../lib/commands';
import type { DownloadSource, ReleaseAssetView } from '../../models/release';
import { cacheDownloadCommandResult } from '../downloads/downloadQueries';
import { CopyButton, webUrl } from './ReaderActions';

const DOWNLOAD_SUCCESS_NOTICE_MS = 3_000;
const SHORTLIST = 5;
const platforms = ['Windows', 'macOS', 'Linux', 'Android', 'iOS', 'other'] as const;
type Platform = typeof platforms[number];

function filePlatform(name: string): Platform {
  if (/\.(apk|aab|apks|xapk)$|\bandroid\b/i.test(name)) return 'Android';
  if (/\.ipa$|\bios\b/i.test(name)) return 'iOS';
  if (/\.(dmg|pkg)$|\b(mac(os|osx)?|darwin|osx|apple)\b|\.app\./i.test(name)) return 'macOS';
  if (/\.(exe|msi|msix|appx|msixbundle)$|\b(win(dows|32|64)?|mingw\d*)\b/i.test(name)) return 'Windows';
  if (/\.(appimage|deb|rpm|flatpak|snap)$|\b(linux|ubuntu|debian|fedora|archlinux)\b/i.test(name)) return 'Linux';
  return 'other';
}

function currentPlatform(): Platform {
  const agent = `${navigator.platform} ${navigator.userAgent}`;
  if (/android/i.test(agent)) return 'Android';
  if (/iphone|ipad|ipod/i.test(agent)) return 'iOS';
  if (/mac/i.test(agent)) return 'macOS';
  if (/win32|win64|windows/i.test(agent)) return 'Windows';
  if (/linux/i.test(agent)) return 'Linux';
  return 'other';
}

function compatibleArchitecture(name: string) {
  const arch = import.meta.env.TAURI_ENV_ARCH;
  if (!arch || /universal/i.test(name)) return true;
  if (/\b(arm64|aarch64)\b/i.test(name)) return arch === 'aarch64';
  if (/\b(amd64|x64|x86-64)\b/i.test(name)) return arch === 'x86_64';
  if (/\b(i[3-6]86|ia32|x86|x32)\b/i.test(name)) return arch === 'x86';
  if (/\b(arm|armv7|armhf)\b/i.test(name)) return arch === 'arm';
  return true;
}

function bytes(size: number, format: (value: number) => string) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }
  return `${format(Math.round(size * 10) / 10)} ${units[unit]}`;
}

export function ReleaseAssets({ assets }: { assets: ReleaseAssetView[] }) {
  const { t, locale, formatNumber } = useI18n();
  const zh = locale.startsWith('zh');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const [expanded, setExpanded] = useState(false);
  const rows = useMemo(() => {
    const os = currentPlatform();
    return assets.map(asset => {
      const name = asset.name.replace(/_/g, '-');
      const platform = filePlatform(name);
      const recommended = os !== 'other' && platform === os && compatibleArchitecture(name)
        && !/\.(asc|sig|sha\d+|blockmap|txt|json|yml|md5)$/i.test(name);
      return { asset, platform, recommended };
    }).sort((a, b) => Number(b.recommended) - Number(a.recommended));
  }, [assets]);
  if (!assets.length) return <p>{t.noAssets}</p>;
  const token = query.trim().toLowerCase();
  const matches = rows.filter(row => (!filter || row.platform === filter) && row.asset.name.toLowerCase().includes(token));
  const defaultSource = localStorage.getItem('octopus.defaultSource');
  const search = zh ? '搜索附件名称' : 'Search assets';
  return <>
    <div className="rr-filters">
      <input type="search" aria-label={search} placeholder={search} value={query} onChange={event => {
        setQuery(event.target.value);
        setExpanded(false);
      }} />
      <select aria-label={zh ? '附件平台' : 'Asset platform'} value={filter} onChange={event => {
        setFilter(event.target.value);
        setExpanded(false);
      }}>
        <option value="">{zh ? '全部平台' : 'All platforms'}</option>
        {platforms.map(platform => <option key={platform} value={platform}>{platform === 'other' ? (zh ? '其他' : 'Other') : platform}</option>)}
      </select>
    </div>
    {!matches.length ? <div className="rr-no-match">
      {zh ? '没有匹配的附件' : 'No matching assets'}
      <button type="button" className="rr-action" onClick={() => { setQuery(''); setFilter(''); }}>{zh ? '清除筛选' : 'Clear filters'}</button>
    </div> : <ul className="release-assets">
      {(expanded ? matches : matches.slice(0, SHORTLIST)).map(({ asset, platform, recommended }) =>
        <AssetDownloadRow key={asset.id} asset={asset} defaultSource={defaultSource}
          recommendation={recommended ? (zh ? `推荐 · ${platform}` : `Recommended · ${platform}`) : null} />)}
    </ul>}
    {matches.length > SHORTLIST && <button type="button" className="rr-action" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? (zh ? '收起附件' : 'Show fewer assets') : (zh ? `展开全部 ${formatNumber(matches.length)} 个附件` : `Show all ${formatNumber(matches.length)} assets`)}
    </button>}
  </>;
}

function AssetDownloadRow({ asset, defaultSource, recommendation }: {
  asset: ReleaseAssetView;
  defaultSource: string | null;
  recommendation: string | null;
}) {
  const { t, locale, formatNumber } = useI18n();
  const zh = locale.startsWith('zh');
  const [choice, setChoice] = useState<string | null>(null);
  const sources = asset.downloadSources;
  const selected = sources.find(source => source.id === (choice ?? defaultSource))
    ?? sources.find(source => source.kind === 'original') ?? sources[0];
  const label = (source: DownloadSource) => source.kind === 'original' ? t.originalDownloadSource : source.name ?? source.id;
  const originalUrl = webUrl(asset.downloadUrl);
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
      <span title={asset.sizeBytes == null ? undefined : `${formatNumber(asset.sizeBytes)} B`}>
        {asset.sizeBytes == null ? t.unknownSize : bytes(asset.sizeBytes, formatNumber)} · {asset.downloadCount == null ? t.unknownDownloadCount : t.downloadCount(formatNumber(asset.downloadCount))}
      </span>
      {recommendation && <span className="rr-recommendation">{recommendation}</span>}
      {notice && <span className={`release-asset__notice release-asset__notice--${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>{notice.text}</span>}
    </div>
    <div className="rr-sources">
      {originalUrl && <CopyButton label={`${zh ? '复制原始下载链接' : 'Copy original download URL'}: ${asset.name}`} text={originalUrl} />}
      {selected && <div className="rr-download">
        <button type="button" className="rr-action" aria-label={t.downloadFrom(asset.name, label(selected))}
          onClick={() => void startDownload(selected.id)} disabled={creating}>
          <DownloadOutlined />{label(selected)}
        </button>
        {sources.length > 1 && <select aria-label={`${zh ? '下载源' : 'Download source'}: ${asset.name}`}
          disabled={creating} value={selected.id} onChange={event => setChoice(event.target.value)}>
          {sources.map(source => <option key={source.id} value={source.id}>{label(source)}</option>)}
        </select>}
      </div>}
    </div>
  </li>;
}
