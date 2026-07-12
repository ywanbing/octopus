import type { KeyboardEvent } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import type { TranslationProviderId } from '../../models/settings';
import type { ProviderDraft } from './settingsDraft';

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';
export type ProviderField = 'endpoint' | 'appId' | 'projectId' | 'region' | 'credential';

const providerNames: Record<TranslationProviderId, string> = {
  libretranslate: 'LibreTranslate',
  baidu: 'Baidu',
  google: 'Google',
  microsoft: 'Microsoft',
};
const providerFields: Record<TranslationProviderId, ProviderField[]> = {
  libretranslate: ['endpoint', 'credential'],
  baidu: ['appId', 'credential'],
  google: ['projectId', 'credential'],
  microsoft: ['region', 'credential'],
};
const requiredProviderFields: Record<TranslationProviderId, ProviderField[]> = {
  libretranslate: ['endpoint'],
  baidu: ['appId', 'credential'],
  google: ['projectId', 'credential'],
  microsoft: ['credential'],
};

function hasValue(provider: ProviderDraft, field: ProviderField): boolean {
  if (field === 'credential') {
    return !provider.clearCredential && (Boolean(provider.credential.trim()) || provider.credentialStatus === 'configured');
  }
  return Boolean(provider[field]?.trim());
}

export function missingTranslationFields(
  activeProvider: TranslationProviderId,
  providers: ProviderDraft[],
): ProviderField[] {
  const active = providers.find((provider) => provider.providerId === activeProvider);
  return active ? requiredProviderFields[active.providerId].filter((field) => !hasValue(active, field)) : [];
}

export function translationProviderFieldId(providerId: TranslationProviderId, field: ProviderField): string {
  return `translation-${providerId}-${field}`;
}

function providerTabId(providerId: TranslationProviderId): string {
  return `translation-provider-tab-${providerId}`;
}

function providerPanelId(providerId: TranslationProviderId): string {
  return `translation-provider-panel-${providerId}`;
}

type Props = {
  activeProvider: TranslationProviderId;
  viewedProvider: TranslationProviderId;
  providers: ProviderDraft[];
  onActiveProviderChange(value: TranslationProviderId): void;
  onViewedProviderChange(value: TranslationProviderId): void;
  onProvidersChange(value: ProviderDraft[]): void;
  errors: Partial<Record<ProviderField, boolean>>;
  onErrorsChange(value: Partial<Record<ProviderField, boolean>>): void;
  onSave(): void;
  dirty: boolean;
  saving: boolean;
  status: SaveStatus;
  errorMessage: string | null;
};

