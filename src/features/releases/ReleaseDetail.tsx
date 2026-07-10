import type { ReleaseView } from '../../models/release';
import { ReleaseNotes } from './ReleaseNotes';
export function ReleaseDetail({ release }: { release: ReleaseView | null }) {
  if (!release) return <section className="release-detail"><p>选择一个版本查看详情。</p></section>;
  const body = release.originalBody.trim();
  return <section className="release-detail" aria-label="版本详情">
    <header><h2>{release.title || release.tagName}</h2><p><code>{release.tagName}</code>{release.publishedAt ? ` · ${new Date(release.publishedAt).toLocaleString()}` : ''}</p>{release.sourceUrl && <a href={release.sourceUrl} target="_blank" rel="noreferrer">在浏览器中查看原始发布页</a>}</header>
    <div className="translation-callout">中文翻译未配置，当前显示原文更新内容。</div>
    <section><h3>附件</h3>{release.assets.length ? <ul>{release.assets.map((asset) => <li key={asset.id}><a href={asset.downloadUrl} target="_blank" rel="noreferrer">{asset.name}</a>{asset.sizeBytes != null ? ` · ${asset.sizeBytes} bytes` : ''}{asset.downloadCount != null ? ` · ${asset.downloadCount} 次下载` : ''}</li>)}</ul> : <p>没有附件</p>}</section>
    <section><h3>原始更新内容</h3><ReleaseNotes body={body} /></section>
  </section>;
}
