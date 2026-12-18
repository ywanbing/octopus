import type {
  AiHeaderSettings,
  AiProfileSettings,
  MirrorSettings,
  SaveDownloadSettingsRequest,
  SaveMirrorSettingsRequest,
  SaveAiProfileSettings,
  SaveNetworkSettingsRequest,
  SaveTranslationSettingsRequest,
  Settings,
  TranslationMode,
  TranslationProviderId,
  TranslationProviderSettings,
} from '../../models/settings';

export const SETTINGS_CATEGORIES = ['general', 'network', 'downloads', 'mirrors', 'translation', 'about'] as const;
export type SettingsCategory = typeof SETTINGS_CATEGORIES[number];
export type PersistedSettingsCategory = Exclude<SettingsCategory, 'general' | 'about'>;

export function isPersistedSettingsCategory(category: SettingsCategory): category is PersistedSettingsCategory {
  return category !== 'general' && category !== 'about';
}
export type ProviderDraft = TranslationProviderSettings & {
  credential: string;
  clearCredential: boolean;
};
export type AiHeaderDraft = AiHeaderSettings & {
  value: string;
  clearValue: boolean;
};
export type AiProfileDraft = Omit<AiProfileSettings, 'headers'> & {
  apiKey: string;
  clearApiKey: boolean;
  headers: AiHeaderDraft[];
};
export type TranslationSettingsDraft = {
  mode: TranslationMode;
  activeAiProfileId: string | null;
  aiProfiles: AiProfileDraft[];
  activeProviderId: TranslationProviderId;
  providers: ProviderDraft[];
};
export type MirrorDraft = MirrorSettings & { clientKey: string };
export type SettingsDraft = {
  downloadDirectory: string;
  proxyUrl: string;
  mirrors: MirrorDraft[];
  defaultSource: string;
  translation: TranslationSettingsDraft;
};

export function createAiProfileDraft(): AiProfileDraft {
  return {
    id: crypto.randomUUID(),
    name: '',
    baseUrl: '',
    model: '',
    apiKeyStatus: 'missing',
    apiKey: '',
    clearApiKey: false,
    headers: [],
  };
}

export function createAiHeaderDraft(): AiHeaderDraft {
  return {
    id: crypto.randomUUID(),
    name: '',
    valueStatus: 'missing',
    value: '',
    clearValue: false,
  };
}

export function mirrorSource(mirror: MirrorDraft): string {
  return mirror.id || mirror.clientKey;
}

export function availableSource(mirrors: MirrorDraft[], source: string): string {
  return mirrors.some((mirror) => mirror.enabled && mirrorSource(mirror) === source) ? source : 'original';
}

export function copyName(name: string, items: { name: string }[], locale: string): string {
  const base = locale.startsWith('zh') ? `${name} 副本` : `${name} copy`;
  const names = new Set(items.map((item) => item.name.trim().toLowerCase()));
  let copy = base;
  for (let i = 2; names.has(copy.toLowerCase()); i++) copy = `${base} ${i}`;
  return copy;
}

export function createSettingsDraft(settings: Settings, defaultSource = 'original'): SettingsDraft {
  return {
    downloadDirectory: settings.downloadDirectory ?? '',
    proxyUrl: settings.proxyUrl ?? '',
    defaultSource: settings.mirrors.some((mirror) => mirror.enabled && mirror.id === defaultSource) ? defaultSource : 'original',
    mirrors: settings.mirrors.map((mirror) => ({
      ...mirror,
      clientKey: `saved:${mirror.id}`,
    })),
    translation: {
      mode: settings.translationMode,
      activeAiProfileId: settings.activeAiProfileId,
      aiProfiles: settings.aiProfiles.map((profile) => ({
        ...profile,
        apiKey: '',
        clearApiKey: false,
        headers: profile.headers.map((header) => ({
          ...header,
          value: '',
          clearValue: false,
        })),
      })),
      activeProviderId: settings.activeTranslationProvider,
      providers: settings.translationProviders.map((provider) => ({
        ...provider,
        credential: '',
        clearCredential: false,
      })),
    },
  };
}

function mirrorsEqual(current: MirrorDraft[], baseline: MirrorDraft[]): boolean {
  if (current.length !== baseline.length) return false;

  for (let index = 0; index < current.length; index += 1) {
    const currentMirror = current[index];
    const baselineMirror = baseline[index];
    if (
      currentMirror.id !== baselineMirror.id
      || currentMirror.name !== baselineMirror.name
      || currentMirror.urlTemplate !== baselineMirror.urlTemplate
      || currentMirror.enabled !== baselineMirror.enabled
    ) return false;
  }

  return true;
}

