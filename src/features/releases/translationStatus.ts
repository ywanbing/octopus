import type { MessageDictionary } from '../../i18n/messages';
import type { TranslationView } from '../../models/release';

export function translationStatus(translation: TranslationView, t: MessageDictionary, zh: boolean, error?: unknown) {
  const { status, blockedReason, translatedBody } = translation;
  const reason = error && typeof error === 'object' && 'code' in error
    ? String(error.code).replace(/^translation_/, '') : error ? 'failed' : blockedReason;
  const stale = status === 'stale' || reason === 'source_changed';
  const body = !stale && translatedBody?.trim() ? translatedBody : null;
  const unconfigured = reason === 'provider_unconfigured';
  const busy = status === 'retrying' && !reason;
  const ready = status === 'ready' && !!body && !error;
  const authentication = reason === 'provider_authentication';
  const configure = unconfigured || authentication || reason === 'provider_invalid_request';
  let label: string;
  let warning: string | null = null;
  if (ready) {
    label = t.translationReady;
  } else if (busy) {
    label = t.translatingToChinese;
  } else if (stale) {
    label = zh ? '译文已过期' : 'Translation outdated';
    warning = t.translationSourceChanged;
  } else if (unconfigured) {
    label = t.translationNotConfigured;
    warning = t.translationUnavailable;
  } else if (authentication) {
    label = zh ? '翻译认证失败' : 'Authentication failed';
    warning = zh ? '翻译服务认证失败，请检查密钥后重试。' : 'Translation authentication failed. Check the API key and try again.';
  } else if (reason === 'provider_invalid_request') {
    label = zh ? '翻译请求无效' : 'Invalid translation request';
    warning = zh ? '翻译服务拒绝了请求，请检查服务配置。' : 'The translation service rejected the request. Check its settings.';
  } else if (reason === 'provider_rate_limited') {
    label = zh ? '翻译已限流' : 'Translation rate limited';
    warning = zh ? '翻译服务请求过多，请稍后重试。' : 'Translation rate limit reached. Try again later.';
  } else if (reason === 'provider_transient' || status === 'retrying') {
    label = zh ? '翻译等待重试' : 'Translation awaiting retry';
    warning = zh ? '翻译失败，服务暂时不可用，请稍后重试。' : 'Translation failed. Service temporarily unavailable. Try again later.';
  } else if (status === 'blocked' && !error) {
    label = zh ? '翻译受阻' : 'Translation blocked';
    warning = zh ? '翻译受阻，请检查服务设置后重试。' : 'Translation is blocked. Check the service settings and try again.';
  } else {
    label = zh ? '翻译失败' : 'Translation failed';
    warning = t.translationFailedRecovery;
  }
  return { body, ready, busy, label, warning, configure, unconfigured };
}
