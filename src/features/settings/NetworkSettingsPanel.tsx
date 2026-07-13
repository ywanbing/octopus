import type { RefObject } from 'react';
import { useI18n } from '../../i18n/I18nProvider';

type Props = {
  value: string;
  inputRef: RefObject<HTMLInputElement>;
  error: boolean;
  onChange(value: string): void;
  onSave(): void;
  dirty: boolean;
  saving: boolean;
  status: 'idle' | 'saving' | 'saved' | 'error';
  errorMessage: string | null;
};

export function NetworkSettingsPanel({ value, inputRef, error, onChange, onSave, dirty, saving, status, errorMessage }: Props) {
  const { t } = useI18n();
  return <section className="settings-panel" aria-labelledby="network-settings-heading">
    <header className="settings-detail__header">
      <h1 id="network-settings-heading">{t.networkSettings}</h1>
      <p>{t.networkSettingsDescription}</p>
    </header>
    <label className="settings-field">
      <span>{t.proxyUrl}</span>
      <input
        ref={inputRef}
        value={value}
        aria-invalid={error || undefined}
        aria-describedby={error ? 'proxy-url-error' : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {error && <span id="proxy-url-error" className="settings-field__error">{t.proxyUrlInvalid}</span>}
    </label>
    <p>{t.mirrorDirectConnection}</p>
    {dirty && status !== 'saving' && <div className="settings-unsaved-status" role="status">{t.unsavedCategoryStatus(t.networkSettings)}</div>}
    {status === 'saving' && <div className="settings-feedback" role="status">{t.savingSettings}</div>}
    {status === 'saved' && <div className="settings-feedback settings-feedback--success" role="status">{t.settingsSaved}</div>}
    {status === 'error' && <div className="settings-feedback settings-feedback--error" role="alert">{errorMessage}</div>}
    <div className="settings-panel__actions">
      <button className="settings-save" type="button" disabled={saving} onClick={onSave}>{t.saveNetworkSettings}</button>
    </div>
  </section>;
}
