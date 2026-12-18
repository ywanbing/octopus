import { useI18n } from '../../i18n/I18nProvider';

export type SaveBarProps = {
  dirty: boolean;
  saving: boolean;
  status: 'idle' | 'saving' | 'saved' | 'error';
  errorMessage: string | null;
  onSave(): void;
};

export function SettingsSaveBar({ category, label, disabled, dirty, saving, status, errorMessage, onSave }:
  SaveBarProps & { category: string; label: string; disabled?: boolean }) {
  const { t } = useI18n();
  return <footer className="settings-save-bar">
    <div>
      {dirty && status !== 'saving' && <div className="settings-unsaved-status" role="status">{t.unsavedCategoryStatus(category)}</div>}
      {status === 'saving' && <div role="status">{t.savingSettings}</div>}
      {status === 'saved' && <div className="settings-save-bar__success" role="status">{t.settingsSaved}</div>}
      {status === 'error' && <div role="alert">{errorMessage}</div>}
    </div>
    <button className="settings-save" type="button" disabled={saving || disabled} onClick={onSave}>{label}</button>
  </footer>;
}
