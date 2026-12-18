import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { invoke } from '@tauri-apps/api/core';
import { sendNotification } from '@tauri-apps/plugin-notification';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n/I18nProvider';
import * as commands from '../lib/commands';
import type { ProjectView } from '../models/release';
import type { Preferences } from './preferences';

export type FeedItem = {
  id: string;
  projectId: string;
  tag: string;
  title: string | null;
  publishedAt: string | null;
  prerelease: boolean;
  latest: boolean;
  read: boolean;
};

const feedKey = ['release-feed'];
const feedQuery = { queryKey: feedKey, queryFn: () => invoke<FeedItem[]>('release_feed'), staleTime: Infinity };
export const syncProjectMutationKey = ['sync-project'] as const;

export function subscribed(items: FeedItem[], prefs: Pick<Preferences, 'channel' | 'pattern'>) {
  const words = prefs.pattern.toLowerCase().split(/[,，]/).map(w => w.trim()).filter(Boolean);
  if (!words.length && prefs.channel === 'all') return items;
  return items.filter(item => (prefs.channel === 'all' || (prefs.channel === 'preview') === item.prerelease) &&
    (!words.length || words.some(word => item.tag.toLowerCase().includes(word))));
}

export function useLibrary(projects: ProjectView[], prefs: Preferences, report: (message: string) => void) {
  const { locale } = useI18n();
  const zh = locale === 'zh-CN';
  const client = useQueryClient();
  const feed = useQuery(feedQuery);
  const index = useMemo(() => {
    const items = subscribed(feed.data ?? [], prefs);
    const latest: Record<string, string> = {};
    const unreadIds = new Set<string>();
    const unreadProjects = new Set<string>();
    for (const item of feed.data ?? []) if (item.latest) latest[item.projectId] = item.tag;
    for (const item of items) {
      if (item.read) continue;
      unreadIds.add(item.id);
      unreadProjects.add(item.projectId);
    }
    return { items, latest, unreadIds, unreadProjects };
  }, [feed.data, prefs.channel, prefs.pattern]);

  const refresh = async () => {
    await Promise.all([client.invalidateQueries({ queryKey: ['groups'] }), client.invalidateQueries({ queryKey: feedKey })]);
  };
  const manage = useMutation({
    mutationFn: async ({action, id, name}: { action: 'rename' | 'remove' | 'delete_group' | 'move'; id: string; name?: string }) => {
      if (action === 'move' && name) await commands.moveProject(id, name);
      else await invoke<void>('manage_library', { action, id, name });
    },
    onError: () => report(zh ? '无法更新项目。请检查分组名称是否重复、分组是否为空。' : 'Could not update library. Check for duplicate names or non-empty groups.'),
    onSuccess: refresh,
  });
  const mark = useMutation({
    mutationFn: (ids: string[]) => invoke('mark_read', { ids }),
    onSuccess: async (_, ids) => {
      await client.cancelQueries({ queryKey: feedKey });
      const seen = new Set(ids);
      client.setQueryData<FeedItem[]>(feedKey, old => old?.map(item => seen.has(item.id) ? { ...item, read: true } : item));
      await client.invalidateQueries({ queryKey: feedKey });
    },
    onError: () => report(zh ? '已读状态保存失败，请重试。' : 'Unable to save read status. Try again.'),
  });
  const sync = useMutation({
    mutationKey: syncProjectMutationKey,
    mutationFn: (id: string) => commands.syncProject(id),
    onError: () => report(zh ? '同步中断，请检查本地数据库并重试。' : 'Sync interrupted. Check your local database and retry.'),
    onSettled: async (_, __, id) => {
      await client.invalidateQueries({ queryKey: ['releases', id] });
      if (!running.current) await refresh();
    },
  });
  const [progress, setProgress] = useState<string | null>(null);
  const running = useRef(false);
  const batch = async (ids: string[]) => {
    if (running.current || !ids.length) return;
    running.current = true;
    let failures = 0;
    let done = 0;
    setProgress(`0 / ${ids.length}`);
    try {
      // Two requests at a time. Refresh group + feed snapshots once, not per repository.
      const queue = ids.values();
      const worker = async () => {
        for (const id of queue) {
          if (client.isMutating({ mutationKey: syncProjectMutationKey, predicate: m => m.state.variables === id })) continue;
          try {
            const result = await sync.mutateAsync(id);
            if (['failed', 'retrying', 'blocked'].includes(result.syncStatus)) failures++;
          } catch { failures++; }
          setProgress(`${++done} / ${ids.length}`);
        }
      };
      await Promise.all([worker(), worker()]);
      if (failures) report(zh ? `${failures} 个项目未能同步，请在项目中查看原因。` : `${failures} projects could not sync. See project details.`);
    } finally {
      running.current = false;
      setProgress(null);
      await refresh();
    }
  };
  const schedule = useRef<() => void>();
  schedule.current = () => void batch(projects.map(p => p.id));
  useEffect(() => {
    if (!prefs.interval) return;
    const timer = window.setInterval(() => schedule.current?.(), prefs.interval * 60_000);
    return () => window.clearInterval(timer);
  }, [prefs.interval]);

  // Compare complete snapshots, not filter changes. Initial sync and re-enabling alerts are silent.
  const previous = useRef<FeedItem[]>();
  useEffect(() => {
    const before = previous.current;
    if (!feed.data || before === feed.data) return;
    previous.current = feed.data;
    if (!prefs.notifications || !before) return;
    const seen = new Set(before.map(item => item.id));
    const known = new Set(before.map(item => item.projectId));
    const fresh = index.items.filter(item => !item.read && !seen.has(item.id) && known.has(item.projectId));
    if (!fresh.length) return;
    const first = fresh[0];
    const name = projects.find(p => p.id === first.projectId)?.displayName ?? 'Octopus';
    sendNotification({ title: zh ? `Octopus · ${fresh.length} 个新版本` : `Octopus · ${fresh.length} new releases`, body: `${name} · ${first.tag}` });
  }, [feed.data, prefs.notifications, index, projects, zh]);

  const [transferOpen, setTransferOpen] = useState(false);
  const actions = {
    move: (id: string, groupId: string) => manage.mutate({ action:'move', id, name:groupId }),
    rename: (id: string, name: string) => manage.mutate({ action:'rename', id, name }),
    remove: (id: string) => manage.mutate({ action:'remove', id }),
    deleteGroup: (id: string) => manage.mutate({ action:'delete_group', id }),
    sync: batch,
    read: (id: string) => mark.mutate((feed.data ?? []).filter(item => item.projectId === id && !item.read).map(item => item.id)),
    transfer: () => setTransferOpen(true),
  };
  return { ...index, actions, progress, sync: sync.mutate, read: mark.mutate, feed, refresh, transferOpen, setTransferOpen };
}
