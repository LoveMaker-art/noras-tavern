import path from 'node:path';

export function withoutFences(text) {
    let fence = null;
    return text.split(/\r?\n/).map(line => {
        const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/);
        if (marker) {
            if (!fence) fence = marker[1][0];
            else if (marker[1][0] === fence) fence = null;
            return '';
        }
        return fence ? '' : line;
    }).join('\n');
}

export function anchors(text) {
    const body = withoutFences(text);
    const ids = new Set([...body.matchAll(/\b(?:id|name)=["']([^"']+)["']/g)].map(match => match[1]));
    const used = new Map();
    for (const match of body.matchAll(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
        const title = match[1].replace(/<[^>]+>/g, '').replace(/!?\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/`/g, '');
        const slug = title.toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\-\s]/gu, '').replace(/\s/g, '-');
        const count = used.get(slug) || 0;
        used.set(slug, count + 1);
        ids.add(slug + (count ? `-${count}` : ''));
    }
    return ids;
}

export function links(text) {
    const body = withoutFences(text).replace(/`+[^`]*`+/g, '');
    const patterns = [
        /!?\[[^\]\n]*\]\((?:<([^>]+)>|([^\s)]+))(?:\s+["'][^\n]*?["'])?\)/g,
        /^\s{0,3}\[(?!\^)[^\]]+\]:\s*(?:<([^>]+)>|(\S+))/gm,
    ];
    return patterns.flatMap(pattern => [...body.matchAll(pattern)].map(match => ({
        target: match[1] || match[2],
        line: body.slice(0, match.index).split('\n').length,
    })));
}

export function resolveLink(source, target) {
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target) || target.startsWith('//')) return null;
    const hash = target.indexOf('#');
    const rawPath = (hash < 0 ? target : target.slice(0, hash)).split('?')[0];
    const fragment = hash < 0 ? '' : decodeURIComponent(target.slice(hash + 1));
    const decoded = decodeURIComponent(rawPath);
    const destination = decoded
        ? path.posix.normalize(decoded.startsWith('/') ? decoded.slice(1) : path.posix.join(path.posix.dirname(source), decoded))
        : source;
    return { destination, fragment };
}