export function TranslationSettingsPanel(props: Props) {
  const { t } = useI18n();
  const update = (providerId: TranslationProviderId, patch: Partial<ProviderDraft>) => props.onProvidersChange(
    props.providers.map((provider) => provider.providerId === providerId ? { ...provider, ...patch } : provider),
  );
  const editField = (providerId: TranslationProviderId, field: ProviderField, value: string) => {
    props.onErrorsChange({ ...props.errors, [field]: false });
    update(providerId, field === 'credential' ? { credential: value, clearCredential: false } : { [field]: value });
  };
  const selectTab = (providerId: TranslationProviderId, focus: boolean) => {
    props.onViewedProviderChange(providerId);
    if (focus) document.getElementById(providerTabId(providerId))?.focus();
  };
  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (index + 1) % props.providers.length;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = (index - 1 + props.providers.length) % props.providers.length;
    if (event.key === 'Home') nextIndex = 0;
    if (event.key === 'End') nextIndex = props.providers.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    selectTab(props.providers[nextIndex].providerId, true);
  };

  const viewed = props.providers.find((provider) => provider.providerId === props.viewedProvider) ?? props.providers[0];
  const viewedName = providerNames[viewed.providerId];
  const viewedStatus = viewed.credentialStatus === 'configured' ? t.credentialConfigured
    : viewed.credentialStatus === 'missing' ? t.credentialMissing : t.credentialUnavailable;

  return <section className="settings-panel" aria-labelledby="translation-settings-heading">
    <header className="settings-detail__header">
      <h1 id="translation-settings-heading">{t.translationSettings}</h1>
      <p>{t.translationSettingsDescription}</p>
    </header>
    <fieldset className="settings-provider-choice" aria-label="Default translation provider">
      <legend>{t.activeTranslationProvider}</legend>
      {props.providers.map((provider) => <label key={provider.providerId}>
        <input type="radio" name="translation-provider" value={provider.providerId}
          checked={props.activeProvider === provider.providerId}
          onChange={() => { props.onErrorsChange({}); props.onActiveProviderChange(provider.providerId); }} />
        <span>{providerNames[provider.providerId]}</span>
      </label>)}
    </fieldset>
    <div className="translation-provider-tabs" role="tablist" aria-label="Translation providers">
      {props.providers.map((provider, index) => {
        const name = providerNames[provider.providerId];
        const status = provider.credentialStatus === 'configured' ? t.credentialConfigured
          : provider.credentialStatus === 'missing' ? t.credentialMissing : t.credentialUnavailable;
        const accessibleName = `${name}, ${status.charAt(0).toLocaleLowerCase()}${status.slice(1)}`;
        const selected = provider.providerId === viewed.providerId;
        return <button
          className="translation-provider-tabs__tab"
          id={providerTabId(provider.providerId)}
          key={provider.providerId}
          type="button"
          role="tab"
          aria-label={accessibleName}
          aria-selected={selected}
          aria-controls={providerPanelId(provider.providerId)}
          tabIndex={selected ? 0 : -1}
          onClick={() => selectTab(provider.providerId, false)}
          onKeyDown={(event) => handleTabKeyDown(event, index)}
        >{name}</button>;
      })}
    </div>
    <div
      className="translation-provider-panel"
      id={providerPanelId(viewed.providerId)}
      role="tabpanel"
      aria-labelledby={providerTabId(viewed.providerId)}
    >
      <fieldset className="settings-card">
        <legend>{viewedName}</legend>
        <p className={`credential-status credential-status--${viewed.credentialStatus}`}>{viewedStatus}</p>
        {providerFields[viewed.providerId].map((field) => {
          const id = translationProviderFieldId(viewed.providerId, field);
          const invalid = viewed.providerId === props.activeProvider && Boolean(props.errors[field]);
          const errorId = `${id}-error`;
          const labels: Record<ProviderField, string> = {
            endpoint: t.providerEndpoint(viewedName), appId: t.providerAppId(viewedName), projectId: t.providerProjectId(viewedName),
            region: t.providerRegion(viewedName), credential: t.providerCredential(viewed.providerId),
          };
          const value = field === 'credential' ? viewed.credential : viewed[field] ?? '';
          return <div className="settings-field" key={field}>
            <label htmlFor={id}>{labels[field]}</label>
            <input id={id} type={field === 'credential' ? 'password' : 'text'}
              autoComplete={field === 'credential' ? 'new-password' : undefined}
              value={value} aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined}
              onChange={(event) => editField(viewed.providerId, field, event.target.value)} />
            {invalid && <span id={errorId} className="settings-field__error">{t.providerFieldRequired}</span>}
          </div>;
        })}
        {viewed.credentialStatus === 'configured' && <label className="settings-check settings-check--danger">
          <input type="checkbox" checked={viewed.clearCredential} onChange={(event) => {
            props.onErrorsChange({ ...props.errors, credential: false });
            update(viewed.providerId, {
              clearCredential: event.target.checked,
              credential: event.target.checked ? '' : viewed.credential,
            });
          }} />
          <span>{t.clearSavedCredential(viewedName)}</span>
        </label>}
      </fieldset>
    </div>
    {props.dirty && props.status !== 'saving' && <div className="settings-unsaved-status" role="status">{t.unsavedCategoryStatus(t.translationSettings)}</div>}
    {props.status === 'saving' && <div className="settings-feedback" role="status">{t.savingSettings}</div>}
    {props.status === 'saved' && <div className="settings-feedback settings-feedback--success" role="status">{t.settingsSaved}</div>}
    {props.status === 'error' && <div className="settings-feedback settings-feedback--error" role="alert">{props.errorMessage}</div>}
    <div className="settings-panel__actions">
      <button className="settings-save" type="button" disabled={props.saving} onClick={props.onSave}>{t.saveTranslationSettings}</button>
    </div>
  </section>;
}
