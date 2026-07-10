import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, ConfigProvider, Spin } from 'antd';
import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { CreateGroupDialog } from '../features/groups/CreateGroupDialog';
import { normalizeGroups } from '../features/groups/normalizeGroups';
import { AddProjectDialog } from '../features/projects/AddProjectDialog';
import { ContentPage } from '../features/releases/ContentPage';
import { Sidebar } from '../features/sidebar/Sidebar';
import * as commands from '../lib/commands';
import type { ProjectView, ReleaseView, SourceKind } from '../models/release';

type UiState = { selectedProjectId: string | null; selectedReleaseId: string | null; setProject(id: string): void; setRelease(id: string): void; reset(): void };
const useUi = create<UiState>((set) => ({ selectedProjectId: null, selectedReleaseId: null, setProject: (id) => set({ selectedProjectId: id, selectedReleaseId: null }), setRelease: (id) => set({ selectedReleaseId: id }), reset: () => set({ selectedProjectId: null, selectedReleaseId: null }) }));

export function App() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return <ConfigProvider theme={{ token: { colorPrimary: '#4f7cff', borderRadius: 12, fontFamily: 'Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif' } }}>
    <QueryClientProvider client={client}><AppShell /></QueryClientProvider>
  </ConfigProvider>;
}

function AppShell() {
  const [adding, setAdding] = useState(false);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const qc = useQueryClient();
  const ui = useUi();
  const defaultGroupAttempted = useRef(false);
  useEffect(() => () => ui.reset(), []);
  const groupsQuery = useQuery({ queryKey: ['groups'], queryFn: commands.listGroups });
  const groups = useMemo(() => normalizeGroups(groupsQuery.data ?? []), [groupsQuery.data]);
  const projects = useMemo(() => groups.flatMap((group) => group.projects), [groups]);
  const selectedProject = projects.find((project) => project.id === ui.selectedProjectId) ?? projects[0] ?? null;
  useEffect(() => { if (!ui.selectedProjectId && selectedProject) ui.setProject(selectedProject.id); }, [selectedProject?.id]);
  const releasesQuery = useQuery({ queryKey: ['releases', selectedProject?.id], queryFn: () => selectedProject ? commands.listReleases(selectedProject.id) : Promise.resolve([]), enabled: !!selectedProject });
  const releases = releasesQuery.data ?? [];
  const selectedRelease = releases.find((release) => release.id === ui.selectedReleaseId) ?? releases[0] ?? null;
  useEffect(() => { if (!ui.selectedReleaseId && selectedRelease) ui.setRelease(selectedRelease.id); }, [selectedRelease?.id]);

  const ensureDefaultGroupMutation = useMutation({ mutationFn: () => commands.createGroup('默认'), onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['groups'] }); } });
  useEffect(() => {
    if (groups.length > 0) defaultGroupAttempted.current = false;
    if (groupsQuery.isSuccess && groups.length === 0 && !defaultGroupAttempted.current) {
      defaultGroupAttempted.current = true;
      ensureDefaultGroupMutation.mutate();
    }
  }, [groupsQuery.isSuccess, groups.length]);

  const createGroupMutation = useMutation({ mutationFn: (name: string) => commands.createGroup(name.trim()), onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['groups'] }); } });
  const addMutation = useMutation({ mutationFn: async (input: { groupId: string; source: SourceKind; owner: string; repo: string }) => { const project = await commands.addProject(input.groupId, input.source, input.owner, input.repo); await commands.syncProject(project.id); return project; }, onSuccess: async (project) => { await qc.invalidateQueries({ queryKey: ['groups'] }); ui.setProject(project.id); } });
  const syncMutation = useMutation({ mutationFn: (projectId: string) => commands.syncProject(projectId), onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['groups'] }); await qc.invalidateQueries({ queryKey: ['releases', selectedProject?.id] }); } });

  const content = groupsQuery.isLoading ? <section className="content-page content-page--empty" data-testid="content-page"><Spin><div className="loading-panel">正在加载项目</div></Spin></section>
    : groupsQuery.isError ? <section className="content-page content-page--empty" data-testid="content-page"><Alert type="error" showIcon message="项目加载失败" description="无法读取项目分组，请重试。" action={<Button autoInsertSpace={false} onClick={() => groupsQuery.refetch()}>重试</Button>} /></section>
      : ensureDefaultGroupMutation.isError ? <section className="content-page content-page--empty" data-testid="content-page"><Alert type="error" showIcon message="默认分组创建失败" description="无法创建默认分组，请重试。" action={<Button autoInsertSpace={false} onClick={() => ensureDefaultGroupMutation.mutate()}>重试</Button>} /></section>
        : selectedProject && releasesQuery.isPending ? <section className="content-page content-page--empty" data-testid="content-page"><Spin><div className="loading-panel">正在加载版本</div></Spin></section>
          : selectedProject && releasesQuery.isError ? <section className="content-page content-page--empty" data-testid="content-page"><Alert type="error" showIcon message="版本加载失败" description="无法读取项目版本，请重试。" action={<Button autoInsertSpace={false} onClick={() => releasesQuery.refetch()}>重试</Button>} /></section>
            : <ContentPage project={selectedProject} releases={releases} selectedReleaseId={selectedRelease?.id ?? null} onSelectRelease={(release: ReleaseView) => ui.setRelease(release.id)} onRetry={() => selectedProject && syncMutation.mutate(selectedProject.id)} />;

  return <main className="app-shell">
    <Sidebar groups={groups} selectedProjectId={selectedProject?.id ?? null} onSelectProject={(project: ProjectView) => ui.setProject(project.id)} onAddProject={() => setAdding(true)} onCreateGroup={() => setCreatingGroup(true)} />
    {content}
    <CreateGroupDialog open={creatingGroup} onClose={() => setCreatingGroup(false)} existingNames={groups.map((group) => group.name)} onSubmit={(name) => createGroupMutation.mutateAsync(name).then(() => undefined)} />
    {adding && <AddProjectDialog groups={groups} onClose={() => setAdding(false)} onSubmit={(groupId, source, owner, repo) => addMutation.mutateAsync({ groupId, source, owner, repo })} />}
  </main>;
}
