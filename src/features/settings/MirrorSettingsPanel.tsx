import { ArrowDownOutlined, ArrowUpOutlined, CopyOutlined, DeleteOutlined, PlusOutlined, SortAscendingOutlined } from '@ant-design/icons';
import { useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import { ConnectionProbe } from './ConnectionProbe';
import { copyName, mirrorSource, type MirrorDraft } from './settingsDraft';
import { SettingsSaveBar, type SaveBarProps } from './SettingsSaveBar';

type Props = SaveBarProps & {
  value: MirrorDraft[];
  defaultSource: string;
  onDefaultSource(source: string): void;
  onChange(value: MirrorDraft[]): void;
};

function previewUrl(template: string): string | null {
  if (template.split('{url}').length !== 2) return null;
  const preview = template.replace('{url}', 'https://github.com/example/app/releases/download/v1/app.zip');
  try {
    const parsed = new URL(preview);
    return ['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password ? preview : null;
  } catch {
    return null;
  }
}

function mirrorEditorId(clientKey: string): string {
  return `mirror-editor-${encodeURIComponent(clientKey)}`;
}

export function MirrorSettingsPanel({ value, onChange, defaultSource, onDefaultSource, ...save }: Props) {
  const { locale, t } = useI18n();
  const [expandedMirrorKey, setExpandedMirrorKey] = useState<string | null>(null);
  const zh = locale.startsWith('zh');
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
  const add = (source?: MirrorDraft) => {
    const clientKey = `new:${crypto.randomUUID()}`;
    pendingNameFocusKey.current = clientKey;
    setExpandedMirrorKey(clientKey);
    onChange([...value, {
      id: '',
      name: source ? copyName(source.name.trim() || t.downloadMirrors, value, locale) : '',
      urlTemplate: source?.urlTemplate ?? '',
      enabled: source?.enabled ?? true,
      sortOrder: value.length,
      clientKey,
    }]);
  };
  const sortByName = () => {
    const sorted = [...value].sort((a, b) => a.name.trim().localeCompare(b.name.trim(), locale, { numeric: true, sensitivity: 'base' }));
    onChange(sorted.map((mirror, sortOrder) => ({ ...mirror, sortOrder })));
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
    <div className="mirror-toolbar">
      <label className="settings-field">
        <span>{zh ? '默认下载源' : 'Default download source'}</span>
        <select value={defaultSource} onChange={(event) => onDefaultSource(event.target.value)}>
          <option value="original">{t.originalDownloadSource}</option>
          {value.map((mirror, index) => mirror.enabled && <option key={mirror.clientKey} value={mirrorSource(mirror)}>
            {mirror.name.trim() || `${t.downloadMirrors} ${index + 1}`}
          </option>)}
        </select>
      </label>
      <button type="button" className="settings-secondary-action" disabled={value.length < 2} onClick={sortByName}>
        <SortAscendingOutlined aria-hidden="true" /> {zh ? '按名称排序' : 'Sort by name'}
      </button>
      <button className="settings-secondary-action" type="button" ref={addButton} onClick={() => add()}><PlusOutlined aria-hidden="true" /> {t.addMirror}</button>
    </div>
    {!value.length && <p>{zh ? '尚无镜像。下载将使用原始地址。' : 'No mirrors yet. Downloads use the original URL.'}</p>}
    {value.length > 0 && <div className="mirror-list" role="list">
      {value.map((mirror, index) => {
        const expanded = expandedMirrorKey === mirror.clientKey;
        const editorId = mirrorEditorId(mirror.clientKey);
        const displayName = mirror.name || `${t.downloadMirrors} ${index + 1}`;
        const duplicate = zh ? `复制镜像 ${index + 1}` : `Duplicate mirror ${index + 1}`;
        const template = mirror.urlTemplate.trim();
        const preview = expanded ? previewUrl(template) : null;
        const enabledStatus = zh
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
              <button type="button" title={t.moveMirrorUp(index + 1)} aria-label={t.moveMirrorUp(index + 1)} disabled={index === 0} onClick={() => move(index, -1)}><ArrowUpOutlined /></button>
              <button type="button" title={t.moveMirrorDown(index + 1)} aria-label={t.moveMirrorDown(index + 1)} disabled={index === value.length - 1} onClick={() => move(index, 1)}><ArrowDownOutlined /></button>
              <button type="button" title={duplicate} aria-label={duplicate} onClick={() => add(mirror)}><CopyOutlined /></button>
              <button type="button" title={t.removeMirror(index + 1)} aria-label={t.removeMirror(index + 1)} onClick={() => remove(index)}><DeleteOutlined /></button>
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
                placeholder="https://mirror.example/{url}"
                aria-describedby={`${editorId}-preview`}
                aria-invalid={Boolean(template && !preview) || undefined}
                onChange={(event) => update(index, { urlTemplate: event.target.value })}
              />
            </label>
            <div className="mirror-preview" id={`${editorId}-preview`}>
              {preview ? <><strong>{zh ? '地址预览' : 'URL preview'}</strong><code>{preview}</code></>
                : zh ? '请输入不含凭据的 HTTP(S) 地址，使用一个 {url} 代表原始下载地址。'
                  : 'Enter an HTTP(S) URL without credentials. Use {url} once for the original download URL.'}
            </div>
            <label className="settings-check">
              <input type="checkbox" checked={mirror.enabled} onChange={(event) => update(index, { enabled: event.target.checked })} />
              <span>{t.mirrorEnabled(index + 1)}</span>
            </label>
            <ConnectionProbe key={template} target="mirror" template={template} disabled={!preview} />
          </div>}
        </div>;
      })}
    </div>}
    <SettingsSaveBar {...save} category={t.downloadSources} label={t.saveDownloadSources} />
  </section>;
}

