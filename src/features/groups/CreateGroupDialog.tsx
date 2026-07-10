import { Alert, Button, Form, Input, Modal, Space } from 'antd';
import { useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider';

export type CreateGroupDialogProps = {
  open: boolean;
  onClose(): void;
  onSubmit(name: string): Promise<void>;
  existingNames: string[];
};

type FormValues = { name: string };

export function CreateGroupDialog({ open, onClose, onSubmit, existingNames }: CreateGroupDialogProps) {
  const { t } = useI18n();
  const [form] = Form.useForm<FormValues>();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    try {
      const values = await form.validateFields();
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

  return <Modal title={t.createGroup} open={open} onCancel={close} footer={null} destroyOnHidden closable={!submitting} maskClosable={!submitting}>
    <Form form={form} layout="vertical" preserve={false}>
      {error && <Alert type="error" showIcon message={error} className="form-alert" />}
      <Form.Item
        label={t.groupName}
        name="name"
        rules={[
          { validator: (_, value: string | undefined) => value?.trim() ? Promise.resolve() : Promise.reject(new Error(t.groupNameRequired)) },
          { validator: (_, value: string | undefined) => value && existingNames.includes(value.trim()) ? Promise.reject(new Error(t.groupAlreadyExists)) : Promise.resolve() },
        ]}
      >
        <Input autoFocus placeholder="Backend Libraries" />
      </Form.Item>
      <Form.Item className="dialog-actions">
        <Space>
          <Button autoInsertSpace={false} onClick={close} disabled={submitting}>{t.cancel}</Button>
          <Button autoInsertSpace={false} type="primary" onClick={submit} loading={submitting} disabled={submitting}>{t.confirm}</Button>
        </Space>
      </Form.Item>
    </Form>
  </Modal>;
}
