import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  aiTranslationTestErrorCode,
  buildAiTestRequest,
  cancelDownload,
  cancelSyncProject,
  listDownloads,
  openDownloadFolder,
  pauseDownload,
  retranslateRelease,
  resumeDownload,
  retryDownload,
  saveDownloadSettings,
  saveMirrorSettings,
  saveNetworkSettings,
  saveTranslationSettings,
  startDownload,
  testAiTranslation,
} from './commands';
import type { DownloadTask } from '../models/download';
import type {
  SaveDownloadSettingsRequest,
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

const AI_PROFILE_ID = '00000000-0000-4000-8000-000000000101';
const AI_HEADER_ID = '00000000-0000-4000-8000-000000000201';


const savedSettings: Settings = {
  downloadDirectory: 'C:\\Downloads',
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
  translationMode: 'provider',
  activeAiProfileId: null,
  aiProfiles: [],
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

const downloadTask: DownloadTask = {
  id: 'task-1',
  assetId: 'asset-1',
  projectName: 'owner/repo',
  releaseTag: 'v1.0.0',
  fileName: 'octopus.zip',
  sourceId: 'source-1',
  sourceKind: 'github',
  sourceName: null,
  resolvedUrl: 'https://example.test/octopus.zip',
  destinationPath: 'C:\\Downloads\\octopus.zip',
  temporaryPath: 'C:\\Downloads\\.octopus.zip.part',
  status: 'queued',
  bytesWritten: 0,
  totalBytes: 1024,
  errorCode: null,
  errorMessage: null,
  createdAt: '2026-07-13T10:00:00.000Z',
  updatedAt: '2026-07-13T10:00:00.000Z',
  completedAt: null,
};

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue(savedSettings);
});

describe('release translation commands', () => {
  it('invokes the dedicated force retranslation command', async () => {
    await retranslateRelease('release-250');

    expect(invokeMock).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenCalledWith('retranslate_release', { releaseId: 'release-250' });
  });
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
      translationMode: 'provider',
      activeAiProfileId: null,
      aiProfiles: [],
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

  it('tests an unsaved AI translation profile through the dedicated command', async () => {
    const profile = {
      id: AI_PROFILE_ID,
      name: 'DeepSeek',
      baseUrl: 'https://api.deepseek.example/v1',
      model: 'deepseek-chat',
      apiKey: 'draft-secret',
      clearApiKey: false,
      headers: [{
        id: AI_HEADER_ID,
        name: 'X-Workspace',
        value: 'draft-header',
        clearValue: false,
      }],
    };

    await testAiTranslation({ profile });

    expect(invokeMock).toHaveBeenCalledWith('test_ai_translation', { request: { profile } });
  });

  it('retains every stable AI connection-test error code at the command boundary', () => {
    for (const code of [
      'invalid_request',
      'network',
      'timeout',
      'authentication',
      'not_found',
      'rate_limited',
      'http',
      'provider',
    ]) {
      expect(aiTranslationTestErrorCode({ code })).toBe(code);
    }
    expect(aiTranslationTestErrorCode({ code: 'secret-provider-detail' })).toBe('provider');
    expect(aiTranslationTestErrorCode(new Error('transport detail'))).toBe('provider');
  });

  it('builds an AI test request from the requested unsaved profile', () => {
    const draft = {
      proxyUrl: '',
      downloadDirectory: '',
      mirrors: [],
      defaultSource: 'original',
      translation: {
        mode: 'ai' as const,
        activeAiProfileId: AI_PROFILE_ID,
        aiProfiles: [{
          id: AI_PROFILE_ID,
          name: '  DeepSeek  ',
          baseUrl: '  https://api.deepseek.example/v1/  ',
          model: '  deepseek-chat  ',
          apiKeyStatus: 'configured' as const,
          apiKey: '  replacement  ',
          clearApiKey: false,
          headers: [{
            id: AI_HEADER_ID,
            name: '  X-Workspace  ',
            valueStatus: 'configured' as const,
            value: '  draft-header  ',
            clearValue: false,
          }],
        }],
        activeProviderId: 'libretranslate' as const,
        providers: [],
      },
    };

    expect(buildAiTestRequest(draft, AI_PROFILE_ID)).toEqual({
      profile: {
        id: AI_PROFILE_ID,
        name: 'DeepSeek',
        baseUrl: 'https://api.deepseek.example/v1/',
        model: 'deepseek-chat',
        apiKey: 'replacement',
        clearApiKey: false,
        headers: [{
          id: AI_HEADER_ID,
          name: 'X-Workspace',
          value: 'draft-header',
          clearValue: false,
        }],
      },
    });
    expect(() => buildAiTestRequest(draft, 'missing-profile')).toThrow(
      'Unknown AI translation profile: missing-profile',
    );
  });

  it('filters blank placeholder headers from AI test requests without changing the controlled draft', () => {
    const draft = {
      proxyUrl: '',
      downloadDirectory: '',
      mirrors: [],
      defaultSource: 'original',
      translation: {
        mode: 'ai' as const,
        activeAiProfileId: AI_PROFILE_ID,
        aiProfiles: [{
          id: AI_PROFILE_ID,
          name: 'DeepSeek',
          baseUrl: 'https://api.deepseek.example/v1',
          model: 'deepseek-chat',
          apiKeyStatus: 'missing' as const,
          apiKey: '',
          clearApiKey: false,
          headers: [{
            id: AI_HEADER_ID,
            name: ' ',
            valueStatus: 'missing' as const,
            value: ' ',
            clearValue: false,
          }],
        }],
        activeProviderId: 'libretranslate' as const,
        providers: [],
      },
    };

    expect(buildAiTestRequest(draft, AI_PROFILE_ID).profile.headers).toEqual([]);
    expect(draft.translation.aiProfiles[0].headers).toHaveLength(1);
  });

  it('gives clear intent precedence over conflicting AI secrets in test requests', () => {
    const draft = {
      proxyUrl: '',
      downloadDirectory: '',
      mirrors: [],
      defaultSource: 'original',
      translation: {
        mode: 'ai' as const,
        activeAiProfileId: AI_PROFILE_ID,
        aiProfiles: [{
          id: AI_PROFILE_ID,
          name: 'DeepSeek',
          baseUrl: 'https://api.deepseek.example/v1',
          model: 'deepseek-chat',
          apiKeyStatus: 'configured' as const,
          apiKey: 'replacement-api-key',
          clearApiKey: true,
          headers: [{
            id: AI_HEADER_ID,
            name: 'X-Workspace',
            valueStatus: 'configured' as const,
            value: 'replacement-header',
            clearValue: true,
          }],
        }],
        activeProviderId: 'baidu' as const,
        providers: [{
          providerId: 'baidu' as const,
          endpoint: null,
          appId: 'app-id',
          projectId: null,
          region: null,
          credentialStatus: 'configured' as const,
          credential: 'replacement-provider-secret',
          clearCredential: true,
        }],
      },
    };

    expect(buildAiTestRequest(draft, AI_PROFILE_ID)).toMatchObject({
      profile: {
        apiKey: null,
        clearApiKey: true,
        headers: [{ value: null, clearValue: true }],
      },
    });
  });
});

