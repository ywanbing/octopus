import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as commands from './commands';
import type { Settings } from '../models/settings';

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
}));

const categoryCommands = commands as typeof commands & {
  saveNetworkSettings(request: { proxyUrl: string | null }): Promise<Settings>;
  saveMirrorSettings(request: {
    mirrors: Array<{ id: string | null; name: string; urlTemplate: string; enabled: boolean }>;
  }): Promise<Settings>;
  saveTranslationSettings(request: {
    activeTranslationProvider: 'libretranslate' | 'baidu' | 'google' | 'microsoft';
    translationProviders: Array<{
      providerId: 'libretranslate' | 'baidu' | 'google' | 'microsoft';
      endpoint: string | null;
      appId: string | null;
      projectId: string | null;
      region: string | null;
      credential: string | null;
      clearCredential: boolean;
    }>;
  }): Promise<Settings>;
};

const savedSettings: Settings = {
  proxyUrl: 'http://proxy.example:8080',
  mirrors: [
    {
      id: 'mirror-7',
      name: 'Primary mirror',
      urlTemplate: 'https://mirror.example/{url}',
      enabled: true,
      sortOrder: 0,
    },
  ],
  activeTranslationProvider: 'microsoft',
  translationProviders: [
    {
      providerId: 'microsoft',
      endpoint: 'https://api.cognitive.microsofttranslator.com',
      appId: null,
      projectId: null,
      region: 'eastasia',
      credentialStatus: 'configured',
    },
  ],
};

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue(savedSettings);
});

describe('settings category commands', () => {
  it('saves network settings through the network command and returns canonical settings', async () => {
    const request = { proxyUrl: 'http://proxy.example:8080' };

    await expect(categoryCommands.saveNetworkSettings(request)).resolves.toEqual(savedSettings);
    expect(invokeMock).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenCalledWith('save_network_settings', { request });
  });

  it('saves mirror settings through the mirror command and returns canonical settings', async () => {
    const request = {
      mirrors: [
        {
          id: 'mirror-7',
          name: 'Primary mirror',
          urlTemplate: 'https://mirror.example/{url}',
          enabled: true,
        },
        {
          id: null,
          name: 'New fallback',
          urlTemplate: 'https://fallback.example/{url}',
          enabled: false,
        },
      ],
    };

    await expect(categoryCommands.saveMirrorSettings(request)).resolves.toEqual(savedSettings);
    expect(invokeMock).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenCalledWith('save_mirror_settings', { request });
  });

  it('saves translation settings through the translation command and returns canonical settings', async () => {
    const request = {
      activeTranslationProvider: 'microsoft' as const,
      translationProviders: [
        {
          providerId: 'microsoft' as const,
          endpoint: 'https://api.cognitive.microsofttranslator.com',
          appId: null,
          projectId: null,
          region: 'eastasia',
          credential: 'secret-token',
          clearCredential: false,
        },
      ],
    };

    await expect(categoryCommands.saveTranslationSettings(request)).resolves.toEqual(savedSettings);
    expect(invokeMock).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenCalledWith('save_translation_settings', { request });
  });
});
