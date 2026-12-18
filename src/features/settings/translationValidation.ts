import type { TranslationProviderId } from '../../models/settings';
import type { ProviderDraft, TranslationSettingsDraft } from './settingsDraft';

export type AiProfileField = 'name' | 'model' | 'baseUrl' | 'apiKey';
export type AiHeaderField = 'name' | 'value';
export type TranslationProviderField = 'endpoint' | 'appId' | 'projectId' | 'region' | 'credential';

export type TranslationValidationCode =
  | 'active_ai_profile_required'
  | 'profile_name_required'
  | 'profile_name_duplicate'
  | 'profile_base_url_required'
  | 'profile_base_url_invalid'
  | 'profile_model_required'
  | 'header_name_required'
  | 'header_value_required'
  | 'header_name_invalid'
  | 'header_name_duplicate'
  | 'header_name_reserved'
  | 'provider_field_required';

type AiTranslationValidationCode = Exclude<TranslationValidationCode, 'provider_field_required'>;

export type TranslationValidationIssue = {
  kind: 'ai';
  profileId: string | null;
  headerId?: string;
  code: AiTranslationValidationCode;
  controlId: string;
} | {
  kind: 'provider';
  providerId: TranslationProviderId;
  code: 'provider_field_required';
  controlId: string;
};

const HTTP_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const RESERVED_HEADERS: Record<string, true> = { host: true, 'content-length': true, 'content-type': true };
const requiredProviderFields: Record<TranslationProviderId, TranslationProviderField[]> = {
  libretranslate: ['endpoint'],
  baidu: ['appId', 'credential'],
  google: ['projectId', 'credential'],
  microsoft: ['credential'],
};


export function aiProfileFieldId(profileId: string, field: AiProfileField): string {
  return `translation-ai-${encodeURIComponent(profileId)}-${field}`;
}


export function aiProfileUseActionId(profileId: string): string {
  return `translation-ai-${encodeURIComponent(profileId)}-use`;
}
export function aiHeaderFieldId(profileId: string, headerId: string, field: AiHeaderField): string {
  return `translation-ai-${encodeURIComponent(profileId)}-header-${encodeURIComponent(headerId)}-${field}`;
}

export function translationProviderFieldId(
  providerId: TranslationProviderId,
  field: TranslationProviderField,
): string {
  return `translation-${providerId}-${field}`;
}

function providerHasValue(provider: ProviderDraft, field: TranslationProviderField): boolean {
  if (field === 'credential') {
    return !provider.clearCredential
      && (Boolean(provider.credential.trim()) || provider.credentialStatus === 'configured');
  }
  return Boolean(provider[field]?.trim());
}

export function validBaseUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && !parsed.username
      && !parsed.password
      && !parsed.href.includes('?')
      && !parsed.href.includes('#')
      && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function duplicateIndexes(values: string[]): Set<number> {
  const groups = new Map<string, number[]>();
  values.forEach((value, index) => {
    if (!value) return;
    const indexes = groups.get(value) ?? [];
    indexes.push(index);
    groups.set(value, indexes);
  });
  return new Set([...groups.values()].filter((indexes) => indexes.length > 1).flat());
}

export function validateTranslationDraft(value: TranslationSettingsDraft): TranslationValidationIssue[] {
  const issues: TranslationValidationIssue[] = [];
  if (value.mode === 'ai' && (!value.activeAiProfileId
    || !value.aiProfiles.some((profile) => profile.id === value.activeAiProfileId))) {
    const firstProfileId = value.aiProfiles[0]?.id ?? null;
    issues.push({
      kind: 'ai',
      profileId: firstProfileId,
      code: 'active_ai_profile_required',
      controlId: firstProfileId ? aiProfileUseActionId(firstProfileId) : 'translation-add-ai-profile',
    });
  }

  const duplicateProfiles = duplicateIndexes(value.aiProfiles.map((profile) => profile.name.trim()));
  value.aiProfiles.forEach((profile, profileIndex) => {
    const name = profile.name.trim();
    const baseUrl = profile.baseUrl.trim();
    const model = profile.model.trim();
    if (!name) issues.push({ kind: 'ai', profileId: profile.id, code: 'profile_name_required', controlId: aiProfileFieldId(profile.id, 'name') });
    else if (duplicateProfiles.has(profileIndex)) {
      issues.push({ kind: 'ai', profileId: profile.id, code: 'profile_name_duplicate', controlId: aiProfileFieldId(profile.id, 'name') });
    }
    if (!model) issues.push({ kind: 'ai', profileId: profile.id, code: 'profile_model_required', controlId: aiProfileFieldId(profile.id, 'model') });
    if (!baseUrl) issues.push({ kind: 'ai', profileId: profile.id, code: 'profile_base_url_required', controlId: aiProfileFieldId(profile.id, 'baseUrl') });
    else if (!validBaseUrl(baseUrl)) {
      issues.push({ kind: 'ai', profileId: profile.id, code: 'profile_base_url_invalid', controlId: aiProfileFieldId(profile.id, 'baseUrl') });
    }

    const normalizedHeaderNames = profile.headers.map((header) => header.name.trim().toLocaleLowerCase('en-US'));
    const duplicateHeaders = duplicateIndexes(normalizedHeaderNames);
    profile.headers.forEach((header, headerIndex) => {
      const headerName = header.name.trim();
      const hasStoredValue = header.valueStatus !== 'missing' && !header.clearValue;
      const hasValueIntent = Boolean(header.value.trim()) || hasStoredValue || header.clearValue;
      if (!headerName && !hasValueIntent) return;
      if (!headerName) {
        issues.push({ kind: 'ai', profileId: profile.id, headerId: header.id, code: 'header_name_required', controlId: aiHeaderFieldId(profile.id, header.id, 'name') });
      } else {
        if (!HTTP_TOKEN.test(headerName)) {
          issues.push({ kind: 'ai', profileId: profile.id, headerId: header.id, code: 'header_name_invalid', controlId: aiHeaderFieldId(profile.id, header.id, 'name') });
        }
        if (RESERVED_HEADERS[headerName.toLocaleLowerCase('en-US')]) {
          issues.push({ kind: 'ai', profileId: profile.id, headerId: header.id, code: 'header_name_reserved', controlId: aiHeaderFieldId(profile.id, header.id, 'name') });
        }
        if (duplicateHeaders.has(headerIndex)) {
          issues.push({ kind: 'ai', profileId: profile.id, headerId: header.id, code: 'header_name_duplicate', controlId: aiHeaderFieldId(profile.id, header.id, 'name') });
        }
      }
      if (!hasValueIntent) {
        issues.push({ kind: 'ai', profileId: profile.id, headerId: header.id, code: 'header_value_required', controlId: aiHeaderFieldId(profile.id, header.id, 'value') });
      }
    });
  });

  if (value.mode === 'provider') {
    const active = value.providers.find((provider) => provider.providerId === value.activeProviderId);
    if (active) {
      requiredProviderFields[active.providerId]
        .filter((field) => !providerHasValue(active, field))
        .forEach((field) => issues.push({
          kind: 'provider',
          providerId: active.providerId,
          code: 'provider_field_required',
          controlId: translationProviderFieldId(active.providerId, field),
        }));
    }
  }
  return issues;
}

export function focusFirstTranslationIssue(issues: readonly TranslationValidationIssue[]): boolean {
  const control = issues.length ? document.getElementById(issues[0].controlId) : null;
  if (!(control instanceof HTMLElement)) return false;
  control.focus();
  return true;
}
