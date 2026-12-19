// Small, safe Markdown renderer for streaming chat output. Everything is escaped first;
// only a fixed set of tags is ever produced, and links are limited to http(s)/mailto.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}>\s?/;
const LIST = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

function safeUrl(raw) {
  const url = raw.trim().replace(/&amp;/g, '&');
  if (/^(https?:|mailto:)/i.test(url)) return esc(url);
  return null;
}

export function renderInline(text) {
  const slots = [];
  const hold = (html) => `\u0000${slots.push(html) - 1}\u0000`;
  let s = String(text).replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, _t, code) =>
    hold(`<code>${esc(code.replace(/^ (.*) $/, '$1'))}</code>`),
  );
  s = esc(s);
  s = s.replace(/!?\[([^\]\n]+)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (m, label, href) => {
    const url = safeUrl(href);
    return url ? hold(`<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`) : m;
  });
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<]+?)(?=[.,:;!?)\]]*(?:\s|$))/g, (m, pre, href) => {
    const url = safeUrl(href);
    return url ? pre + hold(`<a href="${url}" target="_blank" rel="noopener noreferrer">${href}</a>`) : m;
  });
  s = s
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
    .replace(/__(?=\S)([\s\S]*?\S)__/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*(?=\S)([^*\n]*?\S)\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/(^|[^_\w])_(?=\S)([^_\n]*?\S)_(?![_\w])/g, '$1<em>$2</em>')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => slots[+i]);
}

function codeBlock(lang, body, open) {
  const label = lang ? esc(lang) : 'code';
  return (
    `<div class="code${open ? ' open' : ''}"><div class="code-head"><span class="code-lang">${label}</span>` +
    `<button class="code-copy" type="button" data-copy>Copy</button></div>` +
    `<pre><code>${esc(body)}</code></pre></div>`
  );
}

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
}

function isBlockStart(line, next) {
  return (
    FENCE.test(line) || HEADING.test(line) || HR.test(line) || QUOTE.test(line) || LIST.test(line) ||
    (line.includes('|') && next !== undefined && TABLE_SEP.test(next) && next.includes('-'))
  );
}

function renderBlocks(lines) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    let m = line.match(FENCE);
    if (m) {
      const marker = m[1];
      const body = [];
      i++;
      let closed = false;
      while (i < lines.length) {
        const t = lines[i].trim();
        if (t.startsWith(marker[0].repeat(marker.length)) && /^[`~]+$/.test(t)) { closed = true; i++; break; }
        body.push(lines[i]);
        i++;
      }
      out.push(codeBlock(m[2], body.join('\n'), !closed));
      continue;
    }

    if ((m = line.match(HEADING))) {
      const level = Math.min(m[1].length + 1, 6);
      out.push(`<h${level}>${renderInline(m[2])}</h${level}>`);
      i++;
      continue;
    }

    if (HR.test(line)) { out.push('<hr>'); i++; continue; }

    if (QUOTE.test(line)) {
      const body = [];
      while (i < lines.length && lines[i].trim() && QUOTE.test(lines[i])) body.push(lines[i++].replace(QUOTE, ''));
      out.push(`<blockquote>${renderBlocks(body)}</blockquote>`);
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const head = splitRow(line);
      const aligns = splitRow(lines[i + 1]).map((c) =>
        c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : '',
      );
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) rows.push(splitRow(lines[i++]));
      const cell = (tag, c, k) => `<${tag}${aligns[k] ? ` style="text-align:${aligns[k]}"` : ''}>${renderInline(c)}</${tag}>`;
      out.push(
        `<div class="table"><table><thead><tr>${head.map((c, k) => cell('th', c, k)).join('')}</tr></thead>` +
        `<tbody>${rows.map((r) => `<tr>${head.map((_, k) => cell('td', r[k] ?? '', k)).join('')}</tr>`).join('')}</tbody></table></div>`,
      );
      continue;
    }

    if ((m = line.match(LIST))) {
      const baseIndent = m[1].length;
      const ordered = /\d/.test(m[2]);
      const start = ordered ? parseInt(m[2], 10) : 1;
      const items = [];
      let loose = false;
      while (i < lines.length) {
        const lm = lines[i].match(LIST);
        if (!lm || lm[1].length > baseIndent + 1 || /\d/.test(lm[2]) !== ordered) break;
        const contentIndent = lm[1].length + lm[2].length + 1;
        const body = [lm[3]];
        i++;
        while (i < lines.length) {
          const l = lines[i];
          if (!l.trim()) {
            const nxt = lines[i + 1];
            if (nxt === undefined || !nxt.trim()) break;
            const nm = nxt.match(LIST);
            const sibling = nm && nm[1].length <= baseIndent + 1 && /\d/.test(nm[2]) === ordered;
            const continued = !sibling && nxt.match(/^\s*/)[0].length >= contentIndent;
            if (!sibling && !continued) break;
            if (continued) body.push('');
            loose = true;
            i++;
            continue;
          }
          const ind = l.match(/^\s*/)[0].length;
          const lm2 = l.match(LIST);
          if (lm2 && lm2[1].length <= baseIndent + 1) break;
          if (ind >= Math.min(contentIndent, baseIndent + 2)) { body.push(l.slice(Math.min(ind, contentIndent))); i++; continue; }
          if (isBlockStart(l, lines[i + 1])) break;
          body.push(l.trim());
          i++;
        }
        items.push(body);
      }
      const tag = ordered ? 'ol' : 'ul';
      const startAttr = ordered && start !== 1 ? ` start="${start}"` : '';
      const lis = items.map((body) => {
        let html = renderBlocks(body);
        if (!loose) html = html.replace(/^<p>([\s\S]*?)<\/p>/, '$1');
        const task = html.match(/^\[([ xX])\]\s/);
        if (task) html = `<span class="task${task[1] !== ' ' ? ' done' : ''}"></span>` + html.slice(task[0].length);
        return `<li>${html}</li>`;
      });
      out.push(`<${tag}${startAttr}>${lis.join('')}</${tag}>`);
      continue;
    }

    const para = [];
    while (i < lines.length && lines[i].trim() && !(para.length && isBlockStart(lines[i], lines[i + 1]))) para.push(lines[i++]);
    out.push(`<p>${para.map((l) => renderInline(l.trim())).join('<br>')}</p>`);
  }
  return out.join('');
}

export function renderMarkdown(src) {
  return renderBlocks(String(src ?? '').replace(/\r\n?/g, '\n').split('\n'));
}
