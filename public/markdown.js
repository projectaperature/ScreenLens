/**
 * Safe, dependency-free Markdown parser and DOM renderer.
 * Security invariant: Never assigns untrusted content to innerHTML.
 * Only allows http:// and https:// link schemes.
 */

export function sanitizeHref(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Parse inline markdown tokens: inline code, bold, italic, and safe links.
 * Returns an array of token objects usable in Node tests or DOM rendering.
 */
export function parseInlineTokens(text) {
  const tokens = [];
  const source = String(text ?? '');
  let i = 0;

  const pushText = (str) => {
    if (!str) return;
    if (tokens.length > 0 && tokens[tokens.length - 1].type === 'text') {
      tokens[tokens.length - 1].value += str;
    } else {
      tokens.push({ type: 'text', value: str });
    }
  };

  while (i < source.length) {
    // Inline code: `...`
    if (source[i] === '`') {
      const end = source.indexOf('`', i + 1);
      if (end !== -1) {
        tokens.push({ type: 'code', value: source.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    // Link: [label](url)
    if (source[i] === '[') {
      const closeBracket = source.indexOf(']', i + 1);
      if (closeBracket !== -1 && source[closeBracket + 1] === '(') {
        const closeParen = source.indexOf(')', closeBracket + 2);
        if (closeParen !== -1) {
          const label = source.slice(i + 1, closeBracket);
          const url = source.slice(closeBracket + 2, closeParen);
          const safeUrl = sanitizeHref(url);
          if (safeUrl) {
            tokens.push({ type: 'link', label, href: safeUrl });
          } else {
            pushText(label);
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Bold: **...**
    if (source[i] === '*' && source[i + 1] === '*') {
      const end = source.indexOf('**', i + 2);
      if (end !== -1 && end > i + 2) {
        tokens.push({ type: 'strong', value: source.slice(i + 2, end) });
        i = end + 2;
        continue;
      }
    }

    // Italic: *...*
    if (source[i] === '*' && source[i + 1] !== '*' && source[i + 1] !== ' ') {
      const end = source.indexOf('*', i + 1);
      if (end !== -1 && end > i + 1 && source[end - 1] !== ' ') {
        tokens.push({ type: 'em', value: source.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    pushText(source[i]);
    i += 1;
  }

  return tokens;
}

function splitTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map((cell) => cell.trim());
}

function isTableSeparator(line) {
  const trimmed = line.trim();
  if (!trimmed.includes('|') && !trimmed.includes('-')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

/**
 * Parse markdown string into block AST nodes.
 */
export function parseMarkdownBlocks(markdown) {
  const lines = String(markdown ?? '').replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Blank line
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Fenced code block (also handles streaming unclosed fence)
    const fenceMatch = line.match(/^\s*```([\w#+-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || '';
      const codeLines = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // skip closing fence
      blocks.push({ type: 'code', lang, value: codeLines.join('\n') });
      continue;
    }

    // Heading (# .. ####)
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length,
        text: headingMatch[2].trim(),
      });
      i += 1;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', text: quoteLines.join('\n') });
      continue;
    }

    // Table
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, '').trim());
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+[.)]\s+/, '').trim());
        i += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // Horizontal rule
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // Paragraph (collect until next block starter or blank line)
    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s*```/.test(lines[i]) &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+[.)]\s+/.test(lines[i]) &&
      !/^\s*(-{3,}|\*{3,})\s*$/.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push({ type: 'paragraph', lines: paraLines });
  }

  return blocks;
}

function appendInline(parent, text, doc) {
  const tokens = parseInlineTokens(text);
  for (const tok of tokens) {
    if (tok.type === 'text') {
      parent.appendChild(doc.createTextNode(tok.value));
    } else if (tok.type === 'code') {
      const el = doc.createElement('code');
      el.className = 'md-inline-code';
      el.textContent = tok.value;
      parent.appendChild(el);
    } else if (tok.type === 'strong') {
      const el = doc.createElement('strong');
      appendInline(el, tok.value, doc);
      parent.appendChild(el);
    } else if (tok.type === 'em') {
      const el = doc.createElement('em');
      appendInline(el, tok.value, doc);
      parent.appendChild(el);
    } else if (tok.type === 'link') {
      const a = doc.createElement('a');
      a.href = tok.href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = tok.label;
      parent.appendChild(a);
    }
  }
}

/**
 * Render markdown safely into a DocumentFragment using DOM APIs only.
 */
export function renderMarkdownToFragment(markdownText, doc = globalThis.document) {
  const frag = doc.createDocumentFragment();
  const blocks = parseMarkdownBlocks(markdownText);

  for (const block of blocks) {
    if (block.type === 'code') {
      const wrap = doc.createElement('div');
      wrap.className = 'md-code-block';

      const header = doc.createElement('div');
      header.className = 'md-code-header';

      const langLabel = doc.createElement('span');
      langLabel.className = 'md-code-lang';
      langLabel.textContent = block.lang || 'text';

      const copyBtn = doc.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'md-code-copy';
      copyBtn.textContent = 'Copy';
      copyBtn.addEventListener('click', async () => {
        try {
          if (globalThis.navigator?.clipboard?.writeText) {
            await globalThis.navigator.clipboard.writeText(block.value);
            copyBtn.textContent = 'Copied';
            setTimeout(() => {
              copyBtn.textContent = 'Copy';
            }, 1400);
          }
        } catch {
          copyBtn.textContent = 'Failed';
          setTimeout(() => {
            copyBtn.textContent = 'Copy';
          }, 1400);
        }
      });

      header.appendChild(langLabel);
      header.appendChild(copyBtn);

      const pre = doc.createElement('pre');
      const code = doc.createElement('code');
      code.textContent = block.value;
      pre.appendChild(code);

      wrap.appendChild(header);
      wrap.appendChild(pre);
      frag.appendChild(wrap);
      continue;
    }

    if (block.type === 'heading') {
      const tag = `h${Math.min(4, Math.max(1, block.level))}`;
      const el = doc.createElement(tag);
      el.className = 'md-heading';
      appendInline(el, block.text, doc);
      frag.appendChild(el);
      continue;
    }

    if (block.type === 'blockquote') {
      const bq = doc.createElement('blockquote');
      bq.className = 'md-blockquote';
      const inner = renderMarkdownToFragment(block.text, doc);
      bq.appendChild(inner);
      frag.appendChild(bq);
      continue;
    }

    if (block.type === 'ul' || block.type === 'ol') {
      const list = doc.createElement(block.type);
      list.className = 'md-list';
      for (const itemText of block.items) {
        const li = doc.createElement('li');
        appendInline(li, itemText, doc);
        list.appendChild(li);
      }
      frag.appendChild(list);
      continue;
    }

    if (block.type === 'table') {
      const scroll = doc.createElement('div');
      scroll.className = 'md-table-wrap';
      const table = doc.createElement('table');
      table.className = 'md-table';

      const thead = doc.createElement('thead');
      const hRow = doc.createElement('tr');
      for (const cell of block.headers) {
        const th = doc.createElement('th');
        appendInline(th, cell, doc);
        hRow.appendChild(th);
      }
      thead.appendChild(hRow);
      table.appendChild(thead);

      const tbody = doc.createElement('tbody');
      for (const row of block.rows) {
        const tr = doc.createElement('tr');
        for (let c = 0; c < block.headers.length; c += 1) {
          const td = doc.createElement('td');
          appendInline(td, row[c] ?? '', doc);
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      scroll.appendChild(table);
      frag.appendChild(scroll);
      continue;
    }

    if (block.type === 'hr') {
      const hr = doc.createElement('hr');
      hr.className = 'md-hr';
      frag.appendChild(hr);
      continue;
    }

    // Paragraph
    const p = doc.createElement('p');
    p.className = 'md-paragraph';
    block.lines.forEach((line, idx) => {
      if (idx > 0) p.appendChild(doc.createElement('br'));
      appendInline(p, line, doc);
    });
    frag.appendChild(p);
  }

  return frag;
}
