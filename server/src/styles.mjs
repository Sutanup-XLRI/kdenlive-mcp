// Ready-made motion graphics. Claude names a style and its words, and the film can start at once;
// writing a page for each graphic would take longer than drawing it.
//
// Everything moves by CSS animations, so any frame can be drawn on its own. Sizes are for a frame
// of 1920x1080 and shrink or grow with the real one.
import { KdenliveError } from './bridge.mjs';

const refuse = (m) => {
  throw new KdenliveError('refused', m);
};

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// Scripts whose letters join must not be pulled apart.
const joined = (t) => /[\u0590-\u08ff\u0900-\u0dff\u0e00-\u109f\u1780-\u17ff\u1c50-\u1c7f\ua8e0-\ua8ff\uaa60-\uaadf\uabc0-\uabff]/.test(t);
const letters = (t) => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(t)].map((s) => s.segment);
const split = (t) => String(t ?? '').split(/\s*(?:\n|\|)\s*/).filter(Boolean);
const words = (t) => String(t ?? '').split(/\s+/).filter(Boolean);
const r2 = (n) => Math.round(n * 1000) / 1000;

const FONT = {
  plain: `"Segoe UI Variable Display","Segoe UI",Inter,"Noto Sans","Nirmala UI",sans-serif`,
  tall: `Bahnschrift,"Oswald","Inter Display","Segoe UI","Noto Sans","Nirmala UI",sans-serif`,
  book: `"Palatino Linotype",Palatino,Georgia,"Noto Serif","Nirmala UI",serif`,
  type: `"Cascadia Mono",Consolas,"JetBrains Mono","Noto Sans Mono",monospace`,
};
const OUT = 'cubic-bezier(.16,1,.3,1)'; // quick, then settles
const IN = 'cubic-bezier(.7,0,.84,0)';

