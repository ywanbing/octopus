import { describe, expect, it } from 'vitest';
import type { GroupView, ProjectView } from '../../models/release';
import { normalizeGroups } from './normalizeGroups';

const project = (id: string, groupId: string): ProjectView => ({
  id,
  groupId,
  source: 'github',
  owner: 'octopus',
  repo: id,
  displayName: `octopus/${id}`,
  repoUrl: `https://github.com/octopus/${id}`,
  syncStatus: 'ready',
  syncMessage: null,
  lastSuccessAt: null,
  latestReleaseId: null,
});

describe('normalizeGroups', () => {
  it('merges ungrouped projects into the existing default group', () => {
    const groups: GroupView[] = [
      { id: 'default', name: '默认', sortOrder: 0, projects: [project('one', 'default')] },
      { id: 'ungrouped', name: '未分组', sortOrder: 1, projects: [project('two', 'ungrouped')] },
    ];

    expect(normalizeGroups(groups)).toEqual([{
      id: 'default',
      name: '默认',
      sortOrder: 0,
      projects: [project('one', 'default'), { ...project('two', 'ungrouped'), groupId: 'default' }],
    }]);
  });

  it('renames a lone ungrouped group to default without losing its stable id', () => {
    const groups = [{ id: 'ungrouped', name: '未分组', sortOrder: 4, projects: [project('one', 'ungrouped')] }];

    expect(normalizeGroups(groups)).toEqual([{
      id: 'ungrouped', name: '默认', sortOrder: 4, projects: [project('one', 'ungrouped')],
    }]);
  });

  it('returns ordinary groups unchanged by value', () => {
    const groups = [{ id: 'desktop', name: '桌面工具', sortOrder: 2, projects: [project('one', 'desktop')] }];
    expect(normalizeGroups(groups)).toEqual(groups);
  });
});
