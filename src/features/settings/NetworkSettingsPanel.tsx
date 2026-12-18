import type { RefObject } from 'react';
import { useI18n } from '../../i18n/I18nProvider';
import { ConnectionProbe } from './ConnectionProbe';
import { validProxy } from './settingsDraft';
import { SettingsSaveBar, type SaveBarProps } from './SettingsSaveBar';

type Props = SaveBarProps & {
  value: string;
  inputRef: RefObject<HTMLInputElement>;
  error: boolean;
  onChange(value: string): void;
};

export function NetworkSettingsPanel({ value, inputRef, error, onChange, ...save }: Props) {
  const { locale, t } = useI18n();
  const proxyUrl = value.trim() || null;
  const invalid = !validProxy(value);
  return <section className="settings-panel" aria-labelledby="network-settings-heading">
    <header className="settings-detail__header">
      <h1 id="network-settings-heading">{t.networkSettings}</h1>
      <p>{t.networkSettingsDescription}</p>
    </header>
    <label className="settings-field">
      <span>{t.proxyUrl}</span>
      <input
        ref={inputRef}
        value={value}
        placeholder="http://127.0.0.1:8080"
        aria-invalid={error || undefined}
        aria-describedby={error ? 'proxy-url-error' : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {error && <span id="proxy-url-error" className="settings-field__error">{t.proxyUrlInvalid}</span>}
    </label>
    <section className="settings-section settings-connections">
      <h2>{locale.startsWith('zh') ? '测试服务连接' : 'Provider connections'}</h2>
      {(['github', 'gitee'] as const).map((target) => <ConnectionProbe key={`${target}:${proxyUrl}`} target={target} proxyUrl={proxyUrl} disabled={invalid} />)}
      <p>{t.mirrorDirectConnection}</p>
    </section>
    <SettingsSaveBar {...save} category={t.networkSettings} label={t.saveNetworkSettings} />
  </section>;
}
