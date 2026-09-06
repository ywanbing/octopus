import { describe, expect, it, vi } from 'vitest';
import type { CredentialStatus, Settings } from '../../models/settings';
import {
  buildDownloadRequest,
  buildMirrorRequest,
  buildNetworkRequest,
  buildTranslationRequest,
  createAiHeaderDraft,
  createAiProfileDraft,
  createSettingsDraft,
  isCategoryDirty,
  resetCategoryDraft,
  reconcileCategorySaveSuccess,
  SETTINGS_CATEGORIES,
  type SettingsCategory,
  type SettingsDraft,
} from './settingsDraft';

const AI_PROFILE_ID = '00000000-0000-4000-8000-000000000101';
const AI_HEADER_ID = '00000000-0000-4000-8000-000000000201';

const settingsFixture = {
  downloadDirectory: 'C:\\Downloads',
  proxyUrl: 'https://proxy.example',
  mirrors: [
    {
      id: 'github-primary',
      name: 'GitHub primary',
      urlTemplate: 'https://mirror.example/{url}',
      enabled: true,
      sortOrder: 0,
    },
    {
      id: 'github-backup',
      name: 'GitHub backup',
      urlTemplate: 'https://backup.example/{url}',
      enabled: false,
      sortOrder: 1,
    },
  ],
  translationMode: 'provider',
  activeAiProfileId: null,
  aiProfiles: [],
  activeTranslationProvider: 'libretranslate',
  translationProviders: [
    {
      providerId: 'libretranslate',
      endpoint: 'https://libretranslate.example',
      appId: null,
      projectId: null,
      region: null,
      credentialStatus: 'missing',
    },
    {
      providerId: 'baidu',
      endpoint: null,
      appId: 'baidu-app',
      projectId: null,
      region: null,
      credentialStatus: 'configured',
    },
    {
      providerId: 'google',
      endpoint: null,
      appId: null,
      projectId: 'google-project',
      region: null,
      credentialStatus: 'configured',
    },
    {
      providerId: 'microsoft',
      endpoint: null,
      appId: null,
      projectId: null,
      region: 'eastasia',
      credentialStatus: 'unavailable',
    },
  ],
} satisfies Settings;

const settingsWithAiProfile = {
  ...settingsFixture,
  translationMode: 'ai',
  activeAiProfileId: AI_PROFILE_ID,
  aiProfiles: [
    {
      id: AI_PROFILE_ID,
      name: 'DeepSeek',
      baseUrl: 'https://api.deepseek.example/v1',
      model: 'deepseek-chat',
      apiKeyStatus: 'configured',
      headers: [
        {
          id: AI_HEADER_ID,
          name: 'X-Workspace',
          valueStatus: 'configured',
        },
      ],
    },
  ],
} satisfies Settings;

const canonicalSettings = {
  ...settingsWithAiProfile,
  aiProfiles: settingsWithAiProfile.aiProfiles.map((profile) => ({
    ...profile,
    model: 'saved-model',
  })),
} satisfies Settings;

function settingsWithCredentialStatus(
  status: CredentialStatus,
  model = settingsWithAiProfile.aiProfiles[0].model,
): Settings {
  return {
    ...settingsWithAiProfile,
    aiProfiles: settingsWithAiProfile.aiProfiles.map((profile) => ({
      ...profile,
      model,
      apiKeyStatus: status,
      headers: profile.headers.map((header) => ({ ...header, valueStatus: status })),
    })),
    translationProviders: settingsWithAiProfile.translationProviders.map((provider) => ({
      ...provider,
      credentialStatus: status,
    })),
  };
}

function editProvider(
  draft: SettingsDraft,
  providerIndex: number,
  patch: Partial<SettingsDraft['translation']['providers'][number]>,
): SettingsDraft {
  return {
    ...draft,
    translation: {
      ...draft.translation,
      providers: draft.translation.providers.map((provider, index) =>
        index === providerIndex ? { ...provider, ...patch } : provider),
    },
  };
}

