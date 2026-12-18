import { useEffect, useState } from 'react';
import { Button, Input, Radio, Switch } from 'antd';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { isPermissionGranted, requestPermission } from '@tauri-apps/plugin-notification';
import { useI18n } from '../i18n/I18nProvider';

export type Preferences = {
  theme: 'system' | 'dark' | 'light';
  interval: number;
  tray: boolean;
  notifications: boolean;
  channel: 'all' | 'stable' | 'preview';
  pattern: string;
};
const defaults: Preferences = { theme: 'system', interval: 0, tray: false, notifications: false, channel: 'all', pattern: '' };
const key = 'octopus.preferences';
const intervals = [0, 15, 30, 60, 180, 360, 720, 1440];

export function usePreferences() {
  const [prefs, setPrefs] = useState<Preferences>(() => {
    const raw = localStorage.getItem(key);
    if (!raw) return defaults;
    try {
      const saved = JSON.parse(raw);
      return { ...defaults, ...saved, interval: intervals.includes(saved.interval) ? saved.interval : 0 };
    } catch { return defaults; }
  });
  const [dark, setDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => setDark(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  useEffect(() => { localStorage.setItem(key, JSON.stringify(prefs)); }, [prefs]);
  const isDark = prefs.theme === 'system' ? dark : prefs.theme === 'dark';
  useEffect(() => { document.documentElement.dataset.theme = isDark ? 'dark' : 'light'; }, [isDark]);
  return { isDark, prefs, change: (next: Partial<Preferences>) => setPrefs(current => ({ ...current, ...next })) };
}

function TokenSettings() {
  const zh = useI18n().locale === 'zh-CN';
  const [token, setToken] = useState('');
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const update = async (value: string | null) => {
    setBusy(true);
    try {
      setSaved(await invoke<boolean>('github_token', { value }));
      setToken('');
      setError(false);
    } catch { setError(true); } finally { setBusy(false); }
  };
  useEffect(() => { void update(null); }, []);
  return <section className="settings-section">
    <h2>GitHub Token</h2>
    <p>{zh ? '仅用于 GitHub 接口，保存在系统凭据库中，不随项目导出。' : 'Used only for GitHub API requests. Stored in your OS keychain and never exported.'}</p>
    <div className="preference-controls">
      <Input.Password aria-label="GitHub Token" autoComplete="new-password" disabled={busy} value={token} onChange={e => setToken(e.target.value)} placeholder={saved ? (zh ? '已保存 · 输入可替换' : 'Configured · enter to replace') : (zh ? '可选' : 'Optional')} />
      <Button loading={busy} disabled={!token.trim()} onClick={() => void update(token.trim())}>{zh ? '保存凭据' : 'Save token'}</Button>
      {saved && <Button disabled={busy} danger onClick={() => void update('')}>{zh ? '清除' : 'Clear'}</Button>}
    </div>
    {error && <span role="alert">{zh ? '无法访问凭据库，请检查系统权限或令牌。' : 'Check keychain access and token.'}</span>}
  </section>;
}

type PreferencesProps = { prefs: Preferences; change(next: Partial<Preferences>): void };

export function PreferencesPanel({ prefs, change }: PreferencesProps) {
  const zh = useI18n().locale === 'zh-CN';
  const [denied, setDenied] = useState(false);
  const notifications = async (enabled: boolean) => {
    let allowed = false;
    if (enabled) {
      try { allowed = await isPermissionGranted() || await requestPermission() === 'granted'; }
      catch { allowed = false; }
    }
    setDenied(enabled && !allowed);
    change({ notifications: allowed });
  };
  const notifyLabel = zh ? '有新版本时发送系统通知' : 'Notify me about new releases';
  const trayLabel = zh ? '关闭窗口后留在系统托盘' : 'Keep running in the tray when closed';
  return <div className="settings-panel preference-panel">
    <section className="settings-section">
      <h2>{zh ? '外观' : 'Appearance'}</h2>
      <Radio.Group optionType="button" value={prefs.theme} onChange={e => change({ theme: e.target.value })} options={[
        { value: 'system', label: zh ? '系统主题' : 'System theme' }, { value: 'light', label: zh ? '浅色' : 'Light' }, { value: 'dark', label: zh ? '深色' : 'Dark' },
      ]} />
    </section>
    <section className="settings-section">
      <h2>{zh ? '更新订阅' : 'Release subscriptions'}</h2>
      <p>{zh ? '仅影响动态、未读角标和通知，项目内仍保留所有版本。' : 'Applies to updates, badges and notifications. Project history keeps every channel.'}</p>
      <div className="preference-controls">
        <select aria-label={zh ? '订阅版本' : 'Subscription channel'} value={prefs.channel} onChange={e => change({ channel: e.target.value as Preferences['channel'] })}>
          <option value="all">{zh ? '全部版本' : 'All versions'}</option>
          <option value="stable">{zh ? '仅正式版' : 'Stable only'}</option>
          <option value="preview">{zh ? '仅预发布版' : 'Prereleases only'}</option>
        </select>
        <Input allowClear aria-label={zh ? '标签关键词' : 'Tag keywords'} value={prefs.pattern} onChange={e => change({ pattern: e.target.value })} placeholder={zh ? '标签包含任一关键词，用逗号分隔' : 'Tag contains any keyword, separated by commas'} />
      </div>
      <label className="preference-row">{zh ? '运行期间定时同步全部项目' : 'Sync all projects while running'}
        <select value={prefs.interval} onChange={e => change({ interval: Number(e.target.value) })}>
          {intervals.map(n => <option key={n} value={n}>{!n ? (zh ? '关闭' : 'Off') : n < 60 ? `${n} ${zh ? '分钟' : 'min'}` : `${n / 60} ${zh ? '小时' : 'h'}`}</option>)}
        </select>
      </label>
      <div className="preference-row">{notifyLabel}<Switch aria-label={notifyLabel} checked={prefs.notifications} onChange={enabled => void notifications(enabled)} /></div>
      {denied && <p role="alert">{zh ? '请在系统中允许 Octopus 发送通知。' : 'Allow Octopus notifications in system settings.'}</p>}
      <div className="preference-row">{trayLabel}<Switch aria-label={trayLabel} checked={prefs.tray} onChange={tray => change({ tray })} /></div>
    </section>
    {isTauri() && <TokenSettings />}
  </div>;
}
