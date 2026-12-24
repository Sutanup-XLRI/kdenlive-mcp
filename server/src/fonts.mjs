// Fonts by the names people use for them: "Montserrat Medium" is the family Montserrat in weight 500.
const WEIGHTS = {
  thin: 100, hairline: 100, extralight: 200, ultralight: 200, light: 300, book: 400, regular: 400, normal: 400, medium: 500,
  semibold: 600, demibold: 600, demi: 600, bold: 700, extrabold: 800, ultrabold: 800, black: 900, heavy: 900,
};
const plain = (s) => s.replace(/ \[[^\]]*\]$/, '').replace(/[\s_-]+/g, ' ').trim().toLowerCase();

/**
 * @param want {font, bold, italic}
 * @param has  {family: [[style, weight, italic], …]}  what this computer has under such names
 * @returns {font, weight, italic}, or null if there is no such font
 */
export function pickFont({ font, bold, italic }, has) {
  const find = (name) => Object.keys(has).find((f) => plain(f) === name);
  const nearest = (f, w) => has[f].map((s) => s[1]).sort((a, b) => Math.abs(a - w) - Math.abs(b - w))[0] ?? w;
  const words = plain(font).split(' ');
  if (words.length > 1 && /^(italic|oblique)$/.test(words.at(-1))) italic = !!words.pop();
  const name = words.join(' ');
  const n = WEIGHTS[words.slice(-2).join('')] && words.length > 2 ? 2 : WEIGHTS[words.at(-1)] && words.length > 1 ? 1 : 0;
  const weight = n ? WEIGHTS[words.slice(-n).join('')] : bold === false ? 400 : 700;
  const family = n ? find(words.slice(0, -n).join(' ')) : undefined;
  if (family && Math.abs(nearest(family, weight) - weight) < 50) return { font: family, weight, italic };
  const whole = find(name) ?? find(plain(font));
  if (whole) return { font: whole, weight: n ? nearest(whole, weight) : weight, italic };
  return family ? { font: family, weight: nearest(family, weight), italic } : null;
}
