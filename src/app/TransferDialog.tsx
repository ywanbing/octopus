import { useMutation } from '@tanstack/react-query';
import { invoke } from '@tauri-apps/api/core';
import { Button, Modal } from 'antd';
import { ImportOutlined, ExportOutlined } from '@ant-design/icons';
import { useI18n } from '../i18n/I18nProvider';

export function TransferDialog({ close, refresh }: { close(): void; refresh(): Promise<void> }) {
  const zh = useI18n().locale === 'zh-CN';
  const transfer = useMutation({
    mutationFn: async (direction: 'import' | 'export') => {
      if (direction === 'export') {
        const saved = await invoke<boolean>('export_projects');
        return saved ? (zh ? '项目列表已导出。' : 'Project list exported.') : '';
      }
      const count = await invoke<number | null>('import_projects');
      if (count === null) return '';
      await refresh();
      return zh ? `新增 ${count} 个项目，前往动态可全部同步。` : `${count} projects added. Sync all from Updates.`;
    },
  });
  return <Modal open footer={null} onCancel={close} title={zh ? '导入或导出项目' : 'Import or export projects'}>
    <p>{zh ? 'JSON 文件仅包含分组和仓库信息，不包含凭据、版本历史或下载任务。导入会合并同名分组，跳过已有项目。' : 'JSON contains groups and repositories only, not credentials, history or downloads. Import merges matching groups and skips existing projects.'}</p>
    <div className="library-actions">
      <Button icon={<ImportOutlined />} disabled={transfer.isPending} onClick={() => transfer.mutate('import')}>{zh ? '导入 JSON' : 'Import JSON'}</Button>
      <Button icon={<ExportOutlined />} disabled={transfer.isPending} onClick={() => transfer.mutate('export')}>{zh ? '导出 JSON' : 'Export JSON'}</Button>
    </div>
    {transfer.data && <p role="status">{transfer.data}</p>}
    {transfer.isError && <p role="alert">{zh ? '请检查文件权限及 Octopus 项目文件格式。' : 'Check file permissions and Octopus project format.'}</p>}
  </Modal>;
}
