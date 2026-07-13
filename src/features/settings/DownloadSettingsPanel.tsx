import { useI18n } from '../../i18n/I18nProvider';

type Props = {
  value: string;
  onChoose(): void;
  onOpen(): void;
  onSave(): void;
  dirty: boolean;
  saving: boolean;
  status: 'idle' | 'saving' | 'saved' | 'error';
  errorMessage: string | null;
  actionError: string | null;
};

export function DownloadSettingsPanel({
  value,
  onChoose,
  onOpen,
  onSave,
  dirty,
  saving,
  status,
  errorMessage,
  actionError,
}: Props) {
  const { t } = useI18n();

  return <section className="settings-panel" aria-labelledby="download-settings-heading">
    <header className="settings-detail__header">
      <h1 id="download-settings-heading">{t.downloadSettings}</h1>
      <p>{t.downloadSettingsDescription}</p>
    </header>
    <label className="settings-field">
      <span>{t.downloadDirectory}</span>
      <input value={value} readOnly />
    </label>
    <p>{t.downloadDirectoryRestartNotice}</p>
    {dirty && status !== 'saving' && <div className="settings-unsaved-status" role="status">
      {t.unsavedCategoryStatus(t.downloadSettings)}
    </div>}
    {status === 'saving' && <div className="settings-feedback" role="status">{t.savingSettings}</div>}
    {status === 'saved' && <div className="settings-feedback settings-feedback--success" role="status">{t.settingsSaved}</div>}
    {status === 'error' && <div className="settings-feedback settings-feedback--error" role="alert">{errorMessage}</div>}
    {actionError && <div className="settings-feedback settings-feedback--error" role="alert">{actionError}</div>}
    <div className="settings-panel__actions">
      <button type="button" onClick={onChoose}>{t.chooseDownloadDirectory}</button>
      <button type="button" onClick={onOpen}>{t.openDownloadDirectory}</button>
      <button className="settings-save" type="button" disabled={saving} onClick={onSave}>{t.saveDownloadSettings}</button>
    </div>
  </section>;
}
