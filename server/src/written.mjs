// Reads a tool call while it is still being written.

/**
 * What is complete so far in a JSON object that has not ended yet: whole values, and of a list
 * those elements that are finished. {"ops":[{"do":"cut","at":3},{"do":"tr  →  {ops: [{do: 'cut', at: 3}]}
 */
export function written(text) {
  const out = {};
  let i = 0;
  const space = () => {
    while (/[\s,:]/.test(text[i] ?? '')) i++;
  };
  // The end of the value that starts here, or 0 while there is more to come.
  const end = () => {
    let deep = 0;
    for (let n = i; n < text.length; n++) {
      const ch = text[n];
      if (ch === '"') {
        for (n++; n < text.length && text[n] !== '"'; n++) if (text[n] === '\\') n++;
        if (n >= text.length) return 0;
        if (!deep) return n + 1;
      } else if (ch === '{' || ch === '[') {
        deep++;
      } else if (ch === '}' || ch === ']') {
        if (!deep) return n;
        if (!--deep) return n + 1;
      } else if (!deep && /[\s,]/.test(ch)) {
        return n;
      }
    }
    return 0;
  };
  const value = () => {
    const to = end();
    if (!to) return undefined;
    const v = JSON.parse(text.slice(i, to));
    i = to;
    return v;
  };
  try {
    space();
    if (text[i++] !== '{') return out;
    for (;;) {
      space();
      if (text[i] !== '"') return out;
      const key = value();
      space();
      if (key === undefined || i >= text.length) return out;
      if (text[i] !== '[') {
        const v = value();
        if (v === undefined) return out;
        out[key] = v;
        continue;
      }
      out[key] = [];
      for (i++; ; ) {
        space();
        if (text[i] === ']') break;
        const v = i < text.length ? value() : undefined;
        if (v === undefined) return out;
        out[key].push(v);
      }
      i++;
    }
  } catch {
    return out;
  }
}
