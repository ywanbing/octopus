import { describe, expect, it } from 'vitest';
import prototypeHtml from '../../ui/index.html?raw';

function renderPrototype() {
  document.body.innerHTML = prototypeHtml;
}

describe('static reading-first workbench prototype', () => {
  it('publishes the same major landmarks as the redesigned app workbench', async () => {
    await renderPrototype();

    const projectNavigation = document.body.querySelector('nav[aria-label="Projects"]');
    expect(projectNavigation).not.toBeNull();
    expect(projectNavigation).toHaveTextContent(/Octopus/i);

    const timeline = document.body.querySelector('section[aria-label="Release timeline"]');
    expect(timeline).not.toBeNull();
    expect(timeline).toHaveTextContent(/release/i);

    const reader = document.body.querySelector('article[aria-label="Release reader"]');
    expect(reader).not.toBeNull();
    expect(reader).toHaveTextContent(/release notes/i);

    expect(document.body).toHaveTextContent(/sync status/i);
    expect(document.body).toHaveTextContent(/sync project/i);
  });
});
