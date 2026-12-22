import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { renderRichAnswer } from '../src/ui/rich-output.js';

class FakeNode {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.childNodes = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.className = '';
    this.classList = {
      toggle: name => {
        const list = new Set(this.className.split(/\s+/).filter(Boolean));
        if (list.has(name)) {
          list.delete(name);
          this.className = [...list].join(' ');
          return false;
        }
        list.add(name);
        this.className = [...list].join(' ');
        return true;
      },
      contains: name => this.className.split(/\s+/).includes(name),
    };
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  click() {
    for (const fn of this.listeners.get('click') ?? []) fn();
  }
  append(...children) {
    for (const child of children.flat()) {
      if (child == null) continue;
      this.childNodes.push(child);
    }
  }
  set textContent(value) { this.childNodes = [String(value)]; }
  get textContent() { return this.childNodes.map(child => typeof child === 'string' ? child : child.textContent).join(''); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  get children() { return this.childNodes.filter(child => typeof child !== 'string'); }
  querySelectorAll(selector) {
    const matches = [];
    const visit = item => {
      if (typeof item === 'string') return;
      if (selector.startsWith('.') && item.className.split(/\s+/).includes(selector.slice(1))) matches.push(item);
      if (item.tagName === selector.toUpperCase()) matches.push(item);
      for (const child of item.childNodes) visit(child);
    };
    visit(this); return matches;
  }
}

globalThis.document = {
  createElement: tag => new FakeNode(tag),
  createTextNode: text => String(text),
};


function classes(root, className) { return root.querySelectorAll(`.${className}`); }

test('renders semantic rich output while preserving code source text', () => {
  const source = [
    '# Decision', '',
    '- **Keep** the `safe` path',
    '- Read [the brief](https://example.test/brief)', '',
    '> Check the rollout', '',
    '```json',
    '{"ok":true,"count":2}',
    '```',
  ].join('\n');
  const answer = renderRichAnswer(source);
  assert.equal(answer.className, 'answer');
  assert.equal(answer.children[0].tagName, 'H1');
  assert.equal(classes(answer, 'answer-list').length, 1);
  assert.equal(classes(answer, 'answer-quote').length, 1);
  assert.equal(classes(answer, 'syntax-key').length, 2);
  assert.equal(classes(answer, 'syntax-literal').length, 1);
  assert.equal(classes(answer, 'syntax-number').length, 1);
  const code = classes(answer, 'answer-code')[0].children.find(child => child.tagName === 'PRE').children[0];
  assert.equal(code.textContent, '{\n  \"ok\": true,\n  \"count\": 2\n}');
  const links = answer.querySelectorAll('a');
  assert.equal(links.length, 1);
  assert.equal(links[0].getAttribute('href'), 'https://example.test/brief');
  assert.equal(links[0].getAttribute('target'), '_blank');
  assert.equal(links[0].getAttribute('rel'), 'noopener noreferrer');
});

test('keeps unsafe markup and links as text, with no executable or remote nodes', () => {
  const source = [
    '<img src="https://tracker.test/x" onerror="alert(1)">',
    '![remote](https://tracker.test/pixel) [bad](javascript:alert(1))',
    '[data](data:text/html,<script>) [relative](//tracker.test) [invalid](https://)',
    '[credential](https://name@tracker.test)',
  ].join('\n');
  const answer = renderRichAnswer(source);
  assert.equal(answer.querySelectorAll('a').length, 0);
  assert.equal(answer.querySelectorAll('img').length, 0);
  assert.match(answer.textContent, /<img src=/);
  assert.match(answer.textContent, /javascript:alert/);
});

test('adds readable accents to diff lines without changing their text', () => {
  const source = '```diff\n-old\n+new\n@@ section\n```';
  const answer = renderRichAnswer(source);
  assert.equal(classes(answer, 'syntax-remove').length, 1);
  assert.equal(classes(answer, 'syntax-add').length, 1);
  assert.equal(classes(answer, 'syntax-hunk').length, 1);
  const code = classes(answer, 'answer-code')[0].children.find(child => child.tagName === 'PRE').children[0];
  assert.equal(code.textContent, '-old\n+new\n@@ section\n');
});

test('renders paragraphs, ordered lists and an accessible scrollable table', () => {
  const source = [
    'First _paragraph_', 'Second line', '',
    'Another paragraph', '',
    '3. An item', '4. Next item', '',
    '| Item | Score |', '| :--- | ---: |', '| A \\| B | `42` |', '',
    'After the table.',
  ].join('\n');
  const answer = renderRichAnswer(source);
  assert.deepEqual(answer.children.map(child => child.tagName), ['P', 'P', 'OL', 'DIV', 'P']);
  assert.equal(answer.querySelectorAll('em')[0].textContent, 'paragraph');
  assert.equal(answer.querySelectorAll('br').length, 1);
  assert.equal(answer.querySelectorAll('ol')[0].getAttribute('start'), '3');
  const [wrapper] = classes(answer, 'answer-table');
  assert.equal(wrapper.getAttribute('tabindex'), '0');
  assert.equal(wrapper.querySelectorAll('th')[0].getAttribute('scope'), 'col');
  assert.equal(wrapper.querySelectorAll('td')[0].textContent, 'A | B');
  assert.equal(wrapper.querySelectorAll('td')[1].className, 'align-end');
  assert.equal(wrapper.querySelectorAll('code')[0].textContent, '42');
});

test('renders long unmatched delimiters as plain text', () => {
  const source = '['.repeat(25_000) + 'a'.repeat(25_000);
  const answer = renderRichAnswer(source);
  assert.equal(answer.textContent, source);
  assert.deepEqual(answer.children.map(child => child.tagName), ['P']);
});

test('renders compact header and expand toggle for tall fenced code blocks and constrains them in CSS', () => {
  const shortBlock = renderRichAnswer('```js\nconst x = 1;\n```');
  const [shortWrapper] = classes(shortBlock, 'answer-code');
  assert.equal(classes(shortWrapper, 'code-language')[0].textContent, 'js');
  assert.equal(classes(shortWrapper, 'code-toggle').length, 0);

  const longLines = Array.from({ length: 20 }, (_, i) => `  <rect x="${i}" y="${i}" width="10" height="10" />`).join('\n');
  const longBlock = renderRichAnswer(`\`\`\`svg\n<svg>\n${longLines}\n</svg>\n\`\`\``);
  const [longWrapper] = classes(longBlock, 'answer-code');
  assert.equal(classes(longWrapper, 'code-language')[0].textContent, 'svg');
  const [toggle] = classes(longWrapper, 'code-toggle');
  assert.equal(toggle.textContent, 'Expand');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(longWrapper.classList.contains('expanded'), false);

  toggle.click();
  assert.equal(longWrapper.classList.contains('expanded'), true);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(toggle.textContent, 'Collapse');

  toggle.click();
  assert.equal(longWrapper.classList.contains('expanded'), false);
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(toggle.textContent, 'Expand');

  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.answer-code\s*\{[^}]*min-width:\s*0;[^}]*max-width:\s*100%;/s);
  assert.match(css, /\.answer-code pre\s*\{[^}]*max-height:\s*22rem;[^}]*overflow:\s*auto;/s);
  assert.match(css, /\.answer-code\.expanded pre\s*\{\s*max-height:\s*none;\s*\}/);
  assert.match(css, /\.reasoning-content\s*\{[^}]*max-height:\s*16rem;[^}]*overflow-y:\s*auto;/s);
});

