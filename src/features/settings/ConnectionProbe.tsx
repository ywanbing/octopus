import { invoke } from '@tauri-apps/api/core';
import { useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider';

// The caller keys the probe by its connection parameters so edits retire in-flight results.
type Probe = { target: 'github' | 'gitee'; proxyUrl: string | null; template?: never }
  | { target: 'mirror'; template: string; proxyUrl?: never };

export function ConnectionProbe({ target, proxyUrl = null, template, disabled }: Probe & { disabled?: boolean }) {
  const { locale, t } = useI18n();
  const zh = locale.startsWith('zh');
  const [result, setResult] = useState<'idle' | 'testing' | 'error' | number>('idle');
  const name = target === 'github' ? 'GitHub' : target === 'gitee' ? 'Gitee' : zh ? '镜像' : 'Mirror';
  const run = async () => {
    setResult('testing');
    try {
      setResult(await invoke<number>('probe_connection', { target, proxyUrl, template: template ?? null }));
    } catch {
      setResult('error');
    }
  };
  return <div className="settings-probe">
    <div>
      <strong>{name}</strong>
      <span>{proxyUrl ? (zh ? '通过代理' : 'Via proxy') : (zh ? '直连' : 'Direct')}</span>
    </div>
    {typeof result === 'number' && <strong role="status">{result} ms</strong>}
    {result === 'error' && <span role="alert">{zh ? '无法连接，请检查地址和网络。' : 'Connection failed. Check the address and network.'}</span>}
    <button type="button" className="settings-secondary-action" disabled={disabled || result === 'testing'}
      aria-label={zh ? `测试${name}连接` : `Test ${name} connection`} onClick={() => void run()}>
      {result === 'testing' ? t.testingConnection : t.testConnection}
    </button>
  </div>;
}
