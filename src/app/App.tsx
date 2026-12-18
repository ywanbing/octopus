import { QueryClient, QueryClientProvider, useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, ConfigProvider, Spin, message, theme } from 'antd';
import { useEffect, useMemo, useRef, useState } from 'react';
import { usePreferences, PreferencesPanel } from './preferences';
import { useDesktop } from './useDesktop';
import { syncProjectMutationKey, useLibrary } from './useLibrary';
import { TransferDialog } from './TransferDialog';
import { Updates } from './Updates';
import './workbench.css';
import { create } from 'zustand';
import { DownloadPage } from '../features/downloads/DownloadPage';
import { activeDownloadCount, downloadsQueryOptions, useDownloadEvents } from '../features/downloads/downloadQueries';
import { CreateGroupDialog } from '../features/groups/CreateGroupDialog';
import { normalizeGroups } from '../features/groups/normalizeGroups';
import { AddProjectDialog } from '../features/projects/AddProjectDialog';
import { ContentPage } from '../features/releases/ContentPage';
import { SettingsPage } from '../features/settings/SettingsPage';
import { Sidebar } from '../features/sidebar/Sidebar';
import { useI18n } from '../i18n/I18nProvider';
import * as commands from '../lib/commands';
import type { GroupView, ProjectView, SourceKind } from '../models/release';
import { AppNavigation, type AppView } from './AppNavigation';

type UiState = { selectedProjectId: string | null; selectedReleaseId: string | null; setProject(id: string): void; setRelease(id: string): void; reset(): void };
const useUi = create<UiState>((set) => ({ selectedProjectId: null, selectedReleaseId: null, setProject: (id) => set({ selectedProjectId: id, selectedReleaseId: null }), setRelease: (id) => set({ selectedReleaseId: id }), reset: () => set({ selectedProjectId: null, selectedReleaseId: null }) }));
const cancelSyncProjectMutationKey = ['cancel-sync-project'] as const;

export function App() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  const preferences = usePreferences();
  return <ConfigProvider theme={{
    algorithm: preferences.isDark ? theme.darkAlgorithm : theme.defaultAlgorithm,
    token: { colorPrimary: '#2563eb', borderRadius: 6, fontFamily: 'var(--font-ui)' },
  }}>
    <QueryClientProvider client={client}><AppShell {...preferences} /></QueryClientProvider>
  </ConfigProvider>;
}

