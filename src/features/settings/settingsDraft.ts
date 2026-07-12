import type {
  MirrorSettings,
  SaveMirrorSettingsRequest,
  SaveNetworkSettingsRequest,
  SaveTranslationSettingsRequest,
  Settings,
  TranslationProviderId,
  TranslationProviderSettings,
} from '../../models/settings';

export type SettingsCategory = 'general' | 'network' | 'mirrors' | 'translation';
export type PersistedSettingsCategory = Exclude<SettingsCategory, 'general'>;
export type ProviderDraft = TranslationProviderSettings & {
  credential: string;
  clearCredential: boolean;
};
export type MirrorDraft = MirrorSettings & { clientKey: string };
export type SettingsDraft = {
  proxyUrl: string;
  mirrors: MirrorDraft[];
  activeTranslationProvider: TranslationProviderId;
  translationProviders: ProviderDraft[];
};

export function createSettingsDraft(settings: Settings): SettingsDraft {
  return {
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
