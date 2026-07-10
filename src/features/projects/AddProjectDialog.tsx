import { Alert, Button, Form, Input, Modal, Select, Space, Typography } from 'antd';
import { useMemo, useState } from 'react';
import type { GroupView, ProjectView, SourceKind } from '../../models/release';

type Props = { groups: GroupView[]; onClose(): void; onSubmit(groupId: string, source: SourceKind, owner: string, repo: string): Promise<ProjectView> };
type FormValues = { groupId: string; source: SourceKind; url?: string; owner?: string; repo?: string };

export function AddProjectDialog({ groups, onClose, onSubmit }: Props) {
  const [form] = Form.useForm<FormValues>();
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const url = Form.useWatch('url', form) ?? '';
  const parsed = useMemo(() => parseRepoInput(url), [url]);
  const hasGroups = groups.length > 0;

  async function submit(values: FormValues) {
    setError(null);
    const finalSource = parsed?.source ?? values.source;
    const finalOwner = parsed?.owner ?? values.owner?.trim() ?? '';
    const finalRepo = parsed?.repo ?? values.repo?.trim() ?? '';
    if (!values.groupId || !finalOwner || !finalRepo) { setError('请选择分组并填写仓库 owner/repo'); return; }
    setSubmitting(true);
    try {
      await onSubmit(values.groupId, finalSource, finalOwner, finalRepo);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '添加失败');
    } finally {
      setSubmitting(false);
    }
  }

  return <Modal title="添加项目" open onCancel={onClose} footer={null} destroyOnHidden>
    <Form<FormValues> form={form} layout="vertical" initialValues={{ groupId: groups[0]?.id ?? '', source: 'github' }} onFinish={submit}>
      {!hasGroups && <Alert type="info" showIcon message="正在创建默认分组，请稍候再添加项目。" className="form-alert" />}
      {error && <Alert type="error" showIcon message={error} className="form-alert" />}

      <Form.Item label="分组" name="groupId">
        <Select disabled={!hasGroups} options={groups.map((group) => ({ value: group.id, label: group.name }))} />
      </Form.Item>
      <Form.Item label="来源" name="source">
        <Select options={[{ value: 'github', label: 'GitHub' }, { value: 'gitee', label: 'Gitee' }]} />
      </Form.Item>
      <Form.Item label="仓库地址" name="url">
        <Input placeholder="https://github.com/owner/repo" />
      </Form.Item>
      {parsed && <Alert type="success" showIcon message={`已识别：${parsed.source === 'github' ? 'GitHub' : 'Gitee'} ${parsed.owner}/${parsed.repo}`} className="form-alert" />}
      <Space.Compact block className="repo-fields">
        <Form.Item label="Owner" name="owner" className="repo-fields__item"><Input /></Form.Item>
        <Form.Item label="Repo" name="repo" className="repo-fields__item"><Input /></Form.Item>
      </Space.Compact>
      <Typography.Text type="secondary">可粘贴 GitHub/Gitee 仓库地址，或手动填写 Owner 与 Repo。</Typography.Text>
      <Form.Item className="dialog-actions">
        <Space>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" htmlType="submit" loading={submitting} disabled={!hasGroups}>添加并同步</Button>
        </Space>
      </Form.Item>
    </Form>
  </Modal>;
}

export function parseRepoInput(input: string): { source: SourceKind; owner: string; repo: string } | null {
  try { const url = new URL(input.trim()); const source = url.hostname === 'github.com' ? 'github' : url.hostname === 'gitee.com' ? 'gitee' : null; const [owner, repo] = url.pathname.split('/').filter(Boolean); return source && owner && repo ? { source, owner, repo: repo.replace(/\.git$/, '') } : null; } catch { return null; }
}
