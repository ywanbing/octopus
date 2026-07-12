import { useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import type { MirrorDraft } from './settingsDraft';

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

type Props = {
  value: MirrorDraft[];
  onChange(value: MirrorDraft[]): void;
  onSave(): void;
  dirty: boolean;
  saving: boolean;
  status: SaveStatus;
  errorMessage: string | null;
};

function mirrorEditorId(clientKey: string): string {
  return `mirror-editor-${encodeURIComponent(clientKey)}`;
}

export function MirrorSettingsPanel({ value, onChange, onSave, dirty, saving, status, errorMessage }: Props) {
  const { locale, t } = useI18n();
  const [expandedMirrorKey, setExpandedMirrorKey] = useState<string | null>(null);
  const nextMirrorKey = useRef(0);
  const pendingNameFocusKey = useRef<string | null>(null);
  const pendingOpenerFocusKey = useRef<string | null>(null);
  const pendingAddFocus = useRef(false);
  const nameInputs = useRef(new Map<string, HTMLInputElement>());
  const openers = useRef(new Map<string, HTMLButtonElement>());
  const addButton = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const nameKey = pendingNameFocusKey.current;
    if (nameKey) {
      const input = nameInputs.current.get(nameKey);
      if (input) {
        pendingNameFocusKey.current = null;
        input.focus();
      }
    }

    const openerKey = pendingOpenerFocusKey.current;
    if (openerKey) {
      const opener = openers.current.get(openerKey);
      if (opener) {
        pendingOpenerFocusKey.current = null;
        opener.focus();
      }
    }

    if (pendingAddFocus.current && addButton.current) {
      pendingAddFocus.current = false;
      addButton.current.focus();
    }
  });

  const update = (index: number, patch: Partial<MirrorDraft>) => onChange(
    value.map((mirror, mirrorIndex) => mirrorIndex === index ? { ...mirror, ...patch } : mirror),
  );
  const add = () => {
    const clientKey = `new:${nextMirrorKey.current++}`;
    pendingNameFocusKey.current = clientKey;
    setExpandedMirrorKey(clientKey);
    onChange([...value, {
      id: '',
      name: '',
      urlTemplate: '',
      enabled: true,
      sortOrder: value.length,
      clientKey,
    }]);
  };
  const remove = (index: number) => {
    const removed = value[index];
    const focusTarget = value[index + 1] ?? value[index - 1];
    pendingOpenerFocusKey.current = focusTarget?.clientKey ?? null;
    pendingAddFocus.current = !focusTarget;
    if (removed.clientKey === expandedMirrorKey) setExpandedMirrorKey(null);
    onChange(value
      .filter((_, mirrorIndex) => mirrorIndex !== index)
      .map((mirror, sortOrder) => ({ ...mirror, sortOrder })));
  };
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
    <button className="settings-add-mirror" type="button" ref={addButton} onClick={add}>{t.addMirror}</button>
    <div className="mirror-list" role="list">
      {value.map((mirror, index) => {
        const expanded = expandedMirrorKey === mirror.clientKey;
        const editorId = mirrorEditorId(mirror.clientKey);
        const displayName = mirror.name || `${t.downloadMirrors} ${index + 1}`;
        const enabledStatus = locale === 'zh-CN'
          ? (mirror.enabled ? '已启用' : '已停用')
          : (mirror.enabled ? 'Enabled' : 'Disabled');

        return <div className="mirror-list__item" role="listitem" key={mirror.clientKey}>
          <div className="mirror-list__summary">
            <button
              className="mirror-list__opener"
              type="button"
              aria-label={t.editMirror(index + 1, mirror.name)}
              aria-expanded={expanded}
              aria-controls={editorId}
              aria-describedby={`${editorId}-url ${editorId}-status`}
              ref={(element) => {
                if (element) openers.current.set(mirror.clientKey, element);
                else openers.current.delete(mirror.clientKey);
              }}
              onClick={() => {
                if (expanded) pendingOpenerFocusKey.current = mirror.clientKey;
                setExpandedMirrorKey(expanded ? null : mirror.clientKey);
              }}
            >
              <span className="mirror-list__name">{displayName}</span>
              <span className="mirror-list__url" id={`${editorId}-url`}>{mirror.urlTemplate}</span>
              <span className={`mirror-list__status${mirror.enabled ? '' : ' mirror-list__status--disabled'}`} id={`${editorId}-status`}>{enabledStatus}</span>
            </button>
            <div className="mirror-list__actions">
              <button className="settings-card__action" type="button" aria-label={t.moveMirrorUp(index + 1)} disabled={index === 0} onClick={() => move(index, -1)}>{t.moveMirrorUp(index + 1)}</button>
              <button className="settings-card__action" type="button" aria-label={t.moveMirrorDown(index + 1)} disabled={index === value.length - 1} onClick={() => move(index, 1)}>{t.moveMirrorDown(index + 1)}</button>
              <button className="settings-card__action" type="button" aria-label={t.removeMirror(index + 1)} onClick={() => remove(index)}>{t.removeMirror(index + 1)}</button>
            </div>
          </div>
          {expanded && <div className="mirror-list__editor" id={editorId}>
            <label className="settings-field">
              <span>{t.mirrorName(index + 1)}</span>
              <input
                value={mirror.name}
                ref={(element) => {
                  if (element) nameInputs.current.set(mirror.clientKey, element);
                  else nameInputs.current.delete(mirror.clientKey);
                }}
                onChange={(event) => update(index, { name: event.target.value })}
              />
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
          </div>}
        </div>;
      })}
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

