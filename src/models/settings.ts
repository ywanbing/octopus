export type TranslationProviderId = 'libretranslate' | 'baidu' | 'google' | 'microsoft';

export type CredentialStatus = 'missing' | 'configured' | 'unavailable';

export type MirrorSettings = {
  id: string;
  name: string;
  urlTemplate: string;
  enabled: boolean;
  sortOrder: number;
};

export type TranslationProviderSettings = {
  providerId: TranslationProviderId;
  endpoint: string | null;
  appId: string | null;
  projectId: string | null;
  region: string | null;
  credentialStatus: CredentialStatus;
};

export type Settings = {
  downloadDirectory: string | null;
  proxyUrl: string | null;
  mirrors: MirrorSettings[];
  activeTranslationProvider: TranslationProviderId;
  translationProviders: TranslationProviderSettings[];
};

export type SaveMirrorSettings = {
  id: string | null;
  name: string;
  urlTemplate: string;
  enabled: boolean;
};

export type SaveTranslationProviderSettings = {
  providerId: TranslationProviderId;
  endpoint: string | null;
  appId: string | null;
  projectId: string | null;
  region: string | null;
  credential: string | null;
  clearCredential: boolean;
};

export type SaveNetworkSettingsRequest = { proxyUrl: string | null };
export type SaveDownloadSettingsRequest = { downloadDirectory: string };
export type SaveMirrorSettingsRequest = { mirrors: SaveMirrorSettings[] };
export type SaveTranslationSettingsRequest = {
  activeTranslationProvider: TranslationProviderId;
  translationProviders: SaveTranslationProviderSettings[];
};

