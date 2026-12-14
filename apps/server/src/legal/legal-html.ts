import { LEGAL_CONTENT, type LegalBlock, type LegalKey } from './legal-texts';

export type { LegalKey };

export const LEGAL_KEYS = Object.keys(LEGAL_CONTENT) as LegalKey[];
// 공개 주소: /legal/terms, /legal/privacy, /legal/location
export const LEGAL_PATHS: Record<LegalKey, string> = { terms: 'terms', privacy: 'privacy', location: 'location' };

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// **굵게**만 지원한다. 이스케이프한 뒤 바꿔서 원문의 꺾쇠가 태그가 되지 않는다
const inline = (text: string) => escapeHtml(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');

function renderBlocks(blocks: LegalBlock[]): string {
  const html: string[] = [];
  let list: string[] = [];
  const flushList = () => {
    if (list.length) html.push(`<ul>${list.join('')}</ul>`);
    list = [];
  };
  for (const block of blocks) {
    if (block.t === 'li') {
      const marker = block.marker === '•' ? '' : `<span class="n">${escapeHtml(block.marker)}</span> `;
      list.push(`<li class="d${block.depth}">${marker}${inline(block.text)}</li>`);
      continue;
    }
    flushList();
    if (block.t === 'h1' || block.t === 'h2' || block.t === 'h3') html.push(`<${block.t}>${inline(block.text)}</${block.t}>`);
    else if (block.t === 'p') html.push(`<p>${inline(block.text)}</p>`);
    else if (block.t === 'table') {
      const head = block.head.map((cell) => `<th>${inline(cell)}</th>`).join('');
      const rows = block.rows.map((row) => `<tr>${row.map((cell) => `<td>${inline(cell)}</td>`).join('')}</tr>`).join('');
      html.push(`<div class="table"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`);
    }
  }
  flushList();
  return html.join('\n');
}

const STYLE = `
  :root { color-scheme: light dark; --bg:#fff; --text:#16181d; --text2:#5b6070; --border:#e3e5ea; }
  @media (prefers-color-scheme: dark) { :root { --bg:#111317; --text:#eceef2; --text2:#a3a8b5; --border:#2a2e36; } }
  body { margin:0; background:var(--bg); color:var(--text); font:16px/1.7 -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif; }
  main { max-width:720px; margin:0 auto; padding:24px 16px 64px; }
  h1 { font-size:24px; line-height:1.4; } h2 { font-size:18px; margin-top:32px; } h3 { font-size:16px; }
  ul { padding-left:0; list-style:none; } li { margin:4px 0; padding-left:14px; text-indent:-14px; }
  li.d0:not(:has(.n))::before { content:"• "; } li.d1 { margin-left:20px; } li.d1:not(:has(.n))::before { content:"– "; }
  .table { overflow-x:auto; } table { border-collapse:collapse; width:100%; font-size:14px; }
  th, td { border:1px solid var(--border); padding:8px; text-align:left; vertical-align:top; }
  nav { font-size:14px; color:var(--text2); } nav a { color:inherit; margin-right:12px; }
`;

export function renderLegalPage(key: LegalKey): string {
  const doc = LEGAL_CONTENT[key];
  const nav = LEGAL_KEYS.map((other) => `<a href="/legal/${LEGAL_PATHS[other]}">${escapeHtml(LEGAL_CONTENT[other].title)}</a>`).join('');
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(doc.title)}</title>
<style>${STYLE}</style>
</head>
<body><main>
<nav>${nav}</nav>
${renderBlocks(doc.blocks)}
</main></body>
</html>`;
}
