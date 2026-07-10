import { Fragment } from 'react';
import { useI18n } from '../../i18n/I18nProvider';

type MarkdownLine =
  | { kind: 'heading'; level: 3 | 4; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'paragraph'; text: string };

type ReleaseNotesProps = {
  body: string;
};

export function ReleaseNotes({ body }: ReleaseNotesProps) {
  const { t } = useI18n();
  const lines = body.trim().split(/\r?\n/);
  const blocks: MarkdownLine[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line) continue;

    if (line.startsWith('### ')) {
      blocks.push({ kind: 'heading', level: 3, text: line.slice(4).trim() });
      continue;
    }

    if (line.startsWith('#### ')) {
      blocks.push({ kind: 'heading', level: 4, text: line.slice(5).trim() });
      continue;
    }

    if (line.startsWith('- ')) {
      const items = [line.slice(2).trim()];
      while (lines[index + 1]?.trim().startsWith('- ')) {
        index += 1;
        items.push(lines[index].trim().slice(2).trim());
      }
      blocks.push({ kind: 'list', items });
      continue;
    }

    blocks.push({ kind: 'paragraph', text: line });
  }

  if (blocks.length === 0) return <p>{t.emptyReleaseNotes}</p>;

  return <div className="release-notes">
    {blocks.map((block, index) => <Fragment key={`${block.kind}-${index}`}>
      {block.kind === 'heading' && block.level === 3 ? <h3>{block.text}</h3> : null}
      {block.kind === 'heading' && block.level === 4 ? <h4>{block.text}</h4> : null}
      {block.kind === 'list' ? <ul>{block.items.map((item) => <li aria-label={item} key={item}>{item}</li>)}</ul> : null}
      {block.kind === 'paragraph' ? <p>{block.text}</p> : null}
    </Fragment>)}
  </div>;
}
