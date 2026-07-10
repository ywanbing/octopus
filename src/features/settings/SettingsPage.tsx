import { Radio } from 'antd';
import { useI18n } from '../../i18n/I18nProvider';
import type { LocaleMode } from '../../i18n/messages';

export function SettingsPage() {
  const { mode, setMode, t } = useI18n();

  return <main className="settings-page">
    <h1>{t.settings}</h1>
    <section aria-labelledby="settings-language-heading" aria-describedby="settings-language-description">
      <h2 id="settings-language-heading">{t.language}</h2>
      <p id="settings-language-description">{t.languageDescription}</p>
      <Radio.Group value={mode} onChange={(event) => setMode(event.target.value as LocaleMode)}>
        <Radio value="system">{t.languageSystem}</Radio>
        <Radio value="zh-CN">{t.languageChinese}</Radio>
        <Radio value="en">{t.languageEnglish}</Radio>
      </Radio.Group>
    </section>
  </main>;
}