test('renders code line counts, streaming badge, optional copy button, and persists expand state via callbacks', () => {
  const longLines = Array.from({ length: 16 }, (_, i) => `<div>line ${i}</div>`).join('\n');
  const toggled = [];
  const expandedBlocks = new Map([[0, true]]);
  const answer = renderRichAnswer(`\`\`\`html\n${longLines}\n\`\`\``, {
    streaming: true,
    showCopy: true,
    expandedBlocks,
    onToggleExpand: (index, expanded) => toggled.push([index, expanded]),
  });
  const [wrapper] = classes(answer, 'answer-code');
  assert.equal(wrapper.getAttribute('data-code-index'), '0');
  assert.equal(classes(wrapper, 'code-language')[0].textContent, 'html');
  assert.equal(classes(wrapper, 'code-lines')[0].textContent, '16 lines');
  assert.equal(classes(wrapper, 'code-streaming')[0].textContent, 'Streaming…');
  assert.equal(classes(wrapper, 'code-copy').length, 1);
  assert.equal(wrapper.classList.contains('expanded'), true);

  const [toggle] = classes(wrapper, 'code-toggle');
  assert.equal(toggle.textContent, 'Collapse');
  toggle.click();
  assert.equal(wrapper.classList.contains('expanded'), false);
  assert.deepEqual(toggled, [[0, false]]);
});
