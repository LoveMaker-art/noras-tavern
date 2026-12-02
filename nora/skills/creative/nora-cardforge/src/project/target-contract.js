// Product selection is independent of build.target (the output container).
function authoringTarget(value) {
  if (!['nt', 'st'].includes(value)) throw new Error('Authoring target must be nt or st');
  return value;
}

function projectTarget(config) {
  if (config.target !== undefined) return authoringTarget(config.target);
  // Preserve the meaning of existing projects; do not migrate imported cards.
  return config.source?.type === 'imported' ? 'preserve' : 'nt';
}

function validateStCard(card) {
  const issues = [];
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const fail = (location, title) => issues.push({ severity: 'error', location, title });
  const v3 = card?.spec === 'chara_card_v3' && typeof card.spec_version === 'string'
    && Number(card.spec_version) >= 3 && Number(card.spec_version) < 4;
  if (!object(card) || !(card.spec === 'chara_card_v2' && card.spec_version === '2.0') && !v3) {
    fail('spec', 'ST card requires a supported V2 or V3 envelope');
  }
  const data = card?.data;
  if (!object(data)) fail('data', 'Card data must be an object');
  else {
    for (const field of ['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example',
      'creator_notes', 'system_prompt', 'post_history_instructions', 'creator', 'character_version']) {
      if (typeof data[field] !== 'string') fail('data.' + field, 'Required card field must be a string');
    }
    if (typeof data.name === 'string' && !data.name.trim()) fail('data.name', 'A usable character name is required');
    for (const field of ['alternate_greetings', 'tags', ...(v3 ? ['group_only_greetings'] : [])]) {
      if (!Array.isArray(data[field]) || data[field].some(value => typeof value !== 'string')) {
        fail('data.' + field, 'Required card field must be an array of strings');
      }
    }
    if (!object(data.extensions)) fail('data.extensions', 'Card extensions must be an object');
    if (data.character_book !== undefined) {
      const book = data.character_book;
      if (!object(book) || !object(book.extensions) || !Array.isArray(book.entries)) {
        fail('data.character_book', 'Lorebook requires object extensions and an entries array');
      } else book.entries.forEach((entry, i) => {
        const at = 'data.character_book.entries.' + i;
        if (!object(entry)) { fail(at, 'Lorebook entry must be an object'); return; }
        if (!Array.isArray(entry.keys) || entry.keys.some(value => typeof value !== 'string')) fail(at + '.keys', 'Entry keys must be strings');
        if (typeof entry.content !== 'string') fail(at + '.content', 'Entry content must be a string');
        if (typeof entry.enabled !== 'boolean') fail(at + '.enabled', 'Entry enabled must be boolean');
        if (!Number.isFinite(entry.insertion_order)) fail(at + '.insertion_order', 'Entry order must be finite');
        if (!object(entry.extensions)) fail(at + '.extensions', 'Entry extensions must be an object');
      });
    }
  }
  return { key: 'st_card_structure', title: 'ST card structure', passed: issues.length === 0, issues };
}

module.exports = { authoringTarget, projectTarget, validateStCard };
