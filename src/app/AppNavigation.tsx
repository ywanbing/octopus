import { FolderOutlined, SettingOutlined } from '@ant-design/icons';
import { useI18n } from '../i18n/I18nProvider';

export type AppView = 'projects' | 'settings';

type AppNavigationProps = {
  currentView: AppView;
  onChange(view: AppView): void;
};

export function AppNavigation({ currentView, onChange }: AppNavigationProps) {
  const { t } = useI18n();

  return <nav className="app-navigation" aria-label={t.mainMenu}>
    <button
      type="button"
      aria-current={currentView === 'projects' ? 'page' : undefined}
      onClick={() => onChange('projects')}
      style={{ minWidth: 44, minHeight: 44 }}
    >
      <FolderOutlined aria-hidden="true" />
      <span>{t.projects}</span>
    </button>
    <button
      type="button"
      aria-current={currentView === 'settings' ? 'page' : undefined}
      onClick={() => onChange('settings')}
      style={{ minWidth: 44, minHeight: 44 }}
    >
      <SettingOutlined aria-hidden="true" />
      <span>{t.settings}</span>
    </button>
  </nav>;
}
