import { CheckOutlined, CopyOutlined, DeleteOutlined, EditOutlined, EllipsisOutlined, FolderOpenOutlined, LinkOutlined, PushpinOutlined, SyncOutlined } from '@ant-design/icons';
import { isTauri } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Dropdown, Modal, Select, message, type MenuProps } from 'antd';
import { useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import type { GroupView, ProjectView } from '../../models/release';
import { CreateGroupDialog } from '../groups/CreateGroupDialog';

export type SidebarActions = {
  move(id: string, groupId: string): void;
  remove(id: string): void;
  rename(id: string, name: string): void;
  deleteGroup(id: string): void;
  sync(ids: string[]): void;
  read(id: string): void;
  transfer(): void;
};

function MenuButton({ label, description, items }: { label: string; description?: string; items: MenuProps['items'] }) {
  const [open, setOpen] = useState(false);
  return <Dropdown trigger={['click']} open={open} onOpenChange={setOpen} autoFocus destroyOnHidden
    menu={{ items, onClick: () => setOpen(false) }}>
    <button type="button" className="sidebar-icon" aria-label={label} title={label} aria-describedby={description}
      aria-haspopup="menu" aria-expanded={open}>
      <EllipsisOutlined aria-hidden="true" />
    </button>
  </Dropdown>;
}

type Context = { groups: GroupView[]; actions?: SidebarActions };

export function GroupMenu({ group, groups, actions }: Context & { group: GroupView; actions: SidebarActions }) {
  const { t, locale } = useI18n();
  const zh = locale.startsWith('zh');
  const [dialog, setDialog] = useState<'rename' | 'delete' | null>(null);
  const isDefault = group.name === '默认';
  const name = isDefault ? t.defaultGroup : group.name;
  const canDelete = !isDefault && group.projects.length === 0;
  const remove = zh ? '删除分组' : 'Delete group';
  const close = () => setDialog(null);
  return <>
    <MenuButton label={zh ? `分组操作：${name}` : `Group actions: ${name}`} items={[
      { key: 'sync', icon: <SyncOutlined />, label: zh ? '同步分组' : 'Sync group', disabled: !group.projects.length,
        onClick: () => actions.sync(group.projects.map(({ id }) => id)) },
      { key: 'rename', icon: <EditOutlined />, label: zh ? '重命名分组' : 'Rename group', disabled: isDefault,
        onClick: () => setDialog('rename') },
      { key: 'delete', icon: <DeleteOutlined />, label: remove, danger: true, disabled: !canDelete,
        title: !canDelete ? (zh ? '只能删除空的自定义分组' : 'Only empty custom groups can be deleted') : undefined,
        onClick: () => setDialog('delete') },
    ]} />
    {dialog === 'rename' && !isDefault && <CreateGroupDialog open onClose={close} initialName={name}
      existingNames={groups.filter(({ id }) => id !== group.id).map(({ name }) => name)}
      onSubmit={async (value) => { if (value !== name) await actions.rename(group.id, value); }} />}
    {dialog === 'delete' && <Modal open title={remove} onCancel={close} cancelText={t.cancel} okText={remove}
      okButtonProps={{ danger: true, disabled: !canDelete }}
      onOk={() => { if (canDelete) actions.deleteGroup(group.id); close(); }}>
      {canDelete ? (zh ? `删除空分组“${name}”？` : `Delete the empty group “${name}”?`)
        : (zh ? '分组已不为空，不能删除。' : 'This group is no longer empty.')}
    </Modal>}
  </>;
}

type ProjectProps = Context & {
  project: ProjectView;
  description: string;
  pinned: boolean;
  togglePin(): void;
  unread?: boolean;
  copy(url: string): void;
  open(url: string): void;
};

export function ProjectMenu({ project, description, pinned, togglePin, groups, actions, unread, copy, open }: ProjectProps) {
  const { locale, t } = useI18n();
  const zh = locale.startsWith('zh');
  const [dialog, setDialog] = useState<'move' | 'remove' | null>(null);
  const [target, setTarget] = useState<string>();
  const close = () => { setDialog(null); setTarget(undefined); };
  const move = zh ? '移动到分组' : 'Move to group';
  const remove = zh ? '移除项目' : 'Remove project';
  const pin = pinned ? (zh ? '取消置顶' : 'Unpin') : (zh ? '置顶' : 'Pin');
  const items: MenuProps['items'] = [{ key: 'pin', icon: <PushpinOutlined />, label: pin, onClick: togglePin }];
  if (actions) items.push(
    { key: 'move', label: move, icon: <FolderOpenOutlined />, disabled: groups.length < 2, onClick: () => setDialog('move') },
    { key: 'read', label: zh ? '标为已读' : 'Mark as read', icon: <CheckOutlined />, disabled: unread === false,
      onClick: () => actions.read(project.id) },
  );
  items.push(
    { key: 'open', label: zh ? '打开仓库' : 'Open repository', icon: <LinkOutlined />, onClick: () => open(project.repoUrl) },
    { key: 'copy', label: zh ? '复制仓库地址' : 'Copy repository URL', icon: <CopyOutlined />, onClick: () => copy(project.repoUrl) },
  );
  if (actions) items.push({ type: 'divider' },
    { key: 'remove', label: remove, danger: true, icon: <DeleteOutlined />, onClick: () => setDialog('remove') });

  const destination = target && groups.find(({ id }) => id === target && id !== project.groupId);
  return <>
    <MenuButton label={zh ? `项目操作：${project.repo}` : `Project actions: ${project.repo}`} description={description} items={items} />
    {dialog === 'move' && actions && <Modal open title={move} okText={t.confirm} cancelText={t.cancel} onCancel={close}
      okButtonProps={{ disabled: !destination, autoInsertSpace: false }}
      onOk={() => { if (destination) actions.move(project.id, destination.id); close(); }}>
      <p>{project.displayName}</p>
      <Select<string> aria-label={t.group} virtual={false} placeholder={t.group} style={{ width: '100%' }} value={destination ? target : undefined}
        onChange={setTarget} options={groups.filter(({ id }) => id !== project.groupId)
          .map(({ id, name }) => ({ value: id, label: name === '默认' ? t.defaultGroup : name }))} />
    </Modal>}
    {dialog === 'remove' && actions && <Modal open title={remove} okText={remove} cancelText={t.cancel} onCancel={close}
      okButtonProps={{ danger: true }} onOk={() => { actions.remove(project.id); close(); }}>
      <p><strong>{project.displayName}</strong></p>
      {zh ? '仅从本地数据库移除此项目及其版本记录，不会删除远程仓库或已下载的文件。'
        : 'Only this project and its release history will be removed from the local database. The remote repository and downloaded files will not be deleted.'}
    </Modal>}
  </>;
}

export function useRepositoryLinks() {
  const { t, locale } = useI18n();
  const [api, holder] = message.useMessage();
  const zh = locale.startsWith('zh');
  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      void api.success(zh ? '已复制仓库地址' : 'Repository URL copied');
    } catch {
      void api.error(zh ? '无法复制仓库地址' : 'Could not copy repository URL');
    }
  }
  async function open(url: string) {
    try {
      if (!/^https:\/\/(?:github|gitee)\.com\//i.test(url)) throw new Error('Unsupported repository URL');
      if (isTauri()) await openUrl(url);
      else window.open(url, '_blank', 'noopener,noreferrer');
    } catch {
      void api.error(t.openExternalLinkFailed);
    }
  }
  return { holder, copy, open };
}
