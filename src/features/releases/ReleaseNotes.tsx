import { PictureOutlined } from '@ant-design/icons';
import { memo, useState } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ExternalLink } from '../../components/ExternalLink';
import { useI18n } from '../../i18n/I18nProvider';
import { CopyButton, webUrl } from './ReaderActions';

function RemoteImage({ src, alt }: { src: string; alt: string }) {
  const zh = useI18n().locale.startsWith('zh');
  const [state, setState] = useState<'hidden' | 'load' | 'error'>('hidden');
  if (state === 'load') return <img src={src} alt={alt} loading="lazy" decoding="async"
    referrerPolicy="no-referrer" onError={() => setState('error')} />;
  return <button type="button" className="rr-action rr-image" title={src} onClick={() => setState('load')}>
    <PictureOutlined aria-hidden="true" />
    {state === 'error' ? (zh ? '图片加载失败，重试' : 'Image failed. Retry') : (zh ? '加载图片' : 'Load image')}
    {alt && ` · ${alt}`} ({new URL(src).host})
  </button>;
}

const components: Components = {
  a({ href, children, node }) {
    const url = webUrl(href);
    if (!url) return <>{children}</>;
    // Badges often wrap a remote image. Its consent button must not open the link.
    if (node?.children.some(child => child.type === 'element' && child.tagName === 'img')) {
      return <>{children} <ExternalLink href={url}>{new URL(url).host}</ExternalLink></>;
    }
    return <ExternalLink href={url}>{children}</ExternalLink>;
  },
  img({ src, alt }) {
    const url = webUrl(src);
    return url ? <RemoteImage key={url} src={url} alt={alt ?? ''} /> : <>{alt}</>;
  },
  pre: function CodeBlock({ children, node }) {
    const zh = useI18n().locale.startsWith('zh');
    const code = node?.children[0];
    const text = code?.type === 'element' ? code.children[0] : null;
    return <div className="rr-code">
      <pre tabIndex={0}>{children}</pre>
      {text?.type === 'text' && <CopyButton text={text.value.replace(/\n$/, '')} label={zh ? '复制代码' : 'Copy code'} />}
    </div>;
  },
  table({ children }) {
    return <div tabIndex={0} className="rr-table"><table>{children}</table></div>;
  },
};

export const ReleaseNotes = memo(function ReleaseNotes({ body }: { body: string }) {
  const { t } = useI18n();
  if (!body.trim()) return <p>{t.emptyReleaseNotes}</p>;
  return <div className="release-notes">
    <Markdown skipHtml remarkPlugins={[remarkGfm]} components={components}>{body}</Markdown>
  </div>;
});
