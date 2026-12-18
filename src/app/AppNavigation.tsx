import { DownloadOutlined, FolderOutlined, SettingOutlined, ReadOutlined } from '@ant-design/icons';
import icon from '../../src-tauri/icons/icon.svg';
import { useI18n } from '../i18n/I18nProvider';

export type AppView = 'projects' | 'updates' | 'downloads' | 'settings';

type AppNavigationProps = {
  currentView: AppView;
  activeDownloadCount: number;
  unreadCount?: number;
  onChange(view: AppView): void;
};

export function AppNavigation({ currentView, activeDownloadCount, unreadCount = 0, onChange }: AppNavigationProps) {
  const { t, locale, formatNumber } = useI18n();
  const updates = locale === 'zh-CN' ? '动态' : 'Updates';
  const formattedActiveCount = formatNumber(activeDownloadCount);

  return <nav className="app-navigation" aria-label={t.mainMenu}>
    <img className="rail-brand" src={icon} alt="Octopus" />
    <button type="button" className="rail-updates" aria-current={currentView === 'updates' ? 'page' : undefined}
      aria-label={unreadCount ? `${updates} · ${formatNumber(unreadCount)} ${locale === 'zh-CN' ? '未读' : 'unread'}` : updates}
      onClick={() => onChange('updates')}>
      {unreadCount > 0 && <span className="app-navigation__badge" aria-hidden="true">{unreadCount > 99 ? '99+' : unreadCount}</span>}
      <ReadOutlined aria-hidden="true" />
      <span>{updates}</span>
    </button>
    <button
      type="button"
      aria-current={currentView === 'projects' ? 'page' : undefined}
      onClick={() => onChange('projects')}
    >
      <FolderOutlined aria-hidden="true" />
      <span>{t.projects}</span>
    </button>
    <button
      className="app-navigation__downloads"
      type="button"
      aria-label={activeDownloadCount > 0 ? t.downloadNavigationLabel(formattedActiveCount) : t.downloads}
      aria-current={currentView === 'downloads' ? 'page' : undefined}
      onClick={() => onChange('downloads')}
    >
      {activeDownloadCount > 0 && <span
        className="app-navigation__badge"
        aria-hidden="true"
      >{formattedActiveCount}</span>}
      <DownloadOutlined aria-hidden="true" />
      <span>{t.downloads}</span>
    </button>
    <button
      type="button"
      aria-current={currentView === 'settings' ? 'page' : undefined}
      onClick={() => onChange('settings')}
    >
      <SettingOutlined aria-hidden="true" />
      <span>{t.settings}</span>
    </button>
  </nav>;
}
