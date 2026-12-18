import { useI18n } from '../../i18n/I18nProvider';

function guidance(code: string, zh: boolean) {
  switch (code) {
    case 'destination_exists':
      return zh ? '保存位置已有同名文件，请先移动或重命名该文件。' : 'Move or rename the existing file at this destination before retrying.';
    case 'download_directory_unavailable':
    case 'invalid_download_directory':
    case 'io_error':
      return zh ? '请检查下载位置、写入权限和可用空间。' : 'Check the download folder, write permissions and available space.';
    case 'digest_mismatch':
      return zh ? '文件完整性校验失败。请从可信下载源重新下载。' : 'File integrity check failed. Download again from a trusted source.';
    case 'asset_not_found':
      return zh ? '找不到此文件，请同步项目并检查该版本的附件。' : 'File not found. Sync the project and check the release assets.';
    case 'mirror_not_found':
    case 'invalid_download_source':
    case 'invalid_download_url':
      return zh ? '下载源不可用，请更换下载源。' : 'Source unavailable. Choose another source.';
    case 'temporary_length_mismatch':
    case 'content_range_mismatch':
      return zh ? '无法安全续传，请重新下载。' : 'Cannot safely resume this file. Download it again.';
    case 'http_error':
    case 'http_status':
    case 'network_error':
    case 'timeout':
      return zh ? '请检查网络后重试，或更换下载源。' : 'Check your connection and retry, or switch sources.';
    case 'download_cleanup_required':
      return zh ? '请先检查临时文件并完成清理，再重新下载。' : 'Check and clean up temporary files before retrying.';
    case 'invalid_download_state':
      return zh ? '任务状态已改变，请检查可用操作。' : 'The task changed. Check the available actions.';
    default: return '';
  }
}

export function DownloadError({ error, fallback, history = false }: {
  error: unknown;
  fallback: string;
  history?: boolean;
}) {
  const { locale } = useI18n();
  const info = error && typeof error === 'object' ? error : null;
  const code = info && 'code' in info && typeof info.code === 'string' ? info.code : '';
  const message = typeof error === 'string' ? error
    : info && 'message' in info && typeof info.message === 'string' ? info.message : '';
  const hint = guidance(code, locale.startsWith('zh')) || fallback;
  // Keep signed URLs in the explicit address disclosure, not in error banners.
  const detail = message.replace(/https?:\/\/\S+/gi, '[URL]').trim();
  return <div className="download-task__error" role={history ? 'note' : 'alert'}>
    <strong>{hint}</strong>
    {(code || (detail && detail !== hint)) && <span>{[code, detail === hint ? '' : detail].filter(Boolean).join(' · ')}</span>}
  </div>;
}
