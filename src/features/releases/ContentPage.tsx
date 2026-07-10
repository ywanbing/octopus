import { useI18n } from '../../i18n/I18nProvider';
import type { ProjectView, ReleaseView } from '../../models/release';
import { ReleaseNotes } from './ReleaseNotes';

type Props = {
  project: ProjectView | null;
  releases: ReleaseView[];
  selectedReleaseId: string | null;
  onSelectRelease(release: ReleaseView): void;
  onRetry(): void;
};

export function ContentPage({ project, releases, selectedReleaseId, onSelectRelease, onRetry }: Props) {
  const { t, formatDate, formatNumber } = useI18n();
  const selectedRelease = releases.find((release) => release.id === selectedReleaseId) ?? null;

  if (!project) {
    return <section className="content-page content-page--empty" data-testid="content-page">
      <h2>{t.selectProject}</h2>
      <p>{t.selectProjectDescription}</p>
    </section>;
  }

  const timelineEmptyMessage = project.syncStatus === 'ready' ? t.noReleases : t.releasesAfterSync;

  return <section className="content-page" data-testid="content-page" aria-label={t.projectReleaseContent}>
    <header className="project-toolbar">
      <div className="project-toolbar__repository">
        <strong>{project.displayName}</strong>
        <a href={project.repoUrl} target="_blank" rel="noreferrer">{project.repoUrl}</a>
      </div>
      <span className="project-toolbar__status">{t.syncStatus[project.syncStatus]}</span>
      <button type="button" onClick={onRetry}>{t.syncNow}</button>
    </header>

    {project.syncStatus === 'failed' ? <div className="project-sync-error" role="alert">
      <strong>{t.syncFailed}</strong>
      <span>{project.syncMessage || t.tryAgainLater}</span>
    </div> : null}

    <div className="release-workspace">
      <section className="release-timeline" role="region" aria-label={t.releaseTimeline}>
        <header className="release-timeline__header">
          <h2>{t.releaseTimeline}</h2>
          <span>{t.versionCount(formatNumber(releases.length))}</span>
        </header>
        <div className="release-timeline__scroll" role={releases.length > 0 ? 'list' : undefined}>
          {releases.length === 0 ? <p>{timelineEmptyMessage}</p> : releases.map((release) => <div role="listitem" key={release.id}>
            <button
              type="button"
              className="release-entry"
              aria-current={release.id === selectedReleaseId ? 'page' : undefined}
              onClick={() => onSelectRelease(release)}
            >
              <span className="release-entry__line">
                <strong>{release.tagName}</strong>
                {release.publishedAt ? <time dateTime={release.publishedAt}>{formatDate(release.publishedAt)}</time> : null}
              </span>
              <span className="release-entry__title">{release.title || release.tagName}</span>
              <span className="release-entry__badges">
                {release.isPrerelease ? <span>{t.prerelease}</span> : null}
                <span>{release.translation.status === 'ready' ? t.translationReady : t.translationNotConfigured}</span>
              </span>
            </button>
          </div>)}
        </div>
      </section>

      <article className="release-reader" aria-label={t.releaseReader}>
        {selectedRelease
          ? <ReleaseArticle release={selectedRelease} />
          : <p className="release-reader__empty">{t.readerAfterSync}</p>}
      </article>
    </div>
  </section>;
}

function ReleaseArticle({ release }: { release: ReleaseView }) {
  const { t, formatDate, formatNumber } = useI18n();
  const translatedBody = release.translation.status === 'ready' ? release.translation.translatedBody?.trim() : null;
  const body = translatedBody || release.originalBody.trim();

  return <div className="release-document">
    <header className="release-document__header">
      <span>{t.releaseNotes}</span>
      <h2>{release.title || release.tagName}</h2>
      <div className="release-document__meta">
        <span>{release.tagName}</span>
        {release.publishedAt ? <time dateTime={release.publishedAt}>{formatDate(release.publishedAt)}</time> : null}
        {release.authorName ? <span>{release.authorName}</span> : null}
      </div>
      {release.sourceUrl ? <a href={release.sourceUrl} target="_blank" rel="noreferrer">{t.viewOriginalRelease}</a> : null}
    </header>

    {translatedBody ? null : <div className="release-document__translation-warning" role="alert">{t.translationUnavailable}</div>}

    <section className="release-section">
      <h3>{t.originalContent}</h3>
      {body ? <ReleaseNotes body={body} /> : <p>{t.emptyReleaseNotes}</p>}
    </section>

    <section className="release-section">
      <h3>{t.assets}</h3>
      {release.assets.length ? <ul className="release-assets">
        {release.assets.map((asset) => <li key={asset.id}>
          <a href={asset.downloadUrl} target="_blank" rel="noreferrer">{asset.name}</a>
          <span>{asset.sizeBytes == null ? t.unknownSize : `${formatNumber(asset.sizeBytes)} bytes`} · {asset.downloadCount == null ? t.unknownDownloadCount : t.downloadCount(formatNumber(asset.downloadCount))}</span>
        </li>)}
      </ul> : <p>{t.noAssets}</p>}
    </section>
  </div>;
}
