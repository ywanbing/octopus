import type {
  MirrorSettings,
  SaveDownloadSettingsRequest,
  SaveMirrorSettingsRequest,
  SaveNetworkSettingsRequest,
  SaveTranslationSettingsRequest,
  Settings,
  TranslationProviderId,
  TranslationProviderSettings,
} from '../../models/settings';

export const SETTINGS_CATEGORIES = ['general', 'network', 'downloads', 'mirrors', 'translation'] as const;
export type SettingsCategory = typeof SETTINGS_CATEGORIES[number];
export type PersistedSettingsCategory = Exclude<SettingsCategory, 'general'>;
export type ProviderDraft = TranslationProviderSettings & {
  credential: string;
  clearCredential: boolean;
};
export type MirrorDraft = MirrorSettings & { clientKey: string };
export type SettingsDraft = {
  downloadDirectory: string;
  proxyUrl: string;
  mirrors: MirrorDraft[];
  activeTranslationProvider: TranslationProviderId;
  translationProviders: ProviderDraft[];
};

export function createSettingsDraft(settings: Settings): SettingsDraft {
  return {
    downloadDirectory: settings.downloadDirectory ?? '',
    proxyUrl: settings.proxyUrl ?? '',
    mirrors: settings.mirrors.map((mirror) => ({
      ...mirror,
      clientKey: `saved:${mirror.id}`,
    })),
    activeTranslationProvider: settings.activeTranslationProvider,
    translationProviders: settings.translationProviders.map((provider) => ({
      ...provider,
      credential: '',
      clearCredential: false,
    })),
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

export function isCategoryDirty(
  category: SettingsCategory,
  current: SettingsDraft,
  baseline: SettingsDraft,
): boolean {
  switch (category) {
    case 'general':
      return false;
    case 'network':
      return current.proxyUrl !== baseline.proxyUrl;
    case 'downloads':
      return current.downloadDirectory !== baseline.downloadDirectory;
    case 'mirrors':
      return !mirrorsEqual(current.mirrors, baseline.mirrors);
    case 'translation':
      return current.activeTranslationProvider !== baseline.activeTranslationProvider
        || !providersEqual(current.translationProviders, baseline.translationProviders);
  }
}

export function resetCategoryDraft(
  category: SettingsCategory,
  current: SettingsDraft,
  baseline: SettingsDraft,
): SettingsDraft {
  switch (category) {
    case 'general':
      return current;
    case 'network':
      return { ...current, proxyUrl: baseline.proxyUrl };
    case 'downloads':
      return { ...current, downloadDirectory: baseline.downloadDirectory };
    case 'mirrors':
      return { ...current, mirrors: baseline.mirrors };
    case 'translation':
      return {
        ...current,
        activeTranslationProvider: baseline.activeTranslationProvider,
        translationProviders: baseline.translationProviders,
      };
  }
}

function trimmedOrNull(value: string | null): string | null {
  return value?.trim() || null;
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

export function buildTranslationRequest(draft: SettingsDraft): SaveTranslationSettingsRequest {
  return {
    activeTranslationProvider: draft.activeTranslationProvider,
    translationProviders: draft.translationProviders.map((provider) => ({
      providerId: provider.providerId,
      endpoint: trimmedOrNull(provider.endpoint),
      appId: trimmedOrNull(provider.appId),
      projectId: trimmedOrNull(provider.projectId),
      region: trimmedOrNull(provider.region),
      credential: trimmedOrNull(provider.credential),
      clearCredential: provider.clearCredential,
    })),
  };
}

export function reconcileCategorySaveSuccess(
  category: PersistedSettingsCategory,
  currentDraft: SettingsDraft,
  submittedDraft: SettingsDraft,
  canonicalSettings: Settings,
): { draft: SettingsDraft; baseline: SettingsDraft } {
  const baseline = createSettingsDraft(canonicalSettings);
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
    draft = { ...baseline, mirrors };
  } else if (category === 'translation') {
    const translationProviders = currentDraft.translationProviders.map((currentProvider) => {
      const submittedProvider = submittedDraft.translationProviders.find(
        (provider) => provider.providerId === currentProvider.providerId,
      );
      const canonicalProvider = baseline.translationProviders.find(
        (provider) => provider.providerId === currentProvider.providerId,
      );
      if (!submittedProvider || !canonicalProvider) return currentProvider;
      const credentialWasSubmitted = Boolean(submittedProvider.credential.trim()) || submittedProvider.clearCredential;
      const credentialIntentChanged = currentProvider.credential !== submittedProvider.credential
        || currentProvider.clearCredential !== submittedProvider.clearCredential;
      return {
        ...canonicalProvider,
        endpoint: currentProvider.endpoint === submittedProvider.endpoint ? canonicalProvider.endpoint : currentProvider.endpoint,
        appId: currentProvider.appId === submittedProvider.appId ? canonicalProvider.appId : currentProvider.appId,
        projectId: currentProvider.projectId === submittedProvider.projectId ? canonicalProvider.projectId : currentProvider.projectId,
        region: currentProvider.region === submittedProvider.region ? canonicalProvider.region : currentProvider.region,
        credentialStatus: credentialIntentChanged
          ? currentProvider.credentialStatus
          : credentialWasSubmitted ? canonicalProvider.credentialStatus : currentProvider.credentialStatus,
        credential: currentProvider.credential === submittedProvider.credential
          ? canonicalProvider.credential
          : currentProvider.credential,
        clearCredential: currentProvider.clearCredential === submittedProvider.clearCredential
          ? canonicalProvider.clearCredential
          : currentProvider.clearCredential,
      };
    });
    draft = {
      ...baseline,
      activeTranslationProvider: currentDraft.activeTranslationProvider === submittedDraft.activeTranslationProvider
        ? baseline.activeTranslationProvider
        : currentDraft.activeTranslationProvider,
      translationProviders,
    };
  }

  return { draft, baseline };
}