// What a style is given: the words, the length `d` in seconds and `px` for sizes. The letters of a
// `bare` one stand on the picture itself.
const STYLES = {
  cinematic: {
    about: 'film title: wide thin letters come out of a blur, a line opens under them; sub below',
    font: FONT.plain,
    bare: true,
    draw: ({ lines, sub, px, d, wide }) => {
      const i = Math.min(1.4, d * 0.35);
      return {
        css: `.t{font-weight:300;font-size:${px(118)};letter-spacing:${wide('.3em')};margin-right:-${wide('.3em')};text-transform:uppercase;line-height:1.35;text-align:center;animation:drift ${d}s linear both}
.t>div{animation:soft ${i}s ${OUT} both,fade ${r2(Math.min(0.7, d * 0.2))}s ease-in ${r2(d - Math.min(0.7, d * 0.2))}s forwards}
.line{height:${px(2)};width:${px(520)};margin:${px(34)} auto 0;background:linear-gradient(90deg,transparent,var(--a),transparent);animation:open ${i}s ${OUT} ${r2(i * 0.45)}s both,fade .4s ease-in ${r2(d - 0.45)}s forwards}
.s{font-size:${px(34)};letter-spacing:${wide('.42em')};margin-right:-${wide('.42em')};text-transform:uppercase;font-weight:400;opacity:.86;margin-top:${px(34)};text-align:center;animation:soft ${i}s ${OUT} ${r2(i * 0.6)}s both,fade .4s ease-in ${r2(d - 0.45)}s forwards}
@keyframes drift{from{transform:scale(1)}to{transform:scale(1.055)}}@keyframes soft{from{opacity:0;filter:blur(${px(18)})}to{opacity:1;filter:none}}@keyframes open{from{transform:scaleX(0);opacity:0}}`,
        html: `<div><div class="t" data-fit=".84">${lines.map((l) => `<div>${esc(l)}</div>`).join('')}</div><div class="line"></div>${sub ? `<div class="s" data-fit=".8">${esc(sub)}</div>` : ''}</div>`,
      };
    },
  },
  slam: {
    about: 'trailer words: each part of text ("ONE STAGE | TWO STORIES") hits the screen in turn',
    font: FONT.tall,
    draw: ({ lines, px, d }) => {
      const each = d / lines.length;
      const hit = Math.min(0.34, each * 0.4);
      return {
        css: `.w{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;visibility:hidden}
.w>div{font-weight:800;font-stretch:80%;font-size:${px(250)};line-height:1;text-transform:uppercase;text-align:center;text-shadow:0 ${px(4)} ${px(14)} rgba(0,0,0,.4)}
@keyframes on{0%{visibility:hidden}.01%,99.9%{visibility:visible}100%{visibility:hidden}}
@keyframes hit{0%{transform:scale(2.7);opacity:0}55%{opacity:.9}100%{transform:scale(1)}}
@keyframes push{from{scale:1}to{scale:1.06}}
@keyframes shake{0%,100%{translate:0 0}15%{translate:${px(-14)} ${px(9)}}35%{translate:${px(11)} ${px(-8)}}55%{translate:${px(-7)} ${px(5)}}75%{translate:${px(4)} ${px(-3)}}}
@keyframes flash{0%{opacity:.5}100%{opacity:0}}
.f{position:absolute;inset:0;background:var(--c);opacity:0}`,
        html: lines
          .map((l, n) => {
            const at = r2(n * each);
            const last = n === lines.length - 1;
            return `<div class="w" style="animation:on ${r2(each)}s linear ${at}s ${last ? 'both' : ''}"><div data-fit=".88" style="${n % 2 ? 'color:var(--a);' : ''}animation:hit ${r2(hit)}s cubic-bezier(.5,0,.9,.4) ${at}s both,shake .3s linear ${r2(at + hit)}s,push ${r2(each)}s linear ${at}s both${last ? `,fade .25s ease-in ${r2(d - 0.28)}s forwards` : ''}">${esc(l)}</div></div><div class="f" style="animation:flash .22s ease-out ${r2(at + hit)}s"></div>`;
          })
          .join(''),
      };
    },
  },
  rise: {
    about: 'headline: words rise one after the other from behind an edge; sub below',
    font: FONT.plain,
    bare: true,
    draw: ({ lines, sub, px, d, side }) => {
      let n = 0;
      const step = Math.min(0.09, (d * 0.3) / Math.max(1, words(lines.join(' ')).length));
      const up = (w, cls = '') => `<span class="m"><span class="${cls}" style="animation:up .8s ${OUT} ${r2(n * step)}s both,away .4s ${IN} ${r2(d - 0.55 + Math.min(0.15, n++ * 0.02))}s forwards">${esc(w)}</span></span>`;
      return {
        css: `.t{font-weight:750;font-size:${px(136)};line-height:1.12;letter-spacing:-.02em;text-align:${side};text-wrap:balance;filter:var(--drop)}.t>div{white-space:nowrap}
.s{font-size:${px(44)};font-weight:400;opacity:.85;margin-top:${px(22)};text-align:${side}}.m{display:inline-block;overflow:hidden;vertical-align:top;padding:0 .05em .14em;margin:0 -.05em -.14em;text-shadow:none}.m>span{display:inline-block}
@keyframes up{from{transform:translateY(112%) rotate(4deg)}to{transform:none}}@keyframes away{to{transform:translateY(-112%)}}`,
        html: `<div data-fit=".86" class="t">${lines.map((l) => `<div>${words(l).map((w) => up(w)).join(' ')}</div>`).join('')}${sub ? `<div class="s">${words(sub).map((w) => up(w)).join(' ')}</div>` : ''}</div>`,
      };
    },
  },
  words: {
    about: 'captions: a few words at a time, the spoken one lit up; good for speech and reels',
    font: FONT.plain,
    place: 'bottom',
    draw: ({ lines, px, d }) => {
      const groups = [];
      for (const l of lines) {
        let g = [];
        for (const w of words(l)) {
          if (g.length && (g.length === 5 || g.join(' ').length + w.length > 24)) groups.push(g), (g = []);
          g.push(w);
        }
        if (g.length) groups.push(g);
      }
      const weight = (w) => 2 + letters(w).length;
      const total = groups.flat().reduce((n, w) => n + weight(w), 0);
      let t = 0;
      return {
        css: `.g{position:absolute;left:0;right:0;bottom:0;text-align:center;visibility:hidden;font-weight:800;font-size:${px(92)};line-height:1.25;white-space:nowrap}.box{position:relative;width:100%;height:${px(130)}}
.g span{display:inline-block;padding:0 .14em;border-radius:.16em;text-shadow:0 ${px(4)} ${px(22)} rgba(0,0,0,.7),0 0 ${px(3)} rgba(0,0,0,.8)}
@keyframes on{0%{visibility:hidden}.01%,99.9%{visibility:visible}100%{visibility:hidden}}@keyframes pop{0%{transform:scale(.6) translateY(.25em);opacity:0}60%{transform:scale(1.08)}100%{transform:none;opacity:1}}
@keyframes lit{0%,99.9%{background:var(--a);color:#111;text-shadow:none}100%{background:transparent;color:var(--c)}}`,
        html: `<div class="box">${groups
          .map((g) => {
            const from = t;
            const spans = g.map((w) => {
              const at = t;
              t += (weight(w) / total) * d;
              return `<span style="animation:pop .2s ease-out ${r2(at)}s both,lit ${r2(t - at)}s linear ${r2(at)}s">${esc(w)}</span>`;
            });
            return `<div class="g" data-fit=".9" style="animation:on ${r2(t - from)}s linear ${r2(from)}s">${spans.join(' ')}</div>`;
          })
          .join('')}</div>`,
      };
    },
  },
  typewriter: {
    about: 'text typed letter by letter with a cursor',
    font: FONT.type,
    bare: true,
    draw: ({ lines, px, d, side }) => {
      const all = lines.map(letters);
      const count = all.flat().length;
      const step = Math.min(0.07, (d * 0.6) / Math.max(1, count));
      let n = 0;
      return {
        css: `.t{font-size:${px(76)};font-weight:500;line-height:1.4;text-align:${side};white-space:pre;animation:fade .3s ease-in ${r2(d - 0.32)}s forwards}.t i{font-style:normal;position:relative;opacity:0}
.t i::after{content:"";position:absolute;left:100%;top:.12em;width:.09em;height:1.05em;margin-left:.06em;background:var(--a);opacity:0;animation:inherit;animation-name:cur}
.t i.z::after{animation:blink 1s steps(1) infinite;animation-delay:inherit}
@keyframes key{to{opacity:1}}@keyframes cur{0%,99%{opacity:1}100%{opacity:0}}@keyframes blink{0%,49%{opacity:1}50%,100%{opacity:0}}`,
        html: `<div class="t" data-fit=".86">${all.map((l) => `<div>${l.map((c) => `<i${n === count - 1 ? ' class="z"' : ''} style="animation:key ${r2(step)}s steps(1,start) ${r2(0.25 + n++ * step)}s forwards">${esc(c)}</i>`).join('')}</div>`).join('')}</div>`,
      };
    },
  },
  glitch: {
    about: 'title that breaks up in coloured slices when it comes, goes and once in between',
    font: FONT.tall,
    bare: true,
    draw: ({ lines, sub, px, d }) => {
      const t = esc(lines.join(' '));
      const bursts = [0, r2(d * 0.55), r2(d - 0.4)];
      const slice = (dir, n) => bursts.map((b, k) => `${k % 2 ? 'cutB' : 'cutA'} .4s steps(1) ${r2(b + n * 0.03)}s`).join(',') + `,off${dir} .2s steps(3) ${r2(d * 0.55)}s 2`;
      return {
        css: `.t{position:relative;font-weight:800;font-size:${px(190)};line-height:1.05;text-transform:uppercase;letter-spacing:.01em;white-space:nowrap;animation:come .36s steps(4) both,gone .3s steps(3) ${r2(d - 0.3)}s forwards}
.t::before,.t::after{content:attr(data-t);position:absolute;inset:0;opacity:0;mix-blend-mode:screen;text-shadow:none}.t::before{color:#ff2255;animation:${slice('L', 0)}}.t::after{color:#22e0ff;animation:${slice('R', 1)}}
.s{font-size:${px(40)};letter-spacing:.3em;margin-right:-.3em;text-transform:uppercase;text-align:center;margin-top:${px(20)};animation:come .3s steps(3) .35s both,gone .3s steps(3) ${r2(d - 0.35)}s forwards}
@keyframes come{0%{opacity:0;transform:translateX(${px(-60)}) skewX(20deg)}30%{opacity:1;transform:translateX(${px(34)}) skewX(-12deg)}60%{opacity:.4;transform:translateX(${px(-12)})}100%{opacity:1;transform:none}}@keyframes gone{0%{opacity:1}40%{opacity:.5;transform:translateX(${px(40)}) skewX(-16deg)}100%{opacity:0;transform:translateX(${px(-80)})}}
@keyframes cutA{0%{opacity:.9;clip-path:inset(8% 0 72% 0);transform:translate(${px(-22)},0)}20%{clip-path:inset(62% 0 12% 0);transform:translate(${px(18)},0)}40%{clip-path:inset(34% 0 44% 0);transform:translate(${px(-30)},0)}60%{clip-path:inset(80% 0 4% 0);transform:translate(${px(14)},0)}80%{opacity:.9;clip-path:inset(0 0 0 0);transform:translate(${px(-6)},0)}100%{opacity:0}}
@keyframes cutB{0%{opacity:.9;clip-path:inset(50% 0 30% 0);transform:translate(${px(26)},0)}25%{clip-path:inset(12% 0 66% 0);transform:translate(${px(-20)},0)}50%{clip-path:inset(72% 0 10% 0);transform:translate(${px(30)},0)}75%{opacity:.9;clip-path:inset(0 0 0 0);transform:translate(${px(7)},0)}100%{opacity:0}}
@keyframes offL{0%{opacity:.7}100%{opacity:0}}@keyframes offR{0%{opacity:.7}100%{opacity:0}}`,
        html: `<div><div class="t" data-t="${t}" data-fit=".86">${t}</div>${sub ? `<div class="s">${esc(sub)}</div>` : ''}</div>`,
      };
    },
  },
  'lower-third': {
    about: 'name (text) and role (sub) at the lower left, on a panel behind a coloured bar',
    font: FONT.plain,
    place: 'bottom left',
    draw: ({ lines, sub, px, d }) => ({
      css: `.p{position:relative;overflow:hidden;padding:${px(24)} ${px(54)} ${px(26)} ${px(44)};background:rgba(12,14,18,.82);animation:wipe .6s ${OUT} .12s both,unwipe .45s ${IN} ${r2(d - 0.5)}s forwards}
.b{position:absolute;left:0;top:0;bottom:0;width:${px(12)};background:var(--a)}.w{position:relative}.k{position:absolute;left:0;top:0;bottom:0;width:${px(12)};background:var(--a);animation:grow .35s ${OUT} both,shrink .25s ${IN} ${r2(d - 0.27)}s forwards}
.n{font-size:${px(60)};font-weight:700;line-height:1.15;letter-spacing:-.01em;white-space:nowrap;animation:slide .7s ${OUT} .25s both}.r{font-size:${px(34)};font-weight:400;opacity:.85;margin-top:${px(4)};white-space:nowrap;animation:slide .7s ${OUT} .35s both}
@keyframes wipe{from{clip-path:inset(0 100% 0 0)}to{clip-path:inset(0 0 0 0)}}@keyframes unwipe{to{clip-path:inset(0 100% 0 0)}}@keyframes grow{from{transform:scaleY(0)}}@keyframes shrink{to{transform:scaleY(0)}}@keyframes slide{from{transform:translateX(${px(-50)});opacity:0}}`,
      html: `<div class="w"><div class="p"><div class="n" data-fit=".6">${esc(lines.join(' '))}</div>${sub ? `<div class="r" data-fit=".6">${esc(sub)}</div>` : ''}</div><div class="k"></div></div>`,
    }),
  },
  counter: {
    about: 'a number counting up to text ("₹12,500", "98%"); sub is what it counts',
    font: FONT.plain,
    bare: true,
    draw: ({ lines, sub, px, d }) => {
      const t = lines.join(' ');
      const m = /-?[\d][\d.,\s]*\d|\d/.exec(t) || refuse('counter needs a number in text, such as "12,500" or "98%".');
      const raw = m[0];
      const last = /[.,](\d+)$/.exec(raw);
      const several = (raw.match(/[.,\s]/g) || []).length > 1;
      // "12,500" and "12,50,000" are whole numbers, "98.6" and "1.250,50" are not.
      const part = last && !(last[1].length === 3 && (several || raw.at(-4) === ',')) ? last[1] : '';
      const digits = part.length;
      const value = Number(raw.slice(0, raw.length - (digits ? digits + 1 : 0)).replace(/[.,\s]/g, '') + (digits ? `.${part}` : ''));
      const indian = /\d{1,2},\d{2},\d{3}/.test(raw);
      const grouped = /\d[.,\s]\d{3}/.test(raw);
      const run = Math.min(d * 0.65, 2.4);
      return {
        css: `.t{font-size:${px(250)};font-weight:800;letter-spacing:-.03em;line-height:1;text-align:center;font-variant-numeric:tabular-nums;white-space:nowrap;animation:grow ${r2(run)}s ${OUT} both,fade .3s ease-in ${r2(d - 0.32)}s forwards}.u{color:var(--a)}
.s{font-size:${px(46)};font-weight:500;text-align:center;opacity:.9;margin-top:${px(20)};animation:slide .7s ${OUT} .3s both,fade .3s ease-in ${r2(d - 0.32)}s forwards}
@keyframes grow{from{transform:scale(.8);opacity:0}30%{opacity:1}to{transform:none}}@keyframes slide{from{transform:translateY(${px(40)});opacity:0}}`,
        html: `<div><div class="t" data-fit=".86">${esc(t.slice(0, m.index))}<span id="n">${esc(raw)}</span><span class="u">${esc(t.slice(m.index + raw.length))}</span></div>${sub ? `<div class="s">${esc(sub)}</div>` : ''}</div>`,
        js: `const F=new Intl.NumberFormat(${JSON.stringify(indian ? 'en-IN' : 'en-US')},{minimumFractionDigits:${digits},maximumFractionDigits:${digits},useGrouping:${grouped}});const N=document.getElementById('n');window.seek=t=>{const p=Math.min(1,t/${r2(run)});const v=F.format(${value}*(1-Math.pow(1-p,4)));if(N.textContent!==v)N.textContent=v}`,
      };
    },
  },
  list: {
    about: 'heading (text) and up to 7 items that come in one by one',
    font: FONT.plain,
    bare: true,
    place: 'left',
    draw: ({ lines, sub, items, px, d }) => {
      if (!items.length) refuse('list needs items: ["…", "…"].');
      const step = Math.min(0.55, (d * 0.6) / items.length);
      return {
        css: `.h{font-size:${px(74)};font-weight:750;letter-spacing:-.015em;margin-bottom:${px(34)};animation:slide .7s ${OUT} both}.q{animation:fade .35s ease-in ${r2(d - 0.38)}s forwards}
.i{display:flex;align-items:center;gap:${px(30)};font-size:${px(50)};font-weight:450;margin:${px(20)} 0;white-space:nowrap}.i b{flex:none;width:${px(18)};height:${px(18)};background:var(--a);border-radius:${px(4)}}
@keyframes slide{from{transform:translateX(${px(-70)});opacity:0}}@keyframes dot{from{transform:scale(0) rotate(-90deg)}}`,
        html: `<div class="q" data-fit=".8">${lines.length ? `<div class="h">${esc(lines.join(' '))}</div>` : ''}${items.slice(0, 7).map((x, n) => { const at = r2(0.3 + n * step); return `<div class="i"><b style="animation:dot .4s ${OUT} ${at}s both"></b><span style="animation:slide .6s ${OUT} ${at}s both">${esc(x)}</span></div>`; }).join('')}${sub ? `<div class="i" style="opacity:.7">${esc(sub)}</div>` : ''}</div>`,
      };
    },
  },
  quote: {
    about: 'a quotation in book letters, word by word; sub is who said it',
    font: FONT.book,
    bare: true,
    draw: ({ lines, sub, px, d }) => {
      const all = words(lines.join(' '));
      const step = Math.min(0.12, (d * 0.45) / all.length);
      return {
        css: `.q{position:relative;width:min(78vw,${px(1300)});animation:fade .4s ease-in ${r2(d - 0.42)}s forwards}.o{position:absolute;left:${px(-128)};top:${px(-58)};font-size:${px(260)};line-height:1;color:var(--a);animation:pop .8s ${OUT} both}
.t{position:relative;font-size:${px(all.length > 28 ? 54 : all.length > 16 ? 66 : 80)};line-height:1.35;font-style:italic;text-wrap:balance}.t span{display:inline-block;animation:soft .7s ease-out both}
.s{font-size:${px(36)};margin-top:${px(36)};letter-spacing:.04em;animation:soft .7s ease-out ${r2(0.3 + all.length * step)}s both}.s::before{content:"";display:inline-block;width:${px(60)};height:${px(3)};background:var(--a);vertical-align:middle;margin-right:${px(22)}}
@keyframes soft{from{opacity:0;filter:blur(${px(8)});transform:translateY(${px(14)})}}@keyframes pop{from{opacity:0;transform:scale(.5)}}`,
        html: `<div class="q"><div class="o">\u201c</div><div class="t">${all.map((w, n) => `<span style="animation-delay:${r2(0.2 + n * step)}s">${esc(w)}</span>`).join(' ')}</div>${sub ? `<div class="s">${esc(sub)}</div>` : ''}</div>`,
      };
    },
  },
  callout: {
    about: 'a ring at x, y (% of the frame), and a line from it to a label (text, sub)',
    font: FONT.plain,
    draw: ({ lines, sub, px, u, d, W, H, a }) => {
      const x = ((a.x ?? 50) / 100) * W;
      const y = ((a.y ?? 50) / 100) * H;
      const right = x < W / 2;
      const down = y < H * 0.3;
      const ex = x + (right ? 1 : -1) * 190 * u;
      const ey = y + (down ? 1 : -1) * 150 * u;
      const lx = ex + (right ? 1 : -1) * 70 * u;
      const ring = 34 * u;
      const long = Math.hypot(ex - x, ey - y) + 70 * u;
      return {
        css: `svg{position:absolute;inset:0;overflow:visible;animation:fade .3s ease-in ${r2(d - 0.32)}s forwards}.r{fill:none;stroke:var(--a);stroke-width:${r2(5 * u)};transform-origin:${r2(x)}px ${r2(y)}px;animation:pop .5s ${OUT} both}.e{fill:none;stroke:var(--a);stroke-width:${r2(3 * u)};opacity:0;transform-origin:${r2(x)}px ${r2(y)}px;animation:echo 1.6s ease-out .4s infinite}
.l{fill:none;stroke:var(--c);stroke-width:${r2(4 * u)};stroke-dasharray:${r2(long)};animation:draw .5s ${OUT} .25s both}
.t{position:absolute;top:${r2(ey)}px;${right ? `left:${r2(lx + 18 * u)}px` : `right:${r2(W - lx + 18 * u)}px;text-align:right`};transform:translateY(-50%);animation:fade .3s ease-in ${r2(d - 0.32)}s forwards}.t>div{animation:slide .6s ${OUT} .5s both;text-shadow:0 ${px(3)} ${px(18)} rgba(0,0,0,.65)}.n{font-size:${px(54)};font-weight:700;line-height:1.15;white-space:nowrap}.s{font-size:${px(32)};opacity:.88;margin-top:${px(4)}}
@keyframes pop{from{transform:scale(0)}}@keyframes echo{0%{opacity:.8;transform:scale(1)}100%{opacity:0;transform:scale(2.4)}}@keyframes draw{from{stroke-dashoffset:${r2(long)}}to{stroke-dashoffset:0}}@keyframes slide{from{opacity:0;transform:translateX(${px(right ? -40 : 40)})}}`,
        html: `<svg width="${W}" height="${H}"><circle class="e" cx="${r2(x)}" cy="${r2(y)}" r="${r2(ring)}"/><circle class="r" cx="${r2(x)}" cy="${r2(y)}" r="${r2(ring)}"/><path class="l" d="M${r2(x + ((ex - x) / Math.hypot(ex - x, ey - y)) * ring)} ${r2(y + ((ey - y) / Math.hypot(ex - x, ey - y)) * ring)}L${r2(ex)} ${r2(ey)}L${r2(lx)} ${r2(ey)}"/></svg><div class="t"><div><div class="n">${esc(lines.join(' '))}</div>${sub ? `<div class="s">${esc(sub)}</div>` : ''}</div></div>`,
      };
    },
  },
  bars: {
    about: 'bar chart from items such as "Kolkata: 82%"; text is the heading',
    font: FONT.plain,
    bare: true,
    draw: ({ lines, sub, items, px, d }) => {
      const rows = items.slice(0, 7).map((x) => {
        const m = /^(.*?)\s*[:=]\s*(\D*?)(-?[\d][\d.,]*)(.*)$/.exec(x) || refuse(`bars needs items such as "Kolkata: 82%", not "${x}".`);
        return { name: m[1], shown: m[2] + m[3] + m[4], value: Math.max(0, Number(m[3].replace(/,/g, ''))), percent: /%/.test(m[4]) };
      });
      if (!rows.length) refuse('bars needs items such as ["Kolkata: 82%", "Dhaka: 74%"].');
      const top = rows.every((r) => r.percent && r.value <= 100) ? 100 : Math.max(...rows.map((r) => r.value)) || 1;
      const best = Math.max(...rows.map((r) => r.value));
      return {
        css: `.c{width:min(80vw,${px(1360)});animation:fade .35s ease-in ${r2(d - 0.38)}s forwards}.h{font-size:${px(66)};font-weight:750;letter-spacing:-.015em;margin-bottom:${px(40)};animation:slide .7s ${OUT} both}
.b{margin:${px(26)} 0}.l{display:flex;justify-content:space-between;font-size:${px(38)};font-weight:550;margin-bottom:${px(10)};animation:slide .6s ${OUT} both}.g{height:${px(30)};border-radius:${px(6)};background:rgba(255,255,255,.14);overflow:hidden}.g>div{height:100%;border-radius:${px(6)};background:var(--c);transform-origin:0 50%;animation:grow 1s ${OUT} both}.g>div.x{background:var(--a)}
.s{font-size:${px(30)};opacity:.7;margin-top:${px(34)}}@keyframes grow{from{transform:scaleX(0)}}@keyframes slide{from{opacity:0;transform:translateY(${px(24)})}}`,
        html: `<div class="c">${lines.length ? `<div class="h">${esc(lines.join(' '))}</div>` : ''}${rows.map((r, n) => `<div class="b"><div class="l" style="animation-delay:${r2(0.2 + n * 0.12)}s"><span>${esc(r.name)}</span><span>${esc(r.shown)}</span></div><div class="g"><div class="${r.value === best ? 'x' : ''}" style="width:${r2((r.value / top) * 100)}%;animation-delay:${r2(0.3 + n * 0.12)}s"></div></div></div>`).join('')}${sub ? `<div class="s">${esc(sub)}</div>` : ''}</div>`,
      };
    },
  },
  'end-card': {
    about: 'last picture: name (text), call to action (sub) in a pill, items as small lines; has its own background',
    font: FONT.plain,
    background: 'radial-gradient(120% 90% at 50% 40%,#23262f 0%,#0b0c10 70%)',
    draw: ({ lines, sub, items, px }) => ({
      css: `.w{text-align:center;animation:drift 12s linear both}.t{font-size:${px(168)};font-weight:800;letter-spacing:-.03em;line-height:1.05;animation:soft .9s ${OUT} both}
.s{display:inline-block;margin-top:${px(48)};padding:${px(20)} ${px(52)};border-radius:99em;background:var(--a);color:#111;font-size:${px(46)};font-weight:700;animation:pop .6s cubic-bezier(.34,1.56,.64,1) .5s both}
.i{font-size:${px(36)};opacity:.8;margin-top:${px(18)};animation:soft .7s ${OUT} both}.i:first-of-type{margin-top:${px(44)}}
@keyframes soft{from{opacity:0;transform:translateY(${px(46)});filter:blur(${px(10)})}}@keyframes pop{from{opacity:0;transform:scale(.6)}}@keyframes drift{from{transform:scale(1)}to{transform:scale(1.05)}}`,
      html: `<div class="w"><div class="t" data-fit=".84">${lines.map(esc).join('<br>')}</div>${sub ? `<div class="s">${esc(sub)}</div>` : ''}${items.slice(0, 4).map((x, n) => `<div class="i" style="animation-delay:${r2(0.75 + n * 0.12)}s">${esc(x)}</div>`).join('')}</div>`,
    }),
  },
  sweep: {
    about: 'transition: slanted colours sweep over the whole frame and cover it halfway; put its middle on a cut, 1 s long',
    font: FONT.plain,
    draw: ({ lines, px, d }) => {
      const part = (c, n) => `<div class="p" style="background:${c};animation-delay:${r2(n * d * 0.09)}s;z-index:${n}"></div>`;
      return {
        css: `.p{position:absolute;top:-5%;bottom:-5%;left:-30%;width:160%;transform:translateX(-115%) skewX(-14deg);animation:over ${r2(d * 0.82)}s cubic-bezier(.75,0,.25,1) both}.t{position:absolute;inset:0;z-index:9;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:${px(180)};text-transform:uppercase;color:#111;clip-path:inset(0 100% 0 0);animation:show ${r2(d)}s linear both}
@keyframes over{0%{transform:translateX(-115%) skewX(-14deg)}45%,55%{transform:translateX(0) skewX(-14deg)}100%{transform:translateX(115%) skewX(-14deg)}}@keyframes show{0%,38%{clip-path:inset(0 100% 0 0)}48%,56%{clip-path:inset(0 0 0 0)}68%,100%{clip-path:inset(0 0 0 100%)}}`,
        html: `${part('#101216', 0)}${part('var(--c)', 1)}${part('var(--a)', 2)}${lines.length ? `<div class="t">${esc(lines.join(' '))}</div>` : ''}`,
      };
    },
  },
};