describe('repository sync commands', () => {
  it('invokes the dedicated project sync cancellation command', async () => {
    await cancelSyncProject('project-7');

    expect(invokeMock).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenCalledWith('cancel_sync_project', { projectId: 'project-7' });
  });
});


describe('download commands', () => {
  it.each([
    ['startDownload', () => startDownload('asset-1', 'source-1'), 'start_download', { assetId: 'asset-1', sourceId: 'source-1' }],
    ['pauseDownload', () => pauseDownload('task-1'), 'pause_download', { taskId: 'task-1' }],
    ['resumeDownload', () => resumeDownload('task-1'), 'resume_download', { taskId: 'task-1' }],
    ['cancelDownload', () => cancelDownload('task-1'), 'cancel_download', { taskId: 'task-1' }],
    ['retryDownload', () => retryDownload('task-1'), 'retry_download', { taskId: 'task-1' }],
  ] as const)('maps %s to its exact Tauri command and arguments', async (_name, call, command, arguments_) => {
    invokeMock.mockResolvedValueOnce(downloadTask);

    await expect(call()).resolves.toEqual(downloadTask);
    expect(invokeMock).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenCalledWith(command, arguments_);
  });

  it('lists downloads without command arguments', async () => {
    invokeMock.mockResolvedValueOnce([downloadTask]);

    await expect(listDownloads()).resolves.toEqual([downloadTask]);
    expect(invokeMock).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenCalledWith('list_downloads');
  });

  it('saves the download directory through the download settings command', async () => {
    const request: SaveDownloadSettingsRequest = { downloadDirectory: 'C:\\Downloads' };

    await expect(saveDownloadSettings(request)).resolves.toEqual(savedSettings);
    expect(invokeMock).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenCalledWith('save_download_settings', { request });
  });

  it.each([null, 'task-1'])('opens the download folder with an explicit nullable task id (%s)', async (taskId) => {
    invokeMock.mockResolvedValueOnce(undefined);

    await expect(openDownloadFolder(taskId)).resolves.toBeUndefined();
    expect(invokeMock).toHaveBeenCalledOnce();
    expect(invokeMock).toHaveBeenCalledWith('open_download_folder', { taskId });
  });
});
