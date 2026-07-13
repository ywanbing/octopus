import { describe, expect, it } from 'vitest';
import type { Settings } from '../../models/settings';
import {
  buildDownloadRequest,
  buildMirrorRequest,
  buildNetworkRequest,
  buildTranslationRequest,
  createSettingsDraft,
  isCategoryDirty,
  resetCategoryDraft,
  reconcileCategorySaveSuccess,
  SETTINGS_CATEGORIES,
  type SettingsCategory,
  type SettingsDraft,
} from './settingsDraft';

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

function editProvider(
  draft: SettingsDraft,
  providerIndex: number,
  patch: Partial<SettingsDraft['translationProviders'][number]>,
): SettingsDraft {
  return {
    ...draft,
    translationProviders: draft.translationProviders.map((provider, index) =>
      index === providerIndex ? { ...provider, ...patch } : provider),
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
    expect(SETTINGS_CATEGORIES).toEqual(['general', 'network', 'downloads', 'mirrors', 'translation']);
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
    expect(first.activeTranslationProvider).toBe(settingsFixture.activeTranslationProvider);
    expect(first.translationProviders.map(({ credential, clearCredential, ...provider }) => provider)).toEqual(
      settingsFixture.translationProviders,
    );
  });

  it('never marks the non-persisted general category dirty', () => {
    const baseline = createSettingsDraft(settingsFixture);
    const edited = editProvider({
      ...baseline,
      proxyUrl: ' changed ',
      mirrors: baseline.mirrors.slice(1),
      activeTranslationProvider: 'google',
    }, 0, { credential: 'secret', clearCredential: true });

    expect(isCategoryDirty('general', edited, baseline)).toBe(false);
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
      edit: (draft: SettingsDraft): SettingsDraft => ({ ...draft, activeTranslationProvider: 'google' }),
    },
    {
      name: 'provider count',
      edit: (draft: SettingsDraft): SettingsDraft => ({ ...draft, translationProviders: draft.translationProviders.slice(0, 3) }),
    },
    {
      name: 'provider order',
      edit: (draft: SettingsDraft): SettingsDraft => ({ ...draft, translationProviders: [...draft.translationProviders].reverse() }),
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
        activeTranslationProvider: baseline.activeTranslationProvider,
        translationProviders: baseline.translationProviders,
      }),
    },
  ])('resets only the $category category', ({ category, expected }) => {
    const baseline = createSettingsDraft(settingsFixture);
    const edited = editProvider({
      ...baseline,
      downloadDirectory: 'D:\\Edited',
      proxyUrl: 'https://edited.example',
      mirrors: baseline.mirrors.map((mirror) => ({ ...mirror, enabled: !mirror.enabled })),
      activeTranslationProvider: 'google',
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
      activeTranslationProvider: 'microsoft' as const,
      translationProviders: draft.translationProviders.map((provider) => {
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
    };

    expect(buildTranslationRequest(edited)).toEqual({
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
        activeTranslationProvider: 'microsoft',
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
                activeTranslationProvider: current.activeTranslationProvider,
                translationProviders: current.translationProviders,
              };

      expect(reconcileCategorySaveSuccess(category, current, submitted, canonicalSettings)).toEqual({
        draft: expectedDraft,
        baseline,
      });
      expect(isCategoryDirty(category, expectedDraft, baseline)).toBe(true);
    },
  );
});