function editMirror(
  draft: SettingsDraft,
  mirrorIndex: number,
  patch: Partial<SettingsDraft['mirrors'][number]>,
): SettingsDraft {
  return {
    ...draft,
    mirrors: draft.mirrors.map((mirror, index) => index === mirrorIndex ? { ...mirror, ...patch } : mirror),
  };
}

describe('settings category drafts', () => {
  it('keeps settings categories in the product navigation order', () => {
    expect(SETTINGS_CATEGORIES).toEqual(['general', 'network', 'downloads', 'mirrors', 'translation', 'about']);
  });

  it('creates stable mirror identities from persisted IDs while preserving persisted values', () => {
    const first = createSettingsDraft(settingsFixture);
    const second = createSettingsDraft(settingsFixture);

    expect(first.mirrors).toEqual(settingsFixture.mirrors.map((mirror) => ({
      ...mirror,
      clientKey: `saved:${mirror.id}`,
    })));
    expect(second.mirrors.map((mirror) => mirror.clientKey)).toEqual(
      first.mirrors.map((mirror) => mirror.clientKey),
    );
    expect(first.downloadDirectory).toBe(settingsFixture.downloadDirectory);
    expect(first.proxyUrl).toBe(settingsFixture.proxyUrl);
    expect(first.translation.activeProviderId).toBe(settingsFixture.activeTranslationProvider);
    expect(first.translation.providers.map(({ credential, clearCredential, ...provider }) => provider)).toEqual(
      settingsFixture.translationProviders,
    );
  });

  it.each(['general', 'about'] as const)('never marks the non-persisted %s category dirty or resets another draft', (category) => {
    const baseline = createSettingsDraft(settingsFixture);
    const edited = editProvider({
      ...baseline,
      proxyUrl: ' changed ',
      mirrors: baseline.mirrors.slice(1),
      translation: { ...baseline.translation, activeProviderId: 'google' },
    }, 0, { credential: 'secret', clearCredential: true });

    expect(isCategoryDirty(category, edited, baseline)).toBe(false);
    expect(resetCategoryDraft(category, edited, baseline)).toBe(edited);
  });

  it.each(['network', 'downloads', 'mirrors', 'translation'] as const)('leaves an unchanged %s category clean', (category) => {
    const baseline = createSettingsDraft(settingsFixture);

    expect(isCategoryDirty(category, baseline, baseline)).toBe(false);
  });

  it('compares network input before request trimming', () => {
    const baseline = createSettingsDraft(settingsFixture);

    expect(isCategoryDirty('network', baseline, baseline)).toBe(false);
    expect(isCategoryDirty('network', { ...baseline, proxyUrl: ` ${baseline.proxyUrl} ` }, baseline)).toBe(true);
  });

  it('marks downloads dirty only when the selected directory changes', () => {
    const baseline = createSettingsDraft(settingsFixture);

    expect(isCategoryDirty('downloads', { ...baseline, downloadDirectory: 'D:\\Octopus' }, baseline)).toBe(true);
    expect(isCategoryDirty('downloads', baseline, baseline)).toBe(false);
  });

  it.each([
    {
      name: 'mirror count',
      edit: (draft: SettingsDraft) => ({ ...draft, mirrors: draft.mirrors.slice(0, 1) }),
    },
    {
      name: 'mirror order',
      edit: (draft: SettingsDraft) => ({ ...draft, mirrors: [...draft.mirrors].reverse() }),
    },
    {
      name: 'mirror ID',
      edit: (draft: SettingsDraft) => editMirror(draft, 0, { id: 'edited-id' }),
    },
    {
      name: 'mirror name',
      edit: (draft: SettingsDraft) => editMirror(draft, 0, { name: 'Edited name' }),
    },
    {
      name: 'mirror URL template',
      edit: (draft: SettingsDraft) => editMirror(draft, 0, { urlTemplate: 'https://edited.example/{url}' }),
    },
    {
      name: 'mirror enabled state',
      edit: (draft: SettingsDraft) => editMirror(draft, 0, { enabled: !draft.mirrors[0].enabled }),
    },
  ])('marks mirrors dirty when $name changes', ({ edit }) => {
    const baseline = createSettingsDraft(settingsFixture);

    expect(isCategoryDirty('mirrors', edit(baseline), baseline)).toBe(true);
  });

  it('ignores React-only client keys and derived sort metadata when checking mirror dirtiness', () => {
    const baseline = createSettingsDraft(settingsFixture);
    const withNonPersistedChanges = {
      ...baseline,
      mirrors: baseline.mirrors.map((mirror, index) => ({
        ...mirror,
        clientKey: `render-key:${index}`,
        sortOrder: mirror.sortOrder + 10,
      })),
    };

    expect(isCategoryDirty('mirrors', withNonPersistedChanges, baseline)).toBe(false);
  });

  it.each([
    {
      name: 'active provider',
      edit: (draft: SettingsDraft): SettingsDraft => ({
        ...draft,
        translation: { ...draft.translation, activeProviderId: 'google' },
      }),
    },
    {
      name: 'provider count',
      edit: (draft: SettingsDraft): SettingsDraft => ({
        ...draft,
        translation: { ...draft.translation, providers: draft.translation.providers.slice(0, 3) },
      }),
    },
    {
      name: 'provider order',
      edit: (draft: SettingsDraft): SettingsDraft => ({
        ...draft,
        translation: { ...draft.translation, providers: [...draft.translation.providers].reverse() },
      }),
    },
    {
      name: 'provider ID',
      edit: (draft: SettingsDraft) => editProvider(draft, 0, { providerId: 'google' }),
    },
    {
      name: 'endpoint',
      edit: (draft: SettingsDraft) => editProvider(draft, 0, { endpoint: 'https://edited.example' }),
    },
    {
      name: 'app ID',
      edit: (draft: SettingsDraft) => editProvider(draft, 1, { appId: 'edited-app' }),
    },
    {
      name: 'project ID',
      edit: (draft: SettingsDraft) => editProvider(draft, 2, { projectId: 'edited-project' }),
    },
    {
      name: 'region',
      edit: (draft: SettingsDraft) => editProvider(draft, 3, { region: 'westus' }),
    },
    {
      name: 'new credential',
      edit: (draft: SettingsDraft) => editProvider(draft, 1, { credential: 'new-secret' }),
    },
    {
      name: 'clear-credential intent',
      edit: (draft: SettingsDraft) => editProvider(draft, 1, { clearCredential: true }),
    },
  ])('marks translation dirty when $name changes', ({ edit }) => {
    const baseline = createSettingsDraft(settingsFixture);

    expect(isCategoryDirty('translation', edit(baseline), baseline)).toBe(true);
  });

  it.each<{
    category: SettingsCategory;
    expected: (edited: SettingsDraft, baseline: SettingsDraft) => SettingsDraft;
  }>([
    {
      category: 'general',
      expected: (edited) => edited,
    },
    {
      category: 'network',
      expected: (edited, baseline) => ({ ...edited, proxyUrl: baseline.proxyUrl }),
    },
    {
      category: 'downloads',
      expected: (edited, baseline) => ({ ...edited, downloadDirectory: baseline.downloadDirectory }),
    },
    {
      category: 'mirrors',
      expected: (edited, baseline) => ({ ...edited, mirrors: baseline.mirrors }),
    },
    {
      category: 'translation',
      expected: (edited, baseline) => ({
        ...edited,
        translation: baseline.translation,
      }),
    },
  ])('resets only the $category category', ({ category, expected }) => {
    const baseline = createSettingsDraft(settingsFixture);
    const edited = editProvider({
      ...baseline,
      downloadDirectory: 'D:\\Edited',
      proxyUrl: 'https://edited.example',
      mirrors: baseline.mirrors.map((mirror) => ({ ...mirror, enabled: !mirror.enabled })),
      translation: { ...baseline.translation, activeProviderId: 'google' },
    }, 1, { credential: 'edited-secret', clearCredential: true });

    expect(resetCategoryDraft(category, edited, baseline)).toEqual(expected(edited, baseline));
  });

  it.each([
    { input: '  https://proxy.example/path  ', expected: 'https://proxy.example/path' },
    { input: '   ', expected: null },
  ])('trims network input and maps "$input" to $expected', ({ input, expected }) => {
    const draft = { ...createSettingsDraft(settingsFixture), proxyUrl: input };

    expect(buildNetworkRequest(draft)).toEqual({ proxyUrl: expected });
  });
  it('builds the download request with the complete selected path unchanged', () => {
    const draft = { ...createSettingsDraft(settingsFixture), downloadDirectory: 'D:\\Octopus Downloads' };

    expect(buildDownloadRequest(draft)).toEqual({ downloadDirectory: 'D:\\Octopus Downloads' });
  });


  it('builds a trimmed mirror request without client identity or sort metadata', () => {
    const draft = createSettingsDraft(settingsFixture);
    const edited = {
      ...draft,
      mirrors: [
        { ...draft.mirrors[0], name: '  Primary  ', urlTemplate: '  https://primary.example/{url}  ' },
        { ...draft.mirrors[1], id: '', name: '  New mirror  ', urlTemplate: '  https://new.example/{url}  ' },
      ],
    };

    expect(buildMirrorRequest(edited)).toEqual({
      mirrors: [
        { id: 'github-primary', name: 'Primary', urlTemplate: 'https://primary.example/{url}', enabled: true },
        { id: null, name: 'New mirror', urlTemplate: 'https://new.example/{url}', enabled: false },
      ],
    });
  });

  it('builds only translation fields, trimming nullable text and preserving credential intent', () => {
    const draft = createSettingsDraft(settingsFixture);
    const edited = {
      ...draft,
      translation: {
        ...draft.translation,
        activeProviderId: 'microsoft' as const,
        providers: draft.translation.providers.map((provider) => {
          switch (provider.providerId) {
            case 'libretranslate':
              return { ...provider, endpoint: '  https://translate.example  ', credential: '   ' };
            case 'baidu':
              return { ...provider, appId: '  baidu-edited  ', credential: '  baidu-secret  ' };
            case 'google':
              return { ...provider, projectId: '   ', clearCredential: true };
            case 'microsoft':
              return { ...provider, region: '  eastus  ' };
          }
        }),
      },
    };

    expect(buildTranslationRequest(edited)).toEqual({
      translationMode: 'provider',
      activeAiProfileId: null,
      aiProfiles: [],
      activeTranslationProvider: 'microsoft',
      translationProviders: [
        {
          providerId: 'libretranslate',
          endpoint: 'https://translate.example',
          appId: null,
          projectId: null,
          region: null,
          credential: null,
          clearCredential: false,
        },
        {
          providerId: 'baidu',
          endpoint: null,
          appId: 'baidu-edited',
          projectId: null,
          region: null,
          credential: 'baidu-secret',
          clearCredential: false,
        },
        {
          providerId: 'google',
          endpoint: null,
          appId: null,
          projectId: null,
          region: null,
          credential: null,
          clearCredential: true,
        },
        {
          providerId: 'microsoft',
          endpoint: null,
          appId: null,
          projectId: null,
          region: 'eastus',
          credential: null,
          clearCredential: false,
        },
      ],
    });
  });

  it('filters blank placeholder headers from save requests without changing the controlled draft', () => {
    const draft = createSettingsDraft(settingsWithAiProfile);
    draft.translation.aiProfiles[0].headers.push({
      id: '00000000-0000-4000-8000-000000000202',
      name: '   ',
      valueStatus: 'missing',
      value: '   ',
      clearValue: false,
    });

    const request = buildTranslationRequest(draft);

    expect(request.aiProfiles[0].headers).toEqual([
      expect.objectContaining({ id: AI_HEADER_ID, name: 'X-Workspace' }),
    ]);
    expect(draft.translation.aiProfiles[0].headers).toHaveLength(2);
  });
  it('retains a cleared configured Header with a blank name in save requests', () => {
    const draft = createSettingsDraft(settingsWithAiProfile);
    const header = draft.translation.aiProfiles[0].headers[0];
    header.name = ' ';
    header.value = '';
    header.clearValue = true;

    expect(buildTranslationRequest(draft).aiProfiles[0].headers).toEqual([{
      id: AI_HEADER_ID,
      name: '',
      value: null,
      clearValue: true,
    }]);
  });

  it('adopts the complete canonical response when the saved category did not change in flight', () => {
    const submitted = createSettingsDraft(settingsFixture);
    const canonicalSettings: Settings = {
      ...settingsFixture,
      proxyUrl: 'https://canonical-proxy.example',
      mirrors: settingsFixture.mirrors.map((mirror, index) => ({
        ...mirror,
        name: `Canonical mirror ${index + 1}`,
      })),
      activeTranslationProvider: 'google',
      translationProviders: settingsFixture.translationProviders.map((provider) => ({
        ...provider,
        credentialStatus: 'configured',
      })),
    };
    const canonicalDraft = createSettingsDraft(canonicalSettings);

    expect(reconcileCategorySaveSuccess('network', submitted, submitted, canonicalSettings)).toEqual({
      draft: canonicalDraft,
      baseline: canonicalDraft,
    });
  });

  it.each(['network', 'downloads', 'mirrors', 'translation'] as const)(
    'keeps newer %s edits but refreshes every other category and the baseline from canonical settings',
    (category) => {
      const submitted = createSettingsDraft(settingsFixture);
      const current = editProvider({
        ...submitted,
        downloadDirectory: 'D:\\Newer downloads',
        proxyUrl: 'https://newer-proxy.example',
        mirrors: submitted.mirrors.map((mirror, index) => ({
          ...mirror,
          name: `Newer mirror ${index + 1}`,
        })),
        translation: { ...submitted.translation, activeProviderId: 'microsoft' },
      }, 3, { credential: 'newer-secret' });
      const canonicalSettings: Settings = {
        ...settingsFixture,
        downloadDirectory: 'D:\\Canonical downloads',
        proxyUrl: 'https://canonical-proxy.example',
        mirrors: settingsFixture.mirrors.map((mirror, index) => ({
          ...mirror,
          name: `Canonical mirror ${index + 1}`,
        })),
        activeTranslationProvider: 'google',
        translationProviders: settingsFixture.translationProviders.map((provider) => ({
          ...provider,
          credentialStatus: 'configured',
        })),
      };
      const baseline = createSettingsDraft(canonicalSettings);
      const expectedDraft = category === 'network'
        ? { ...baseline, proxyUrl: current.proxyUrl }
        : category === 'downloads'
          ? { ...baseline, downloadDirectory: current.downloadDirectory }
          : category === 'mirrors'
            ? { ...baseline, mirrors: current.mirrors }
            : {
                ...baseline,
                translation: {
                  ...baseline.translation,
                  activeProviderId: current.translation.activeProviderId,
                  providers: baseline.translation.providers.map((provider) => provider.providerId === 'microsoft'
                    ? { ...provider, credential: 'newer-secret' }
                    : provider),
                },
              };

      expect(reconcileCategorySaveSuccess(category, current, submitted, canonicalSettings)).toEqual({
        draft: expectedDraft,
        baseline,
      });
      expect(isCategoryDirty(category, expectedDraft, baseline)).toBe(true);
    },
  );

  it('creates a nested translation draft without exposing saved AI secrets', () => {
    const draft = createSettingsDraft(settingsWithAiProfile);

    expect(draft.translation).toMatchObject({
      mode: 'ai',
      activeAiProfileId: AI_PROFILE_ID,
      activeProviderId: 'libretranslate',
    });
    expect(draft.translation.aiProfiles[0]).toMatchObject({
      id: AI_PROFILE_ID,
      apiKeyStatus: 'configured',
      apiKey: '',
      clearApiKey: false,
      headers: [{
        id: AI_HEADER_ID,
        valueStatus: 'configured',
        value: '',
        clearValue: false,
      }],
    });
  });

  it('builds AI profile and header secret intents without leaking configured values', () => {
    const draft = createSettingsDraft(settingsWithAiProfile);
    draft.translation.aiProfiles[0].apiKey = 'replacement';
    draft.translation.aiProfiles[0].headers[0].value = 'draft-header';

    expect(buildTranslationRequest(draft)).toMatchObject({
      translationMode: 'ai',
      activeAiProfileId: AI_PROFILE_ID,
      aiProfiles: [{
        id: AI_PROFILE_ID,
        apiKey: 'replacement',
        clearApiKey: false,
        headers: [{ id: AI_HEADER_ID, value: 'draft-header', clearValue: false }],
      }],
    });
  });

  it('gives clear intent precedence over conflicting AI and provider secret values in save requests', () => {
    const draft = createSettingsDraft(settingsWithAiProfile);
    const profile = draft.translation.aiProfiles[0];
    const header = profile.headers[0];
    const provider = draft.translation.providers.find((item) => item.providerId === 'baidu')!;
    profile.apiKey = 'replacement-api-key';
    profile.clearApiKey = true;
    header.value = 'replacement-header';
    header.clearValue = true;
    provider.credential = 'replacement-provider-secret';
    provider.clearCredential = true;

    const request = buildTranslationRequest(draft);

    expect(request.aiProfiles[0]).toMatchObject({ apiKey: null, clearApiKey: true });
    expect(request.aiProfiles[0].headers[0]).toMatchObject({ value: null, clearValue: true });
    expect(request.translationProviders.find((item) => item.providerId === 'baidu')).toMatchObject({
      credential: null,
      clearCredential: true,
    });
  });

  it('tracks and resets nested translation edits', () => {
    const baseline = createSettingsDraft(settingsWithAiProfile);
    const edited = structuredClone(baseline);
    edited.translation.aiProfiles[0].headers[0].name = 'X-Edited-Workspace';

    expect(isCategoryDirty('translation', edited, baseline)).toBe(true);
    expect(resetCategoryDraft('translation', edited, baseline)).toEqual({
      ...edited,
      translation: baseline.translation,
    });
  });

  it('always adopts canonical AI and provider credential statuses during an unrelated concurrent edit', () => {
    const submitted = createSettingsDraft(settingsWithCredentialStatus('unavailable'));
    const current = structuredClone(submitted);
    current.translation.aiProfiles[0].model = 'newer-model';

    const result = reconcileCategorySaveSuccess(
      'translation',
      current,
      submitted,
      settingsWithCredentialStatus('configured', 'saved-model'),
    );
    const profile = result.draft.translation.aiProfiles[0];
    const provider = result.draft.translation.providers.find((item) => item.providerId === 'baidu')!;

    expect(profile.model).toBe('newer-model');
    expect(profile.apiKeyStatus).toBe('configured');
    expect(profile.headers[0].valueStatus).toBe('configured');
    expect(provider.credentialStatus).toBe('configured');
    expect(result.baseline.translation.aiProfiles[0].model).toBe('saved-model');
  });

  it('adopts canonical statuses while preserving only newer secret value and clear intents', () => {
    const submitted = createSettingsDraft(settingsWithCredentialStatus('missing'));
    const submittedProfile = submitted.translation.aiProfiles[0];
    const submittedProvider = submitted.translation.providers.find((item) => item.providerId === 'baidu')!;
    submittedProfile.apiKey = 'submitted-api-key';
    submittedProfile.headers[0].value = 'submitted-header';
    submittedProvider.credential = 'submitted-provider-secret';
    const current = structuredClone(submitted);
    const currentProfile = current.translation.aiProfiles[0];
    const currentProvider = current.translation.providers.find((item) => item.providerId === 'baidu')!;
    currentProfile.apiKey = 'newer-api-key';
    currentProfile.headers[0].value = '';
    currentProfile.headers[0].clearValue = true;
    currentProvider.credential = 'newer-provider-secret';

    const result = reconcileCategorySaveSuccess(
      'translation',
      current,
      submitted,
      settingsWithCredentialStatus('configured'),
    );
    const profile = result.draft.translation.aiProfiles[0];
    const provider = result.draft.translation.providers.find((item) => item.providerId === 'baidu')!;

    expect(profile).toMatchObject({
      apiKeyStatus: 'configured',
      apiKey: 'newer-api-key',
      clearApiKey: false,
    });
    expect(profile.headers[0]).toMatchObject({
      valueStatus: 'configured',
      value: '',
      clearValue: true,
    });
    expect(provider).toMatchObject({
      credentialStatus: 'configured',
      credential: 'newer-provider-secret',
      clearCredential: false,
    });
  });

  it.each([
    { operation: 'set', beforeStatus: 'missing', responseStatus: 'configured' },
    { operation: 'clear', beforeStatus: 'configured', responseStatus: 'missing' },
  ] as const)('adopts canonical statuses after a successful $operation response', ({
    operation,
    beforeStatus,
    responseStatus,
  }) => {
    const submitted = createSettingsDraft(settingsWithCredentialStatus(beforeStatus));
    const profile = submitted.translation.aiProfiles[0];
    const provider = submitted.translation.providers.find((item) => item.providerId === 'baidu')!;
    if (operation === 'set') {
      profile.apiKey = 'submitted-api-key';
      profile.headers[0].value = 'submitted-header';
      provider.credential = 'submitted-provider-secret';
    } else {
      profile.clearApiKey = true;
      profile.headers[0].clearValue = true;
      provider.clearCredential = true;
    }
    const current = structuredClone(submitted);
    current.translation.aiProfiles[0].model = 'newer-model';

    const result = reconcileCategorySaveSuccess(
      'translation',
      current,
      submitted,
      settingsWithCredentialStatus(responseStatus, 'saved-model'),
    );
    const mergedProfile = result.draft.translation.aiProfiles[0];
    const mergedProvider = result.draft.translation.providers.find((item) => item.providerId === 'baidu')!;

    expect([
      mergedProfile.apiKeyStatus,
      mergedProfile.headers[0].valueStatus,
      mergedProvider.credentialStatus,
    ]).toEqual([responseStatus, responseStatus, responseStatus]);
    expect(mergedProfile).toMatchObject({ apiKey: '', clearApiKey: false });
    expect(mergedProfile.headers[0]).toMatchObject({ value: '', clearValue: false });
    expect(mergedProvider).toMatchObject({ credential: '', clearCredential: false });
  });

  it('drops an unchanged submitted clear when the canonical profile removes the Header during another edit', () => {
    const submitted = createSettingsDraft(settingsWithAiProfile);
    submitted.translation.aiProfiles[0].headers[0].clearValue = true;
    const current = structuredClone(submitted);
    current.translation.aiProfiles[0].model = 'newer-model';
    const canonicalWithoutHeader = {
      ...settingsWithAiProfile,
      aiProfiles: settingsWithAiProfile.aiProfiles.map((profile) => ({
        ...profile,
        model: 'canonical-model',
        headers: [],
      })),
    } satisfies Settings;

    const result = reconcileCategorySaveSuccess('translation', current, submitted, canonicalWithoutHeader);

    expect(result.draft.translation.aiProfiles[0].headers).toEqual([]);
    expect(result.baseline.translation.aiProfiles[0].headers).toEqual([]);
    const reverted = structuredClone(result.draft);
    reverted.translation.aiProfiles[0].model = 'canonical-model';
    expect(isCategoryDirty('translation', reverted, result.baseline)).toBe(false);
  });

  it.each([
    {
      name: 'replacement value',
      patch: { value: 'newer-header-secret', clearValue: false },
      expected: { name: 'X-Workspace', value: 'newer-header-secret' },
    },
    {
      name: 'edited name',
      patch: { name: 'X-Newer-Workspace' },
      expected: { name: 'X-Newer-Workspace', value: '' },
    },
  ])('preserves a newer Header $name after the submitted clear removes it canonically', ({ patch, expected }) => {
    const submitted = createSettingsDraft(settingsWithAiProfile);
    submitted.translation.aiProfiles[0].headers[0].clearValue = true;
    const current = structuredClone(submitted);
    Object.assign(current.translation.aiProfiles[0].headers[0], patch);
    const canonicalWithoutHeader = {
      ...settingsWithAiProfile,
      aiProfiles: settingsWithAiProfile.aiProfiles.map((profile) => ({ ...profile, headers: [] })),
    } satisfies Settings;

    const result = reconcileCategorySaveSuccess('translation', current, submitted, canonicalWithoutHeader);

    expect(result.draft.translation.aiProfiles[0].headers).toEqual([{
      id: AI_HEADER_ID,
      name: expected.name,
      valueStatus: 'missing',
      value: expected.value,
      clearValue: false,
    }]);
    expect(result.baseline.translation.aiProfiles[0].headers).toEqual([]);
  });

  it('keeps a concurrently unchecked cleared Header missing so its blank value remains invalid', () => {
    const submitted = createSettingsDraft(settingsWithAiProfile);
    submitted.translation.aiProfiles[0].headers[0].clearValue = true;
    const current = structuredClone(submitted);
    current.translation.aiProfiles[0].headers[0].clearValue = false;
    const canonicalWithoutHeader = {
      ...settingsWithAiProfile,
      aiProfiles: settingsWithAiProfile.aiProfiles.map((profile) => ({ ...profile, headers: [] })),
    } satisfies Settings;

    const result = reconcileCategorySaveSuccess('translation', current, submitted, canonicalWithoutHeader);

    expect(result.draft.translation.aiProfiles[0].headers[0]).toMatchObject({
      name: 'X-Workspace',
      valueStatus: 'missing',
      value: '',
      clearValue: false,
    });
  });

  it('leaves a concurrently added Header untouched when it was absent from the submission and canonical response', () => {
    const submitted = createSettingsDraft(settingsWithAiProfile);
    submitted.translation.aiProfiles[0].headers[0].clearValue = true;
    const current = structuredClone(submitted);
    const addedHeader = {
      id: '00000000-0000-4000-8000-000000000202',
      name: 'X-Concurrent',
      valueStatus: 'missing' as const,
      value: 'concurrent-secret',
      clearValue: false,
    };
    current.translation.aiProfiles[0].headers.push(addedHeader);
    const canonicalWithoutHeader = {
      ...settingsWithAiProfile,
      aiProfiles: settingsWithAiProfile.aiProfiles.map((profile) => ({ ...profile, headers: [] })),
    } satisfies Settings;

    const result = reconcileCategorySaveSuccess('translation', current, submitted, canonicalWithoutHeader);

    expect(result.draft.translation.aiProfiles[0].headers).toEqual([addedHeader]);
  });

  it('does not leave status-only dirtiness after a concurrent editable change is reverted', () => {
    const submitted = createSettingsDraft(settingsWithCredentialStatus('unavailable'));
    const current = structuredClone(submitted);
    current.translation.aiProfiles[0].model = 'newer-model';
    const result = reconcileCategorySaveSuccess(
      'translation',
      current,
      submitted,
      settingsWithCredentialStatus('configured', 'saved-model'),
    );
    const reverted = structuredClone(result.draft);
    reverted.translation.aiProfiles[0].model = result.baseline.translation.aiProfiles[0].model;

    expect(isCategoryDirty('translation', reverted, result.baseline)).toBe(false);
  });

  it('creates new AI profile and header drafts with random stable IDs', () => {
    const uuidSpy = vi.spyOn(crypto, 'randomUUID')
      .mockReturnValueOnce('00000000-0000-4000-8000-000000000001')
      .mockReturnValueOnce('00000000-0000-4000-8000-000000000002');

    expect(createAiProfileDraft()).toEqual({
      id: '00000000-0000-4000-8000-000000000001',
      name: '',
      baseUrl: '',
      model: '',
      apiKeyStatus: 'missing',
      apiKey: '',
      clearApiKey: false,
      headers: [],
    });
    expect(createAiHeaderDraft()).toEqual({
      id: '00000000-0000-4000-8000-000000000002',
      name: '',
      valueStatus: 'missing',
      value: '',
      clearValue: false,
    });
    expect(uuidSpy).toHaveBeenCalledTimes(2);

    uuidSpy.mockRestore();
  });
});
