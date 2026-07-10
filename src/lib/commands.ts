import { invoke } from '@tauri-apps/api/core';
import type { GroupView, ProjectView, ReleaseView, SourceKind } from '../models/release';

export function listGroups(): Promise<GroupView[]> { return invoke('list_groups'); }
export function createGroup(name: string): Promise<GroupView> { return invoke('create_group', { name }); }
export function addProject(groupId: string, source: SourceKind, owner: string, repo: string): Promise<ProjectView> { return invoke('add_project', { groupId, source, owner, repo }); }
export function syncProject(projectId: string): Promise<ProjectView> { return invoke('sync_project', { projectId }); }
export function listReleases(projectId: string): Promise<ReleaseView[]> { return invoke('list_releases', { projectId }); }
export function getRelease(releaseId: string): Promise<ReleaseView> { return invoke('get_release', { releaseId }); }
export function moveProject(projectId: string, groupId: string): Promise<ProjectView> { return invoke('move_project', { projectId, groupId }); }
