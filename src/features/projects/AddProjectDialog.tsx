import { Alert, Button, Form, Input, Modal, Select, Space, Typography } from 'antd';
import { useEffect, useMemo, useState } from 'react';
import type { GroupView, ProjectView, SourceKind } from '../../models/release';
import { useI18n } from '../../i18n/I18nProvider';

type Props = { groups: GroupView[]; onClose(): void; onSubmit(groupId: string, source: SourceKind, owner: string, repo: string): Promise<ProjectView> };
type FormValues = { groupId: string; source: SourceKind; url?: string; owner?: string; repo?: string };

export function AddProjectDialog({ groups, onClose, onSubmit }: Props) {
  const { t } = useI18n();
  const [form] = Form.useForm<FormValues>();
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const url = Form.useWatch('url', form) ?? '';
  const parsed = useMemo(() => parseRepoInput(url), [url]);
  const hasGroups = groups.length > 0;

  useEffect(() => {
    if (parsed) form.setFieldsValue({ source: parsed.source, owner: parsed.owner, repo: parsed.repo });
  }, [parsed, form]);

  async function submit(values: FormValues) {
    setError(null);
    const finalSource = values.source;
    const finalOwner = values.owner?.trim() ?? '';
    const finalRepo = values.repo?.trim() ?? '';
    if (!values.groupId || !finalOwner || !finalRepo) { setError(t.chooseGroupAndRepository); return; }
    setSubmitting(true);
    try {
      await onSubmit(values.groupId, finalSource, finalOwner, finalRepo);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t.addFailed);
    } finally {
      setSubmitting(false);
    }
  }

  return <Modal title={t.addProject} open onCancel={onClose} footer={null} destroyOnHidden>
    <Form<FormValues> form={form} layout="vertical" initialValues={{ groupId: groups[0]?.id ?? '', source: 'github' }} onFinish={submit}>
      {!hasGroups && <Alert type="info" showIcon message={t.addProjectLoading} className="form-alert" />}
      {error && <Alert type="error" showIcon message={error} className="form-alert" />}

      <Form.Item label={t.group} name="groupId">
        <Select disabled={!hasGroups} options={groups.map((group) => ({ value: group.id, label: group.name === '默认' ? t.defaultGroup : group.name }))} />
      </Form.Item>
      <Form.Item label={t.source} name="source">
        <Select options={[{ value: 'github', label: 'GitHub' }, { value: 'gitee', label: 'Gitee' }]} />
      </Form.Item>
      <Form.Item label={t.repositoryUrl} name="url">
        <Input placeholder="https://github.com/owner/repo" />
      </Form.Item>
      {parsed && <Alert type="success" showIcon message={t.recognizedRepository(parsed.source === 'github' ? 'GitHub' : 'Gitee', `${parsed.owner}/${parsed.repo}`)} className="form-alert" />}
      <Space.Compact block className="repo-fields">
        <Form.Item label="Owner" name="owner" className="repo-fields__item"><Input /></Form.Item>
        <Form.Item label="Repo" name="repo" className="repo-fields__item"><Input /></Form.Item>
      </Space.Compact>
      <Typography.Text type="secondary">{t.repositoryHelp}</Typography.Text>
      <Form.Item className="dialog-actions">
        <Space>
          <Button onClick={onClose}>{t.cancel}</Button>
          <Button type="primary" htmlType="submit" loading={submitting} disabled={!hasGroups}>{t.addAndSync}</Button>
        </Space>
      </Form.Item>
    </Form>
  </Modal>;
}

export function parseRepoInput(input: string): { source: SourceKind; owner: string; repo: string } | null {
  try { const url = new URL(input.trim()); const source = url.hostname === 'github.com' ? 'github' : url.hostname === 'gitee.com' ? 'gitee' : null; const [owner, repo] = url.pathname.split('/').filter(Boolean); return source && owner && repo ? { source, owner, repo: repo.replace(/\.git$/, '') } : null; } catch { return null; }
}
