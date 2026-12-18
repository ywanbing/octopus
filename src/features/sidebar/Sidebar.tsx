import { FolderAddOutlined, MenuFoldOutlined, MenuUnfoldOutlined, PlusOutlined, PushpinFilled, RightOutlined, SearchOutlined, SwapOutlined } from '@ant-design/icons';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import type { GroupView, ProjectView } from '../../models/release';
import { ProjectAvatar } from './ProjectAvatar';
import { GroupMenu, ProjectMenu, useRepositoryLinks, type SidebarActions } from './SidebarMenus';
import { SidebarSplitter, useSidebarCollapse } from './SidebarSplitter';
import './sidebar.css';

type Props = {
  groups: GroupView[];
  selectedProjectId: string | null;
  onSelectProject(project: ProjectView): void;
  onAddProject(): void;
  onCreateGroup(): void;
  actions?: SidebarActions;
  latest?: Record<string, string>;
  unread?: ReadonlySet<string>;
};

function useStoredIds(key: string) {
  const [ids, setIds] = useState(() => {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
      return new Set<string>(Array.isArray(stored) ? stored.filter(id => typeof id === 'string') : []);
    } catch {
      return new Set<string>();
    }
  });
  function toggle(id: string) {
    const next = new Set(ids);
    if (!next.delete(id)) next.add(id);
    setIds(next);
    localStorage.setItem(key, JSON.stringify([...next]));
  }
  return [ids, toggle] as const;
}

