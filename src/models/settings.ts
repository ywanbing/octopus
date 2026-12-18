export type TranslationProviderId = 'libretranslate' | 'baidu' | 'google' | 'microsoft';
export type TranslationMode = 'provider' | 'ai';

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

export type AiHeaderSettings = {
  id: string;
  name: string;
  valueStatus: CredentialStatus;
};

export type AiProfileSettings = {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  apiKeyStatus: CredentialStatus;
  headers: AiHeaderSettings[];
};

export type Settings = {
  downloadDirectory: string | null;
  proxyUrl: string | null;
  mirrors: MirrorSettings[];
  translationMode: TranslationMode;
  activeAiProfileId: string | null;
  aiProfiles: AiProfileSettings[];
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

export type SaveAiHeaderSettings = {
  id: string;
  name: string;
  value: string | null;
  clearValue: boolean;
};

export type SaveAiProfileSettings = {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  apiKey: string | null;
  clearApiKey: boolean;
  headers: SaveAiHeaderSettings[];
};

export type SaveNetworkSettingsRequest = { proxyUrl: string | null };
export type SaveDownloadSettingsRequest = { downloadDirectory: string };
export type SaveMirrorSettingsRequest = { mirrors: SaveMirrorSettings[] };
export type SaveTranslationSettingsRequest = {
  translationMode: TranslationMode;
  activeAiProfileId: string | null;
  aiProfiles: SaveAiProfileSettings[];
  activeTranslationProvider: TranslationProviderId;
  translationProviders: SaveTranslationProviderSettings[];
};

export type TestAiTranslationRequest = { profile: SaveAiProfileSettings };
export type AiTranslationTestResult = { latencyMs: number; sample?: string };

