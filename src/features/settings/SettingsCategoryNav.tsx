import { WarningOutlined } from '@ant-design/icons';
import { useI18n } from '../../i18n/I18nProvider';
import { SETTINGS_CATEGORIES, isPersistedSettingsCategory, type PersistedSettingsCategory, type SettingsCategory } from './settingsDraft';

type Props = {
  active: SettingsCategory;
  disabled: boolean;
  errors: Partial<Record<PersistedSettingsCategory, string | null>>;
  onSelect(category: SettingsCategory, trigger: HTMLButtonElement): void;
};

export function SettingsCategoryNav({ active, disabled, errors, onSelect }: Props) {
  const { t } = useI18n();
  const labels: Record<SettingsCategory, string> = {
    general: t.generalSettings,
    network: t.networkSettings,
    downloads: t.downloadSettings,
    mirrors: t.downloadSources,
    translation: t.translationSettings,
    about: t.aboutSettings,
  };

  const categories = SETTINGS_CATEGORIES.map((id) => ({ id, label: labels[id] }));

  return <nav className="settings-category-nav" aria-label={t.settingsCategories}>
    {categories.map(({ id, label }) => {
      const error = isPersistedSettingsCategory(id) ? errors[id] : null;
      return <button
        key={id}
        className={`settings-category-nav__item${error ? ' settings-category-nav__item--error' : ''}`}
        type="button"
        aria-current={active === id ? 'page' : undefined}
        disabled={disabled}
        onClick={(event) => onSelect(id, event.currentTarget)}
      >
        <span>{label}</span>
        {error && <span className="settings-category-nav__error" aria-label={`${label}: ${error}`}>
          <WarningOutlined aria-hidden="true" />
        </span>}
      </button>;
    })}
  </nav>;
}
