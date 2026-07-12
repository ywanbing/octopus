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

type Props = {
  activeProvider: TranslationProviderId;
  providers: ProviderDraft[];
  onActiveProviderChange(value: TranslationProviderId): void;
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
  const save = () => {
    const missing = missingTranslationFields(props.activeProvider, props.providers);
    if (missing.length) {
      props.onErrorsChange(Object.fromEntries(missing.map((field) => [field, true])));
      return;
    }
    props.onErrorsChange({});
    props.onSave();
  };

  return <section className="settings-panel" aria-labelledby="translation-settings-heading">
    <header className="settings-detail__header">
      <h1 id="translation-settings-heading">{t.translationSettings}</h1>
      <p>{t.translationSettingsDescription}</p>
    </header>
    <fieldset className="settings-provider-choice">
      <legend>{t.activeTranslationProvider}</legend>
      {props.providers.map((provider) => <label key={provider.providerId}>
        <input type="radio" name="translation-provider" value={provider.providerId}
          checked={props.activeProvider === provider.providerId}
          onChange={() => { props.onErrorsChange({}); props.onActiveProviderChange(provider.providerId); }} />
        <span>{providerNames[provider.providerId]}</span>
      </label>)}
    </fieldset>
    <div className="settings-list">
      {props.providers.map((provider) => {
        const name = providerNames[provider.providerId];
        const isActive = provider.providerId === props.activeProvider;
        const statusText = provider.credentialStatus === 'configured' ? t.credentialConfigured
          : provider.credentialStatus === 'missing' ? t.credentialMissing : t.credentialUnavailable;
        return <fieldset className="settings-card" key={provider.providerId}>
          <legend>{name}</legend>
          <p className={`credential-status credential-status--${provider.credentialStatus}`}>{statusText}</p>
          {providerFields[provider.providerId].map((field) => {
            const id = `translation-${provider.providerId}-${field}`;
            const invalid = isActive && Boolean(props.errors[field]);
            const errorId = `${id}-error`;
            const labels: Record<ProviderField, string> = {
              endpoint: t.providerEndpoint(name), appId: t.providerAppId(name), projectId: t.providerProjectId(name),
              region: t.providerRegion(name), credential: t.providerCredential(provider.providerId),
            };
            const value = field === 'credential' ? provider.credential : provider[field] ?? '';
            return <div className="settings-field" key={field}>
              <label htmlFor={id}>{labels[field]}</label>
              <input id={id} type={field === 'credential' ? 'password' : 'text'}
                autoComplete={field === 'credential' ? 'new-password' : undefined}
                value={value} aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined}
                onChange={(event) => editField(provider.providerId, field, event.target.value)} />
              {invalid && <span id={errorId} className="settings-field__error">{t.providerFieldRequired}</span>}
            </div>;
          })}
          {provider.credentialStatus === 'configured' && <label className="settings-check settings-check--danger">
            <input type="checkbox" checked={provider.clearCredential} onChange={(event) => {
              props.onErrorsChange({ ...props.errors, credential: false });
              update(provider.providerId, {
                clearCredential: event.target.checked,
                credential: event.target.checked ? '' : provider.credential,
              });
            }} />
            <span>{t.clearSavedCredential(name)}</span>
          </label>}
        </fieldset>;
      })}
    </div>
    {props.dirty && props.status !== 'saving' && <div className="settings-unsaved-status" role="status">{t.unsavedCategoryStatus(t.translationSettings)}</div>}
    {props.status === 'saving' && <div className="settings-feedback" role="status">{t.savingSettings}</div>}
    {props.status === 'saved' && <div className="settings-feedback settings-feedback--success" role="status">{t.settingsSaved}</div>}
    {props.status === 'error' && <div className="settings-feedback settings-feedback--error" role="alert">{props.errorMessage}</div>}
    <div className="settings-panel__actions">
      <button className="settings-save" type="button" disabled={props.saving} onClick={save}>{t.saveTranslationSettings}</button>
    </div>
  </section>;
}
