import { invoke } from '@tauri-apps/api/core';
import type { DownloadTask } from '../models/download';
import type { GroupView, ProjectView, ReleaseView, SourceKind } from '../models/release';
import type {
  SaveDownloadSettingsRequest,
  SaveMirrorSettingsRequest,
  SaveNetworkSettingsRequest,
  SaveTranslationSettingsRequest,
  Settings,
} from '../models/settings';

export function listGroups(): Promise<GroupView[]> { return invoke('list_groups'); }
export function createGroup(name: string): Promise<GroupView> { return invoke('create_group', { name }); }
export function addProject(groupId: string, source: SourceKind, owner: string, repo: string): Promise<ProjectView> { return invoke('add_project', { groupId, source, owner, repo }); }
export function syncProject(projectId: string): Promise<ProjectView> { return invoke('sync_project', { projectId }); }
export function listReleases(projectId: string): Promise<ReleaseView[]> { return invoke('list_releases', { projectId }); }
export function getRelease(releaseId: string): Promise<ReleaseView> { return invoke('get_release', { releaseId }); }
export function translateRelease(releaseId: string): Promise<ReleaseView> { return invoke('translate_release', { releaseId }); }
export function startDownload(assetId: string, sourceId: string): Promise<DownloadTask> { return invoke('start_download', { assetId, sourceId }); }
export function listDownloads(): Promise<DownloadTask[]> { return invoke('list_downloads'); }
export function pauseDownload(taskId: string): Promise<DownloadTask> { return invoke('pause_download', { taskId }); }
export function resumeDownload(taskId: string): Promise<DownloadTask> { return invoke('resume_download', { taskId }); }
export function cancelDownload(taskId: string): Promise<DownloadTask> { return invoke('cancel_download', { taskId }); }
export function retryDownload(taskId: string): Promise<DownloadTask> { return invoke('retry_download', { taskId }); }
export function openDownloadFolder(taskId: string | null): Promise<void> { return invoke('open_download_folder', { taskId }); }
export function moveProject(projectId: string, groupId: string): Promise<ProjectView> { return invoke('move_project', { projectId, groupId }); }
export function getSettings(): Promise<Settings> { return invoke('get_settings'); }
export function saveDownloadSettings(request: SaveDownloadSettingsRequest): Promise<Settings> { return invoke('save_download_settings', { request }); }
export function saveNetworkSettings(request: SaveNetworkSettingsRequest): Promise<Settings> { return invoke('save_network_settings', { request }); }
export function saveMirrorSettings(request: SaveMirrorSettingsRequest): Promise<Settings> { return invoke('save_mirror_settings', { request }); }
export function saveTranslationSettings(request: SaveTranslationSettingsRequest): Promise<Settings> { return invoke('save_translation_settings', { request }); }
