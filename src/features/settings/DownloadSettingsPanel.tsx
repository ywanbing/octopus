import { useI18n } from '../../i18n/I18nProvider';
import { SettingsSaveBar, type SaveBarProps } from './SettingsSaveBar';

type Props = SaveBarProps & {
  choosing: boolean;
  value: string;
  onChoose(): void;
  onOpen(): void;
  actionError: string | null;
};

export function DownloadSettingsPanel({
  value,
  onChoose,
  onOpen,
  choosing,
  actionError,
  ...save
}: Props) {
  const { locale, t } = useI18n();

  return <section className="settings-panel" aria-labelledby="download-settings-heading">
    <header className="settings-detail__header">
      <h1 id="download-settings-heading">{t.downloadSettings}</h1>
      <p>{t.downloadSettingsDescription}</p>
    </header>
    <label className="settings-field">
      <span>{t.downloadDirectory}</span>
      <input value={value} title={value} readOnly />
    </label>
    <p>{t.downloadDirectoryRestartNotice}</p>
    {save.dirty && <p id="download-open-hint">{locale.startsWith('zh') ? '请先保存，再打开新位置。' : 'Save the new location before opening it.'}</p>}
    {actionError && <div className="settings-feedback settings-feedback--error" role="alert">{actionError}</div>}
    <div className="settings-panel__actions">
      <button className="settings-secondary-action" type="button" disabled={choosing} onClick={onChoose}>{t.chooseDownloadDirectory}</button>
      <button className="settings-secondary-action" type="button" disabled={save.dirty || choosing || save.saving}
        aria-describedby={save.dirty ? 'download-open-hint' : undefined} onClick={onOpen}>{t.openDownloadDirectory}</button>
    </div>
    <SettingsSaveBar {...save} category={t.downloadSettings} label={t.saveDownloadSettings} disabled={choosing} />
  </section>;
}