function AppShell({ prefs, change }: React.ComponentProps<typeof PreferencesPanel>) {
  useDownloadEvents();
  const [currentView, setCurrentView] = useState<AppView>('projects');
  const [settingsCategory, setSettingsCategory] = useState<'general' | 'downloads' | 'translation'>('general');
  const [adding, setAdding] = useState(false);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const { t, locale } = useI18n();
  const [notices, noticeHolder] = message.useMessage();
  const { leave, registerLeaveGuard } = useDesktop(prefs.tray, locale === 'zh-CN', text => notices.warning(text));
  const qc = useQueryClient();
  const ui = useUi();
  const defaultGroupAttempted = useRef(false);
  useEffect(() => () => ui.reset(), []);
  const downloadsQuery = useQuery(downloadsQueryOptions);
  const navigateTopLevel = (view: AppView) => {
    if (view === currentView) return;
    leave(() => {
      if (view === 'settings') setSettingsCategory('general');
      setCurrentView(view);
    });
  };
  const groupsQuery = useQuery({ queryKey: ['groups'], queryFn: commands.listGroups });
  const groups = useMemo(() => normalizeGroups(groupsQuery.data ?? []), [groupsQuery.data]);
  const projects = useMemo(() => groups.flatMap((group) => group.projects), [groups]);
  const library = useLibrary(projects, prefs, text => { void notices.error(text); });
  const selectedProject = projects.find((project) => project.id === ui.selectedProjectId) ?? projects[0] ?? null;
  useEffect(() => {
    if (selectedProject && selectedProject.id !== ui.selectedProjectId) ui.setProject(selectedProject.id);
  }, [selectedProject?.id, ui.selectedProjectId]);
  const releasesQuery = useQuery({ queryKey: ['releases', selectedProject?.id], queryFn: () => selectedProject ? commands.listReleases(selectedProject.id) : Promise.resolve([]), enabled: !!selectedProject });
  const releases = releasesQuery.data ?? [];
  const selectedRelease = releases.find((release) => release.id === ui.selectedReleaseId) ?? releases[0] ?? null;
  useEffect(() => {
    if (selectedRelease && selectedRelease.id !== ui.selectedReleaseId) ui.setRelease(selectedRelease.id);
  }, [selectedRelease?.id, ui.selectedReleaseId]);

  const ensureDefaultGroupMutation = useMutation({ mutationFn: () => commands.createGroup('默认'), onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['groups'] }); } });
  useEffect(() => {
    if (groups.length > 0) defaultGroupAttempted.current = false;
    if (groupsQuery.isSuccess && groups.length === 0 && !defaultGroupAttempted.current) {
      defaultGroupAttempted.current = true;
      ensureDefaultGroupMutation.mutate();
    }
  }, [groupsQuery.isSuccess, groups.length]);

  const createGroupMutation = useMutation({ mutationFn: (name: string) => commands.createGroup(name.trim()), onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['groups'] }); } });
  const addMutation = useMutation({
    mutationFn: (input: { groupId: string; source: SourceKind; owner: string; repo: string }) => commands.addProject(input.groupId, input.source, input.owner, input.repo),
    onSuccess: (project) => {
      qc.setQueryData<GroupView[]>(['groups'], (current = []) => current.map((group) => {
        const existingIndex = group.projects.findIndex(({ id }) => id === project.id);
        if (group.id === project.groupId) {
          if (existingIndex < 0) return { ...group, projects: [...group.projects, project] };
          const projects = [...group.projects];
          projects[existingIndex] = project;
          return { ...group, projects };
        }
        return existingIndex < 0
          ? group
          : { ...group, projects: group.projects.filter(({ id }) => id !== project.id) };
      }));
      ui.setProject(project.id);
      setCurrentView('projects');
      setAdding(false);
      library.sync(project.id);
      void qc.invalidateQueries({ queryKey: ['groups'] });
    },
  });
  const cancelSyncMutation = useMutation({
    mutationKey: cancelSyncProjectMutationKey,
    mutationFn: (projectId: string) => commands.cancelSyncProject(projectId),
    onSuccess: async (_project, projectId) => {
      await qc.invalidateQueries({ queryKey: ['groups'] });
      await qc.invalidateQueries({ queryKey: ['releases', projectId] });
    },
  });
  const selectedProjectIsSyncing = useIsMutating({
    mutationKey: syncProjectMutationKey,
    predicate: (mutation) => mutation.state.variables === selectedProject?.id,
  }) > 0;
  const selectedProjectIsCanceling = useIsMutating({
    mutationKey: cancelSyncProjectMutationKey,
    predicate: (mutation) => mutation.state.variables === selectedProject?.id,
  }) > 0;

  const content = groupsQuery.isLoading ? <section className="content-page content-page--empty" data-testid="content-page"><Spin><div className="loading-panel">{t.loadingProjects}</div></Spin></section>
    : groupsQuery.isError ? <section className="content-page content-page--empty" data-testid="content-page"><Alert type="error" showIcon message={t.projectLoadFailed} description={t.projectLoadFailedDescription} action={<Button autoInsertSpace={false} onClick={() => groupsQuery.refetch()}>{t.retry}</Button>} /></section>
      : ensureDefaultGroupMutation.isError ? <section className="content-page content-page--empty" data-testid="content-page"><Alert type="error" showIcon message={t.defaultGroupCreateFailed} description={t.defaultGroupCreateFailedDescription} action={<Button autoInsertSpace={false} onClick={() => ensureDefaultGroupMutation.mutate()}>{t.retry}</Button>} /></section>
        : selectedProject && releasesQuery.isPending ? <section className="content-page content-page--empty" data-testid="content-page"><Spin><div className="loading-panel">{t.loadingReleases}</div></Spin></section>
          : selectedProject && releasesQuery.isError ? <section className="content-page content-page--empty" data-testid="content-page"><Alert type="error" showIcon message={t.releasesLoadFailed} description={t.releasesLoadFailedDescription} action={<Button autoInsertSpace={false} onClick={() => releasesQuery.refetch()}>{t.retry}</Button>} /></section>
            : <ContentPage
                project={selectedProject}
                releases={releases}
                selectedReleaseId={selectedRelease?.id ?? null}
                syncing={selectedProjectIsSyncing}
                canceling={selectedProjectIsCanceling}
                onSelectRelease={release => ui.setRelease(release.id)}
                unreadIds={library.unreadIds}
                onRead={library.read}
                onConfigureTranslation={() => { setSettingsCategory('translation'); setCurrentView('settings'); }}
                onAddProject={() => setAdding(true)}
                onRetry={() => selectedProject && library.sync(selectedProject.id)}
                onCancel={() => selectedProject ? cancelSyncMutation.mutateAsync(selectedProject.id).then(() => undefined) : Promise.resolve()}
              />;


  return <div className="app-shell" onContextMenu={(event) => event.preventDefault()}>
    {noticeHolder}
    <AppNavigation currentView={currentView} unreadCount={library.unreadIds.size} activeDownloadCount={activeDownloadCount(downloadsQuery.data)} onChange={navigateTopLevel} />
    {currentView === 'updates' ? <Updates groups={groups} items={library.items}
      loading={groupsQuery.isLoading || library.feed.isLoading} failed={groupsQuery.isError || library.feed.isError}
      retry={() => void library.refresh()} read={library.read} sync={library.actions.sync} progress={library.progress}
      add={() => setAdding(true)} open={item => {
        ui.setProject(item.projectId);
        ui.setRelease(item.id);
        setCurrentView('projects');
      }} /> : currentView === 'projects' ? <main className="projects-view">
      <Sidebar groups={groups} actions={library.actions} latest={library.latest} unread={library.unreadProjects}
        selectedProjectId={selectedProject?.id ?? null} onSelectProject={(project: ProjectView) => ui.setProject(project.id)}
        onAddProject={() => setAdding(true)} onCreateGroup={() => setCreatingGroup(true)} />
      {content}
    </main> : currentView === 'downloads' ? <DownloadPage onNavigateSettings={(category) => {
      setSettingsCategory(category);
      setCurrentView('settings');
    }} /> : <SettingsPage initialCategory={settingsCategory} registerLeaveGuard={registerLeaveGuard}
      generalExtras={<PreferencesPanel prefs={prefs} change={change} />} />}
    {library.transferOpen && <TransferDialog refresh={library.refresh} close={() => library.setTransferOpen(false)} />}
    <CreateGroupDialog open={creatingGroup} onClose={() => setCreatingGroup(false)} existingNames={groups.map((group) => group.name)} onSubmit={(name) => createGroupMutation.mutateAsync(name).then(() => undefined)} />
    {adding && <AddProjectDialog groups={groups} onClose={() => setAdding(false)} onSubmit={(groupId, source, owner, repo) => addMutation.mutateAsync({ groupId, source, owner, repo })} />}
  </div>;
}
