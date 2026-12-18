import { Alert, Button, Form, Input, Modal, Radio, Select, Space, Typography } from 'antd';
import { useState } from 'react';
import type { GroupView, ProjectView, SourceKind } from '../../models/release';
import { useI18n } from '../../i18n/I18nProvider';

type Props = { groups: GroupView[]; onClose(): void; onSubmit(groupId: string, source: SourceKind, owner: string, repo: string): Promise<ProjectView> };
type Target = Pick<ProjectView, 'source' | 'owner' | 'repo'>;

function repository(source: SourceKind, owner: string, name: string): Target | null {
  const repo = name.replace(/\.git$/i, '');
  const ownerPattern = source === 'github' ? /^[a-z\d](?:[a-z\d-]*[a-z\d])?$/i : /^[a-z\d_-][a-z\d_.-]*$/i;
  if (!ownerPattern.test(owner) || !/^[a-z\d_.-]+$/i.test(repo) || /^\.+$/.test(repo)) return null;
  return { source, owner, repo };
}

function existingRepo(groups: GroupView[], target: Target) {
  const key = `${target.owner}/${target.repo}`.toLowerCase();
  let match: ProjectView | undefined;
  for (const group of groups) {
    for (const project of group.projects) {
      if (project.source !== target.source) continue;
      if (project.owner === target.owner && project.repo === target.repo) return project;
      if (`${project.owner}/${project.repo}`.toLowerCase() === key) match = project;
    }
  }
  return match;
}

