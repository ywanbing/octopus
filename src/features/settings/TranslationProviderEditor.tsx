import { useI18n } from '../../i18n/I18nProvider';
import type { MessageDictionary } from '../../i18n/messages';
import type { TranslationProviderId } from '../../models/settings';
import type { ProviderDraft } from './settingsDraft';
import {
  translationProviderFieldId,
  type TranslationProviderField,
  type TranslationValidationIssue,
} from './translationValidation';

export const TRANSLATION_PROVIDER_NAMES: Record<TranslationProviderId, string> = {
  libretranslate: 'LibreTranslate',
  baidu: 'Baidu',
  google: 'Google',
  microsoft: 'Microsoft',
};

const providerFields: Record<TranslationProviderId, TranslationProviderField[]> = {
  libretranslate: ['endpoint', 'credential'],
  baidu: ['appId', 'credential'],
  google: ['projectId', 'credential'],
  microsoft: ['region', 'credential'],
};

interface Props {
  provider: ProviderDraft;
  active: boolean;
  errors: TranslationValidationIssue[];
  onErrorsChange(errors: TranslationValidationIssue[]): void;
  onChange(value: ProviderDraft): void;
  onUse(): void;
  onBack(): void;
}

function providerFieldLabel(
  t: MessageDictionary,
  providerId: TranslationProviderId,
  field: TranslationProviderField,
): string {
  const name = TRANSLATION_PROVIDER_NAMES[providerId];
  switch (field) {
    case 'endpoint': return t.providerEndpoint(name);
    case 'appId': return t.providerAppId(name);
    case 'projectId': return t.providerProjectId(name);
    case 'region': return t.providerRegion(name);
    case 'credential': return t.providerCredential(providerId);
  }
}

export function TranslationProviderEditor({
  provider,
  active,
  errors,
  onErrorsChange,
  onChange,
  onUse,
  onBack,
}: Props) {
  const { t } = useI18n();
  const name = TRANSLATION_PROVIDER_NAMES[provider.providerId];
  const status = provider.credentialStatus === 'configured' ? t.credentialConfigured
    : provider.credentialStatus === 'missing' ? t.credentialMissing : t.credentialUnavailable;
  const updateField = (field: TranslationProviderField, value: string) => {
    const controlId = translationProviderFieldId(provider.providerId, field);
    onErrorsChange(errors.filter((issue) => issue.controlId !== controlId));
    onChange({
      ...provider,
      ...(field === 'credential'
        ? { credential: value, clearCredential: false }
        : { [field]: value }),
    });
  };

  return <div className="translation-provider-editor">
    <button className="translation-mobile-back" type="button" onClick={onBack}>{t.backToConfigurations}</button>
    <div className="translation-editor__heading">
      <div>
        <h2>{name}</h2>
        <span className={`credential-status credential-status--${provider.credentialStatus}`}>{status}</span>
      </div>
      {active
        ? <span className="translation-current-status">{t.currentConfiguration}</span>
        : <button className="settings-secondary-action" type="button" onClick={onUse}>{t.useThisConfiguration}</button>}
    </div>
    <div className="translation-editor__fields">
      {providerFields[provider.providerId].map((field) => {
        const controlId = translationProviderFieldId(provider.providerId, field);
        const issue = errors.find((candidate) => candidate.controlId === controlId);
        const value = field === 'credential' ? provider.credential : provider[field] ?? '';
        return <label className="settings-field" htmlFor={controlId} key={field}>
          <span>{providerFieldLabel(t, provider.providerId, field)}</span>
          <input
            id={controlId}
            type={field === 'credential' ? 'password' : 'text'}
            autoComplete={field === 'credential' ? 'new-password' : undefined}
            value={value}
            aria-invalid={Boolean(issue) || undefined}
            aria-describedby={issue ? `${controlId}-error` : undefined}
            onChange={(event) => updateField(field, event.target.value)}
          />
          {issue && <span role="alert" id={`${controlId}-error`} className="settings-field__error">{t.providerFieldRequired}</span>}
        </label>;
      })}
      {provider.credentialStatus === 'configured' && <label className="settings-check settings-check--danger">
        <input type="checkbox" checked={provider.clearCredential} onChange={(event) => {
          const controlId = translationProviderFieldId(provider.providerId, 'credential');
          onErrorsChange(errors.filter((issue) => issue.controlId !== controlId));
          onChange({
            ...provider,
            clearCredential: event.target.checked,
            credential: event.target.checked ? '' : provider.credential,
          });
        }} />
        <span>{t.clearSavedCredential(name)}</span>
      </label>}
    </div>
  </div>;
}
