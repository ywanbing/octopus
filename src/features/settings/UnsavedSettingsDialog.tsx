import { Modal } from 'antd';
import { useEffect, useRef } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import type { SettingsCategory } from './settingsDraft';

type Props = {
  current: SettingsCategory;
  target: SettingsCategory;
  saving: boolean;
  onSaveAndSwitch(): void;
  onDiscard(): void;
  onCancel(): void;
};

export function UnsavedSettingsDialog({ current, target, saving, onSaveAndSwitch, onDiscard, onCancel }: Props) {
  const { t } = useI18n();
  const primary = useRef<HTMLButtonElement>(null);
  const labels: Record<SettingsCategory, string> = {
    general: t.generalSettings,
    network: t.networkSettings,
    downloads: t.downloadSettingsUnsavedName,
    mirrors: t.downloadSources,
    translation: t.translationSettings,
    about: t.aboutSettings,
  };

  useEffect(() => {
    const timer = window.setTimeout(() => primary.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (saving) return;
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    };
    window.addEventListener('keydown', cancelOnEscape, true);
    return () => window.removeEventListener('keydown', cancelOnEscape, true);
  }, [onCancel, saving]);

  return <Modal
    open
    focusTriggerAfterClose={false}
    title={t.unsavedCategoryTitle(labels[current])}
    closable={!saving}
    maskClosable={!saving}
    keyboard={false}
    onCancel={saving ? undefined : onCancel}
    footer={null}
  >
    <p>{t.unsavedCategoryDescription(labels[current], labels[target])}</p>
    <div className="settings-panel__actions">
      <button type="button" disabled={saving} onClick={onCancel}>{t.cancel}</button>
      <button type="button" disabled={saving} onClick={onDiscard}>{t.discardChanges}</button>
      <button ref={primary} className="settings-save" type="button" disabled={saving} onClick={onSaveAndSwitch}>
        {t.saveAndSwitch}
      </button>
    </div>
  </Modal>;
}
