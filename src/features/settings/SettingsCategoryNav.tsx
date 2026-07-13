import { WarningOutlined } from '@ant-design/icons';
import { useI18n } from '../../i18n/I18nProvider';
import type { PersistedSettingsCategory, SettingsCategory } from './settingsDraft';

type Props = {
  active: SettingsCategory;
  disabled: boolean;
  errors: Partial<Record<PersistedSettingsCategory, string | null>>;
  onSelect(category: SettingsCategory, trigger: HTMLButtonElement): void;
};

export function SettingsCategoryNav({ active, disabled, errors, onSelect }: Props) {
  const { t } = useI18n();
  const categories: Array<{ id: SettingsCategory; label: string }> = [
    { id: 'general', label: t.generalSettings },
    { id: 'network', label: t.networkSettings },
    { id: 'mirrors', label: t.downloadSources },
    { id: 'translation', label: t.translationSettings },
  ];

  return <nav className="settings-category-nav" aria-label={t.settingsCategories}>
    {categories.map(({ id, label }) => {
      const error = id === 'general' ? null : errors[id];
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
