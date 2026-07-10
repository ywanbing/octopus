import { Alert, Button, Card, Empty, List, Space, Tag, Timeline, Typography } from 'antd';
import type { ProjectView, ReleaseView, SyncStatus } from '../../models/release';
import { syncStatusText } from '../../models/release';
import { ReleaseNotes } from './ReleaseNotes';

type Props = {
  project: ProjectView | null;
  releases: ReleaseView[];
  selectedReleaseId: string | null;
  onSelectRelease(release: ReleaseView): void;
  onRetry(): void;
};

const statusColors: Record<SyncStatus, string> = {
  ready: 'success',
  syncing: 'processing',
  retrying: 'processing',
  blocked: 'warning',
  failed: 'error',
  idle: 'default',
};

export function ContentPage({ project, releases, selectedReleaseId, onSelectRelease, onRetry }: Props) {
  const selectedRelease = releases.find((release) => release.id === selectedReleaseId) ?? releases[0] ?? null;

  if (!project) {
    return <section className="content-page content-page--empty" data-testid="content-page">
      <Empty description={<span>左侧按分组选择项目后，这里会显示版本更新内容。</span>} image={Empty.PRESENTED_IMAGE_SIMPLE}>
        <Typography.Title level={2}>选择一个项目</Typography.Title>
      </Empty>
    </section>;
  }

  return <section className="content-page" data-testid="content-page" aria-label="项目版本内容">
    <Card className="project-hero">
      <Space className="project-hero__layout" align="start" size="large">
        <div className="project-hero__main">
          <Typography.Text className="eyebrow">Selected project</Typography.Text>
          <Space size="small" wrap>
            <Tag color={project.source === 'github' ? 'blue' : 'green'}>{project.source === 'github' ? 'GitHub' : 'Gitee'}</Tag>
            <Tag color={statusColors[project.syncStatus]}>{`Sync status · ${syncStatusText[project.syncStatus]}`}</Tag>
          </Space>
          <Typography.Title level={2}>{project.displayName}</Typography.Title>
          <Typography.Paragraph copyable className="repo-url">{project.repoUrl}</Typography.Paragraph>
        </div>
        <Button type="primary" onClick={onRetry}>Sync project</Button>
      </Space>
    </Card>

    {project.syncStatus === 'failed' && <Alert type="error" showIcon message="同步失败" description={project.syncMessage || '请稍后重试。'} />}

    <div className="release-workspace">
      <Card className="release-timeline" title="Release timeline" extra={`${releases.length} 个版本`}>
        <section aria-label={releases.length > 0 ? 'Release timeline' : 'No releases yet'} role="region list">
          {releases.length === 0 && project.syncStatus === 'ready' ? <Empty description="没有找到 Release 或 Tag" image={Empty.PRESENTED_IMAGE_SIMPLE} /> : null}
          {releases.length === 0 && project.syncStatus !== 'ready' ? <Empty description="同步后将在这里显示版本。" image={Empty.PRESENTED_IMAGE_SIMPLE} /> : null}
          <Timeline
            items={releases.map((release) => ({
              color: selectedRelease?.id === release.id ? 'blue' : 'gray',
              children: <button className="timeline-item" aria-current={selectedRelease?.id === release.id ? 'page' : undefined} onClick={() => onSelectRelease(release)}>
                <Space direction="vertical" size={4}>
                  <Typography.Text strong>{release.tagName}</Typography.Text>
                  <Typography.Text>{release.title || release.tagName}</Typography.Text>
                  {release.publishedAt && <Typography.Text type="secondary">{new Date(release.publishedAt).toLocaleDateString()}</Typography.Text>}
                  <Space size={4} wrap>
                    {release.isPrerelease && <Tag color="warning">预发布</Tag>}
                    <Tag color={release.translation.status === 'ready' ? 'success' : undefined}>{release.translation.status === 'ready' ? '中文已翻译' : '中文未配置'}</Tag>
                  </Space>
                </Space>
              </button>,
            }))}
          />
        </section>
      </Card>

      <Card className="release-article">
        {selectedRelease ? <article aria-label="Release reader"><ReleaseArticle release={selectedRelease} /></article> : <Empty description="同步成功后会显示最新版本的原始更新内容。" image={Empty.PRESENTED_IMAGE_SIMPLE} />}
      </Card>
    </div>
  </section>;
}

function ReleaseArticle({ release }: { release: ReleaseView }) {
  const translatedBody = release.translation.status === 'ready' ? release.translation.translatedBody?.trim() : null;
  const body = translatedBody || release.originalBody.trim();
  return <Space direction="vertical" size="middle" className="release-article__content">
    <div className="release-article__header">
      <div>
        <Typography.Text type="secondary">Release notes</Typography.Text>
        <Typography.Title level={2}>{release.title || release.tagName}</Typography.Title>
        <Space wrap>
          <Tag>{release.tagName}</Tag>
          {release.publishedAt && <Typography.Text type="secondary">{new Date(release.publishedAt).toLocaleString()}</Typography.Text>}
        </Space>
      </div>
      {release.sourceUrl && <Button href={release.sourceUrl} target="_blank" rel="noreferrer">在浏览器中查看原始发布页</Button>}
    </div>

    {translatedBody ? null : <Alert type="warning" showIcon message="中文翻译未配置，当前显示原文更新内容。" />}

    <section className="release-section">
      <Typography.Title level={3}>原始更新内容</Typography.Title>
      <ReleaseNotes body={body} />
    </section>

    <section className="release-section">
      <Typography.Title level={3}>附件</Typography.Title>
      {release.assets.length ? <List
        dataSource={release.assets}
        renderItem={(asset) => <List.Item>
          <List.Item.Meta title={<a href={asset.downloadUrl} target="_blank" rel="noreferrer">{asset.name}</a>} description={`${asset.sizeBytes != null ? `${asset.sizeBytes} bytes` : '未知大小'} · ${asset.downloadCount != null ? `${asset.downloadCount} 次下载` : '下载数未知'}`} />
        </List.Item>}
      /> : <Empty description="没有附件" image={Empty.PRESENTED_IMAGE_SIMPLE} />}
    </section>
  </Space>;
}
