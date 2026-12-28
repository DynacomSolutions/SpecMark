import { answerBlocks } from './runs.js';
import { t, tp } from './i18n.js';

const INLINE_TOKEN = /(!?)\[([^\[\]\n]+)\]\(([^\s()]+)\)|`([^`\n]+)`|\*\*([^*\n]+)\*\*|__([^_\n]+)__|\*([^*\n]+)\*|(?<!\w)_([^_\n]+)_(?!\w)/g;

function node(tag, className, text) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text !== undefined) item.textContent = text;
  return item;
}

function appendInline(parent, text) {
  let cursor = 0;
  for (const match of text.matchAll(INLINE_TOKEN)) {
    if (match.index > cursor) parent.append(document.createTextNode(text.slice(cursor, match.index)));
    const [token, image, label, href, code, strongA, strongB, emphasisA, emphasisB] = match;
    if (href) {
      const url = !image && /^https?:\/\//i.test(href) ? URL.parse(href) : null;
      if (url && !url.username && !url.password && !/[\u0000-\u001f\u007f]/.test(href)) {
        const link = node('a', 'answer-link', label);
        link.setAttribute('href', url.href);
        link.setAttribute('target', '_blank');
        link.setAttribute('rel', 'noopener noreferrer');
        parent.append(link);
      } else {
        parent.append(document.createTextNode(token));
      }
    } else if (code) {
      parent.append(node('code', '', code));
    } else if (strongA || strongB) {
      const strong = node('strong', '', strongA || strongB);
      parent.append(strong);
    } else if (emphasisA || emphasisB) {
      const emphasis = node('em', '', emphasisA || emphasisB);
      parent.append(emphasis);
    } else {
      parent.append(document.createTextNode(token));
    }
    cursor = match.index + token.length;
  }
  if (cursor < text.length) parent.append(document.createTextNode(text.slice(cursor)));
}

function tableCells(line) {
  const cells = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/);
  return cells.map(cell => cell.trim().replaceAll('\\|', '|'));
}

function appendTable(answer, lines, headers, separators, index) {
  const wrapper = node('div', 'answer-table');
  wrapper.setAttribute('tabindex', '0');
  wrapper.setAttribute('role', 'region');
  wrapper.setAttribute('aria-label', t('rich.tableAria'));
  const table = node('table');
  const head = node('thead');
  const body = node('tbody');

  function appendRow(parent, values, tag) {
    const row = node('tr');
    for (const [column, separator] of separators.entries()) {
      const cell = node(tag);
      if (tag === 'th') cell.setAttribute('scope', 'col');
      if (separator.endsWith(':')) {
        cell.className = separator.startsWith(':') ? 'align-center' : 'align-end';
      }
      appendInline(cell, values[column] ?? '');
      row.append(cell);
    }
    parent.append(row);
  }

  appendRow(head, headers, 'th');
  while (index < lines.length && lines[index].includes('|')) {
    const cells = tableCells(lines[index]);
    if (cells.length > headers.length) break;
    appendRow(body, cells, 'td');
    index++;
  }
  table.append(head, body);
  wrapper.append(table);
  answer.append(wrapper);
  return index;
}

function appendProse(answer, text) {
  const lines = text.split(/\r\n?|\n/);
  let paragraph;
  let list;
  let quote;

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const heading = /^ {0,3}(#{1,6})[ \t]+(.+?)\s*$/.exec(line);
    const marker = /^ {0,3}(?:([-*+])|(\d+)[.)])[ \t]+(.+)$/.exec(line);
    const quoteLine = /^ {0,3}>[ \t]?(.*)$/.exec(line);
    if (!line.trim() || heading || marker || quoteLine) paragraph = null;
    if (!marker) list = null;
    if (!quoteLine) quote = null;

    if (heading) {
      const title = node(`h${heading[1].length}`, 'answer-heading');
      const label = heading[2].replace(/[ \t]+#+$/, '');
      appendInline(title, label);
      answer.append(title);
    } else if (marker) {
      const type = marker[1] ? 'ul' : 'ol';
      if (list?.tagName.toLowerCase() !== type) {
        list = node(type, 'answer-list');
        if (type === 'ol') list.setAttribute('start', marker[2]);
        answer.append(list);
      }
      const item = node('li');
      appendInline(item, marker[3]);
      list.append(item);
    } else if (quoteLine) {
      if (!quote) {
        quote = node('blockquote', 'answer-quote');
        answer.append(quote);
      }
      const item = node('p');
      appendInline(item, quoteLine[1]);
      quote.append(item);
    } else if (line.trim()) {
      if (line.includes('|') && /^\s*\|?\s*:?-/.test(lines[index + 1] ?? '')) {
        const headers = tableCells(line);
        const separators = tableCells(lines[index + 1]);
        if (headers.length === separators.length && separators.every(cell => /^:?-{3,}:?$/.test(cell))) {
          index = appendTable(answer, lines, headers, separators, index + 2) - 1;
          paragraph = null;
          continue;
        }
      }
      if (!paragraph) {
        paragraph = node('p', 'answer-paragraph');
        answer.append(paragraph);
      } else {
        paragraph.append(node('br'));
      }
      appendInline(paragraph, line);
    }
  }
}

function appendJsonToken(line, code) {
  const tokenPattern = /("(?:\\.|[^"\\])*")(\s*:)?|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|\b(?:true|false|null)\b)/g;
  let cursor = 0;
  for (const match of line.matchAll(tokenPattern)) {
    if (match.index > cursor) code.append(document.createTextNode(line.slice(cursor, match.index)));
    const token = match[0];
    const className = match[2] ? 'syntax-key' : match[1] ? 'syntax-string' : /^(true|false|null)$/.test(token) ? 'syntax-literal' : 'syntax-number';
    code.append(node('span', className, token));
    cursor = match.index + token.length;
  }
  if (cursor < line.length) code.append(document.createTextNode(line.slice(cursor)));
}

function appendCode(code, text, language) {
  if (language === 'json' || language === 'jsonc') {
    appendJsonToken(text, code);
  } else if (language === 'diff' || language === 'patch') {
    for (const line of text.split(/(\r\n?|\n)/)) {
      const accent = /^(?:\+\+\+|---|diff |index |@@)/.test(line) ? 'syntax-hunk'
        : line.startsWith('+') ? 'syntax-add' : line.startsWith('-') ? 'syntax-remove' : '';
      code.append(accent ? node('span', accent, line) : document.createTextNode(line));
    }
  } else {
    code.textContent = text;
  }
}

function appendCodeBlock(answer, block, index, options) {
  const wrapper = node('div', 'answer-code');
  if (wrapper.dataset) wrapper.dataset.codeIndex = String(index);
  wrapper.setAttribute('data-code-index', String(index));
  const header = node('div', 'code-header');
  const meta = node('div', 'code-meta');
  meta.append(node('span', 'code-language', block.language || t('rich.code')));
  const lineCount = block.text ? block.text.replace(/\r?\n$/, '').split(/\r\n?|\n/).length : 0;
  meta.append(node('span', 'code-lines', tp('rich.lines', lineCount)));
  if (options.streaming && options.isLastCodeBlock) {
    meta.append(node('span', 'code-streaming', t('rich.streaming')));
  }
  header.append(meta);

  const actions = node('div', 'code-actions');
  if (options.showCopy) {
    const copy = node('button', 'code-copy', t('rich.copy'));
    copy.setAttribute('type', 'button');
    copy.addEventListener?.('click', async () => {
      try {
        await navigator?.clipboard?.writeText(block.text);
        copy.textContent = t('rich.copied');
        options.onCopy?.(t('rich.codeCopied'));
        setTimeout(() => { copy.textContent = t('rich.copy'); }, 1500);
      } catch {
        copy.textContent = t('rich.copy');
      }
    });
    actions.append(copy);
  }

  if (lineCount > 12) {
    const initiallyExpanded = Boolean(options.expandedBlocks?.get(index));
    if (initiallyExpanded) wrapper.classList?.toggle('expanded', true);
    const toggle = node('button', 'code-toggle', initiallyExpanded ? t('rich.collapse') : t('rich.expand'));
    toggle.setAttribute('type', 'button');
    toggle.setAttribute('aria-expanded', String(initiallyExpanded));
    toggle.addEventListener?.('click', () => {
      const expanded = wrapper.classList?.toggle('expanded') ?? false;
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.textContent = expanded ? t('rich.collapse') : t('rich.expand');
      options.onToggleExpand?.(index, expanded);
    });
    actions.append(toggle);
  }
  header.append(actions);
  wrapper.append(header);
  const pre = node('pre');
  pre.setAttribute('tabindex', '0');
  const code = node('code');
  appendCode(code, block.text, block.language);
  pre.append(code);
  wrapper.append(pre);
  answer.append(wrapper);
}

export function renderRichAnswer(text, options = {}) {
  const answer = node('div', 'answer');
  const source = typeof text === 'string' ? text : String(text ?? '');
  const blocks = answerBlocks(source);
  let lastCodeBlockIndex = -1;
  for (let i = 0; i < blocks.length; i += 1) {
    if (blocks[i].kind === 'code') lastCodeBlockIndex = i;
  }
  let codeIndex = 0;
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (block.kind === 'code') {
      appendCodeBlock(answer, block, codeIndex, {
        ...options,
        isLastCodeBlock: i === lastCodeBlockIndex,
      });
      codeIndex += 1;
    } else {
      appendProse(answer, block.text);
    }
  }
  return answer;
}
