import type { GroupView } from '../../models/release';

const DEFAULT_NAME = '默认';
const UNGROUPED_NAMES = new Set(['未分组', 'Ungrouped']);

export function normalizeGroups(groups: GroupView[]): GroupView[] {
  const ungrouped = groups.filter((group) => UNGROUPED_NAMES.has(group.name));
  if (ungrouped.length === 0) return groups;

  const ordinary = groups.filter((group) => !UNGROUPED_NAMES.has(group.name));
  const defaultGroup = ordinary.find((group) => group.name === DEFAULT_NAME);
  if (!defaultGroup) {
    return [
      ...ordinary,
      ...ungrouped.map((group) => ({ ...group, name: DEFAULT_NAME })),
    ].sort((left, right) => left.sortOrder - right.sortOrder);
  }

  const mergedProjects = ungrouped.flatMap((group) =>
    group.projects.map((project) => ({ ...project, groupId: defaultGroup.id })),
  );
  return ordinary.map((group) => group.id === defaultGroup.id
    ? { ...group, projects: [...group.projects, ...mergedProjects] }
    : group);
}
