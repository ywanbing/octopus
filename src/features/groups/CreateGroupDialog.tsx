import { Alert, Button, Form, Input, Modal, Space } from 'antd';
import { useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider';

export type CreateGroupDialogProps = {
  open: boolean;
  onClose(): void;
  onSubmit(name: string): Promise<void>;
  existingNames: string[];
  initialName?: string;
};

type FormValues = { name: string };

export function CreateGroupDialog({ open, onClose, onSubmit, existingNames, initialName }: CreateGroupDialogProps) {
  const { t, locale } = useI18n();
  const title = initialName === undefined ? t.createGroup : locale.startsWith('zh') ? '重命名分组' : 'Rename group';
  const [form] = Form.useForm<FormValues>();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(values: FormValues) {
    if (submitting) return;
    setError(null);
    try {
      const name = values.name.trim();
      setSubmitting(true);
      await onSubmit(name);
      form.resetFields();
      onClose();
    } catch (error) {
      if (error instanceof Error) setError(error.message);
    } finally {
      setSubmitting(false);
    }
  }

  function close() {
    if (submitting) return;
    setError(null);
    form.resetFields();
    onClose();
  }

  return <Modal title={title} open={open} onCancel={close} footer={null} destroyOnHidden closable={!submitting} maskClosable={!submitting}>
    <Form form={form} layout="vertical" preserve={false} initialValues={{ name: initialName }} onFinish={submit}>
      {error && <Alert type="error" showIcon message={error} className="form-alert" />}
      <Form.Item
        label={t.groupName}
        name="name"
        rules={[
          { validator: (_, value: string | undefined) => value?.trim() ? Promise.resolve() : Promise.reject(new Error(t.groupNameRequired)) },
          { validator: (_, value: string | undefined) => {
            const name = value?.trim();
            if (name && (existingNames.includes(name) || (name === t.defaultGroup && existingNames.includes('默认')))) {
              return Promise.reject(new Error(t.groupAlreadyExists));
            }
            if (name === '未分组' || name === 'Ungrouped') {
              return Promise.reject(new Error(locale.startsWith('zh') ? '该名称为系统保留名称' : 'This group name is reserved'));
            }
            return Promise.resolve();
          } },
        ]}
      >
        <Input autoFocus disabled={submitting} placeholder="Backend Libraries" />
      </Form.Item>
      <Form.Item className="dialog-actions">
        <Space>
          <Button autoInsertSpace={false} onClick={close} disabled={submitting}>{t.cancel}</Button>
          <Button autoInsertSpace={false} type="primary" htmlType="submit" loading={submitting} disabled={submitting}>{t.confirm}</Button>
        </Space>
      </Form.Item>
    </Form>
  </Modal>;
}
