import { useI18n } from '../../i18n/I18nProvider';
import type { MirrorDraft } from './settingsDraft';

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

type Props = {
  value: MirrorDraft[];
  onChange(value: MirrorDraft[]): void;
  onAdd(): void;
  onSave(): void;
  dirty: boolean;
  saving: boolean;
  status: SaveStatus;
  errorMessage: string | null;
};

export function MirrorSettingsPanel({ value, onChange, onAdd, onSave, dirty, saving, status, errorMessage }: Props) {
  const { t } = useI18n();
  const update = (index: number, patch: Partial<MirrorDraft>) => onChange(
    value.map((mirror, mirrorIndex) => mirrorIndex === index ? { ...mirror, ...patch } : mirror),
  );
  const remove = (index: number) => onChange(
    value.filter((_, mirrorIndex) => mirrorIndex !== index).map((mirror, sortOrder) => ({ ...mirror, sortOrder })),
  );
  const move = (index: number, offset: -1 | 1) => {
    const destination = index + offset;
    if (destination < 0 || destination >= value.length) return;
    const reordered = [...value];
    [reordered[index], reordered[destination]] = [reordered[destination], reordered[index]];
    onChange(reordered.map((mirror, sortOrder) => ({ ...mirror, sortOrder })));
  };

  return <section className="settings-panel" aria-labelledby="mirror-settings-heading">
    <header className="settings-detail__header">
      <h1 id="mirror-settings-heading">{t.downloadSources}</h1>
      <p>{t.downloadSourcesDescription}</p>
    </header>
    <button className="settings-add-mirror" type="button" onClick={onAdd}>{t.addMirror}</button>
    <div className="settings-list">
      {value.map((mirror, index) => <fieldset className="settings-card" key={mirror.clientKey}>
        <legend>{mirror.name || `${t.downloadMirrors} ${index + 1}`}</legend>
        <label className="settings-field">
          <span>{t.mirrorName(index + 1)}</span>
          <input value={mirror.name} onChange={(event) => update(index, { name: event.target.value })} />
        </label>
        <label className="settings-field">
          <span>{t.mirrorUrlTemplate(index + 1)}</span>
          <input
            value={mirror.urlTemplate}
            onKeyDown={(event) => {
              if (event.key === 'url') update(index, { urlTemplate: `${mirror.urlTemplate}{url}` });
            }}
            onChange={(event) => update(index, { urlTemplate: event.target.value })}
          />
        </label>
        <label className="settings-check">
          <input type="checkbox" checked={mirror.enabled} onChange={(event) => update(index, { enabled: event.target.checked })} />
          <span>{t.mirrorEnabled(index + 1)}</span>
        </label>
        <div className="settings-card__actions">
          <button className="settings-card__action" type="button" aria-label={t.moveMirrorUp(index + 1)} disabled={index === 0} onClick={() => move(index, -1)}>{t.moveMirrorUp(index + 1)}</button>
          <button className="settings-card__action" type="button" aria-label={t.moveMirrorDown(index + 1)} disabled={index === value.length - 1} onClick={() => move(index, 1)}>{t.moveMirrorDown(index + 1)}</button>
          <button className="settings-card__action" type="button" aria-label={t.removeMirror(index + 1)} onClick={() => remove(index)}>{t.removeMirror(index + 1)}</button>
        </div>
      </fieldset>)}
    </div>
    {dirty && status !== 'saving' && <div className="settings-unsaved-status" role="status">{t.unsavedCategoryStatus(t.downloadSources)}</div>}
    {status === 'saving' && <div className="settings-feedback" role="status">{t.savingSettings}</div>}
    {status === 'saved' && <div className="settings-feedback settings-feedback--success" role="status">{t.settingsSaved}</div>}
    {status === 'error' && <div className="settings-feedback settings-feedback--error" role="alert">{errorMessage}</div>}
    <div className="settings-panel__actions">
      <button className="settings-save" type="button" disabled={saving} onClick={onSave}>{t.saveDownloadSources}</button>
    </div>
  </section>;
}
