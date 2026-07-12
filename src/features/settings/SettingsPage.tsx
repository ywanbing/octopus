import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Radio } from 'antd';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import type { LocaleMode } from '../../i18n/messages';
import { getSettings, saveSettings } from '../../lib/commands';
import type {
  MirrorSettings,
  SaveSettingsRequest,
  Settings,
  TranslationProviderId,
  TranslationProviderSettings,
} from '../../models/settings';

type ProviderDraft = TranslationProviderSettings & {
  credential: string;
  clearCredential: boolean;
};

type SettingsDraft = {
  proxyUrl: string;
  mirrors: MirrorSettings[];
  activeTranslationProvider: TranslationProviderId;
  translationProviders: ProviderDraft[];
};

const providerNames: Record<TranslationProviderId, string> = {
  libretranslate: 'LibreTranslate',
  baidu: 'Baidu',
  google: 'Google',
  microsoft: 'Microsoft',
};

type ProviderField = 'endpoint' | 'appId' | 'projectId' | 'region' | 'credential';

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

function providerFieldId(providerId: TranslationProviderId, field: ProviderField): string {
  return `translation-${providerId}-${field}`;
}

function hasProviderFieldValue(provider: ProviderDraft, field: ProviderField): boolean {
  if (field === 'credential') {
    return !provider.clearCredential && (Boolean(provider.credential.trim()) || provider.credentialStatus === 'configured');
  }
  return Boolean(provider[field]?.trim());
}

function createDraft(settings: Settings): SettingsDraft {
  return {
    proxyUrl: settings.proxyUrl ?? '',
    mirrors: settings.mirrors.map((mirror) => ({ ...mirror })),
    activeTranslationProvider: settings.activeTranslationProvider,
    translationProviders: settings.translationProviders.map((provider) => ({
      ...provider,
      credential: '',
      clearCredential: false,
    })),
  };
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') return error.message;
  return fallback;
}
function saveErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === 'object' && error !== null && 'code' in error && 'message' in error && typeof error.message === 'string') return error.message;
  return fallback;
}


function isValidProxyUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export function SettingsPage() {
  const { mode, setMode, t } = useI18n();
  const queryClient = useQueryClient();
  const settingsQuery = useQuery({ queryKey: ['settings'], queryFn: getSettings });
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const editRevision = useRef(0);
  const [saveSucceeded, setSaveSucceeded] = useState(false);
  const [proxyError, setProxyError] = useState(false);
  const [providerErrors, setProviderErrors] = useState<Partial<Record<ProviderField, boolean>>>({});

  useEffect(() => {
    if (settingsQuery.data) setDraft((current) => current ?? createDraft(settingsQuery.data));
  }, [settingsQuery.data]);

  const saveMutation = useMutation({
    mutationFn: ({ request }: { request: SaveSettingsRequest; revision: number }) => saveSettings(request),
    onSuccess: (settings, submission) => {
      queryClient.setQueryData(['settings'], settings);
      void queryClient.invalidateQueries({ queryKey: ['releases'] });
      if (editRevision.current === submission.revision) {
        setDraft(createDraft(settings));
        setSaveSucceeded(true);
      }
    },
  });

  const editDraft = (update: (current: SettingsDraft) => SettingsDraft) => {
    setSaveSucceeded(false);
    editRevision.current += 1;
    setDraft((current) => current ? update(current) : current);
  };

  const updateMirror = (index: number, patch: Partial<MirrorSettings>) => {
    editDraft((current) => ({
      ...current,
      mirrors: current.mirrors.map((mirror, mirrorIndex) => mirrorIndex === index ? { ...mirror, ...patch } : mirror),
    }));
  };

  const updateProvider = (providerId: TranslationProviderId, patch: Partial<ProviderDraft>) => {
    editDraft((current) => ({
      ...current,
      translationProviders: current.translationProviders.map((provider) =>
        provider.providerId === providerId ? { ...provider, ...patch } : provider),
    }));
  };

  const editProvider = (providerId: TranslationProviderId, field: ProviderField, value: string) => {
    setProviderErrors((current) => ({ ...current, [field]: false }));
    updateProvider(providerId, field === 'credential'
      ? { credential: value, clearCredential: false }
      : { [field]: value });
  };

  const addMirror = () => {
    editDraft((current) => {
      const sortOrder = current.mirrors.reduce((maximum, mirror) => Math.max(maximum, mirror.sortOrder), -1) + 1;
      return {
        ...current,
        mirrors: [...current.mirrors, { id: '', name: '', urlTemplate: '', enabled: true, sortOrder }],
      };
    });
  };

  const removeMirror = (index: number) => {
    editDraft((current) => ({
      ...current,
      mirrors: current.mirrors
        .filter((_, mirrorIndex) => mirrorIndex !== index)
        .map((mirror, sortOrder) => ({ ...mirror, sortOrder })),
    }));
  };

  const moveMirror = (index: number, offset: -1 | 1) => {
    editDraft((current) => {
      const destination = index + offset;
      if (destination < 0 || destination >= current.mirrors.length) return current;
      const mirrors = [...current.mirrors];
      [mirrors[index], mirrors[destination]] = [mirrors[destination], mirrors[index]];
      return { ...current, mirrors: mirrors.map((mirror, sortOrder) => ({ ...mirror, sortOrder })) };
    });
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft) return;
    const activeProvider = draft.translationProviders.find((provider) => provider.providerId === draft.activeTranslationProvider);
    const missingProviderFields = activeProvider
      ? requiredProviderFields[activeProvider.providerId].filter((field) => !hasProviderFieldValue(activeProvider, field))
      : [];
    if (!isValidProxyUrl(draft.proxyUrl) || missingProviderFields.length > 0) {
      setProxyError(!isValidProxyUrl(draft.proxyUrl));
      setProviderErrors(Object.fromEntries(missingProviderFields.map((field) => [field, true])));
      setSaveSucceeded(false);
      return;
    }
    setProviderErrors({});

    const request: SaveSettingsRequest = {
      proxyUrl: draft.proxyUrl.trim() || null,
      mirrors: draft.mirrors.map((mirror) => ({
        id: mirror.id || null,
        name: mirror.name.trim(),
        urlTemplate: mirror.urlTemplate.trim(),
        enabled: mirror.enabled,
      })),
      activeTranslationProvider: draft.activeTranslationProvider,
      translationProviders: draft.translationProviders.map((provider) => ({
        providerId: provider.providerId,
        endpoint: provider.endpoint?.trim() || null,
        appId: provider.appId?.trim() || null,
        projectId: provider.projectId?.trim() || null,
        region: provider.region?.trim() || null,
        credential: provider.credential.trim() || null,
        clearCredential: provider.clearCredential,
      })),
    };
    setSaveSucceeded(false);
    saveMutation.mutate({ request, revision: editRevision.current });
  };

  return <main className="settings-page">
    <h1>{t.settings}</h1>
    <div className="settings-page__content">
      <section className="settings-section settings-section--language" aria-labelledby="settings-language-heading" aria-describedby="settings-language-description">
        <div>
          <h2 id="settings-language-heading">{t.language}</h2>
          <p id="settings-language-description">{t.languageDescription}</p>
        </div>
        <Radio.Group value={mode} onChange={(event) => setMode(event.target.value as LocaleMode)}>
          <Radio value="system">{t.languageSystem}</Radio>
          <Radio value="zh-CN">{t.languageChinese}</Radio>
          <Radio value="en">{t.languageEnglish}</Radio>
        </Radio.Group>
      </section>

      {settingsQuery.isPending && <div className="settings-feedback" role="status" aria-label={t.loadingSettings}>{t.loadingSettings}</div>}
      {settingsQuery.isError && <div className="settings-feedback settings-feedback--error" role="alert">
        <span>{errorMessage(settingsQuery.error, t.settingsLoadFailed)}</span>
        <button
          className="settings-retry"
          type="button"
          disabled={settingsQuery.isFetching}
          onClick={() => void settingsQuery.refetch()}
        >
          {settingsQuery.isFetching ? t.loadingSettings : t.retry}
        </button>
      </div>}

      {draft && <form className="settings-form" onSubmit={submit}>
        <section className="settings-section" aria-labelledby="network-settings-heading">
          <h2 id="network-settings-heading">{t.networkSettings}</h2>
          <label className="settings-field">
            <span>{t.proxyUrl}</span>
            <input
              value={draft.proxyUrl}
              aria-invalid={proxyError || undefined}
              aria-describedby={proxyError ? 'proxy-url-error' : undefined}
              onChange={(event) => {
                setProxyError(false);
                editDraft((current) => ({ ...current, proxyUrl: event.target.value }));
              }}
            />
            {proxyError && <span id="proxy-url-error" className="settings-field__error">{t.proxyUrlInvalid}</span>}
          </label>
          <p>{t.mirrorDirectConnection}</p>
        </section>

        <section className="settings-section" aria-labelledby="mirror-settings-heading">
          <h2 id="mirror-settings-heading">{t.downloadMirrors}</h2>
          <button className="settings-add-mirror" type="button" onClick={addMirror}>{t.addMirror}</button>
          <div className="settings-list">
            {draft.mirrors.map((mirror, index) => <fieldset className="settings-card" key={mirror.id || index}>
              <legend>{mirror.name || `${t.downloadMirrors} ${index + 1}`}</legend>
              <label className="settings-field">
                <span>{t.mirrorName(index + 1)}</span>
                <input value={mirror.name} onChange={(event) => updateMirror(index, { name: event.target.value })} />
              </label>
              <label className="settings-field">
                <span>{t.mirrorUrlTemplate(index + 1)}</span>
                <input value={mirror.urlTemplate} onChange={(event) => updateMirror(index, { urlTemplate: event.target.value })} />
              </label>
              <label className="settings-check">
                <input type="checkbox" checked={mirror.enabled} onChange={(event) => updateMirror(index, { enabled: event.target.checked })} />
                <span>{t.mirrorEnabled(index + 1)}</span>
              </label>
              <div className="settings-card__actions">
                <button className="settings-card__action" type="button" aria-label={t.moveMirrorUp(index + 1)} disabled={index === 0} onClick={() => moveMirror(index, -1)}>{t.moveMirrorUp(index + 1)}</button>
                <button className="settings-card__action" type="button" aria-label={t.moveMirrorDown(index + 1)} disabled={index === draft.mirrors.length - 1} onClick={() => moveMirror(index, 1)}>{t.moveMirrorDown(index + 1)}</button>
                <button className="settings-card__action" type="button" aria-label={t.removeMirror(index + 1)} onClick={() => removeMirror(index)}>{t.removeMirror(index + 1)}</button>
              </div>
            </fieldset>)}
          </div>
        </section>

        <section className="settings-section" aria-labelledby="translation-settings-heading">
          <h2 id="translation-settings-heading">{t.translationSettings}</h2>
          <fieldset className="settings-provider-choice">
            <legend>{t.activeTranslationProvider}</legend>
            {draft.translationProviders.map((provider) => <label key={provider.providerId}>
              <input
                type="radio"
                name="translation-provider"
                value={provider.providerId}
                checked={draft.activeTranslationProvider === provider.providerId}
                onChange={() => {
                  setProviderErrors({});
                  editDraft((current) => ({ ...current, activeTranslationProvider: provider.providerId }));
                }}
              />
              <span>{providerNames[provider.providerId]}</span>
            </label>)}
          </fieldset>

          <div className="settings-list">
            {draft.translationProviders.map((provider) => {
              const name = providerNames[provider.providerId];
              const credentialStatus = provider.credentialStatus === 'configured'
                ? t.credentialConfigured
                : provider.credentialStatus === 'missing' ? t.credentialMissing : t.credentialUnavailable;
              const isActive = provider.providerId === draft.activeTranslationProvider;
              const renderField = (field: ProviderField) => {
                const id = providerFieldId(provider.providerId, field);
                const invalid = isActive && Boolean(providerErrors[field]);
                const errorId = `${id}-error`;
                const labels: Record<ProviderField, string> = {
                  endpoint: t.providerEndpoint(name),
                  appId: t.providerAppId(name),
                  projectId: t.providerProjectId(name),
                  region: t.providerRegion(name),
                  credential: t.providerCredential(provider.providerId),
                };
                const value = field === 'credential' ? provider.credential : provider[field] ?? '';
                return <label className="settings-field" key={field}>
                  <span>{labels[field]}</span>
                  <input
                    id={id}
                    type={field === 'credential' ? 'password' : 'text'}
                    autoComplete={field === 'credential' ? 'new-password' : undefined}
                    value={value}
                    aria-invalid={invalid || undefined}
                    aria-describedby={invalid ? errorId : undefined}
                    onChange={(event) => editProvider(provider.providerId, field, event.target.value)}
                  />
                  {invalid && <span id={errorId} className="settings-field__error">{t.providerFieldRequired}</span>}
                </label>;
              };
              return <fieldset className="settings-card" key={provider.providerId}>
                <legend>{name}</legend>
                <p className={`credential-status credential-status--${provider.credentialStatus}`}>{credentialStatus}</p>
                {providerFields[provider.providerId].map(renderField)}
                {provider.credentialStatus === 'configured' && <label className="settings-check settings-check--danger">
                  <input type="checkbox" checked={provider.clearCredential} onChange={(event) => {
                    setProviderErrors((current) => ({ ...current, credential: false }));
                    updateProvider(provider.providerId, { clearCredential: event.target.checked, credential: event.target.checked ? '' : provider.credential });
                  }} />
                  <span>{t.clearSavedCredential(name)}</span>
                </label>}
              </fieldset>;
            })}
          </div>
        </section>

        {saveMutation.isError && <div className="settings-feedback settings-feedback--error" role="alert">
          {saveErrorMessage(saveMutation.error, t.settingsSaveFailed)}
        </div>}
        {saveMutation.isPending && <div className="settings-feedback" role="status">{t.savingSettings}</div>}
        {saveSucceeded && <div className="settings-feedback settings-feedback--success" role="status">{t.settingsSaved}</div>}
        <div className="settings-actions">
          <button className="settings-save" type="submit" disabled={saveMutation.isPending}>{t.saveSettings}</button>
        </div>
      </form>}
    </div>
  </main>;
}
