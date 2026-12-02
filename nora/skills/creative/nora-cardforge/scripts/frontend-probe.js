// SPDX-License-Identifier: GPL-3.0-or-later
// Pass this self-contained function to a browser tool in the owned message iframe.
// Read-only DOM measurements, not a sandbox, contrast audit or aesthetic score.
function inspectFrontend(options = {}) {
  const root = document.querySelector(options.root || '.cf-reader');
  if (!root) return { passed: false, scope: 'rendered-dom', issues: [{ kind: 'missing-root' }] };
  const issues = [], bounds = root.getBoundingClientRect();
  const visible = node => {
    for (let n = node; n && n !== root.parentElement; n = n.parentElement) {
      const css = getComputedStyle(n);
      if (n.hidden || css.display === 'none' || css.visibility === 'hidden') return false;
    }
    const box = node.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
  };
  const label = node => node.id ? '#' + node.id : node.tagName.toLowerCase() + (node.classList.length ? '.' + [...node.classList].slice(0, 2).join('.') : '');
  const prose = root.querySelector(options.prose || '.cf-prose');
  if (!prose || !visible(prose) || !prose.textContent.trim()) issues.push({ kind: 'missing-prose' });
  if (root.scrollWidth > root.clientWidth + 2 || document.documentElement.scrollWidth > innerWidth + 2) issues.push({ kind: 'horizontal-overflow' });
  for (const node of root.querySelectorAll(options.content || '.cf-prose p, [data-mvu-path], .cf-memory li')) {
    if (!visible(node)) continue;
    const box = node.getBoundingClientRect();
    if (box.left < bounds.left - 2 || box.right > bounds.right + 2) issues.push({ kind: 'outside-reader', target: label(node) });
    if (parseFloat(getComputedStyle(node).fontSize) < 11) issues.push({ kind: 'small-text', target: label(node) });
    if (node.scrollWidth > node.clientWidth + 2 && getComputedStyle(node).display !== 'inline') issues.push({ kind: 'clipped-width', target: label(node) });
    if (node.hasAttribute('data-mvu-path') && /^(尚未初始化|字段绑定错误)$/.test(node.textContent.trim())) issues.push({ kind: 'unavailable-state', target: label(node) });
  }
  return {
    passed: issues.length === 0, scope: 'rendered-dom', viewportWidth: innerWidth,
    rootWidth: bounds.width, proseChars: prose?.textContent.length || 0,
    paragraphs: prose?.querySelectorAll('p').length || 0,
    stateBindings: root.querySelectorAll('[data-mvu-path]').length,
    issues,
    limitations: ['No contrast/aesthetic judgment', 'No proof of raw-message equality or state persistence', 'No inspection outside this iframe'],
  };
}

if (typeof module !== 'undefined') module.exports = { inspectFrontend };
