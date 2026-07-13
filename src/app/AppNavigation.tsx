import { DownloadOutlined, FolderOutlined, SettingOutlined } from '@ant-design/icons';
import { useI18n } from '../i18n/I18nProvider';

export type AppView = 'projects' | 'downloads' | 'settings';

type AppNavigationProps = {
  currentView: AppView;
  activeDownloadCount: number;
  onChange(view: AppView): void;
};

export function AppNavigation({ currentView, activeDownloadCount, onChange }: AppNavigationProps) {
  const { t, formatNumber } = useI18n();
  const formattedActiveCount = formatNumber(activeDownloadCount);

  return <nav className="app-navigation" aria-label={t.mainMenu}>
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