function providersEqual(current: ProviderDraft[], baseline: ProviderDraft[]): boolean {
  if (current.length !== baseline.length) return false;

  for (let index = 0; index < current.length; index += 1) {
    const currentProvider = current[index];
    const baselineProvider = baseline[index];
    if (
      currentProvider.providerId !== baselineProvider.providerId
      || currentProvider.endpoint !== baselineProvider.endpoint
      || currentProvider.appId !== baselineProvider.appId
      || currentProvider.projectId !== baselineProvider.projectId
      || currentProvider.region !== baselineProvider.region
      || currentProvider.credentialStatus !== baselineProvider.credentialStatus
      || currentProvider.credential !== baselineProvider.credential
      || currentProvider.clearCredential !== baselineProvider.clearCredential
    ) return false;
  }

  return true;
}

function headersEqual(current: AiHeaderDraft[], baseline: AiHeaderDraft[]): boolean {
  if (current.length !== baseline.length) return false;

  return current.every((header, index) => {
    const baselineHeader = baseline[index];
    return header.id === baselineHeader.id
      && header.name === baselineHeader.name
      && header.valueStatus === baselineHeader.valueStatus
      && header.value === baselineHeader.value
      && header.clearValue === baselineHeader.clearValue;
  });
}

function profilesEqual(current: AiProfileDraft[], baseline: AiProfileDraft[]): boolean {
  if (current.length !== baseline.length) return false;

  return current.every((profile, index) => {
    const baselineProfile = baseline[index];
    return profile.id === baselineProfile.id
      && profile.name === baselineProfile.name
      && profile.baseUrl === baselineProfile.baseUrl
      && profile.model === baselineProfile.model
      && profile.apiKeyStatus === baselineProfile.apiKeyStatus
      && profile.apiKey === baselineProfile.apiKey
      && profile.clearApiKey === baselineProfile.clearApiKey
      && headersEqual(profile.headers, baselineProfile.headers);
  });
}

function translationEqual(current: TranslationSettingsDraft, baseline: TranslationSettingsDraft): boolean {
  return current.mode === baseline.mode
    && current.activeAiProfileId === baseline.activeAiProfileId
    && profilesEqual(current.aiProfiles, baseline.aiProfiles)
    && current.activeProviderId === baseline.activeProviderId
    && providersEqual(current.providers, baseline.providers);
}

export function isCategoryDirty(
  category: SettingsCategory,
  current: SettingsDraft,
  baseline: SettingsDraft,
): boolean {
  switch (category) {
    case 'general':
    case 'about':
      return false;
    case 'network':
      return current.proxyUrl !== baseline.proxyUrl;
    case 'downloads':
      return current.downloadDirectory !== baseline.downloadDirectory;
    case 'mirrors':
      return current.defaultSource !== baseline.defaultSource || !mirrorsEqual(current.mirrors, baseline.mirrors);
    case 'translation':
      return !translationEqual(current.translation, baseline.translation);
  }
}

export function resetCategoryDraft(
  category: SettingsCategory,
  current: SettingsDraft,
  baseline: SettingsDraft,
): SettingsDraft {
  switch (category) {
    case 'general':
    case 'about':
      return current;
    case 'network':
      return { ...current, proxyUrl: baseline.proxyUrl };
    case 'downloads':
      return { ...current, downloadDirectory: baseline.downloadDirectory };
    case 'mirrors':
      return { ...current, mirrors: baseline.mirrors, defaultSource: baseline.defaultSource };
    case 'translation':
      return { ...current, translation: baseline.translation };
  }
}

function trimmedOrNull(value: string | null): string | null {
  return value?.trim() || null;
}

