import { CheckOutlined, CopyOutlined } from '@ant-design/icons';
import { useEffect, useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider';

// Release data, including links returned by a translation provider, is untrusted.
export function webUrl(value?: string | null): string | undefined {
  if (!value || !/^https?:\/\/[^/\s\\]/i.test(value) || /[\s\\]/.test(value)) return;
  try {
    const url = new URL(value);
    if (!url.username && !url.password) return value;
  } catch {
    return;
  }
}

export function CopyButton({ text, label }: { text: string; label: string }) {
  const zh = useI18n().locale.startsWith('zh');
  const [result, setResult] = useState<'copied' | 'error' | null>(null);
  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => setResult(null), 2500);
    return () => window.clearTimeout(timer);
  }, [result]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setResult('copied');
    } catch {
      setResult('error');
    }
  }
  return <button type="button" className="rr-action rr-copy" aria-label={label} title={label} onClick={copy}>
    {result === 'copied' ? <CheckOutlined /> : <CopyOutlined />}
    {result === 'copied' && <span role="status" className="rr-sr">{zh ? '已复制' : 'Copied'}</span>}
    {result === 'error' && <span role="alert">{zh ? '复制失败' : 'Copy failed'}</span>}
  </button>;
}
