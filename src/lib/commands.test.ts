import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  saveMirrorSettings,
  saveNetworkSettings,
  saveTranslationSettings,
} from './commands';
import type {
  SaveMirrorSettingsRequest,
  SaveNetworkSettingsRequest,
  SaveTranslationSettingsRequest,
  Settings,
} from '../models/settings';

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
}));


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
    const request: SaveNetworkSettingsRequest = { proxyUrl: 'http://proxy.example:8080' };

    const result: Settings = await saveNetworkSettings(request);
    expect(result).toEqual(savedSettings);
    expect(invokeMock).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenCalledWith('save_network_settings', { request });
  });

  it('saves mirror settings through the mirror command and returns canonical settings', async () => {
    const request: SaveMirrorSettingsRequest = {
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

    const result: Settings = await saveMirrorSettings(request);
    expect(result).toEqual(savedSettings);
    expect(invokeMock).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenCalledWith('save_mirror_settings', { request });
  });

  it('saves translation settings through the translation command and returns canonical settings', async () => {
    const request: SaveTranslationSettingsRequest = {
      activeTranslationProvider: 'microsoft',
      translationProviders: [
        {
          providerId: 'microsoft',
          endpoint: 'https://api.cognitive.microsofttranslator.com',
          appId: null,
          projectId: null,
          region: 'eastasia',
          credential: 'secret-token',
          clearCredential: false,
        },
      ],
    };

    const result: Settings = await saveTranslationSettings(request);
    expect(result).toEqual(savedSettings);
    expect(invokeMock).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenCalledWith('save_translation_settings', { request });
  });
});