export function Sidebar({ groups, selectedProjectId, onSelectProject, onAddProject, onCreateGroup, actions, latest, unread }: Props) {
  const { t, locale, formatDateTime } = useI18n();
  const zh = locale.startsWith('zh');
  const navId = useId();
  const search = useRef<HTMLInputElement>(null);
  const focusOnExpand = useRef(false);
  const toggleButton = useRef<HTMLButtonElement>(null);
  const [collapsed, setCollapsed] = useSidebarCollapse();
  const [folded, toggleFold] = useStoredIds('octopus.sidebar.folded');
  const [pinned, togglePin] = useStoredIds('octopus.sidebar.pinned');
  const [query, setQuery] = useState('');
  const filter = query.trim().toLowerCase();
  const links = useRepositoryLinks();
  const expandLabel = collapsed ? (zh ? '展开侧边栏' : 'Expand sidebar') : (zh ? '收起侧边栏' : 'Collapse sidebar');
  const transfer = zh ? '导入 / 导出' : 'Import / export';
  const time = useMemo(() => new Intl.DateTimeFormat(locale, {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }), [locale]);

  function focusSearch() {
    if (!search.current) {
      focusOnExpand.current = true;
      setCollapsed(false);
      return;
    }
    search.current.focus();
    search.current.select();
  }

  useLayoutEffect(() => {
    if (!collapsed && focusOnExpand.current) {
      focusOnExpand.current = false;
      focusSearch();
    }
  }, [collapsed]);

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey)
        || event.key.toLowerCase() !== 'k' || (event.target instanceof Element && event.target.closest('[aria-modal="true"]'))) return;
      event.preventDefault();
      focusSearch();
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);

  const visible = useMemo(() => groups.flatMap(group => {
    const name = group.name === '默认' ? t.defaultGroup : group.name;
    const groupMatch = name.toLowerCase().includes(filter);
    let rows = groupMatch ? group.projects : group.projects.filter(project =>
      `${project.displayName} ${project.source} ${project.owner}/${project.repo} ${latest?.[project.id] ?? ''}`.toLowerCase().includes(filter));
    if (!groupMatch && !rows.length) return [];
    if (pinned.size) rows = [...rows].sort((a, b) => Number(pinned.has(b.id)) - Number(pinned.has(a.id)));
    return [{ group, rows, name }];
  }), [filter, groups, latest, pinned, t.defaultGroup]);

  return <nav className="project-navigation" id={navId} aria-label={t.projectNavigation} data-collapsed={collapsed}>
    {links.holder}
    <header className="project-navigation__header">
      <div className="project-navigation__heading">
        {!collapsed && <span className="project-navigation__eyebrow">{t.workspace}</span>}
        {!collapsed && actions && <button type="button" className="sidebar-icon" title={transfer} aria-label={transfer} onClick={actions.transfer}>
          <SwapOutlined aria-hidden="true" />
        </button>}
        <button type="button" ref={toggleButton} className="sidebar-icon" title={expandLabel} aria-label={expandLabel}
          aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
          {collapsed ? <MenuUnfoldOutlined aria-hidden="true" /> : <MenuFoldOutlined aria-hidden="true" />}
        </button>
      </div>
      {collapsed ? <button type="button" className="sidebar-icon" title={t.searchProjects} aria-label={t.searchProjects} onClick={focusSearch}>
        <SearchOutlined aria-hidden="true" />
      </button> : <label className="sidebar-search">
        <SearchOutlined aria-hidden="true" />
        <input ref={search} type="search" aria-label={t.searchProjects} placeholder={t.searchProjects}
          aria-keyshortcuts="Control+k Meta+k" value={query} onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape') setQuery('');
            if (event.key === 'Enter' && filter) {
              const first = visible.find(({ rows }) => rows.length)?.rows[0];
              if (first) onSelectProject(first);
            }
          }} />
        {!query && <kbd aria-hidden="true">{/Mac/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>}
      </label>}
      <div className="project-navigation__actions">
        <button
          type="button"
          className="project-navigation__action project-navigation__action--primary"
          aria-label={t.addProject} title={t.addProject}
          onClick={onAddProject}
        >
          <PlusOutlined aria-hidden="true" />
          {!collapsed && <span>{t.addProject}</span>}
        </button>
        <button
          type="button"
          className="project-navigation__action project-navigation__action--secondary"
          aria-label={t.createGroup} title={t.createGroup}
          onClick={onCreateGroup}
        >
          <FolderAddOutlined aria-hidden="true" />
          {!collapsed && <span>{t.createGroup}</span>}
        </button>
      </div>
    </header>

    {!collapsed && <div className="project-navigation__scroll">
      {filter && !visible.length && <p className="project-group__empty" role="status">{zh ? '没有匹配的项目' : 'No matching projects'}</p>}
      {visible.map(({ group, name, rows }) => {
        const expanded = Boolean(filter) || !folded.has(group.id);
        return <section className="project-group" key={group.id}>
          <div className="sidebar-group-title">
            <h2><button type="button" aria-expanded={expanded} disabled={Boolean(filter)} title={name} onClick={() => toggleFold(group.id)}>
              <RightOutlined rotate={expanded ? 90 : 0} aria-hidden="true" />
              <span>{name}</span><small aria-hidden="true">{rows.length}</small>
            </button></h2>
            {actions && <GroupMenu group={group} groups={groups} actions={actions} />}
          </div>
          {expanded && !rows.length && <p className="project-group__empty">{t.emptyGroup}</p>}
          {expanded && rows.map(project => {
            const { id, displayName, source, owner, syncStatus, lastSuccessAt } = project;
            const version = latest?.[id];
            const isPinned = pinned.has(id);
            const synced = lastSuccessAt && Number.isFinite(Date.parse(lastSuccessAt)) ? new Date(lastSuccessAt) : null;
            const syncLabel = synced ? t.lastSynced(formatDateTime(synced)) : '';
            const status = t.syncStatus[syncStatus];
            const description = `${navId}-${id}`;
            return <div key={id} className="sidebar-entry">
              <button type="button" className="project-row" aria-current={selectedProjectId === id ? 'page' : undefined}
                title={[displayName, version, status, syncLabel, project.syncMessage].filter(Boolean).join('\n')}
                onClick={() => onSelectProject(project)}>
                <span className="sidebar-avatar">
                  <ProjectAvatar source={source} owner={owner} />
                  {unread?.has(id) && <span role="img" className="sidebar-unread" aria-label={zh ? '未读' : 'Unread'} />}
                </span>
                <span className="project-row__copy">
                  <span className="sidebar-project-name">
                    <strong id={description}>{displayName}</strong>
                    {isPinned && <PushpinFilled aria-label={zh ? '已置顶' : 'Pinned'} />}
                  </span>
                  <small className="sidebar-meta" data-status={syncStatus}>
                    {version && <code>{version}</code>}
                    {(syncStatus !== 'ready' || (!version && !synced)) && <span>{status}</span>}
                    {synced && <time dateTime={lastSuccessAt ?? undefined} aria-label={syncLabel}>{time.format(synced)}</time>}
                  </small>
                </span>
              </button>
              <ProjectMenu project={project} groups={groups} actions={actions} pinned={isPinned} togglePin={() => togglePin(id)}
                description={description} unread={unread?.has(id)} copy={links.copy} open={links.open} />
            </div>;
          })}
        </section>;
      })}
    </div>}
    <SidebarSplitter controls={navId} collapsed={collapsed} toggle={() => { setCollapsed(true); toggleButton.current?.focus(); }} />
  </nav>;
}
