import { Badge, Button, Flex, List, Tag, Typography } from 'antd';
import type { GroupView, ProjectView, SyncStatus } from '../../models/release';
import { syncStatusText } from '../../models/release';


type Props = {
  groups: GroupView[];
  selectedProjectId: string | null;
  onSelectProject(project: ProjectView): void;
  onAddProject(): void;
  onCreateGroup(): void;
};

const statusColors: Record<SyncStatus, string> = {
  ready: 'success',
  syncing: 'processing',
  retrying: 'processing',
  blocked: 'warning',
  failed: 'error',
  idle: 'default',
};

export function Sidebar({ groups, selectedProjectId, onSelectProject, onAddProject, onCreateGroup }: Props) {
  return <nav className="sidebar" aria-label={groups.length > 0 ? 'Projects' : 'Project navigation loading'}>
    <Flex className="sidebar__header" vertical gap={12}>
      <Flex align="center" justify="space-between" gap={12}>
        <div>
          <Typography.Title level={1}>Octopus</Typography.Title>
          <Typography.Text type="secondary">Release 聚合工作台</Typography.Text>
        </div>
        <Badge count={groups.reduce((total, group) => total + group.projects.length, 0)} overflowCount={99} />
      </Flex>
      <Flex gap={8} wrap="wrap">
        <Button type="primary" onClick={onAddProject}>添加项目</Button>
        <Button onClick={onCreateGroup}>新建分组</Button>
      </Flex>
    </Flex>

    <Flex vertical gap={16}>
      {groups.map((group) => <section className="sidebar__group" key={group.id}>
        <Flex align="center" justify="space-between" className="sidebar__group-title">
          <Typography.Title level={2}>{group.name}</Typography.Title>
          <Tag>{group.projects.length} 项</Tag>
        </Flex>
        <List
          dataSource={group.projects}
          locale={{ emptyText: '该分组暂无项目' }}
          renderItem={(project) => <List.Item className="sidebar__project-item">
            <button className="project-row" aria-current={selectedProjectId === project.id ? 'page' : undefined} onClick={() => onSelectProject(project)}>
              <Tag color={project.source === 'github' ? 'blue' : 'green'}>{project.source === 'github' ? 'GitHub' : 'Gitee'}</Tag>
              <span className="project-row__name">{project.displayName}</span>
              <Tag className="project-row__status" color={statusColors[project.syncStatus]}>{syncStatusText[project.syncStatus]}</Tag>
            </button>
          </List.Item>}
        />
      </section>)}
    </Flex>
  </nav>;
}