export const STYLE_NAMES = Object.keys(STYLES);
export const STYLE_LIST = STYLE_NAMES.map((n) => `${n} \u2013 ${STYLES[n].about}`).join('\n');

/** How long a style wants to be seen, in seconds, if nobody says. */
export function lengthOf(a) {
  const n = words(a.text).length;
  const items = Array.isArray(a.items) ? a.items.length : split(a.items).length;
  const by = { slam: 1.1 * split(a.text).length, words: Math.max(1, 0.36 * n), typewriter: 1.5 + letters(String(a.text ?? '')).length * 0.09, quote: 2.5 + n * 0.3, list: 2 + items, bars: 3 + items * 0.5, cinematic: 5, 'lower-third': 5, 'end-card': 5, glitch: 3, sweep: 1 };
  return Math.round((by[a.style] ?? 4) * 10) / 10;
}

const colour = (c, other) => (c && /^[\w#(),.%\s/-]{2,60}$/.test(c) ? c : other);

function isDark(c) {
  const hex = /^#([\da-f]{3,8})$/i.exec(c.trim())?.[1];
  let parts = /^(black|dark|navy|maroon)/i.test(c) ? [0, 0, 0] : [255, 255, 255];
  if (hex) parts = (hex.length < 6 ? [...hex].map((x) => x + x) : hex.match(/../g)).map((x) => parseInt(x, 16));
  else if (/^rgb/i.test(c)) parts = (c.match(/[\d.]+/g) || []).map(Number);
  const [r, g, b] = parts;
  return 0.3 * r + 0.59 * g + 0.11 * b < 90;
}

// A soft shade behind the letters, dark under light ones and light under dark ones, so that they can
// be read on a bright sky as well as at night.
function shade(c, px) {
  const k = isDark(c) ? '255,255,255' : '0,0,0';
  return `;text-shadow:0 0 ${px(3)} rgba(${k},.5),0 0 ${px(14)} rgba(${k},.5),0 ${px(2)} ${px(48)} rgba(${k},.6);--drop:drop-shadow(0 ${px(1)} ${px(13)} rgba(${k},.65))`;
}

/** The page for a style, drawn for a frame of W x H pixels and `d` seconds. */
export function styled(a, W, H, d) {
  const s = STYLES[a.style] || refuse(`There is no style "${a.style}". Styles: ${STYLE_NAMES.join(', ')}.`);
  const lines = split(a.text);
  const items = (Array.isArray(a.items) ? a.items : split(a.items)).map(String).filter(Boolean);
  if (!lines.length && !['sweep', 'list', 'bars'].includes(a.style)) refuse(`The style ${a.style} needs text.`);
  const u = Math.min(W / 1920, H / 1080) * (W < H ? 1.5 : 1);
  const px = (n) => `${r2(n * u)}px`;
  const where = String(a.position || s.place || 'center');
  const side = /left/.test(where) ? 'left' : /right/.test(where) ? 'right' : 'center';
  const upright = /top|upper/.test(where) ? 'flex-start' : /bottom|lower/.test(where) ? 'flex-end' : 'center';
  const plain = [a.text, a.sub].some((t) => joined(String(t ?? '')));
  const p = s.draw({ a, lines, sub: a.sub, items, px, u, W, H, d: Math.max(0.5, d), side, wide: (v) => (plain ? '0em' : v) });
  const font = a.font ? `"${String(a.font).replace(/["\\<>;{}]/g, '')}",${s.font}` : s.font;
  const back = colour(a.background) || s.background || 'transparent';
  const c = colour(a.color, '#fff');
  const lit = s.bare && back === 'transparent' ? shade(c, px) : '';
  // Black under a gradient that lets nothing through says that the whole frame is covered.
  const under = /gradient/.test(back) && !/transparent|rgba|hsla|\/|#(?:[\da-f]{4}|[\da-f]{8})\b/i.test(back) ? ';background-color:#000' : '';
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(a.style)}</title><style>
*{box-sizing:border-box}html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden}
body{background:${back}${under};--c:${c};--a:${colour(a.accent, '#ffc83d')};color:var(--c)${lit};font-family:${font};-webkit-font-smoothing:antialiased;text-rendering:geometricPrecision}
.stage{position:absolute;inset:0;padding:${r2(H * 0.09)}px ${r2(W * 0.06)}px;display:flex;align-items:${upright};justify-content:${side === 'left' ? 'flex-start' : side === 'right' ? 'flex-end' : 'center'}}
@keyframes fade{to{opacity:0}}
${p.css}
</style></head><body><div class="stage">${p.html}</div><script>
for(const e of document.querySelectorAll('[data-fit]')){e.style.cssText+=';width:max-content;flex:none';const z=innerWidth*e.dataset.fit/e.offsetWidth;e.style.width='';if(z<1)e.style.zoom=z}
${p.js || ''}</script></body></html>`;
}