export function AddProjectDialog({ groups, onClose, onSubmit }: Props) {
  const { t, locale } = useI18n();
  const zh = locale.startsWith('zh');
  const [url, setUrl] = useState('');
  const [manual, setManual] = useState<Target | null>(null);
  const [groupId, setGroupId] = useState<string>();
  const [confirmation, setConfirmation] = useState<string>();
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const input = manual ? repository(manual.source, manual.owner.trim(), manual.repo.trim()) : parseRepoInput(url);
  const existing = input && existingRepo(groups, input);
  // Reuse the stored casing: the local add-or-move command matches owner/repo exactly.
  const target = existing || input;
  const options = groups.map(({ id, name }) => ({ value: id, label: name === '默认' ? t.defaultGroup : name }));
  const group = groupId === undefined ? options[0] : options.find(({ value }) => value === groupId);
  const previous = existing && options.find(({ value }) => value === existing.groupId);
  const duplicate = Boolean(existing && existing.groupId === group?.value);
  const move = existing && group && !duplicate ? JSON.stringify([existing.id, existing.groupId, group.value]) : null;
  const confirming = move !== null && confirmation === move;
  const invalid = !target && (manual ? Boolean(manual.owner && manual.repo) : Boolean(url.trim()));
  const invalidHint = zh ? '请填写有效的 GitHub 或 Gitee 仓库地址，或使用 owner/repo。' : 'Enter a GitHub or Gitee repository URL, or owner/repo.';

  function changed() {
    setError(null);
    setConfirmation(undefined);
  }

  async function submit() {
    if (submitting || duplicate) return;
    if (!target || !group) { setError(t.chooseGroupAndRepository); return; }
    if (move && !confirming) { setConfirmation(move); return; }
    setError(null);
    setSubmitting(true);
    try {
      await onSubmit(group.value, target.source, target.owner, target.repo);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t.addFailed);
    } finally {
      setSubmitting(false);
    }
  }

  return <Modal title={t.addProject} open onCancel={() => { if (!submitting) onClose(); }} footer={null} destroyOnHidden closable={!submitting}>
    <Form layout="vertical" onFinish={submit} disabled={submitting}>
      {!groups.length && <Alert type="info" showIcon message={t.addProjectLoading} className="form-alert" />}
      {error && <Alert type="error" showIcon message={error} className="form-alert" />}
      <Form.Item>
        <Radio.Group value={manual ? 'manual' : 'url'} onChange={event => {
          changed();
          if (event.target.value === 'manual') {
            setManual(input ?? { source: 'github', owner: '', repo: '' });
          } else {
            setUrl(input ? `https://${input.source}.com/${input.owner}/${input.repo}` : '');
            setManual(null);
          }
        }}>
          <Radio.Button value="url">URL</Radio.Button>
          <Radio.Button value="manual">{zh ? '手动填写' : 'Manual entry'}</Radio.Button>
        </Radio.Group>
      </Form.Item>
      {!manual ? <Form.Item label={t.repositoryUrl} htmlFor="project-url" extra={zh ? 'owner/repo 简写默认使用 GitHub' : 'The owner/repo shorthand uses GitHub.'}
        validateStatus={invalid ? 'error' : undefined} help={invalid ? invalidHint : undefined}>
        <Input autoFocus id="project-url" value={url} placeholder="https://github.com/owner/repo" autoComplete="off" spellCheck={false}
          onChange={event => { changed(); setUrl(event.target.value); }} />
      </Form.Item> : <>
        <Form.Item label={t.source} htmlFor="project-source">
          <Select<SourceKind> id="project-source" value={manual.source} onChange={source => { changed(); setManual({ ...manual, source }); }}
            options={[{ value: 'github', label: 'GitHub' }, { value: 'gitee', label: 'Gitee' }]} />
        </Form.Item>
        <div className="repo-fields" style={{ display: 'flex' }}>
          <Form.Item label="Owner" htmlFor="project-owner" className="repo-fields__item">
            <Input id="project-owner" value={manual.owner} onChange={event => { changed(); setManual({ ...manual, owner: event.target.value }); }} />
          </Form.Item>
          <Form.Item label="Repo" htmlFor="project-repo" className="repo-fields__item">
            <Input id="project-repo" value={manual.repo} onChange={event => { changed(); setManual({ ...manual, repo: event.target.value }); }} />
          </Form.Item>
        </div>
        {invalid && <Alert className="form-alert" type="error" message={zh ? '请检查 Owner 和 Repo，不要包含路径或空格。' : 'Check Owner and Repo. Do not include paths or spaces.'} />}
      </>}
      <Form.Item label={t.group} htmlFor="project-group">
        <Select<string> id="project-group" virtual={false} disabled={!groups.length || submitting} value={group?.value} options={options}
          onChange={id => { changed(); setGroupId(id); }} />
      </Form.Item>
      {target && group && <Alert type={existing ? 'warning' : 'success'} showIcon className="form-alert"
        message={t.recognizedRepository(target.source === 'github' ? 'GitHub' : 'Gitee', `${target.owner}/${target.repo}`)}
        description={<div style={{ overflowWrap: 'anywhere' }}>
          <div>{`https://${target.source}.com/${target.owner}/${target.repo}`}</div>
          {duplicate ? (zh ? '此项目已在该分组中。' : 'This project is already in this group.')
            : previous ? (zh ? `项目已存在。将从“${previous.label}”移动到“${group.label}”。` : `Already tracked. Move from “${previous.label}” to “${group.label}”.`)
              : `${t.group}: ${group.label}`}
        </div>} />}
      <Typography.Text type="secondary">{t.repositoryHelp}</Typography.Text>
      <Form.Item className="dialog-actions">
        <Space>
          <Button autoInsertSpace={false} onClick={onClose}>{t.cancel}</Button>
          <Button type="primary" htmlType="submit" loading={submitting} disabled={!group || invalid || duplicate || submitting}>
            {confirming ? (zh ? '确认移动' : 'Confirm move') : t.addAndSync}
          </Button>
        </Space>
      </Form.Item>
    </Form>
  </Modal>;
}

export function parseRepoInput(input: string): Target | null {
  const value = input.trim();
  // Match exactly two path segments before URL normalization can resolve '..' or backslashes.
  const url = /^https?:\/\/(github|gitee)\.com\/([^/?#]+)\/([^/?#]+)\/?(?:[?#]\S*)?$/i.exec(value);
  if (url) return repository(url[1].toLowerCase() === 'github' ? 'github' : 'gitee', url[2], url[3]);
  const short = /^([^/]+)\/([^/]+)\/?$/.exec(value);
  return short ? repository('github', short[1], short[2]) : null;
}
