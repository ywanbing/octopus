import { CheckOutlined, RightOutlined, SyncOutlined, InboxOutlined, TagsOutlined } from '@ant-design/icons';
import { Alert, Button, Segmented, Spin } from 'antd';
import { useState } from 'react';
import { useI18n } from '../i18n/I18nProvider';
import type { GroupView } from '../models/release';
import type { FeedItem } from './useLibrary';
import './updates.css';

type Props = {
  groups: GroupView[];
  items: FeedItem[];
  loading: boolean;
  failed: boolean;
  retry(): void;
  open(item: FeedItem): void;
  sync(ids: string[]): void;
  read(ids: string[]): void;
  progress: string | null;
  add(): void;
};

export function Updates({ groups, items, loading, failed, retry, open, sync, read, progress, add }: Props) {
  const { locale, formatDate, formatDateTime, t } = useI18n();
  const zh = locale === 'zh-CN';
  const [scope, setScope] = useState('');
  const [filter, setFilter] = useState('all');
  const [limit, setLimit] = useState(60);
  const projects = new Map(groups.flatMap(g => g.projects.map(p => [p.id, p] as const)));
  const visible = items.filter(item => {
    const project = projects.get(item.projectId);
    return project && (!scope || project.groupId === scope) && (filter === 'all' ||
      (filter === 'unread' ? !item.read : item.prerelease === (filter === 'preview')));
  });
  const unread = visible.filter(item => !item.read).map(item => item.id);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const date = formatDate(today);
  const previous = formatDate(yesterday);
  const days = new Map<string, FeedItem[]>();
  for (const item of visible.slice(0, limit)) {
    const day = item.publishedAt ? formatDate(item.publishedAt) : '';
    const bucket = days.get(day);
    if (bucket) bucket.push(item);
    else days.set(day, [item]);
  }
  return <main className="feed-page">
    <header className="feed-head">
      <div><h1>{zh ? '最近更新' : 'Recent updates'}</h1>
        <p>{zh ? `${projects.size} 个项目 · 当前列表 ${unread.length} 个未读版本` : `${projects.size} projects · ${unread.length} unread in view`}</p>
      </div>
      <Button type="text" icon={<CheckOutlined aria-hidden="true" />} disabled={!unread.length} onClick={() => read(unread)}>{zh ? '当前列表标为已读' : 'Mark list as read'}</Button>
      <Button type="primary" icon={<SyncOutlined aria-hidden="true" spin={!!progress} />} disabled={!projects.size || !!progress} onClick={() => sync([...projects.keys()])}>
        {progress ?? (zh ? '全部同步' : 'Sync all')}
      </Button>
    </header>
    <div className="feed-toolbar">
      <Segmented value={filter} onChange={next => { setFilter(String(next)); setLimit(60); }} options={[
        { label: zh ? '全部' : 'All', value: 'all' }, { label: zh ? '未读' : 'Unread', value: 'unread' },
        { label: zh ? '正式版' : 'Stable', value: 'stable' }, { label: t.prerelease, value: 'preview' },
      ]} />
      <select aria-label={t.group} value={scope} onChange={e => { setScope(e.target.value); setLimit(60); }}>
        <option value="">{zh ? '全部分组' : 'All groups'}</option>
        {groups.map(g => <option key={g.id} value={g.id}>{g.name === '默认' ? t.defaultGroup : g.name}</option>)}
      </select>
    </div>
    <div className="feed-scroll" key={`${filter}:${scope}`}>
      {failed ? <Alert type="error" message={t.releasesLoadFailed} action={<Button onClick={retry}>{t.retry}</Button>} />
        : loading ? <Spin /> : !visible.length ? <section className="feed-empty"><InboxOutlined />
          <h2>{!projects.size ? (zh ? '从第一个仓库开始' : 'Follow your first repository') : (zh ? '没有符合条件的版本' : 'No matching releases')}</h2>
          {projects.size ? <p>{zh ? '请检查筛选和订阅条件，或同步获取最新版本。' : 'Check filters and subscriptions or sync for new versions.'}</p>
            : <Button type="primary" onClick={add}>{t.addProject}</Button>}
        </section> : [...days].map(([day, rows]) => <section key={day} className="feed-day">
          <h2>{day === date ? (zh ? '今天' : 'Today') : day === previous ? (zh ? '昨天' : 'Yesterday') : day || (zh ? '未标日期的标签' : 'Undated tags')}</h2>
          {rows.map(row => <button type="button" key={row.id} className="feed-row" data-read={row.read} onClick={() => open(row)}>
            <span className="feed-node" aria-label={!row.read ? (zh ? '未读' : 'Unread') : undefined} />
            <span className="feed-project"><strong>{projects.get(row.projectId)?.displayName}</strong><span>{row.title || row.tag}</span></span>
            <span className="feed-version" title={row.tag}><TagsOutlined /> {row.tag}</span>
            <span className={row.prerelease ? 'feed-preview' : 'feed-stable'}>{row.prerelease ? t.prerelease : (zh ? '正式版' : 'Stable')}</span>
            <time>{row.publishedAt && formatDateTime(row.publishedAt)}</time><RightOutlined />
          </button>)}
        </section>)}
      {visible.length > limit && <Button block onClick={() => setLimit(n => n + 60)}>{zh ? '加载更早版本' : 'Show earlier versions'}</Button>}
    </div>
  </main>;
}
