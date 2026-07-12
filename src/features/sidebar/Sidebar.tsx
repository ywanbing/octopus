import { FolderAddOutlined, PlusOutlined } from '@ant-design/icons';
import { useI18n } from '../../i18n/I18nProvider';
import type { GroupView, ProjectView } from '../../models/release';

type Props = {
  groups: GroupView[];
  selectedProjectId: string | null;
  onSelectProject(project: ProjectView): void;
  onAddProject(): void;
  onCreateGroup(): void;
};


export function Sidebar({ groups, selectedProjectId, onSelectProject, onAddProject, onCreateGroup }: Props) {
  const { t } = useI18n();

  return <nav className="project-navigation" aria-label={t.projectNavigation}>
    <header className="project-navigation__header">
      <div className="project-navigation__heading">
        <span className="project-navigation__eyebrow">{t.workspace}</span>
      </div>
      <div className="project-navigation__actions">
        <button
          type="button"
          className="project-navigation__action project-navigation__action--primary"
          onClick={onAddProject}
        >
          <PlusOutlined aria-hidden="true" />
          <span>{t.addProject}</span>
        </button>
        <button
          type="button"
          className="project-navigation__action project-navigation__action--secondary"
          onClick={onCreateGroup}
        >
          <FolderAddOutlined aria-hidden="true" />
          <span>{t.createGroup}</span>
        </button>
      </div>
    </header>

    <div className="project-navigation__scroll">
      {groups.map((group) => <section className="project-group" key={group.id}>
        <div className="project-group__heading">
          <h2>{group.name === '默认' ? t.defaultGroup : group.name}</h2>
          <span aria-hidden="true">{group.projects.length}</span>
        </div>
        {group.projects.length === 0
          ? <p className="project-group__empty">{t.emptyGroup}</p>
          : group.projects.map((project) => <button
            type="button"
            className="project-row"
            aria-current={selectedProjectId === project.id ? 'page' : undefined}
            key={project.id}
            onClick={() => onSelectProject(project)}
          >
            <span className={`project-row__source project-row__source--${project.source}`} aria-hidden="true">
              {project.source === 'github' ? 'GH' : 'GE'}
            </span>
            <span className="project-row__copy">
              <strong>{project.displayName}</strong>
              <small>{t.syncStatus[project.syncStatus]}</small>
            </span>
            <span className={`project-row__status project-row__status--${project.syncStatus}`} aria-hidden="true" />
          </button>)}
      </section>)}
    </div>
  </nav>;
}