export function validProxy(value: string): boolean {
  if (!value.trim()) return true;
  try {
    const parsed = new URL(value.trim());
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export function buildNetworkRequest(draft: SettingsDraft): SaveNetworkSettingsRequest {
  return { proxyUrl: trimmedOrNull(draft.proxyUrl) };
}

export function buildDownloadRequest(draft: SettingsDraft): SaveDownloadSettingsRequest {
  return { downloadDirectory: draft.downloadDirectory };
}

export function buildMirrorRequest(draft: SettingsDraft): SaveMirrorSettingsRequest {
  return {
    mirrors: draft.mirrors.map((mirror) => ({
      id: trimmedOrNull(mirror.id),
      name: mirror.name.trim(),
      urlTemplate: mirror.urlTemplate.trim(),
      enabled: mirror.enabled,
    })),
  };
}

export function buildAiProfileRequest(profile: AiProfileDraft): SaveAiProfileSettings {
  return {
    id: profile.id,
    name: profile.name.trim(),
    baseUrl: profile.baseUrl.trim(),
    model: profile.model.trim(),
    apiKey: profile.clearApiKey ? null : trimmedOrNull(profile.apiKey),
    clearApiKey: profile.clearApiKey,
    headers: profile.headers
      .filter((header) => Boolean(header.name.trim())
        || Boolean(header.value.trim())
        || (header.valueStatus === 'configured' && !header.clearValue)
        || header.clearValue)
      .map((header) => ({
        id: header.id,
        name: header.name.trim(),
        value: header.clearValue ? null : trimmedOrNull(header.value),
        clearValue: header.clearValue,
      })),
  };
}

export function buildTranslationRequest(draft: SettingsDraft): SaveTranslationSettingsRequest {
  return {
    translationMode: draft.translation.mode,
    activeAiProfileId: draft.translation.activeAiProfileId,
    aiProfiles: draft.translation.aiProfiles.map(buildAiProfileRequest),
    activeTranslationProvider: draft.translation.activeProviderId,
    translationProviders: draft.translation.providers.map((provider) => ({
      providerId: provider.providerId,
      endpoint: trimmedOrNull(provider.endpoint),
      appId: trimmedOrNull(provider.appId),
      projectId: trimmedOrNull(provider.projectId),
      region: trimmedOrNull(provider.region),
      credential: provider.clearCredential ? null : trimmedOrNull(provider.credential),
      clearCredential: provider.clearCredential,
    })),
  };
}

function mergeProviderDraft(
  current: ProviderDraft,
  submitted: ProviderDraft,
  canonical: ProviderDraft,
): ProviderDraft {
  return {
    ...canonical,
    endpoint: current.endpoint === submitted.endpoint ? canonical.endpoint : current.endpoint,
    appId: current.appId === submitted.appId ? canonical.appId : current.appId,
    projectId: current.projectId === submitted.projectId ? canonical.projectId : current.projectId,
    region: current.region === submitted.region ? canonical.region : current.region,
    credentialStatus: canonical.credentialStatus,
    credential: current.credential === submitted.credential ? canonical.credential : current.credential,
    clearCredential: current.clearCredential === submitted.clearCredential
      ? canonical.clearCredential
      : current.clearCredential,
  };
}

function mergeAiHeaderDraft(
  current: AiHeaderDraft,
  submitted: AiHeaderDraft,
  canonical: AiHeaderDraft,
): AiHeaderDraft {
  return {
    ...canonical,
    name: current.name === submitted.name ? canonical.name : current.name,
    valueStatus: canonical.valueStatus,
    value: current.value === submitted.value ? canonical.value : current.value,
    clearValue: current.clearValue === submitted.clearValue ? canonical.clearValue : current.clearValue,
  };
}

function mergeAiProfileDraft(
  current: AiProfileDraft,
  submitted: AiProfileDraft,
  canonical: AiProfileDraft,
): AiProfileDraft {
  const headers = current.headers.reduce<AiHeaderDraft[]>((merged, currentHeader) => {
    const submittedHeader = submitted.headers.find((header) => header.id === currentHeader.id);
    const canonicalHeader = canonical.headers.find((header) => header.id === currentHeader.id);
    if (submittedHeader?.clearValue && !canonicalHeader) {
      const changedWhileSaving = currentHeader.name !== submittedHeader.name
        || currentHeader.value !== submittedHeader.value
        || currentHeader.clearValue !== submittedHeader.clearValue;
      if (changedWhileSaving) {
        merged.push({ ...currentHeader, valueStatus: 'missing', clearValue: false });
      }
    } else {
      merged.push(submittedHeader && canonicalHeader
        ? mergeAiHeaderDraft(currentHeader, submittedHeader, canonicalHeader)
        : currentHeader);
    }
    return merged;
  }, []);
  return {
    ...canonical,
    name: current.name === submitted.name ? canonical.name : current.name,
    baseUrl: current.baseUrl === submitted.baseUrl ? canonical.baseUrl : current.baseUrl,
    model: current.model === submitted.model ? canonical.model : current.model,
    apiKeyStatus: canonical.apiKeyStatus,
    apiKey: current.apiKey === submitted.apiKey ? canonical.apiKey : current.apiKey,
    clearApiKey: current.clearApiKey === submitted.clearApiKey ? canonical.clearApiKey : current.clearApiKey,
    headers,
  };
}

function mergeTranslationDraft(
  current: TranslationSettingsDraft,
  submitted: TranslationSettingsDraft,
  canonical: TranslationSettingsDraft,
): TranslationSettingsDraft {
  const aiProfiles = current.aiProfiles.map((currentProfile) => {
    const submittedProfile = submitted.aiProfiles.find((profile) => profile.id === currentProfile.id);
    const canonicalProfile = canonical.aiProfiles.find((profile) => profile.id === currentProfile.id);
    return submittedProfile && canonicalProfile
      ? mergeAiProfileDraft(currentProfile, submittedProfile, canonicalProfile)
      : currentProfile;
  });
  const providers = current.providers.map((currentProvider) => {
    const submittedProvider = submitted.providers.find(
      (provider) => provider.providerId === currentProvider.providerId,
    );
    const canonicalProvider = canonical.providers.find(
      (provider) => provider.providerId === currentProvider.providerId,
    );
    return submittedProvider && canonicalProvider
      ? mergeProviderDraft(currentProvider, submittedProvider, canonicalProvider)
      : currentProvider;
  });
  return {
    mode: current.mode === submitted.mode ? canonical.mode : current.mode,
    activeAiProfileId: current.activeAiProfileId === submitted.activeAiProfileId
      ? canonical.activeAiProfileId
      : current.activeAiProfileId,
    aiProfiles,
    activeProviderId: current.activeProviderId === submitted.activeProviderId
      ? canonical.activeProviderId
      : current.activeProviderId,
    providers,
  };
}

export function reconcileCategorySaveSuccess(
  category: PersistedSettingsCategory,
  currentDraft: SettingsDraft,
  submittedDraft: SettingsDraft,
  canonicalSettings: Settings,
): { draft: SettingsDraft; baseline: SettingsDraft } {
  // New mirrors have only a client key until the backend assigns IDs in submission order.
  const selectedIndex = submittedDraft.mirrors.findIndex((mirror) => mirrorSource(mirror) === submittedDraft.defaultSource);
  const source = category === 'mirrors' ? canonicalSettings.mirrors[selectedIndex]?.id : submittedDraft.defaultSource;
  const baseline = createSettingsDraft(canonicalSettings, source);
  if (!isCategoryDirty(category, currentDraft, submittedDraft)) return { draft: baseline, baseline };

  let draft = resetCategoryDraft(category, baseline, currentDraft);
  if (category === 'mirrors') {
    const mirrors = currentDraft.mirrors.map((currentMirror) => {
      const submittedIndex = submittedDraft.mirrors.findIndex((mirror) => mirror.clientKey === currentMirror.clientKey);
      if (submittedIndex < 0 || !baseline.mirrors[submittedIndex]) return currentMirror;
      const submittedMirror = submittedDraft.mirrors[submittedIndex];
      const canonicalMirror = baseline.mirrors[submittedIndex];
      return {
        ...canonicalMirror,
        id: currentMirror.id === submittedMirror.id ? canonicalMirror.id : currentMirror.id,
        name: currentMirror.name === submittedMirror.name ? canonicalMirror.name : currentMirror.name,
        urlTemplate: currentMirror.urlTemplate === submittedMirror.urlTemplate
          ? canonicalMirror.urlTemplate
          : currentMirror.urlTemplate,
        enabled: currentMirror.enabled === submittedMirror.enabled ? canonicalMirror.enabled : currentMirror.enabled,
        clientKey: currentMirror.clientKey,
      };
    });
    const selected = currentDraft.mirrors.findIndex((mirror) => mirrorSource(mirror) === currentDraft.defaultSource);
    draft = { ...baseline, mirrors, defaultSource: selected < 0 ? 'original' : mirrorSource(mirrors[selected]) };
  } else if (category === 'translation') {
    draft = {
      ...baseline,
      translation: mergeTranslationDraft(currentDraft.translation, submittedDraft.translation, baseline.translation),
    };
  }

  return { draft, baseline };
}
