import { invoke } from '@tauri-apps/api/core';
import type { GroupView, ProjectView, ReleaseView, SourceKind } from '../models/release';
import type {
  AiTranslationTestResult,
  SaveMirrorSettingsRequest,
  SaveNetworkSettingsRequest,
  SaveTranslationSettingsRequest,
  Settings,
  TestAiTranslationRequest,
} from '../models/settings';
import { buildAiProfileRequest, type SettingsDraft } from '../features/settings/settingsDraft';

export type AiTranslationTestErrorCode =
  | 'invalid_request'
  | 'network'
  | 'timeout'
  | 'authentication'
  | 'not_found'
  | 'rate_limited'
  | 'http'
  | 'provider';

export type AiTranslationTestCommandError = {
  code: AiTranslationTestErrorCode;
  message: string;
};

export function aiTranslationTestErrorCode(error: unknown): AiTranslationTestErrorCode {
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : 'provider';
  switch (code) {
    case 'invalid_request':
    case 'network':
    case 'timeout':
    case 'authentication':
    case 'not_found':
    case 'rate_limited':
    case 'http':
    case 'provider':
      return code;
    default:
      return 'provider';
  }
}


export function listGroups(): Promise<GroupView[]> { return invoke('list_groups'); }
export function createGroup(name: string): Promise<GroupView> { return invoke('create_group', { name }); }
export function addProject(groupId: string, source: SourceKind, owner: string, repo: string): Promise<ProjectView> { return invoke('add_project', { groupId, source, owner, repo }); }
export function syncProject(projectId: string): Promise<ProjectView> { return invoke('sync_project', { projectId }); }
export function listReleases(projectId: string): Promise<ReleaseView[]> { return invoke('list_releases', { projectId }); }
export function getRelease(releaseId: string): Promise<ReleaseView> { return invoke('get_release', { releaseId }); }
export function translateRelease(releaseId: string): Promise<ReleaseView> { return invoke('translate_release', { releaseId }); }
export function retranslateRelease(releaseId: string): Promise<ReleaseView> { return invoke('retranslate_release', { releaseId }); }
export type DownloadResult = { path: string; bytesWritten: number };
export function downloadAsset(assetId: string, sourceId: string, destination: string): Promise<DownloadResult> { return invoke('download_asset', { assetId, sourceId, destination }); }
export function moveProject(projectId: string, groupId: string): Promise<ProjectView> { return invoke('move_project', { projectId, groupId }); }
export function getSettings(): Promise<Settings> { return invoke('get_settings'); }
export function saveNetworkSettings(request: SaveNetworkSettingsRequest): Promise<Settings> { return invoke('save_network_settings', { request }); }
export function saveMirrorSettings(request: SaveMirrorSettingsRequest): Promise<Settings> { return invoke('save_mirror_settings', { request }); }
export function saveTranslationSettings(request: SaveTranslationSettingsRequest): Promise<Settings> { return invoke('save_translation_settings', { request }); }
export function testAiTranslation(request: TestAiTranslationRequest): Promise<AiTranslationTestResult> {
  return invoke('test_ai_translation', { request });
}
export function buildAiTestRequest(draft: SettingsDraft, profileId: string): TestAiTranslationRequest {
  const profile = draft.translation.aiProfiles.find((item) => item.id === profileId);
  if (!profile) throw new Error(`Unknown AI translation profile: ${profileId}`);
  return { profile: buildAiProfileRequest(profile) };
}
