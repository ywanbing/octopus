import type { ProjectView, ReleaseView } from '../../models/release';

type Props = { project: ProjectView | null; releases: ReleaseView[]; selectedReleaseId: string | null; onSelectRelease(release: ReleaseView): void; onRetry(): void };
export function ReleaseList({ project, releases, selectedReleaseId, onSelectRelease, onRetry }: Props) {
  if (!project) return <section className="release-list"><p>请选择左侧项目。</p></section>;
  if (project.syncStatus === 'failed') return <section className="release-list"><p>{project.syncMessage || '同步失败'}</p><button onClick={onRetry}>重试同步</button></section>;
  if (releases.length === 0 && project.syncStatus === 'ready') return <section className="release-list"><p>没有找到 Release 或 Tag</p></section>;
  return <section className="release-list" aria-label="版本列表"><ul>{releases.map((release) => <li key={release.id}><button aria-current={selectedReleaseId === release.id ? 'page' : undefined} onClick={() => onSelectRelease(release)}><strong>{release.tagName}</strong><span>{release.title || release.tagName}</span>{release.publishedAt && <time>{new Date(release.publishedAt).toLocaleDateString()}</time>}{release.isPrerelease && <span className="badge">预发布</span>}<span className="badge">中文未配置</span></button></li>)}</ul></section>;
}
