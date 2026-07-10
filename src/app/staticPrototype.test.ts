import { describe, expect, it } from 'vitest';
import prototypeHtml from '../../ui/option-a.html?raw';

function renderPrototype() {
  document.body.innerHTML = prototypeHtml;
}

describe('approved flat desktop prototype', () => {
  it('publishes the approved Chinese static landmarks and locale controls', () => {
    renderPrototype();

    expect(document.body.querySelector('nav[aria-label="应用菜单"]')).toBeInTheDocument();
    expect(document.body.querySelector('aside[aria-label="项目与分组"]')).toBeInTheDocument();
    expect(document.body.querySelector('section[aria-label="Release 时间线"]')).toBeInTheDocument();
    expect(document.body.querySelector('article[aria-label="可独立滚动的 Release 内容"]')).toBeInTheDocument();

    expect(document.body).toHaveTextContent('默认分组');
    expect(document.body).not.toHaveTextContent('未分组');

    expect(document.body.querySelector('input[name="locale"][value="system"]')).toBeInTheDocument();
    expect(document.body.querySelector('input[name="locale"][value="zh-CN"]')).toBeInTheDocument();
    expect(document.body.querySelector('input[name="locale"][value="en"]')).toBeInTheDocument();
  });
});
