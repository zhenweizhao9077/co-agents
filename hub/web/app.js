'use strict';

/* =========================================================================
   1. Lucide Vector Icons & Procedural Pixel-Art Office Engine
   ========================================================================= */
const glyphs = {
  'building-2': '<path d="M10 12h4"/><path d="M10 8h4"/><path d="M14 21v-3a2 2 0 0 0-4 0v3"/><path d="M6 10H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-2"/><path d="M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16"/>',
  'armchair': '<path d="M19 9V6a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v3"/><path d="M3 16a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5a2 2 0 0 0-4 0v1.5a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5V11a2 2 0 0 0-4 0z"/><path d="M5 18v2"/><path d="M19 18v2"/>',
  'trash-2': '<path d="M10 11v6"/><path d="M14 11v6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  'chevrons-up': '<path d="m17 11-5-5-5 5"/><path d="m17 18-5-5-5 5"/>',
  'chevrons-down': '<path d="m7 6 5 5 5-5"/><path d="m7 13 5 5 5-5"/>',
  'rotate-cw': '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
  'rotate-ccw': '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
  'check': '<path d="M20 6 9 17l-5-5"/>',
  'check-check': '<path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/>',
  'plus': '<path d="M5 12h14"/><path d="M12 5v14"/>',
  'copy-plus': '<line x1="15" x2="15" y1="12" y2="18"/><line x1="12" x2="18" y1="15" y2="15"/><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  'git-merge': '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/>',
  'git-branch': '<path d="M15 6a9 9 0 0 0-9 9V3"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/>',
  'git-compare-arrows': '<circle cx="5" cy="6" r="3"/><path d="M12 6h5a2 2 0 0 1 2 2v7"/><path d="m15 9-3-3 3-3"/><circle cx="19" cy="18" r="3"/><path d="M12 18H7a2 2 0 0 1-2-2V9"/><path d="m9 15 3 3-3 3"/>',
  'sliders-horizontal': '<path d="M10 5H3"/><path d="M12 19H3"/><path d="M14 3v4"/><path d="M16 17v4"/><path d="M21 12h-9"/><path d="M21 19h-5"/><path d="M21 5h-7"/><path d="M8 10v4"/><path d="M8 12H3"/>',
  'settings': '<path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"/><circle cx="12" cy="12" r="3"/>',
  'search': '<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>',
  'messages-square': '<path d="M16 10a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 14.286V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/><path d="M20 9a2 2 0 0 1 2 2v10.286a.71.71 0 0 1-1.212.502l-2.202-2.202A2 2 0 0 0 17.172 19H10a2 2 0 0 1-2-2v-1"/>',
  'arrow-up': '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
  'arrow-right': '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  'arrow-up-right': '<path d="M7 7h10v10"/><path d="M7 17 17 7"/>',
  'arrow-left': '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  'arrow-right-left': '<path d="m16 3 4 4-4 4"/><path d="M20 7H4"/><path d="m8 21-4-4 4-4"/><path d="M4 17h16"/>',
  'repeat-2': '<path d="m2 9 3-3 3 3"/><path d="M13 18H7a2 2 0 0 1-2-2V6"/><path d="m22 15-3 3-3-3"/><path d="M11 6h6a2 2 0 0 1 2 2v10"/>',
  'x': '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  'chevron-right': '<path d="m9 18 6-6-6-6"/>',
  'chevron-left': '<path d="m15 18-6-6 6-6"/>',
  'circle-check': '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  'history': '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
  'folder': '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  'smartphone': '<rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/>',
  'workflow': '<rect width="8" height="8" x="3" y="3" rx="2"/><path d="M7 11v4a2 2 0 0 0 2 2h4"/><rect width="8" height="8" x="13" y="13" rx="2"/>',
  'sparkles': '<path d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"/><path d="M20 2v4"/><path d="M22 4h-4"/><circle cx="4" cy="20" r="2"/>',
  'bot': '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>',
  'pause': '<rect x="14" y="3" width="5" height="18" rx="1"/><rect x="5" y="3" width="5" height="18" rx="1"/>',
  'square': '<rect width="14" height="14" x="5" y="5" rx="2"/>',
  'play': '<path d="M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z"/>',
  'gauge': '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
  'ellipsis': '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  'bell': '<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/>',
  'zap': '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>',
  'pencil-line': '<path d="M13 21h8"/><path d="m15 5 4 4"/><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/>',
  'layers': '<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"/><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"/>',
  'refresh-cw': '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  'activity': '<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>',
  'paperclip': '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  'folder-open': '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>',
  'folder-plus': '<path d="M12 10v6"/><path d="M9 13h6"/><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  'monitor': '<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>',
  'alert-triangle': '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>'
};

function officeScale(n) { return [1, 1.75, 1.4, 1.1, 1, 1, 0.92, 0.85, 0.84][n] || 0.84; }
function officeCoords(n) {
  return [
    [],
    [[450, 441]],
    [[258, 408], [642, 408]],
    [[450, 285], [222, 495], [678, 495]],
    [[276, 270], [624, 270], [246, 495], [654, 495]],
    [[303, 270], [597, 270], [150, 495], [450, 495], [750, 495]],
    [[168, 270], [450, 270], [732, 270], [168, 495], [450, 495], [732, 495]],
    [[220, 265], [450, 265], [680, 265], [128, 495], [342, 495], [558, 495], [772, 495]],
    [[128, 265], [342, 265], [558, 265], [772, 265], [128, 495], [342, 495], [558, 495], [772, 495]]
  ][n] || [];
}

const SPRITE_CACHE = new Map();
function botIcon(a) {
  const key = `bot:${a}`;
  if (SPRITE_CACHE.has(key)) return SPRITE_CACHE.get(key);
  const svg = officeSprite(-1, [], 0, Number(a)).replace('<svg ', `<svg data-art-sig="${key}" `);
  SPRITE_CACHE.set(key, svg);
  return svg;
}

function botRoamerIcon(a, state = 'run') {
  const st = state || 'run';
  const key = `roam:${a}:${st}`;
  if (SPRITE_CACHE.has(key)) return SPRITE_CACHE.get(key);
  const svg = officeSprite(-2, [{ a: Number(a) || 0, s: st }], 0, Number(a)).replace('<svg ', `<svg data-art-sig="${key}" `);
  SPRITE_CACHE.set(key, svg);
  return svg;
}

function officeCatCoord(total, selected = -1) {
  if (total === 5) return [selected === 0 ? 154 : selected === 1 ? 146 : 150, 70];
  if (total === 4) return [150, 89];
  if (total === 3) return [150, 138];
  if (total === 2) return [150, 68];
  return [232, 125];
}

function officeLandmarks(total, selected = -1) {
  const [catX, catY] = officeCatCoord(total, selected);
  return [
    { id: 'cooler', x: 26, y: 108, face: -1, label: '饮水机', lines: ['起身走走，接杯温水润润嗓子💧', '站起来活动下筋骨，顺便续杯水🥤', '久坐伤腰，溜达去饮水机接口水~'] },
    { id: 'tank', x: 264, y: 74, face: 1, label: '热带鱼缸', lines: ['起身走走，数数鱼缸里有几条小鱼🐠', '看会儿热带鱼吐泡泡，放松下脑子🫧', '来鱼缸边发两秒呆，灵感马上来✨'] },
    { id: 'cat', x: catX - 15, y: catY + 6, face: 1, label: '橘猫小窝', lines: ['干完阶段活，起身撸一把办公室橘猫🐱', '去看看猫主子睡醒没~ 🐾', '摸摸小橘猫充充电，满血复活🧡'] },
    { id: 'sofa', x: 31, y: 77, face: -1, label: '休息区沙发', lines: ['起身走走，去沙发边伸个大懒腰🛋️', '离开工位喘口气，舒展下肩膀~', '中场溜达两步，保持清醒头脑🌿'] },
    { id: 'window', x: 196, y: 61, face: 1, label: '落地窗前', lines: ['起身站窗边远眺一下，护眼时间🌿', '看看窗外风景，换换脑子☁️', '伸个懒腰看眼窗外，继续保持好状态✨'] }
  ];
}

function officeArt(selected, seats = [{ a: 0, s: 'run' }], theme = 0, awayMask = 0) {
  const normSeats = seats.slice(0, 8);
  const t = Math.abs(Math.trunc(theme)) % 4 || 0;
  const mask = Math.max(0, Math.trunc(awayMask)) & 0xff;
  const sig = `room:${selected}:${t}:${mask}:${normSeats.map(s => `${s.a}-${s.s}`).join(',')}`;
  if (SPRITE_CACHE.has(sig)) return SPRITE_CACHE.get(sig);
  const svg = officeSprite(selected, normSeats, t, null, mask).replace('<svg ', `<svg data-art-sig="${sig}" `);
  if (SPRITE_CACHE.size > 320) {
    for (const k of SPRITE_CACHE.keys()) {
      if (!String(k).startsWith('bot:') && !String(k).startsWith('roam:')) {
        SPRITE_CACHE.delete(k);
        break;
      }
    }
  }
  SPRITE_CACHE.set(sig, svg);
  return svg;
}

function officeSprite(selected, seats, theme, portrait, awayMask = 0) {
  const isRoamer = selected === -2;
  const icon = portrait !== null && !isRoamer;
  const w = icon ? 32 : isRoamer ? 36 : 300;
  const h = icon ? 32 : isRoamer ? 64 : 180;
  const scale = icon ? 1 : isRoamer ? 2 : 3;
  const bgGrid = Array(w * h).fill(null), stack = [], alphaMix = new Map();
  let activeGrid = bgGrid;
  let X = 0, Y = 0, opacity = 1, Z = 1;
  const g = (x, y, fade = 1, z = 1) => { stack.push([X, Y, opacity, Z]); X += x * Z; Y += y * Z; opacity *= fade; Z *= z; };
  const end = () => { [X, Y, opacity, Z] = stack.pop(); };
  const mix = (a, b, k) => {
    if (!a) return b;
    const key = a + b + k;
    if (alphaMix.has(key)) return alphaMix.get(key);
    let value = '#';
    for (let n = 1; n <= 5; n += 2) value += Math.round(parseInt(a.slice(n, n + 2), 16) * (1 - k) + parseInt(b.slice(n, n + 2), 16) * k).toString(16).padStart(2, '0');
    alphaMix.set(key, value); return value;
  };
  const r = (x, y, width, height, c) => {
    const x0 = Math.max(0, Math.round(X + x * Z)), x1 = Math.min(w, Math.round(X + (x + width) * Z));
    const y0 = Math.max(0, Math.round(Y + y * Z)), y1 = Math.min(h, Math.round(Y + (y + height) * Z));
    if (x1 <= x0 || y1 <= y0) return;
    for (let j = y0; j < y1; j++) {
      const l = j * w + x0, u = j * w + x1;
      if (opacity === 1) activeGrid.fill(c, l, u);
      else for (let i = l; i < u; i++) activeGrid[i] = mix(activeGrid[i] || bgGrid[i], c, opacity);
    }
  };
  const gridToPaths = targetGrid => {
    const paths = new Map(), rects = Array(w).fill(null);
    for (let y = 0; y < h; y++) for (let x = 0; x < w;) {
      let x1 = x + 1, c = targetGrid[y * w + x]; while (x1 < w && targetGrid[y * w + x1] === c) x1++;
      if (c) {
        let prior = rects[x];
        if (prior && prior.color === c && prior.x1 === x1 && prior.y1 === y) prior.y1++;
        else {
          const item = { x, x1, y, y1: y + 1, color: c };
          if (!paths.has(c)) paths.set(c, []);
          paths.get(c).push(item); rects[x] = item;
        }
      }
      x = x1;
    }
    let out = '';
    for (const [c, spans] of paths) {
      out += '<path fill="' + c + '" d="';
      for (const { x, x1, y, y1 } of spans) out += 'M' + x + ' ' + y + 'H' + x1 + 'V' + y1 + 'H' + x + 'Z';
      out += '"/>';
    }
    return out;
  };
  const render = () => '<svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" viewBox="0 0 ' + (w * scale) + ' ' + (h * scale) + '" shape-rendering="crispEdges"><g transform="scale(' + scale + ')">' + gridToPaths(bgGrid) + '</g></svg>';
  const total = seats.length, night = theme === 3, pink = theme === 1, grove = theme === 2;
  const paint = (...options) => options[theme];
  const ink = '#253e47', deep = '#1e303e', mid = '#48636c', ice = '#fffdf1', linen = '#f7e5c4', oak = '#bc7150', nut = '#794c40', fern = paint('#1f7161', '#4c7671', '#237258', '#265269'), leaf = paint('#55af69', '#9ab563', '#65b056', '#4ba59e'), sun = '#ffe073', apricot = '#f89855', shade = paint('#bc7857', '#c57770', '#b2854b', '#473559'), sea = '#59bcc1';
  const b = (x, y, ww, hh, f, c = ink) => { r(x, y, ww, hh, c); r(x + 1, y + 1, ww - 2, hh - 2, f); };
  const round = (x, y, ww, hh, c, d = 2) => { r(x + d, y, ww - d * 2, hh, c); r(x, y + d, ww, hh - d * 2, c); if (d >= 2) r(x + 1, y + 1, ww - 2, hh - 2, c); };
  const step = (x, y, ww, hh, f, d = 2) => { round(x, y, ww, hh, ink, d); round(x + 1, y + 1, ww - 2, hh - 2, f, d - 1); };
  const star = (x, y, f = ice) => { r(x - 1, y, 3, 1, f); r(x, y - 1, 1, 3, f); };
  let seed = 781 + theme * 391;
  const rand = n => ((seed = seed * 16807 % 2147483647) % n);
  const colors = [
    ['#6a67d9', '#a39dff', '#393d93', '#8aeaff'],
    ['#2997d7', '#80e4ff', '#215795', '#77f8ff'],
    ['#995fc6', '#e1aeff', '#503484', '#f6acff'],
    ['#ef7246', '#ffb56e', '#ac4244', '#ffcd74'],
    ['#25ab86', '#93f2ba', '#147468', '#89ffca']
  ];
  function robot(id, headOnly = false, state) {
    const [base, light, dark, tint] = colors[id];
    if (!headOnly) {
      step(-13, -30, 26, 29, mid, 4); round(-11, -27, 22, 25, deep, 2);
      step(-9, -26, 18, 17, base, 3); r(-6, -24, 12, 14, dark); step(-6, -24, 12, 14, ice);
      b(-3, -21, 6, 3, base); r(-2, -20, 2, 1, tint);
      b(-5, -28, 10, 6, mid); r(-3, -26, 6, 2, deep);
    }
    if (id === 0) { r(-1, -47, 2, 6, ink); step(-3, -53, 6, 7, base); r(-1, -52, 2, 3, tint); r(-2, -51, 1, 1, ice); }
    if (id === 1) { for (let k of [-10, 7]) { b(k, -49, 4, 10, base); r(k + 1, -48, 2, 2, light); } }
    if (id === 2) { for (let k of [-1, 1]) { b(7 * k - 1, -48, 3, 7, mid); b(9 * k - 1, -49, 3, 3, light); step(10 * k - 2, -53, 5, 6, tint); r(10 * k - 1, -52, 2, 2, ice); } }
    if (id === 3) { r(-1, -47, 2, 6, ink); r(-1, -47, 7, 2, ink); step(4, -51, 6, 6, sun); r(5, -50, 2, 2, ice); }
    if (id === 4) { r(-1, -48, 2, 6, ink); step(-8, -51, 8, 5, leaf); step(0, -52, 7, 6, '#94d963'); r(-6, -50, 3, 1, '#ccfc77'); r(2, -51, 3, 1, '#ccfc77'); }
    round(-13, -45, 26, 23, ink, 4); round(-12, -44, 24, 21, dark, 3);
    round(-12, -44, 24, 19, base, 3); round(-11, -44, 22, 7, light, 2);
    r(-9, -44, 16, 1, ice); r(-10, -43, 5, 1, ice); r(7, -43, 3, 1, ice);
    round(-11, -41, 22, 16, '#d6e7e7', 3); round(-11, -41, 22, 14, ice, 3);
    round(-10, -40, 20, 13, ink, 3); round(-9, -39, 18, 11, deep, 2);
    r(-7, -39, 12, 1, mid); r(-8, -38, 3, 1, mid); r(-7, -38, 1, 1, '#7e9bab'); r(5, -28, 2, 1, mid);
    for (let k of [-15, 10]) { step(k, -38, 5, 11, dark); r(k + 1, -37, 3, 7, base); r(k + 1, -37, 3, 2, light); r(k + 1, -35, 1, 4, ice); r(k + 1, -32, 3, 1, light); }
    for (let k of [-6, 3]) {
      if (state === 'paused' || state === 'queued') { r(k - 1, -33, 5, 1, tint); }
      else if (id === 3 || state === 'done') { r(k, -35, 3, 2, tint); r(k - 1, -34, 1, 2, tint); r(k + 3, -34, 1, 2, tint); }
      else if (id === 2) { r(k - 1, -36, 5, 1, tint); r(k, -35, 3, 3, tint); r(k, -35, 2, 1, ice); }
      else { round(k, -36, 3, 6, tint, 1); r(k + 1, -35, 1, 3, ice); }
    }
    if (id !== 2) { r(-8, -31, 2, 1, '#f48f8a'); r(6, -31, 2, 1, '#f48f8a'); }
    r(-1, -31, 2, 1, tint); r(-2, -32, 1, 1, tint); r(1, -32, 1, 1, tint);
    if (id === 1 || id === 2) { r(12, -29, 2, 4, ink); r(6, -27, 7, 2, ink); b(3, -28, 5, 4, mid); r(4, -27, 2, 1, tint); }
    if (id === 4) { r(-7, -43, 4, 1, base); r(-6, -44, 2, 3, base); }
  }
  if (icon) {
    g(16, 54); robot(colors[portrait] ? portrait : 0, true); end(); return render();
  }
  if (isRoamer) {
    const rid = colors[portrait] ? portrait : 0;
    const [, light, dark, tint] = colors[rid];
    const base = colors[rid][0];
    const legLGrid = Array(w * h).fill(null);
    const legRGrid = Array(w * h).fill(null);
    const bodyGrid = Array(w * h).fill(null);
    g(18, 55);
    g(0, 0, 0.35); round(-10, 4, 20, 5, '#2b473f', 2); end();
    activeGrid = legLGrid;
    step(-8, -2, 6, 9, dark, 1); r(-7, 4, 4, 2, tint); r(-7, 0, 4, 2, base);
    activeGrid = legRGrid;
    step(2, -2, 6, 9, dark, 1); r(3, 4, 4, 2, tint); r(3, 0, 4, 2, base);
    activeGrid = bodyGrid;
    step(-16, -24, 5, 11, base, 1); r(-15, -17, 3, 2, light);
    step(11, -24, 5, 11, base, 1); r(12, -17, 3, 2, light);
    robot(rid, false, seats[0]?.s || 'run');
    end();
    return '<svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" viewBox="0 0 ' + (w * scale) + ' ' + (h * scale) + '" shape-rendering="crispEdges"><g transform="scale(' + scale + ')">'
      + '<g class="roam-shadow">' + gridToPaths(bgGrid) + '</g>'
      + '<g class="roam-leg roam-leg-l">' + gridToPaths(legLGrid) + '</g>'
      + '<g class="roam-leg roam-leg-r">' + gridToPaths(legRGrid) + '</g>'
      + '<g class="roam-torso">' + gridToPaths(bodyGrid) + '</g>'
      + '</g></svg>';
  }
  const actorGrids = seats.map(() => Array(w * h).fill(null));
  const actorOrigins = seats.map(() => [150, 110]);
  const catGrid = Array(w * h).fill(null);
  let catOrigin = [150, 100];
  const fgGrid = Array(w * h).fill(null);
  function plant(x, y, pot = linen, large = true) {
    g(x, y);
    const leaves = large ? ['....kkk.....', '...kglgk.kk.', 'kk.kgggkklgk', 'klgkdggkgllk', 'kllgdgkdggdk', '.kggddgdddk.', '..kddgklgkk.', '.kkdgkglglgk', 'klggddkdgggk', 'kggkdgkkddk.', 'kdk.dgk..k..', '.k..dgk.....'] : ['..kk.kk.', '.klgklgk', 'kkggdgdk', 'klgdddk.', '.kdggk..', '...dk...'];
    leaves.forEach((row, idx) => [...row].forEach((p, j) => { if (p !== '.') r(j - (large ? 6 : 4), idx - leaves.length - (large ? 8 : 5), 1, 1, { d: fern, l: '#b9e37c', g: leaf, k: ink }[p]); }));
    const ww = large ? 6 : 4, hh = large ? 9 : 6;
    step(-ww + 1, -hh + 1, ww * 2 - 2, hh - 1, pot);
    r(2 - ww, -hh + 2, 2, hh - 4, ice); r(ww - 4, -hh + 2, 2, hh - 4, '#ca8866');
    b(-ww, -hh, ww * 2, 3, pot);
    end();
  }
  const floor = paint(
    ['#d78e5d', '#f4c28b', '#f6c78d', '#f7c98e', '#f6bf85', '#f6c58b', '#ffdea1', '#ecb47e', '#fbd297'],
    ['#c47672', '#edaaa0', '#f6afa0', '#f9bc9c', '#f7b49f', '#fab5a1', '#ffdbc1', '#e8a198', '#fbc4a7'],
    ['#a48053', '#e4be82', '#e8ce99', '#dfc184', '#eaca92', '#eac28e', '#ffe1aa', '#dcb77a', '#efd299'],
    ['#554263', '#806492', '#896c95', '#786496', '#846b98', '#816690', '#aa89ac', '#73598b', '#9576a9']
  );
  r(0, 0, 300, 180, floor[0]);
  for (let idx = 0; idx < 16; idx++) {
    let y = 53 + 9 * idx;
    for (let x = (idx % 3) * 21 - 63; x < 300; x += 63) {
      r(x, y, 63, 9, floor[0]);
      r(x, y, 62, 8, floor[1 + rand(5)]);
      r(x + 1, y, 60, 1, floor[6]);
      for (let k = 0; k < 5; k++) r(x + rand(50), y + rand(6) + 2, rand(11) + 1, 1, floor[7 + k % 2]);
    }
  }
  for (let x of [53, 171]) {
    g(x, 54, night ? 0.20 : 0.37);
    for (let idx = 0; idx < 100; idx++) if (idx % 34 > 3) for (let j = 0; j < 3; j++) r(j * 27 + Math.floor(idx * paint(-0.51, 0.39, -0.26, 0.18)), idx, 24, 1, paint('#fff4ba', '#ffe896', '#fffacc', '#b5f6ff'));
    end();
  }
  const wall = paint(
    ['#c2e4cf', '#b1dac7', '#d2ebd2', '#638980', '#79a99d', '#e6f2cd', '#92b9a8'],
    ['#ffdbc6', '#efada7', '#f9c2bb', '#b55f73', '#e89893', '#ffedc6', '#d18791'],
    ['#bddb88', '#a0c379', '#cee99e', '#476d51', '#749d60', '#edf5af', '#82a775'],
    ['#54497c', '#4a406e', '#665a94', '#342852', '#403363', '#c594cb', '#413665']
  );
  r(0, 0, 300, 52, wall[0]);
  for (let x = 0; x < 302; x += 11) {
    if (pink) { for (let y = 3; y < 43; y += 10) { star(x, y, wall[1]); r(x + 5, y + 4, 1, 1, wall[1]); } }
    else if (night) { r(x, 0, 1, 46, wall[1]); for (let y = 3; y < 43; y += 6) r(x, y, 11, 1, wall[1]); }
    else { r(x, 0, 1, 46, wall[1]); r(x + 1, 0, 1, 46, wall[2]); }
  }
  r(0, 45, 300, 1, wall[3]); r(0, 46, 300, 4, wall[4]); r(0, 46, 300, 1, wall[5]); r(0, 50, 300, 2, ink); r(0, 52, 300, 2, floor[0]);
  function windowFrame(x) {
    g(x, 0);
    r(1, 4, 83, 42, wall[6]);
    b(0, 2, 82, 40, '#fff7da'); b(2, 4, 78, 36, '#8bdaed', mid);
    r(3, 11, 76, 17, '#a5e6f3'); r(3, 18, 76, 11, '#c3f2f5');
    if (night) {
      r(3, 5, 76, 34, '#222960'); r(3, 15, 76, 24, '#353981'); r(3, 20, 76, 19, '#6759bb'); r(3, 24, 76, 15, '#9997da');
      for (let k = 0; k < 23; k++) r(5 + rand(71), 8 + rand(13), 1, 1, k % 3 ? ice : '#bcf3ff');
      for (let k = 0; k < 4; k++) star(6 + rand(69), 9 + rand(11), k % 2 ? sun : '#b7dcff');
      if (x < 150) { round(9, 10, 11, 11, '#fff1a3', 3); round(12, 8, 10, 10, '#222960', 3); }
      else { for (let k = 0; k < 8; k++) r(33 + k * 2, 18 - k, 2, 1, k < 4 ? '#f5faf9' : '#919bd9'); star(33, 18); star(69, 12); }
      for (let k = 0; k < 13; k++) { let xx = k * 6 + 3, yy = 21 + rand(9); r(xx, yy, 4, 39 - yy, '#504c93'); r(xx + 1, yy - 2, 2, 2, '#49468d'); }
      for (let k = 0; k < 8; k++) {
        let xx = k * 9 + 4, yy = rand(9) + 21;
        r(xx, yy, 9, 39 - yy, k % 2 ? '#262f67' : '#2e3d79'); r(xx + 1, yy, 2, 39 - yy, '#555d97');
        if (k % 3 === 1) { r(xx + 1, yy - 3, 6, 4, '#262f67'); r(xx + 3, yy - 7, 1, 5, '#262f67'); r(xx + 3, yy - 7, 1, 1, '#ff8994'); }
        for (let j = yy + 2; j < 36; j += 3) for (let m = 0; m < 2; m++) r(xx + 3 + m * 3, j, 2, 1, ['#54659b', sun, '#ffae82', '#88dbff', '#463f86'][rand(5)]);
      }
    } else if (pink) {
      r(3, 5, 76, 34, '#f498ab'); r(3, 15, 76, 24, '#ffba9c'); r(3, 20, 76, 19, '#ffda99'); r(3, 25, 76, 14, '#fff2a6');
      if (x > 150) { round(34, 14, 15, 15, '#ffe578', 4); round(35, 15, 13, 13, '#fff5b1', 4); }
      for (let k = 0; k < 6; k++) { let xx = rand(53) + 6, yy = rand(12) + 10; r(xx, yy, 15, 1, '#ffeec7'); r(xx + 3, yy - 1, 6, 1, '#ffeec7'); }
      for (let k = 0; k < 76; k++) { const ht = 9 + Math.round(Math.sin((k + x) / 8) * 4); r(3 + k, 39 - ht, 1, ht, '#dc86a1'); r(3 + k, 39 - ht, 1, 1, '#e8919d'); }
      r(3, 33, 76, 6, '#ffa3ac'); for (let k = 0; k < 22; k++) r(5 + rand(64), 33 + rand(6), rand(5) + 1, 1, '#ffd0a7');
      for (let k = 0; k < 3; k++) {
        let cx = x < 150 ? 5 : 76;
        for (let j = 0; j < 9; j++) {
          let xx = cx + (x < 150 ? 1 : -1) * j * 3, yy = k === 0 ? 26 - j * 2 : k === 1 ? 31 - j : 35 - Math.floor(j / 2);
          r(xx - 2, yy, 5, 2, '#80505b');
          if (rand(5) < 4) { round(xx - 3, yy - 4, 6, 5, '#cc5779', 1); round(xx - 3, yy - 5, 6, 4, '#ff8daf', 1); r(xx - 1, yy - 4, 2, 2, '#ffecdd'); }
        }
      }
      for (let j = 0; j < 8; j++) r(10 + rand(61), 12 + rand(21), 2, 1, '#fff8e1');
    } else if (grove) {
      r(3, 5, 76, 34, '#84d2d5'); r(3, 15, 76, 24, '#ace6da'); r(3, 20, 76, 19, '#f2f7c8');
      for (let k = 0; k < 8; k++) round(6 + k * 8, rand(9) + 10, 13, 4, '#ffffdf', 1);
      for (let k = 0; k < 20; k++) { let xx = k * 4 + 3, y = rand(8) + 18; round(xx, y, 7, 39 - y, '#86c775', 2); r(xx + 2, y, 3, 1, '#cde976'); }
      for (let k = 0; k < 4; k++) {
        let xx = k * 17 + 14 + rand(4), yy = rand(8) + 12;
        r(xx - 1, yy + 4, 3, 33 - yy, '#577a52'); r(xx + 1, yy + 4, 1, 33 - yy, '#abcd61');
        for (let j = 0; j < 4; j++) { r(xx - 1 - j, yy + 14 - j, 2, 2, '#577a52'); r(xx + j, yy + 14 - j, 2, 2, '#577a52'); }
        for (let m = 0; m < 3; m++) {
          let dx = xx + (m - 1) * 5, dy = yy + (m === 1 ? 0 : 5);
          round(dx - 5, dy, 10, 9, '#357f62', 3); round(dx - 5, dy, 10, 6, '#58a458', 3); round(dx - 4, dy, 8, 3, '#9dd85d', 1);
          r(dx - 1, dy, 3, 1, '#dcf482'); r(dx + 2, dy + 2, 2, 1, '#c8ed64');
        }
      }
      for (let k = 0; k < 16; k++) { const xx = 3 + k * 5, yy = 30 + rand(5); round(xx, yy, 6, 39 - yy, '#428766', 2); r(xx + 1, yy, 4, 2, '#a1d355'); }
      for (let xx of [8, 36, 64]) for (let j = 0; j < 10; j++) r(xx + j, 30 - j * 2, 2, 2, '#cef3d1');
    } else {
      for (let n = 0; n < 3; n++) { const cx = n * 24 + rand(7) + 4, cy = 10 + rand(9); round(cx, cy, 17, 3, ice, 1); round(cx + 3, cy - 2, 10, 5, ice); r(cx + 5, cy - 3, 4, 2, ice); }
      for (let k = 0; k < 9; k++) {
        let cx = k * 8 + 4, cy = rand(11) + 16;
        r(cx, cy, 8, 39 - cy, k % 3 ? '#73becf' : '#87cddd'); r(cx + 1, cy, 2, 39 - cy, '#b1e4e9'); r(cx + 2, cy - 2, 4, 2, '#94ccda');
        for (let j = 0; j < 4; j++) r(cx + 4, cy + 1 + j * 3, 3, 1, '#bde5e9');
      }
      for (let n = 0; n < 24; n++) { let cx = n * 3 + 4, cy = rand(6) + 26; round(cx, cy, 6, 39 - cy, '#59b6a3'); r(cx + 1, cy, 4, 2, '#a6df9d'); }
      for (let k = 0; k < 12; k++) for (let j = 0; j < 3; j++) r(j * 25 + 7 + k, 29 - k * 2, 4, 2, '#d9f3ed');
    }
    for (let k of [26, 53]) { r(k, 4, 3, 36, mid); r(k + 1, 4, 1, 36, ice); }
    r(1, 2, 80, 2, night ? '#9993dc' : ice); r(1, 4, 80, 2, '#d2b687'); r(1, 6, 80, 1, '#ffecbe'); r(1, 7, 80, 1, nut);
    b(-2, 39, 86, 4, '#f0b277'); r(-1, 40, 83, 1, linen);
    end();
  }
  windowFrame(50); windowFrame(168);
  plant(61, 39, '#f4a16a', false); plant(241, 39, linen, false);
  if (night || pink) {
    for (const x of [49, 167]) {
      for (let k = 0; k < 84; k++) {
        const y = Math.floor(6 * Math.sin((k / 84) * Math.PI)) + 1;
        r(x + k, y, 1, 1, night ? deep : nut);
        if (k % 12 === 5) {
          r(x + k, y + 1, 1, 2, night ? deep : nut); round(x + k - 2, y + 3, 5, 5, night ? '#db846c' : '#ea8076', 1);
          round(x + k - 1, y + 3, 3, 4, sun, 1); r(x + k, y + 4, 1, 2, ice);
        }
      }
    }
  }
  g(150, 19);
  for (let k = 0; k < 4; k++) { let sz = 11 - k; round(-sz, -sz, 2 * sz, 2 * sz, [ink, '#d78958', '#ffd58b', ice][k], 4); }
  for (let [x, y] of [[-1, -7], [-1, 5], [-7, -1], [5, -1]]) r(x, y, 2, 2, mid);
  r(-1, -6, 1, 6, ink); r(-1, -1, 5, 1, ink); r(-1, -1, 2, 2, '#dd7746');
  end();
  for (let x of (grove ? [4, 13, 32, 44, 49, 133, 137, 163, 167, 253, 259, 264, 293, 297] : [6, 43, 135, 165, 259, 296])) {
    let hh = grove ? rand(15) + 10 : rand(10) + 9;
    r(x, 0, 1, hh, fern);
    for (let k = 0; k < hh; k += 3) { let dx = k % 2 ? 0 : -3; round(x + dx, k, 4, 3, k % 2 ? fern : leaf, 1); r(x + dx + 1, k, 2, 1, pink ? '#ffb2c1' : '#97de87'); if (pink && k % 3 === 0) star(x + dx + 1, k, '#ee6f8f'); }
  }
  function books(x, y, n) {
    for (let k = 0; k < n; k++) {
      let hh = rand(4) + 6;
      r(x, y - hh, 4, hh, ink); r(x + 1, y - hh + 1, 2, hh - 1, [sea, '#ff9361', sun, linen, '#648ac9'][k % 5]); r(x + 1, y - hh + 2, 2, 1, ice); x += 3;
    }
  }
  b(4, 34, 39, 4, '#bd7550'); r(5, 35, 36, 1, '#ffca86'); books(19, 34, 6); plant(11, 34, apricot);
  b(268, 5, 20, 25, oak); b(270, 7, 16, 21, linen, nut); r(272, 9, 12, 17, '#86d6db'); round(278, 11, 5, 5, sun, 1);
  for (let k = 0; k < 6; k++) r(272 + k, 18 - k, 1, 8 + k, fern);
  for (let k = 0; k < 6; k++) r(278 + k, 14 + k, 1, 12 - k, fern);
  for (let k = 0; k < 10; k++) r(274 + k, 25 - Math.floor(k / 2), 1, 1 + Math.floor(k / 2), leaf);
  const sofa = paint(
    ['#62c4ac', '#9de2bd', '#8ee1ba', '#b2f0c6', '#4da795', '#6ac7a7', '#a3e4bd'],
    ['#e88492', '#ffb8b3', '#ffabac', '#ffd1b3', '#b95981', '#ef939e', '#ffb3a3'],
    ['#99be5a', '#c9de70', '#b2d672', '#d3ea8c', '#67944d', '#92c251', '#bddd6a'],
    ['#8b79d5', '#bab1ec', '#ab98e8', '#cbc0fc', '#6956b0', '#9379d8', '#c9aff6']
  );
  g(4, 45); round(-2, 11, 46, 18, shade, 4); b(4, 21, 4, 7, nut); b(34, 21, 4, 7, nut);
  step(1, 0, 40, 20, fern, 3); for (let k of [2, 21]) { step(k, 1, 19, 13, sofa[0]); r(k + 2, 2, 15, 1, sofa[1]); step(k, 13, 19, 9, sofa[2]); r(k + 2, 14, 14, 1, sofa[3]); }
  b(2, 20, 38, 5, sofa[4]); for (let k of [0, 35]) { step(k, 10, 7, 15, sofa[5]); r(k + 1, 12, 5, 4, sofa[6]); }
  step(7, 6, 10, 10, sun); r(9, 7, 6, 1, ice); r(14, 9, 2, 6, apricot); step(24, 7, 10, 10, '#ff9371'); r(25, 9, 8, 1, linen); r(25, 12, 8, 1, linen);
  end();
  round(42, 62, 19, 6, shade); plant(52, 65, apricot);
  g(254, 33); round(-2, 19, 44, 20, shade, 3);
  step(0, 13, 40, 24, oak); for (let k of [2, 20]) { b(k, 20, 18, 15, '#f8bb78', nut); r(k + 6, 22, 6, 2, nut); r(k + 6, 22, 6, 1, sun); }
  b(-1, 15, 42, 5, '#ffcb83'); r(0, 16, 40, 1, ice);
  b(2, 1, 36, 16, '#5bbec4'); r(3, 2, 34, 4, '#85e3de'); r(3, 2, 34, 1, ice); r(3, 14, 34, 2, '#fec574');
  for (let k of [4, 6, 8, 31, 34]) { let hh = rand(4) + 5; r(k, 15 - hh, 2, hh, fern); r(k - 1, 14 - hh, 2, 3, leaf); }
  for (let [xx, yy] of [[11, 7], [23, 10]]) { r(xx - 2, yy, 2, 3, apricot); round(xx, yy, 6, 3, '#f97448', 1); r(xx + 1, yy, 1, 3, sun); r(xx + 4, yy + 1, 1, 1, ink); r(xx + 5, yy - 2, 1, 1, ice); r(xx + 4, yy - 4, 1, 1, ice); }
  b(1, -1, 38, 3, mid); end();

  function monitor(id, state) {
    const [base, light, dark, tint] = colors[id];
    g(11, -38);
    step(5, 18, 14, 4, mid); r(7, 19, 10, 1, '#819497'); b(9, 15, 6, 5, mid); r(10, 16, 2, 3, '#8cafaf');
    step(0, 0, 23, 17, mid); r(2, 1, 19, 1, '#91b3b0'); r(2, 2, 19, 12, deep); r(2, 2, 19, 2, dark); r(3, 2, 12, 1, base); r(3, 3, 1, 1, ice); r(5, 3, 1, 1, sun); r(7, 3, 1, 1, light);
    r(19, 15, 2, 1, tint);
    if (state === 'queued' || state === 'paused') {
      r(3, 5, 17, 8, '#293954'); r(5, 11, 13, 1, mid);
      if (state === 'paused') { for (let x of [8, 12]) r(x, 6, 2, 4, '#cba4ff'); r(5, 11, 7, 1, '#cba4ff'); }
      else { for (let x of [7, 10, 13]) r(x, 7, 2, 2, '#8faabb'); }
    } else if (id === 2 || id === 3) {
      r(3, 11, 17, 1, mid); for (let k = 0; k < 6; k++) { let hh = rand(5) + 2; r(3 + k * 3, 12 - hh, 2, hh, [light, tint, apricot][k % 3]); }
    } else {
      r(3, 5, 1, 8, mid);
      for (let k = 0; k < 4; k++) {
        let xx = k % 2 === 1 ? 7 : 5; let ww = rand(5) + 3;
        r(xx, 5 + k * 2, ww, 1, [tint, apricot, '#75e5ab', light][k]); r(xx + ww + 1, 5 + k * 2, rand(3) + 2, 1, [light, ice, sun, sea][k]);
      }
    }
    end();
  }
  function desk(seat, idx, x, y) {
    const sc = officeScale(total);
    const isAway = Boolean(awayMask & (1 << idx));
    actorOrigins[idx] = [Math.round((x - 5 * sc) * 10) / 10, Math.round((y - 16 * sc) * 10) / 10];
    g(x, y, 1, sc);
    const sel = idx === selected, id = colors[seat.a] ? Number(seat.a) : 0, state = seat.s || 'run';
    const [base, light, , tint] = colors[id];
    if (night) {
      for (let k = 0; k < 4; k++) {
        g(0, 0, 0.07);
        const ry = 20 - 2 * k, rx = 46 - 3 * k;
        for (let yy = -ry; yy < ry; yy++) {
          const dx = Math.round(rx * Math.sqrt(1 - yy * yy / (ry * ry)));
          r(-dx, yy - 10, dx * 2, 1, '#ffdfa0');
        }
        end();
      }
    }
    g(2, 0, 0.5); round(-35, -21, 74, 25, shade, 4); end();
    if (sel) {
      round(-39, -28, 78, 33, '#e88937', 5); round(-38, -27, 76, 31, '#ffdf57', 4); round(-37, -26, 74, 29, ice, 3);
      round(-36, -25, 72, 27, '#ffca65', 2);
      star(-39, -19, sun); star(40, -6, sun);
    }
    round(-33, -20, 68, 22, shade, 3);
    b(-32, -14, 5, 15, mid); b(28, -14, 5, 15, mid); r(-31, -8, 1, 7, '#7f9d98'); r(29, -8, 1, 7, '#7f9d98');
    b(-31, -16, 62, 10, nut); r(-30, -10, 59, 3, oak);
    if (isAway) {
      step(-14, -33, 18, 18, mid, 3); round(-12, -31, 14, 14, deep, 2); r(-10, -29, 10, 3, '#6b8890');
    }
    b(-9, -9, 7, 7, mid); b(-15, -4, 19, 3, mid); b(-15, -3, 4, 4, mid); b(0, -3, 4, 4, mid);
    b(12, -12, 17, 13, oak); for (let k of [-11, -6]) { b(13, k, 15, 6, '#eea367', nut); r(14, k + 1, 13, 1, '#ffcf89'); r(18, k + 2, 5, 2, nut); r(18, k + 2, 5, 1, linen); }
    b(-27, -13, 10, 13, mid); r(-26, -11, 7, 2, deep); r(-26, -8, 7, 1, ink); r(-25, -5, 2, 2, tint); r(-21, -5, 2, 2, ink);
    if (!isAway) {
      const prevActor = activeGrid;
      activeGrid = actorGrids[idx];
      g(-5, 0); r(-9, -4, 18, 5, deep); robot(id, false, state); end();
      activeGrid = prevActor;
    }
    const prevFg = activeGrid;
    activeGrid = fgGrid;
    step(-35, -20, 70, 11, oak); r(-34, -19, 68, 5, '#ffd492'); r(-34, -14, 68, 1, ice); r(-33, -13, 66, 1, '#e5935d');
    for (let xx of [-32, -3, 11, 27]) r(xx, -11, 4, 1, nut);
    for (let xx of [-34, 8, 23]) r(xx, -18, 7, 1, '#f9bb78');
    monitor(id, state);
    b(-14, -18, 18, 5, mid); for (let k = 0; k < 8; k++) r(-13 + 2 * k, -17, 1, 1, ice); r(-10, -15, 8, 1, linen);
    if (isAway) {
      b(-8, -19, 7, 5, sun); r(-7, -17, 5, 1, apricot);
    }
    step(5, -18, 5, 5, ice); r(7, -17, 1, 1, mid);
    for (let xx of [-16, 0]) { step(xx, -23, 6, 7, base); r(xx + 1, -22, 4, 2, light); step(xx + 1, -20, 6, 5, ice); r(xx + 3, -17, 3, 1, '#a3cec5'); }
    if (id === 1 || id === 3) plant(-27, -17, id === 1 ? apricot : linen, false);
    if (id === 0 || id === 4) { for (let k = 0; k < 3; k++) { b(-32 + k % 2, -20 - k * 3, 10, 4, [base, apricot, sea][k]); r(-30 + k % 2, -19 - k * 3, 7, 1, ice); } }
    if (id === 2) {
      b(-32, -25, 9, 9, apricot); r(-30, -24, 1, 6, linen); r(-28, -24, 1, 6, linen);
      for (let z = 0; z < 3; z++) { r(-31 + z * 3, -31 + z, 2, 6 - z, ink); r(-31 + z * 3, -30 + z, 1, 5 - z, [sun, base, sea][z]); }
    }
    if (sel) {
      g(-28, -48);
      r(-4, -2, 8, 6, nut);
      for (let j = 0; j < 8; j++) r(-8 + j, j + 2, 16 - j * 2, 2, nut);
      r(-3, -1, 6, 5, '#ffcd37'); r(-3, -1, 6, 1, ice);
      for (let j = 0; j < 6; j++) r(-6 + j, 3 + j, 12 - j * 2, 1, j < 3 ? '#ffda44' : '#ffae26');
      r(-2, 0, 1, 4, ice); r(-5, 3, 4, 1, ice); r(3, 3, 3, 1, ice);
      r(2, 0, 1, 3, '#ffad21');
      star(-10, 5, ice); star(10, 1, '#fffb9d'); end();
      star(-26, -38, '#fffad0');
    }
    if (state === 'run') {
      for (let k = 0; k < 3; k++) { const hh = k * 2 + 4; b(14 + 6 * k, -40 - hh, 5, hh, '#47c887'); r(15 + 6 * k, -39 - hh, 3, 1, '#b0f59b'); }
    } else {
      g(23, -48);
      const bg = ({ done: '#29b990', wait: '#f36a32', paused: '#b890ec', queued: '#e7f2ec', terminated: '#b66357' })[state] || ice;
      round(-9, -8, 18, 16, ink, 3); round(-8, -7, 16, 14, bg, 2);
      r(-6, -7, 12, 1, state === 'wait' ? sun : ice); r(-6, 6, 12, 1, state === 'wait' ? '#be412c' : '#86ada6');
      if (state === 'wait') {
        r(-2, -5, 4, 6, ice); r(-2, 3, 4, 2, ice);
        for (let side of [-1, 1]) { r(10 * side - 1, -6, 2, 3, apricot); r(11 * side - 1, -8, 2, 3, sun); }
      } else if (state === 'done') {
        for (let j = 0; j < 3; j++) r(j - 6, j - 1, 3, 3, ice); for (let j = 0; j < 7; j++) r(j - 3, 2 - j, 3, 3, ice);
      } else if (state === 'paused') {
        r(-5, -4, 3, 9, ink); r(2, -4, 3, 9, ink);
      } else if (state === 'terminated') {
        r(-4, -4, 8, 8, ice);
      } else {
        for (let k = -1; k < 2; k++) r(k * 5 - 1, -1, 3, 3, mid);
      }
      end();
    }
    activeGrid = prevFg;
    end();
  }
  function officeCat(x, y) {
    catOrigin = [x, y + 3];
    g(x, y);
    round(-13, 0, 27, 14, shade, 5); round(-14, -2, 27, 14, ink, 5);
    round(-13, -1, 25, 12, '#79cdb7', 4); round(-12, 0, 23, 8, fern, 3);
    const prevCat = activeGrid;
    activeGrid = catGrid;
    round(-10, -5, 19, 13, ink, 4); round(-9, -4, 17, 11, '#ed8a43', 3);
    round(-7, -4, 11, 8, '#ffbd64', 3); r(-3, -4, 2, 3, '#e57c36'); r(1, -4, 2, 3, '#e57c36');
    r(-9, -2, 1, 6, '#ffca72'); r(-8, 4, 8, 1, ink); r(-8, 5, 5, 2, linen);
    r(1, -8, 2, 5, ink); r(2, -7, 2, 5, ink); r(3, -6, 2, 5, ink); r(8, -8, 2, 5, ink); r(7, -7, 2, 5, ink); r(6, -6, 2, 5, ink);
    round(0, -5, 11, 10, ink, 2); round(1, -4, 9, 8, '#ffb358', 2);
    r(2, -6, 1, 4, '#ffb358'); r(3, -5, 1, 3, '#ffb358'); r(8, -6, 1, 4, '#ffb358'); r(7, -5, 1, 3, '#ffb358');
    r(5, -4, 1, 3, '#eb7339'); r(2, 0, 2, 1, ink); r(7, 0, 2, 1, ink);
    r(4, 1, 3, 3, ice); r(5, 1, 1, 1, nut); r(6, 5, 3, 1, linen);
    activeGrid = prevCat;
    end();
  }
  g(8, 87); round(-2, 14, 19, 9, shade, 3);
  step(0, -1, 14, 22, '#ddebe2'); r(1, 0, 12, 2, ice); b(2, 3, 10, 10, mid);
  r(3, 4, 8, 6, deep); r(4, 4, 2, 3, '#f98152'); r(8, 4, 2, 3, '#72e9f4');
  r(3, 11, 8, 1, '#a1baba'); r(2, 14, 10, 1, '#9db9ac'); r(5, 15, 4, 1, mid); r(2, 17, 1, 2, ice);
  step(1, -11, 12, 11, '#63bdcf', 3); r(3, -10, 7, 2, '#c7f6f3'); r(2, -6, 10, 1, '#acf1e1'); r(3, -8, 1, 5, ice);
  end();
  function palm(x, y, s) {
    g(x, y, 1, s);
    round(-7, -4, 15, 5, shade, 2);
    for (let k = 0; k < 3; k++) { let sx = k === 0 ? -1 : k === 1 ? 1 : 0; for (let j = 0; j < 10; j++) r(sx * Math.floor(j / 3), -8 - j, 1, 1, fern); }
    for (let [xx, yy, sx, col] of [[-1, -26, 0, fern], [-9, -22, -1, fern], [6, -23, 1, fern], [0, -21, 1, leaf], [-6, -18, -1, leaf], [7, -16, 1, leaf], [-1, -15, -1, fern]]) {
      for (let k = 0; k < 8; k++) {
        const ww = [3, 5, 7, 7, 7, 7, 5, 3][k], cx = xx - sx * Math.floor(k / 2);
        r(cx - ((ww - 1) / 2), yy + k, ww, 1, ink);
        if (k && k < 7) { r(cx + 1 - ((ww - 1) / 2), yy + k, ww - 2, 1, col); r(cx, yy + k, 1, 1, k < 5 ? '#cbe876' : '#82cc6f'); if (k === 2) r(cx - 1, yy + k, 2, 1, '#a7df69'); }
      }
    }
    step(-6, -9, 12, 9, apricot); r(-5, -8, 2, 6, linen); r(3, -7, 2, 5, oak); b(-7, -10, 14, 3, linen); r(-6, -9, 8, 1, ice);
    end();
  }
  if (total === 1 || total === 2) {
    const carpet = paint(['#386064', '#53a99b', '#a6e4b0'], ['#aa5e65', '#e48b85', '#ffdbab'], ['#527c51', '#81ad63', '#e2f4a4'], ['#413670', '#6652a1', '#ab9adf']);
    let l = total === 1 ? 71 : 29, y = total === 1 ? 102 : 98, ww = 300 - l * 2, hh = total === 1 ? 65 : 61;
    for (let c of [0, 1, 2, 3, 4]) { let d = [0, 1, 3, 4, 6][c]; round(l + d, y + d, ww - 2 * d, hh - 2 * d, carpet[[0, 1, 2, 1, 1][c]], 4); }
    for (let j = 0; j < 2; j++) {
      for (let k = 2; k < hh - 1; k += 4) r(j ? l + ww : l - 3, y + k, 3, 2, carpet[2]);
      for (let k = 9; k < ww - 6; k += 10) { let v = j ? y + hh - 8 : y + 7; star(l + k, v, carpet[2]); r(l + k + 5, v, 1, 1, carpet[2]); }
    }
    if (total === 1) {
      g(34, 132);
      round(-5, -2, 32, 14, shade, 4);
      step(0, -12, 23, 20, oak); r(1, -11, 21, 2, '#ffcb90');
      for (let k = 0; k < 2; k++) { step(2 + k * 10, -8, 9, 14, nut); round(4 + k * 10, -3, 5, 5, deep, 1); r(5 + k * 10, -2, 3, 3, mid); r(5 + k * 10, -6, 3, 1, sun); }
      b(-1, -15, 25, 5, '#ffb876'); b(0, -19, 23, 6, mid); round(2, -20, 14, 6, deep, 2); r(7, -18, 4, 2, sun); r(18, -18, 2, 3, linen); r(15, -16, 4, 1, linen);
      end();
      palm(265, 145, 1.45);
    }
  }
  if (total === 3) {
    for (let x of [63, 198]) {
      g(x, 63);
      round(-1, 0, 41, 19, shade, 3); b(0, -4, 39, 19, oak);
      b(2, 1, 35, 12, nut); r(19, 1, 2, 11, oak);
      books(3, 12, 5); books(22, 12, 4);
      b(-1, -5, 41, 5, '#f3ae6e'); r(0, -4, 39, 1, ice);
      plant(x < 100 ? 9 : 30, -4, linen);
      for (let k = 0; k < 2; k++) { let dx = (x < 100 ? 21 : 6) + k * 2; b(dx, -8 - k * 3, 12, 4, k === 0 ? apricot : sea); r(dx + 2, -7 - k * 3, 8, 1, linen); }
      end();
    }
  }
  palm(total === 5 ? 289 : 282, total === 5 ? 95 : 102, 1);
  const [catPosX, catPosY] = officeCatCoord(total, selected);
  officeCat(catPosX, catPosY);
  const coords = officeCoords(total);
  seats.forEach((seat, idx) => {
    const [x, y] = coords[idx];
    desk(seat, idx, x / 3, y / 3 - Math.round(officeScale(total) * 4));
  });
  activeGrid = fgGrid;
  palm(-5, 199, 2); palm(305, 200, 2);
  activeGrid = bgGrid;
  let art = '<svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" viewBox="0 0 ' + (w * scale) + ' ' + (h * scale) + '" shape-rendering="crispEdges"><g transform="scale(' + scale + ')">';
  art += '<g class="px-bg">' + gridToPaths(bgGrid) + '</g>';
  const catPaths = gridToPaths(catGrid);
  if (catPaths) {
    art += `<g class="px-cat" style="transform-origin:${catOrigin[0]}px ${catOrigin[1]}px">${catPaths}</g>`;
  }
  actorGrids.forEach((ag, idx) => {
    const p = gridToPaths(ag);
    if (!p) return;
    const st = seats[idx]?.s || 'run';
    const [ox, oy] = actorOrigins[idx] || [150, 110];
    art += `<g class="px-actor px-actor-${idx} is-${st}" style="transform-origin:${ox}px ${oy}px;--stagger:${(idx * 0.37).toFixed(2)}s">${p}</g>`;
  });
  const fgPaths = gridToPaths(fgGrid);
  if (fgPaths) art += '<g class="px-fg">' + fgPaths + '</g>';
  return art + '</g></svg>';
}

/* =========================================================================
   2. Live Hub State & Helpers
   ========================================================================= */
const $ = q => document.querySelector(q);
const $$ = q => Array.from(document.querySelectorAll(q));
const esc = (s = '') => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const short = (s = '', n = 90) => { const str = String(s || ''); return str.length > n ? str.slice(0, n) + '…' : str; };

const PRIMARY_AGENT_IDS = ['antigravity', 'codex-personal', 'dsh', 'claude-code', 'codex-worker'];
const AGENT_SPRITE_MAP = {
  antigravity: 0,
  'codex-personal': 1,
  dsh: 2,
  'claude-code': 3,
  'codex-worker': 4,
  doubaowork: 3,
  workbuddy: 4
};
const APPROVAL_IDS = ['readonly', 'ask', 'turbo', 'full-auto'];
const APPROVAL_NAMES = ['只读沙盒', '谨慎询问', '护栏自动', '完全自主'];
const POWERS = ['快速', '标准', '深入'];
const STEPS_LABELS = ['准备', '执行', '复核'];
const STATE_LABELS = { run: '进行中', paused: '已暂停', wait: '待处理', done: '已完成', queued: '待开始', terminated: '已终止' };
const SOTA_AGENT_SET = new Set(['antigravity', 'codex-personal']);
const TONES = ['晴空', '晚霞', '林间', '夜景'];
const MODES = [
  { id: 'auto', label: '主控自动编排' },
  { id: 'l1', label: 'L1 单人执行' },
  { id: 'l2', label: 'L2 开发与复核' },
  { id: 'l3', label: 'L3 并行协作' }
];

const APP = $('#view'), POP = $('#popup'), TOP = $('#top');

let AGENTS = [];
let APPROVAL_LEVELS = [];
let WAR_ROOM_CFG = {};
let PROJECTS = [];
let THREADS = [];
let NEEDS_YOU = [];
let QUOTA = [];
let TOKEN_ECONOMY = null;
let BOTS = [];
let HIBERNATION = null;
let E2EE_STATUS = null;
let LARK_STATUS = null;
let NETWORK = {};
let DEFAULT_WORKSPACE = '~';
let RECENT_WORKSPACES = [];

let view = 'home';          // 'home' | 'plan' | 'room'
let filter = 'all';         // 'all' | 'run' | 'wait' | 'paused' | 'done'
let projectFilter = 'all';  // 'all' | projectKey
let agentFilter = 'all';    // 'all' | agentId
let searchQuery = '';
let openedCompleted = false;
let completedLimit = 12;
let composeGoal = '';
let lobbyTriageHint = null;
let lobbyTriageTimer = null;
let directComposeOpen = false;
let directAgentId = 'antigravity';
let directCustomDir = '';
let directPromptText = '';
const artifactCache = new Map(); // `${threadId}:${relPath}` -> string
const artifactLoading = new Set();

// Message Inbox & Completion Notification State (safe fallback if storage is blocked)
const MSG_READ_KEY = 'coagents_msg_read_v1';
const MSG_BASELINE_KEY = 'coagents_msg_baseline_v1';
const SYS_NOTIF_KEY = 'coagents_sys_notif_v1';
const RECENT_DONE_KEEP_MS = 2 * 60 * 60 * 1000;
const RECENT_DONE_KEEP_MAX = 6;

let inboxFilter = 'all'; // 'all' | 'unread' | 'done' | 'need' | 'failed'
let inboxOpen = false;
let msgReadMap = {};
let msgBaselineMs = 0;
let sysNotifEnabled = false;
let threadStateSnapshot = null; // null before first bootstrap
let toastActionFn = null;

function readStorageJson(key, fallback) {
  try {
    const raw = window.localStorage?.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeStorageValue(key, val) {
  try {
    window.localStorage?.setItem(key, val);
  } catch {}
}

function initInboxState() {
  const savedRead = readStorageJson(MSG_READ_KEY, null);
  msgReadMap = (savedRead && typeof savedRead === 'object') ? savedRead : {};
  const savedBase = Number(readStorageJson(MSG_BASELINE_KEY, 0)) || 0;
  if (savedBase > 0) {
    msgBaselineMs = savedBase;
  } else {
    msgBaselineMs = Date.now();
    writeStorageValue(MSG_BASELINE_KEY, String(msgBaselineMs));
  }
  sysNotifEnabled = readStorageJson(SYS_NOTIF_KEY, false) === true;
}

initInboxState();

function persistMsgReadMap() {
  writeStorageValue(MSG_READ_KEY, JSON.stringify(msgReadMap));
}

function getThreadEventMs(t) {
  const raw = t?.lastReplyAt || t?.updatedAt || 0;
  const ms = new Date(raw).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function isPlaceholderPreview(text) {
  const s = String(text || '').trim();
  if (!s) return true;
  return /^(已完成|已结束|全部工位已完成|点击查看|准备就绪|协同任务全部环节已完成)/.test(s) && s.length <= 28;
}

function getThreadReplySnippet(r) {
  const direct = String(r?.lastAgentReply || '').trim();
  if (direct) return direct;
  const msgs = Array.isArray(r?.messages) ? r.messages : [];
  for (let idx = msgs.length - 1; idx >= 0; idx--) {
    const m = msgs[idx];
    if (!m || m.from === 'me') continue;
    const cleaned = String(m.text || '')
      .replace(/```[\s\S]*?```/g, ' [代码片段] ')
      .replace(/[#>*_`]+/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned) return cleaned.slice(0, 280);
  }
  const prev = String(r?.preview || '').trim();
  if (prev && !isPlaceholderPreview(prev)) return prev;
  return '';
}

function isRoomUnread(r) {
  if (!r || !r.id) return false;
  if (r.phase === 'wait') return true;
  const hasFail = Boolean(r.hasFailedStep || r.runtimeError);
  if (r.phase !== 'done' && !hasFail) return false;
  const evMs = getThreadEventMs(r);
  if (!evMs) return false;
  const readMs = Number(msgReadMap[r.id] || 0);
  const effectiveSeen = Math.max(readMs, msgBaselineMs);
  return evMs > effectiveSeen;
}

function markThreadRead(threadId, tsMs = 0) {
  if (!threadId) return;
  const room = THREADS.find(x => x.id === threadId);
  const targetMs = Math.max(Date.now(), tsMs || 0, getThreadEventMs(room));
  if ((msgReadMap[threadId] || 0) >= targetMs) return;
  msgReadMap[threadId] = targetMs;
  persistMsgReadMap();
}

function markAllMessagesRead() {
  const now = Date.now();
  msgBaselineMs = now;
  writeStorageValue(MSG_BASELINE_KEY, String(now));
  for (const t of THREADS) {
    const evMs = getThreadEventMs(t);
    msgReadMap[t.id] = Math.max(now, evMs);
  }
  persistMsgReadMap();
}

function formatRelTime(raw) {
  const ms = new Date(raw || 0).getTime();
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}小时前`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}天前`;
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function buildMessageFeed() {
  const rooms = getAllRooms();
  const items = [];
  const needThreadIds = new Set();

  for (const n of NEEDS_YOU) {
    needThreadIds.add(n.threadId);
    const ag = getAgent(n.agentId || (n.threadId || '').split(':')[0]);
    const room = rooms.find(x => x.id === n.threadId);
    const ts = n.createdAt || room?.updatedAt || new Date().toISOString();
    items.push({
      id: `need:${n.id || n.requestId || n.threadId}`,
      kind: 'need',
      threadId: n.threadId,
      requestId: requestIdOf(n),
      targetSeat: n.stepId || ag.id,
      preferredMode: 'office',
      title: n.threadTitle || room?.title || n.title || '待处理请求',
      projectName: room?.projectName || '',
      agentId: ag.id,
      agentName: n.stepLabel ? `${ag.name} (${n.stepLabel})` : ag.name,
      summary: n.detail || n.title || '等待你确认或授权后继续执行',
      timeRaw: ts,
      timeMs: new Date(ts).getTime() || Date.now(),
      unread: true
    });
  }

  for (const r of rooms) {
    const hasFail = Boolean(r.hasFailedStep || r.runtimeError);
    if (r.phase !== 'done' && !hasFail) continue;
    if (needThreadIds.has(r.id) && !hasFail) continue;
    const fromId = r.lastAgentFrom || r.jobs[r.jobs.length - 1]?.agentId || 'antigravity';
    const ag = getAgent(fromId);
    const snippet = getThreadReplySnippet(r);
    const ts = r.lastReplyAt || r.updatedAt || '';
    const unread = isRoomUnread(r);
    items.push({
      id: `${hasFail ? 'failed' : 'done'}:${r.id}`,
      kind: hasFail ? 'failed' : 'done',
      threadId: r.id,
      targetSeat: '',
      preferredMode: hasFail ? 'office' : 'chat',
      title: r.title,
      projectName: r.projectName || '',
      agentId: ag.id,
      agentName: ag.name,
      summary: snippet || (hasFail ? (r.runtimeError || '存在执行失败的工位，点击查看详情') : '任务已完成，点击查看完整对话'),
      timeRaw: ts,
      timeMs: new Date(ts).getTime() || 0,
      unread
    });
  }

  items.sort((a, b) => {
    if (a.kind === 'need' && b.kind !== 'need') return -1;
    if (b.kind === 'need' && a.kind !== 'need') return 1;
    return (b.timeMs || 0) - (a.timeMs || 0);
  });

  return items;
}

function getUnreadMessageCount() {
  const rooms = getAllRooms();
  let cnt = NEEDS_YOU.length;
  const needIds = new Set(NEEDS_YOU.map(n => n.threadId));
  for (const r of rooms) {
    if (needIds.has(r.id) && !r.hasFailedStep && !r.runtimeError) continue;
    if (isRoomUnread(r)) cnt++;
  }
  return cnt;
}

function maybeSendSystemNotification(title, body, threadId, preferredMode = 'chat') {
  if (!sysNotifEnabled) return;
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  const viewingSameChat = view === 'room' && activeThreadId === threadId && roomMode === preferredMode && !document.hidden;
  if (viewingSameChat) return;
  try {
    const n = new Notification(title, {
      body: short(body || '点击查看 Agent 答复', 120),
      tag: `coagents:${threadId}`
    });
    n.onclick = () => {
      try { window.focus(); } catch {}
      n.close();
      enterRoom(threadId, '', preferredMode);
    };
  } catch {}
}

function detectCompletionTransitions(nextThreads) {
  const nextSnap = new Map();
  for (const t of nextThreads) {
    const hasFail = Boolean((t.failedStepCount || 0) > 0 || t.runtimeError);
    nextSnap.set(t.id, {
      status: t.status || 'idle',
      hasFail,
      title: cleanDisplayTitle(t.warRoomMeta?.intentSummary || t.title || '任务'),
      preview: t.lastAgentReply || t.preview || '',
      updatedAt: t.updatedAt || ''
    });
  }

  if (!threadStateSnapshot) {
    threadStateSnapshot = nextSnap;
    return;
  }

  const finishedNow = [];
  const failedNow = [];
  for (const [id, cur] of nextSnap.entries()) {
    const prev = threadStateSnapshot.get(id);
    if (!prev) continue;
    const wasActive = prev.status === 'running' || prev.status === 'waiting';
    const isNowSettled = cur.status !== 'running' && cur.status !== 'waiting';
    if (cur.hasFail && !prev.hasFail) {
      failedNow.push({ id, ...cur });
    } else if (wasActive && isNowSettled) {
      finishedNow.push({ id, ...cur });
    }
  }
  threadStateSnapshot = nextSnap;

  if (failedNow.length) {
    const first = failedNow[0];
    toast(`任务异常：${short(first.title, 26)}`, {
      actionLabel: '查看详情',
      duration: 8000,
      onAction: () => enterRoom(first.id, '', 'chat')
    });
    maybeSendSystemNotification(`任务异常 · ${first.title}`, first.preview || '请查看失败原因', first.id, 'chat');
  } else if (finishedNow.length) {
    const first = finishedNow[0];
    const extra = finishedNow.length > 1 ? ` 等 ${finishedNow.length} 项` : '';
    const snippet = first.preview && !isPlaceholderPreview(first.preview) ? ` — ${short(first.preview, 36)}` : '';
    toast(`已完成：${short(first.title, 22)}${extra}${snippet}`, {
      actionLabel: '查看答复',
      duration: 8000,
      onAction: () => enterRoom(first.id, '', 'chat')
    });
    maybeSendSystemNotification(`任务已完成 · ${first.title}`, first.preview || '点击查看 Agent 答复', first.id, 'chat');
  }
}

// Persistent Attachment Upload Queues (immune to SSE re-renders)
const MAX_UPLOAD_BYTES = 35 * 1024 * 1024;
let lobbyFiles = [];
let planFiles = [];
let roomFilesMap = {};
const localPreviewById = new Map();

// Active Room State
let activeThreadId = '';
let activeDetail = null;
let preferredRequestId = '';
let detailError = '';
let detailEpoch = 0;
let seatIndex = 0;
let roomMode = 'office';    // 'office' | 'graph' | 'chat'
let replyScope = 'one';     // 'one' | 'all'
let replyCache = {};
let qaDrafts = {};
let diffCtx = null;
let syncDesktopBusy = false;

// Plan View Draft State
let draft = null;
let draftIndex = 0;
let planTriageTimer = null;
let planTriageSeq = 0;
let dispatching = false;
let dispatchingMode = '';

// Edit Modal, Directory Browser, Bot Form & @Mention State
let editCtx = null;
let onConfirmAction = null;
let dirBrowser = null;
let botFormOpen = false;
let mentionState = { open: false, targetId: '', query: '', start: -1, idx: 0 };

// Single-flight polling, pointer-click guard & optimistic interaction resolution
let bootInFlight = null;
let bootQueuedSse = false;
let bootEpoch = 0;
let pointerActHoldUntil = 0;
let scrollHoldUntil = 0;
let touchingScreen = false;
let touchStartedAt = 0;
let deferredRenderTimer = null;
let lastViewHtml = '';
let lastHeaderHtml = '';
let lastInboxHtml = '';
let lastBootFetchAt = 0;
let lastDetailFetchAt = 0;
let observedGraphEl = null;
let fontsWired = false;
const pendingCommands = new Set();
const recentlyResolvedReqs = new Map(); // reqId -> expiresAtMs

function requestIdOf(action) {
  return String(action?.requestId || action?.gateId || action?.id || '');
}

function isGate(action) {
  return action?.kind === 'decision_gate' || action?.actionType === 'resolve_gate';
}

function markReqResolved(reqId) {
  const now = Date.now();
  for (const [k, exp] of recentlyResolvedReqs.entries()) {
    if (exp <= now) recentlyResolvedReqs.delete(k);
  }
  const clean = String(reqId || '').trim();
  if (clean) recentlyResolvedReqs.set(clean, now + 600000);
  if (recentlyResolvedReqs.size > 300) recentlyResolvedReqs.delete(recentlyResolvedReqs.keys().next().value);
}

function isReqResolved(reqId) {
  const clean = String(reqId || '').trim();
  if (!clean) return false;
  const exp = recentlyResolvedReqs.get(clean);
  if (!exp) return false;
  if (exp <= Date.now()) {
    recentlyResolvedReqs.delete(clean);
    return false;
  }
  return true;
}

function stripResolvedFromThread(t) {
  if (!t || typeof t !== 'object') return t;
  if (isReqResolved(requestIdOf(t.waitingAction))) {
    t = { ...t, status: t.status === 'waiting' ? 'running' : t.status, waitingAction: null };
  }
  if (Array.isArray(t.steps) && t.steps.some(s => s.decisionGate?.status === 'pending' && isReqResolved(s.decisionGate.gateId))) {
    t = { ...t, steps: t.steps.map(s => {
      if (s.decisionGate?.status !== 'pending' || !isReqResolved(s.decisionGate.gateId)) return s;
      return { ...s, decisionGate: null, state: s.state === 'blocked' ? 'pending' : s.state,
        checkpoint: { ...s.checkpoint, comment: '裁决已提交，正在同步工位状态…' } };
    }) };
  }
  return t;
}

function optimisticallyClearInteraction(tid, reqId) {
  if (!reqId) return false;
  markReqResolved(reqId);
  NEEDS_YOU = NEEDS_YOU.filter(n => n.threadId !== tid || requestIdOf(n) !== reqId);
  THREADS = THREADS.map(stripResolvedFromThread);
  activeDetail = stripResolvedFromThread(activeDetail);
  if (preferredRequestId === reqId) preferredRequestId = '';
  if (view === 'room' && activeThreadId === tid) {
    render();
    return true;
  }
  return false;
}

function pickPrimaryAllowOptionId(opts) {
  // ACP IDs can be opaque. Never use a persistent or rejection option to enable auto-approval.
  const excluded = /always|session|permanent|forever|reject|deny|denied|decline|cancel|abort|\bno\b/i;
  return opts.find(o => o?.id && o.style !== 'danger' && !excluded.test(o.id) && !excluded.test(o.kind)
    && (o.kind === 'allow_once' || /^(?:allow_once|allow|accept|approved?|yes|turn)$/i.test(o.id)))?.id;
}

function lockAnswerButtons(btnEl, busyText) {
  const box = btnEl?.closest('.answers');
  const buttons = box ? Array.from(box.querySelectorAll('button, input')) : (btnEl ? [btnEl] : []);
  const snapshots = buttons.map(el => ({ el, disabled: el.disabled, html: el.innerHTML }));
  for (const el of buttons) el.disabled = true;
  if (btnEl && busyText) btnEl.textContent = busyText;
  return () => {
    for (const s of snapshots) {
      s.el.disabled = s.disabled;
      s.el.innerHTML = s.html;
    }
  };
}

async function postChecked(path, body) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), 30000);
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller?.signal
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || data?.ok !== true) {
      const reason = data?.error?.message || data?.error || data?.message || '未收到有效确认，请刷新查看状态';
      throw new Error(`${reason} (HTTP ${res.status})`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

function showCommandError(err) {
  const message = err?.name === 'AbortError' ? '等待响应超时，结果待确认，请刷新查看状态'
    : err instanceof TypeError ? '网络异常，结果待确认，请刷新查看状态' : err?.message || '提交失败，请重试';
  // A modal <dialog> sits above the global toast, even on mobile WebViews.
  if (POP.open) {
    let el = POP.querySelector('.command-error');
    if (!el) {
      el = document.createElement('p');
      el.className = 'command-error';
      el.setAttribute('role', 'alert');
      (POP.querySelector('.modalbody') || POP).prepend(el);
    }
    el.textContent = message;
    el.scrollIntoView({ block: 'nearest' });
  } else {
    toast(message, { duration: 5500 });
  }
}

async function runThreadCommand(button, tid, path, body, success, busy = '正在提交…') {
  const reqId = body.requestId || body.gateId;
  const key = JSON.stringify([tid, reqId || 'control']);
  if (pendingCommands.has(key)) return toast('指令正在提交，请稍候');
  if (isReqResolved(reqId)) return toast('该请求已处理');
  const unlock = lockAnswerButtons(button, busy);
  pendingCommands.add(key);
  let domReplaced = false;
  try {
    const data = await postChecked(`/api/threads/${encodeURIComponent(tid)}/${path}`, body);
    if (reqId && (data.requestId || data.gateId) && reqId !== (data.requestId || data.gateId)) {
      throw new Error('返回的请求编号不符，请刷新核对');
    }
    if (reqId) domReplaced = optimisticallyClearInteraction(tid, reqId);
    if (button.closest('#popup') && POP.open) POP.close();
    toast(data.alreadyResolved ? '该请求已处理，无需重复提交' : typeof success === 'function' ? success(data) : success);
    return true;
  } catch (err) {
    showCommandError(err);
    return false;
  } finally {
    pendingCommands.delete(key);
    // Avoid overwriting morphed buttons of a subsequent queued request on the same seat
    if (!domReplaced) unlock();
    void fetchBootstrap(true);
  }
}

function getFilesForBucket(bucket) {
  if (bucket === 'lobby') return lobbyFiles;
  if (bucket === 'plan') return planFiles;
  const key = activeThreadId || '__room__';
  if (!roomFilesMap[key]) roomFilesMap[key] = [];
  return roomFilesMap[key];
}

function setFilesForBucket(bucket, nextList) {
  if (bucket === 'lobby') lobbyFiles = nextList;
  else if (bucket === 'plan') planFiles = nextList;
  else roomFilesMap[activeThreadId || '__room__'] = nextList;
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const step = 0x8000;
  for (let idx = 0; idx < bytes.length; idx += step) {
    binary += String.fromCharCode(...bytes.subarray(idx, idx + step));
  }
  return btoa(binary);
}

function detectFileKind(file) {
  const m = String(file?.type || file?.mimeType || '').toLowerCase();
  const n = String(file?.name || '').toLowerCase();
  if (m.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|heic|heif|svg)$/.test(n)) return 'image';
  if (m.startsWith('video/') || /\.(mp4|mov|webm|m4v|mkv|avi)$/.test(n)) return 'video';
  if (m.startsWith('audio/') || /\.(mp3|wav|m4a|ogg|aac|flac)$/.test(n)) return 'audio';
  return 'file';
}

function formatFileSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

async function postJsonWithRetry(url, body, retries = 2) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        throw new Error(data.error || data.message || `HTTP ${res.status}`);
      }
      return data;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise(resolve => setTimeout(resolve, 400 * (attempt + 1)));
      }
    }
  }
  throw lastErr || new Error('上传请求失败');
}

async function uploadSingleFile(file, onProgress) {
  const initRes = await postJsonWithRetry('/api/uploads/init', {
    name: file.name || `附件_${Date.now()}`,
    mimeType: file.type || 'application/octet-stream',
    size: file.size || 0
  }, 1);
  if (!initRes?.uploadId) throw new Error(initRes?.error || '初始化上传失败');
  const uploadId = initRes.uploadId;
  // Keep raw chunk <= 140 KB over Cloud Bridge so base64 + optional E2EE envelope stays well under 600 KB relay limit
  const maxRawChunk = window.__COAGENTS_CLOUD_BRIDGE__ ? 140 * 1024 : 180 * 1024;
  const chunkSize = Math.min(initRes.chunkSize || maxRawChunk, maxRawChunk);
  const total = Math.max(1, file.size || 0);
  let offset = 0;
  let index = 0;

  while (offset < file.size) {
    const slice = file.slice(offset, offset + chunkSize);
    const buf = await slice.arrayBuffer();
    const b64 = arrayBufferToBase64(buf);
    await postJsonWithRetry('/api/uploads/chunk', { uploadId, index, data: b64 }, 2);
    offset += slice.size;
    index += 1;
    onProgress(Math.min(99, Math.round((offset / total) * 100)));
  }

  const finRes = await postJsonWithRetry('/api/uploads/finish', { uploadId }, 1);
  if (!finRes?.attachment) throw new Error(finRes?.error || '完成上传失败');
  onProgress(100);
  return finRes.attachment;
}

function renderAttachmentTrigger(bucket, labelText = '') {
  const inputId = `attach-input-${bucket}`;
  return `
    <label class="${labelText ? 'outline tiny attach-trigger-btn' : 'ib attach-trigger'}" for="${inputId}" title="上传图片、视频或文件（支持手机相册与多选）">
      <input id="${inputId}" type="file" multiple class="visually-hidden attach-input" data-upload-bucket="${esc(bucket)}" />
      ${i('paperclip', labelText ? 15 : 17)}
      ${labelText ? `<span>${esc(labelText)}</span>` : '<span class="visually-hidden">上传图片、视频或文件</span>'}
    </label>
  `;
}

function renderAttachmentTray(bucket) {
  const list = getFilesForBucket(bucket);
  if (!list.length) return `<div class="attach-tray empty" data-tray-bucket="${esc(bucket)}"></div>`;
  return `
    <div class="attach-tray" data-tray-bucket="${esc(bucket)}" aria-live="polite">
      ${list.map(f => {
        const thumb = f.kind === 'image' && f.previewUrl
          ? `<img class="attach-thumb" src="${esc(f.previewUrl)}" alt="${esc(f.name)}" />`
          : `<span class="attach-badge ${esc(f.kind)}">${f.kind === 'video' ? '视频' : f.kind === 'audio' ? '音频' : f.kind === 'image' ? '图片' : '文件'}</span>`;
        const subText = f.status === 'uploading'
          ? `上传中 ${f.progress}%`
          : f.status === 'error'
            ? esc(short(f.error || '上传失败', 26))
            : `${formatFileSize(f.size)} · 已就绪`;
        return `
          <div class="attach-chip ${esc(f.status)}" data-att-id="${esc(f.localId)}">
            ${thumb}
            <div class="attach-meta">
              <span class="attach-name one" title="${esc(f.name)}">${esc(f.name)}</span>
              <span class="attach-sub" data-att-sub="${esc(f.localId)}">${subText}</span>
              ${f.status === 'uploading' ? `<span class="attach-prog"><b data-att-bar="${esc(f.localId)}" style="width:${f.progress}%"></b></span>` : ''}
            </div>
            ${btn(`remove-att:${esc(bucket)}:${esc(f.localId)}`, '×', 'attach-remove', `移除 ${f.name}`)}
          </div>
        `;
      }).join('')}
    </div>
  `;
}

function refreshBucketTrayDom(bucket) {
  const el = document.querySelector(`[data-tray-bucket="${bucket}"]`);
  if (el) el.outerHTML = renderAttachmentTray(bucket);
}

function enqueueUploadFiles(fileList, bucket) {
  if (!fileList || !fileList.length) return;
  const current = getFilesForBucket(bucket);
  const remainSlots = Math.max(0, 10 - current.length);
  if (!remainSlots) {
    toast('单条消息最多附加 10 个文件');
    return;
  }
  const files = Array.from(fileList).slice(0, Math.min(6, remainSlots));
  const added = [];
  for (const file of files) {
    if ((file.size || 0) > MAX_UPLOAD_BYTES) {
      toast(`「${file.name || '文件'}」超过 35 MB 上限`);
      continue;
    }
    const localId = `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const kind = detectFileKind(file);
    let previewUrl = '';
    if (kind === 'image' || kind === 'video') {
      try { previewUrl = URL.createObjectURL(file); } catch {}
    }
    const item = {
      localId,
      name: file.name || `附件_${Date.now()}`,
      mimeType: file.type || 'application/octet-stream',
      size: file.size || 0,
      kind,
      previewUrl,
      progress: 3,
      status: 'uploading',
      error: '',
      uploaded: null
    };
    added.push({ file, item });
  }
  if (!added.length) return;
  setFilesForBucket(bucket, [...current, ...added.map(x => x.item)]);
  refreshBucketTrayDom(bucket);

  for (const { file, item } of added) {
    uploadSingleFile(file, pct => {
      item.progress = pct;
      const subEl = document.querySelector(`[data-att-sub="${item.localId}"]`);
      const barEl = document.querySelector(`[data-att-bar="${item.localId}"]`);
      if (subEl) subEl.textContent = `上传中 ${pct}%`;
      if (barEl) barEl.style.width = `${pct}%`;
    })
      .then(uploaded => {
        item.progress = 100;
        item.status = 'ready';
        item.uploaded = uploaded;
        if (item.previewUrl && uploaded?.id) {
          localPreviewById.set(uploaded.id, item.previewUrl);
        }
        refreshBucketTrayDom(bucket);
      })
      .catch(err => {
        item.status = 'error';
        item.error = err?.message || '上传失败';
        toast(`上传「${item.name}」失败：${item.error}`);
        refreshBucketTrayDom(bucket);
      });
  }
}

function getReadyAttachmentsForBucket(bucket) {
  const list = getFilesForBucket(bucket);
  if (list.some(f => f.status === 'uploading')) {
    toast('附件正在上传到本机 Mac，请等待 100% 完成后再发送');
    return null;
  }
  return list.filter(f => f.status === 'ready' && f.uploaded).map(f => f.uploaded);
}

const SYSTEM_EVENT_PREFIX_RE = /^(?:🧭|🔄|🔀|🚀|⏹|⏸|▶|⏱️|💰|🛑|⊘|⏭️|🗑️|💾|⚡\s*已向工位|📝\s*已打包发送|✅\s*已(?:裁决|人工批准|合并|放行))/u;

function isSystemTimelineMessage(m) {
  if (!m || m.from !== 'me') return false;
  if (m.systemKind) return true;
  const txt = String(m.text || '').trim();
  return SYSTEM_EVENT_PREFIX_RE.test(txt);
}

/**
 * Separate user's genuine raw instruction from any auto-concatenated system/persona/memory/context prompts.
 * Auto-concatenated prompt blocks are folded by default in UI while keeping 100% inspectability.
 */
function splitUserPromptAndInjectedContext(m, hasAttachments = false) {
  const fullRaw = stripAutoAttachmentFooter(String(m?.text || ''), hasAttachments);
  if (!fullRaw.trim()) return { userText: '', injectedLabel: '', injectedText: '' };

  if (typeof m?.rawText === 'string' && m.rawText.trim() && fullRaw.trim() !== m.rawText.trim()) {
    const cleanUser = m.rawText.trim();
    const diffRemainder = fullRaw.replace(cleanUser, '').trim();
    return {
      userText: cleanUser,
      injectedLabel: '系统自动拼接上下文',
      injectedText: diffRemainder || fullRaw
    };
  }

  let working = fullRaw;
  const labels = [];
  const extractedChunks = [];
  const pushChunk = (label, chunk) => {
    const c = String(chunk || '').trim();
    if (!c) return;
    if (!labels.includes(label)) labels.push(label);
    extractedChunks.push(`/* ${label} */\n${c}`);
  };

  const tagRules = [
    ['角色与人格提示词', /<role>[\s\S]*?<\/role>\s*/gi],
    ['跨会话项目脉搏', /<agent_recent_sessions>[\s\S]*?<\/agent_recent_sessions>\s*/gi],
    ['项目共享记忆', /<repo_memory[^>]*>[\s\S]*?<\/repo_memory>\s*/gi],
    ['飞书来源元数据', /<lark_origin[^>]*>[\s\S]*?<\/lark_origin>\s*/gi],
    ['安全护栏提示词', /<lark_security[^>]*>[\s\S]*?<\/lark_security>\s*/gi],
    ['群聊上下文摘录', /<group_context>[\s\S]*?<\/group_context>\s*/gi],
    ['引用消息上下文', /<quoted_message[^>]*>[\s\S]*?<\/quoted_message>\s*/gi],
    ['运行环境上下文', /<environment_context>[\s\S]*?<\/environment_context>\s*/gi],
    ['全局规则指令', /(?:#\s*AGENTS\.md instructions[^\n]*\n)?<INSTRUCTIONS>[\s\S]*?<\/INSTRUCTIONS>\s*/gi],
    ['系统提醒', /<system-reminder>[\s\S]*?<\/system-reminder>\s*/gi]
  ];

  for (const [label, re] of tagRules) {
    working = working.replace(re, match => {
      pushChunk(label, match);
      return '';
    });
  }

  working = working.replace(/<untrusted_input[^>]*>([\s\S]*?)<\/untrusted_input>/gi, (match, inner) => {
    pushChunk('外部输入隔离标签', match.slice(0, 80) + '…');
    return inner;
  });

  // Antigravity native transcript <USER_REQUEST> wrapper
  const urMatch = working.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  if (urMatch && urMatch[1]?.trim()) {
    const outside = working.replace(urMatch[0], '').trim();
    if (outside) pushChunk('宿主系统提示词', outside);
    working = urMatch[1];
  }

  // Collab follow-up BRIEF.md / HANDOFF.md prefix
  const briefPrefixRe = /^请结合工作目录\s+\S+\s+下的\s+\.co_agents\/BRIEF\.md\s+与\s+\.co_agents\/HANDOFF\.md\s+处理最新指令：\s*\n/;
  if (briefPrefixRe.test(working)) {
    const matched = working.match(briefPrefixRe)[0];
    pushChunk('协同目录引导词', matched);
    working = working.replace(briefPrefixRe, '');
  }

  // Collab worker boilerplate wrapper
  const workerBoilerRe = /^(协同工作目录：[\s\S]*?)\n\n(?:你的任务指令|原任务说明)：\n([\s\S]+)$/;
  const wbMatch = working.match(workerBoilerRe);
  if (wbMatch && wbMatch[2]?.trim()) {
    pushChunk('协同工位契约提示词', wbMatch[1]);
    working = wbMatch[2];
  }

  // Cross-agent 5-part handoff package
  const handoffRe = /^(#\s*跨\s*Agent[\s\S]*?)\n##\s*\d+\.\s*(?:接手指令|本次接续要求|用户最新补充指令)[^\n]*\n([\s\S]+)$/;
  const hoMatch = working.match(handoffRe);
  if (hoMatch && hoMatch[2]?.trim()) {
    pushChunk('跨模型接力蒸馏包', hoMatch[1]);
    working = hoMatch[2];
  }

  const userText = working.trim();
  if (!extractedChunks.length) {
    return { userText: fullRaw.trim(), injectedLabel: '', injectedText: '' };
  }
  return {
    userText: userText || fullRaw.trim(),
    injectedLabel: labels.join(' · '),
    injectedText: extractedChunks.join('\n\n')
  };
}

function stripStepHeaderPrefix(rawText = '', stepTitle = '', stepLabel = '') {
  let s = String(rawText || '').trim();
  if (!s) return '';
  s = s.replace(/^【[^】]{1,80}】\s*\n/, '');
  if (stepTitle && s.startsWith(`【${stepTitle}】`)) {
    s = s.slice(`【${stepTitle}】`.length).trim();
  } else if (stepLabel && s.startsWith(`【${stepLabel}】`)) {
    s = s.slice(`【${stepLabel}】`.length).trim();
  }
  return s;
}

async function loadStepArtifact(threadId, relPath) {
  if (!threadId || !relPath) return;
  const cacheKey = `${threadId}:${relPath}`;
  if (artifactLoading.has(cacheKey)) return;
  artifactLoading.add(cacheKey);
  render(true);
  try {
    const res = await fetch(`/api/sessions/${encodeURIComponent(threadId)}/artifacts?path=${encodeURIComponent(relPath)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      toast(data.error || '读取完整输出产物失败');
      return;
    }
    artifactCache.set(cacheKey, String(data.content || ''));
  } catch (err) {
    toast('读取产物异常：' + (err?.message || err));
  } finally {
    artifactLoading.delete(cacheKey);
    render(true);
  }
}

async function launchDirectSingleAgent() {
  const readyAtts = getReadyAttachmentsForBucket('lobby');
  if (readyAtts === null) return;
  const rawInput = directPromptText;
  if (!String(rawInput || '').trim() && !readyAtts.length) {
    toast('请输入要原样下发给单机 Agent 的指令');
    $('#direct-prompt-input')?.focus();
    return;
  }
  const chosenProj = projectFilter !== 'all' && !projectFilter.startsWith('dir:')
    ? PROJECTS.find(p => p.key === projectFilter)
    : null;
  const targetDir = directCustomDir.trim() || chosenProj?.dir || DEFAULT_WORKSPACE;

  dispatching = true;
  dispatchingMode = 'direct';
  render();
  try {
    const res = await fetch('/api/threads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentIds: [directAgentId || 'antigravity'],
        dir: targetDir,
        projectName: chosenProj?.name || '',
        rawPassthrough: true,
        origin: 'web_direct_passthrough',
        prompt: rawInput,
        ...(readyAtts.length ? { attachments: readyAtts } : {})
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.id) {
      toast(data.error || '直连单机 Agent 启动失败');
      return;
    }
    directPromptText = '';
    setFilesForBucket('lobby', []);
    THREADS = [data, ...THREADS.filter(t => t.id !== data.id)];
    toast(`⚡ 已原样直发 ${getAgent(directAgentId).name}（零提示词拼接）`);
    await enterRoom(data.id, '', 'chat');
    await fetchBootstrap();
  } catch (err) {
    toast('直连发送异常：' + (err?.message || err));
  } finally {
    dispatching = false;
    dispatchingMode = '';
    render();
  }
}

function stripAutoAttachmentFooter(text = '', hasAttachments = false) {
  const raw = String(text || '');
  if (!hasAttachments) return raw;
  const marker = '\n\n[用户随消息上传的本地附件]';
  const idx = raw.indexOf(marker);
  if (idx === -1) return raw;
  const head = raw.slice(0, idx).trim();
  return head === '请查看并分析我发送的以下附件：' ? '' : head;
}

function getMentionCandidates(query = '') {
  const q = String(query || '').trim().toLowerCase();
  const activeRoom = view === 'room' ? getAllRooms().find(x => x.id === activeThreadId) : null;
  const activeIds = new Set((activeRoom?.jobs || []).map(j => j.agentId));
  const list = [...AGENTS].sort((a, b) => (activeIds.has(a.id) ? 0 : 1) - (activeIds.has(b.id) ? 0 : 1));
  if (!q) return list;
  return list.filter(a => `${a.name} ${a.id} ${a.sub || ''}`.toLowerCase().includes(q));
}

function renderMentionPopover(targetId) {
  if (!mentionState.open || mentionState.targetId !== targetId) return '';
  const cands = getMentionCandidates(mentionState.query);
  if (!cands.length) return '';
  const safeIdx = Math.min(mentionState.idx, cands.length - 1);
  return `
    <div class="mention-popover" role="listbox" aria-label="选择要提及的 Agent">
      <div class="mention-head">选择要 @ 的 Agent</div>
      ${cands.map((a, idx) => `
        <button type="button" class="mention-item ${idx === safeIdx ? 'active' : ''}" data-act="pick-mention:${esc(a.id)}">
          ${bot(spriteForAgent(a.id), 24)}
          <span class="grow">
            <strong>${esc(a.name)}</strong>
            ${a.sub ? `<small class="muted"> · ${esc(a.sub)}</small>` : ''}
          </span>
          <em class="light ${a.status === 'waiting' ? 'wait' : a.status === 'running' ? 'run' : 'done'}"></em>
        </button>
      `).join('')}
    </div>
  `;
}

function updateMentionPopoverDom(targetId) {
  const slot = document.querySelector(`[data-mention-slot="${targetId}"]`);
  if (slot) slot.innerHTML = renderMentionPopover(targetId);
}

function syncMentionFromInput(inputEl) {
  if (!inputEl || !['goal', 'orders'].includes(inputEl.id)) return;
  const val = inputEl.value || '';
  const pos = typeof inputEl.selectionStart === 'number' ? inputEl.selectionStart : val.length;
  const before = val.slice(0, pos);
  const m = before.match(/(?:^|\s)@([^\s@]*)$/);
  if (m) {
    mentionState = {
      open: true,
      targetId: inputEl.id,
      query: m[1],
      start: pos - m[1].length - 1,
      idx: 0
    };
  } else if (mentionState.open && mentionState.targetId === inputEl.id) {
    mentionState.open = false;
  }
  updateMentionPopoverDom(inputEl.id);
}

function applyMentionSelection(agentId) {
  const ag = getAgent(agentId);
  const inputEl = mentionState.targetId ? document.getElementById(mentionState.targetId) : null;
  if (!inputEl) {
    mentionState.open = false;
    return;
  }
  const val = inputEl.value || '';
  const pos = typeof inputEl.selectionStart === 'number' ? inputEl.selectionStart : val.length;
  const start = mentionState.start >= 0 ? mentionState.start : val.lastIndexOf('@', pos);
  if (start < 0) return;
  const tag = ag.id === 'codex-worker' ? '@Codex Worker ' : ag.id === 'codex-personal' ? '@Codex ' : ag.id === 'claude-code' ? '@Claude ' : `@${ag.name} `;
  const nextVal = val.slice(0, start) + tag + val.slice(pos);
  inputEl.value = nextVal;
  if (inputEl.id === 'goal') {
    composeGoal = nextVal;
    scheduleLobbyTriageHint();
  } else if (inputEl.id === 'orders' && activeThreadId) {
    replyCache[`${activeThreadId}:${replyScope === 'all' ? 'all' : seatIndex}`] = nextVal;
  }
  mentionState.open = false;
  updateMentionPopoverDom(inputEl.id);
  const nextPos = start + tag.length;
  inputEl.focus();
  try { inputEl.setSelectionRange(nextPos, nextPos); } catch {}
}

const i = (name, size = 17) => `<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${glyphs[name] || ''}</svg>`;
function btn(act, label, cls = '', title = '', syncKey = '') {
  return `<button type="button" data-act="${esc(act)}" class="${cls}" ${title ? 'aria-label="' + esc(title) + '" title="' + esc(title) + '"' : ''} ${syncKey ? 'data-sync-key="' + esc(syncKey) + '"' : ''}>${label}</button>`;
}
const ib = (act, ico, title, cls = '', size = 18) => btn(act, i(ico, size), 'ib ' + cls, title);
const mark = (size = 28) => `<svg width="${size}" height="${size}" viewBox="0 0 28 28" shape-rendering="crispEdges" class="mark" aria-hidden="true"><path fill="#1b2338" d="M4 1H16V2H4ZM3 2H4V3H3ZM16 2H17V3H16ZM2 3H3V4H2ZM17 3H18V4H17ZM1 4H2V16H1ZM18 4H19V9H18ZM18 9H24V10H18ZM24 10H25V11H24ZM25 11H26V12H25ZM26 12H27V24H26ZM2 16H3V17H2ZM3 17H4V18H3ZM4 18H10V19H4ZM9 19H10V24H9ZM10 24H11V25H10ZM25 24H26V25H25ZM11 25H12V26H11ZM24 25H25V26H24ZM12 26H24V27H12Z"/><path fill="#a4a0ff" d="M4 2H16V3H4ZM3 3H4V4H3ZM16 3H17V4H16Z"/><path fill="#ffffff" d="M4 3H7V4H4ZM3 4H4V6H3ZM11 11H13V12H11ZM21 11H24V12H21ZM11 12H12V13H11Z"/><path fill="#716ef9" d="M7 3H16V4H7ZM2 4H3V6H2ZM4 4H18V6H4ZM2 6H18V7H2ZM2 7H8V8H2ZM12 7H18V8H12ZM2 8H7V12H2ZM13 8H18V9H13ZM2 12H8V13H2ZM2 13H9V16H2Z"/><path fill="#393698" d="M8 7H12V8H8Z"/><path fill="#4e4bb8" d="M7 8H13V9H7ZM7 9H12V10H7ZM7 10H11V11H7ZM7 11H10V12H7Z"/><path fill="#4b63df" d="M12 9H18V10H12ZM11 10H12V11H11ZM10 11H11V12H10ZM9 12H10V18H9Z"/><path fill="#dcf0ff" d="M12 10H18V11H12ZM10 12H11V18H10Z"/><path fill="#2b74e8" d="M18 10H19V16H18ZM17 16H18V17H17ZM16 17H17V18H16ZM10 18H16V19H10Z"/><path fill="#64baff" d="M19 10H24V11H19ZM24 11H25V12H24Z"/><path fill="#9fd0ff" d="M13 11H17V12H13ZM12 12H17V13H12ZM11 13H17V15H11ZM11 15H16V16H11ZM11 16H15V17H11Z"/><path fill="#7fb5f5" d="M17 11H18V16H17ZM16 16H17V17H16ZM11 17H16V18H11Z"/><path fill="#127eff" d="M19 11H21V12H19ZM19 12H26V15H19ZM20 15H26V16H20ZM21 16H26V20H21ZM10 19H15V20H10ZM10 20H16V21H10ZM20 20H26V21H20ZM10 21H26V24H10Z"/><path fill="#5e5bd0" d="M8 12H9V13H8Z"/><path fill="#87bcf8" d="M16 15H17V16H16ZM15 16H16V17H15Z"/><path fill="#0a4299" d="M19 15H20V16H19Z"/><path fill="#4a44c6" d="M3 16H9V17H3ZM4 17H9V18H4Z"/><path fill="#125dc7" d="M18 16H21V17H18ZM17 17H21V18H17ZM16 18H21V19H16ZM15 19H21V20H15Z"/><path fill="#1e6ee0" d="M16 20H20V21H16Z"/><path fill="#0952be" d="M11 24H25V25H11ZM12 25H24V26H12Z"/></svg>`;
const bar = pct => `<span class="bar"><b style="width:${Math.max(0, Math.min(100, Math.round(pct)))}%"></b></span>`;
const brand = () => `<div class="brand">${mark(28)}<span class="brand-name">Co_Agents</span></div>`;
const bot = (spriteIdx, size = 36) => `<span class="bot" style="--size:${size}px" aria-hidden="true">${botIcon(spriteIdx)}</span>`;
const badge = s => `<span class="tag ${s}"><em></em>${STATE_LABELS[s] || STATE_LABELS.done}</span>`;
const option = (v, name, sel) => `<option value="${esc(v)}" ${String(v) === String(sel) ? 'selected' : ''}>${esc(name)}</option>`;
const closeBtn = () => ib('close', 'x', '关闭');

function spriteForAgent(agentId) {
  return AGENT_SPRITE_MAP[agentId] ?? 0;
}

function getAgent(agentId) {
  return AGENTS.find(a => a.id === agentId) || {
    id: agentId || 'antigravity',
    name: agentId || 'Antigravity',
    sub: '',
    defaultModel: '',
    approvalLevel: 'turbo',
    modelCatalog: []
  };
}

function getPrimaryAgents() {
  const list = PRIMARY_AGENT_IDS.map(id => AGENTS.find(a => a.id === id)).filter(Boolean);
  return list.length ? list : AGENTS.slice(0, 5);
}

function getAgentModels(agentId) {
  const a = getAgent(agentId);
  const cat = a.availableModels || a.modelCatalog;
  if (Array.isArray(cat) && cat.length) return cat;
  return [{ id: a.defaultModel || 'default', label: a.modelLabel || a.defaultModel || '默认模型' }];
}

function getModelLabel(agentId, modelId) {
  const list = getAgentModels(agentId);
  if (!modelId) {
    const a = getAgent(agentId);
    const def = list.find(m => m.id === a.defaultModel) || list[0];
    return def?.label || a.defaultModel || '默认模型';
  }
  const hit = list.find(m => m.id === modelId || m.id.toLowerCase() === String(modelId).toLowerCase());
  return hit ? hit.label : modelId;
}

function approvalLabel(levelId) {
  const idx = APPROVAL_IDS.indexOf(levelId || 'turbo');
  return APPROVAL_NAMES[idx >= 0 ? idx : 2];
}

function formatCompactTokens(n) {
  const num = Number(n) || 0;
  if (num >= 1000000) return `${(num / 1000000).toFixed(2)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return String(num);
}

function hashTheme(str = '') {
  let h = 0;
  const s = String(str || '');
  for (let k = 0; k < s.length; k++) h = ((h << 5) - h + s.charCodeAt(k)) | 0;
  return Math.abs(h) % 4;
}

function cleanDisplayTitle(raw = '') {
  const s = String(raw || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s || '未命名任务';
}

function resolveProjectForDir(dir = '', meta = null) {
  if (meta?.projectKey) {
    const byKey = PROJECTS.find(p => p.key === meta.projectKey);
    if (byKey) return { key: byKey.key, name: byKey.name, dir: byKey.dir };
  }
  if (meta?.projectName) {
    const byName = PROJECTS.find(p => p.name.toLowerCase() === String(meta.projectName).toLowerCase());
    if (byName) return { key: byName.key, name: byName.name, dir: byName.dir };
  }
  const cleanDir = String(dir || '').trim();
  if (cleanDir && cleanDir !== '~') {
    const exact = PROJECTS.find(p => p.dir === cleanDir || cleanDir.startsWith(p.dir + '/'));
    if (exact) return { key: exact.key, name: exact.name, dir: exact.dir };
    const base = cleanDir.split('/').filter(Boolean).pop() || '本地工作区';
    const byBase = PROJECTS.find(p => p.name.toLowerCase() === base.toLowerCase());
    if (byBase) return { key: byBase.key, name: byBase.name, dir: byBase.dir };
    return { key: `dir:${base.toLowerCase()}`, name: base, dir: cleanDir };
  }
  return { key: 'default', name: 'Co_Agents', dir: DEFAULT_WORKSPACE };
}

function inferEffortForModel(agentId, modelId) {
  const low = String(modelId || '').toLowerCase();
  if (/ultrafast|lite|flash|helium|medium|low/.test(low)) return 0;
  if (/xhigh|ultra|6\.3|carbon|pro|evolving/.test(low)) return 2;
  return 1;
}

function pickModelByEffort(agentId, targetEffort, currentModelId) {
  const list = getAgentModels(agentId);
  if (list.length <= 1) return currentModelId || list[0]?.id || '';
  if (targetEffort === 0) {
    const fast = list.find(m => /ultrafast|lite|flash|helium/i.test(m.id));
    return fast ? fast.id : list[list.length - 1].id;
  }
  if (targetEffort === 2) {
    const deep = list.find(m => /xhigh|ultra|6\.3|evolving|carbon/i.test(m.id));
    return deep ? deep.id : list[0].id;
  }
  return list[Math.min(1, list.length - 1)].id;
}

function getAgentShortAlias(agentId) {
  const ag = getAgent(agentId);
  if (ag?.avatar) return String(ag.avatar).toUpperCase();
  if (agentId === 'antigravity') return 'AG';
  if (agentId === 'codex-personal') return 'CX';
  if (agentId === 'claude-code') return 'CC';
  if (agentId === 'codex-worker') return 'TC';
  if (agentId === 'dsh') return 'DS';
  return String(agentId || 'AG').slice(0, 3).toUpperCase();
}

function decorateJobsMultiSession(jobs = []) {
  const counts = new Map();
  for (const j of jobs) {
    if (!j?.agentId) continue;
    counts.set(j.agentId, (counts.get(j.agentId) || 0) + 1);
  }
  const seen = new Map();
  for (const j of jobs) {
    const aid = j?.agentId;
    if ((counts.get(aid) || 0) >= 2) {
      const ord = (seen.get(aid) || 0) + 1;
      seen.set(aid, ord);
      j.seatOrdinal = ord;
      j.seatAlias = `${getAgentShortAlias(aid)}#${ord}`;
    } else {
      delete j.seatOrdinal;
      delete j.seatAlias;
    }
  }
  return jobs;
}

function inferClientSeatTier(agentId, modelId = '') {
  const models = getAgentModels(agentId);
  const cleanMod = String(modelId || '').trim();
  if (cleanMod && models.length) {
    const hit = models.find(m => m.id === cleanMod || m.id.toLowerCase() === cleanMod.toLowerCase());
    if (hit?.costTier) return String(hit.costTier).toUpperCase();
  }
  const low = cleanMod.toLowerCase();
  if (/helium/.test(low)) return 'T2';
  if (/^o3\b|gpt-5|gemini-2\.5-pro|opus/.test(low)) return agentId === 'dsh' ? 'T2' : 'T1';
  if (/doubao|seed|deepseek|glm|kimi|coze/.test(low)) return 'T3';
  if (SOTA_AGENT_SET.has(agentId)) return 'T1';
  if (agentId === 'dsh') return 'T2';
  return 'T3';
}

function pickComplementaryModelClient(agentId, currentModelId = '', targetStage = 1) {
  const list = getAgentModels(agentId).filter(m => !m.quotaWarn);
  if (!list.length) return currentModelId || '';
  const curSpec = list.find(m => m.id === currentModelId) || null;
  if (targetStage === 2) {
    const het = list.find(m => curSpec?.family && m.family && m.family !== curSpec.family)
      || list.find(m => Array.isArray(m.roles) && m.roles.includes('review') && m.id !== currentModelId);
    if (het) return het.id;
  }
  const fastAlt = list.find(m => m.id !== currentModelId && (m.speed === 'fast' || /ultrafast|flash|helium|turbo|lite/i.test(m.id)))
    || list.find(m => m.id !== currentModelId);
  return fastAlt ? fastAlt.id : (currentModelId || list[0].id);
}

/* =========================================================================
   3. Convert Real Hub Thread + Detail into Unified Office Room Model
   ========================================================================= */
function threadToOfficeRoom(t, detail = null) {
  const src = detail && detail.id === t.id ? { ...t, ...detail } : t;
  const meta = src.warRoomMeta || {};
  const proj = resolveProjectForDir(src.dir, meta);
  const theme = typeof meta.officeTheme === 'number'
    ? Math.abs(Math.trunc(meta.officeTheme)) % 4
    : hashTheme(src.id || proj.name);

  const isActionableNeed = n => Boolean(
    n
    && !['collab_failed', 'circuit_broken', 'review_rejected', 'merge_ready'].includes(n.kind)
    && (n.actionType === 'respond' || isGate(n) || desktopPrompt(n) || n.interactive === true || n.requestId)
  );
  const rawNeeds = NEEDS_YOU.filter(n => n.threadId === src.id);
  const pendingNeeds = [
    ...rawNeeds.filter(isActionableNeed),
    ...rawNeeds.filter(n => !isActionableNeed(n))
  ];
  if (src.id === activeThreadId && preferredRequestId) {
    const idx = pendingNeeds.findIndex(n => requestIdOf(n) === preferredRequestId);
    if (idx > 0) pendingNeeds.unshift(...pendingNeeds.splice(idx, 1));
  }
  const waitingAction = pendingNeeds[0] || src.waitingAction || null;

  let jobs = [];
  if (src.type === 'collab' && Array.isArray(src.steps) && src.steps.length) {
    const coreSteps = src.steps.filter(s => s.kind !== 'followup');
    const followups = src.steps.filter(s => s.kind === 'followup');
    const baseList = (coreSteps.length ? coreSteps : src.steps).slice(0, 8);
    // A follow-up or a later DAG step may itself be waiting on a real request.
    // Prioritize interactive approvals/questions/gates ahead of passive status badges.
    const needsByStep = new Map();
    const pendingIdsByStep = new Map();
    for (const need of [...pendingNeeds, src.waitingAction].filter(Boolean)) {
      const actionable = isActionableNeed(need);
      let step = need.stepId
        ? src.steps.find(st => st.id === need.stepId)
        : baseList.find(st => st.state === 'active' && (!need.agentId || st.agentId === need.agentId))
          || baseList.find(st => st.agentId === need.agentId);
      if (!step && actionable) {
        step = baseList.find(st => st.state === 'active') || baseList[0] || src.steps[0];
      }
      if (!step) continue;
      if (actionable) {
        const rid = requestIdOf(need) || `${need.kind || 'need'}:${need.title || ''}`;
        if (!pendingIdsByStep.has(step.id)) pendingIdsByStep.set(step.id, new Set());
        pendingIdsByStep.get(step.id).add(rid);
      }
      const existing = needsByStep.get(step.id);
      if (!existing || (!isActionableNeed(existing) && actionable)) {
        needsByStep.set(step.id, need);
      }
      if (!baseList.includes(step)) baseList.push(step);
    }

    jobs = baseList.map(st => {
      const ag = getAgent(st.agentId);
      const isTerminatedStep = st.state === 'terminated' || st.state === 'abandoned' || Boolean(src.cancelled && st.state !== 'done' && st.state !== 'skipped');
      const isReviewRejected = !isTerminatedStep && st.state === 'failed'
        && Boolean(st.reviewRejected || (st.kind === 'review' && st.verdict === 'CHANGES_REQUESTED'));
      let s = 'queued';
      if (st.state === 'active') s = 'run';
      else if (isTerminatedStep) s = 'terminated';
      else if (st.state === 'blocked' || st.state === 'failed' || isReviewRejected) s = 'wait';
      else if (st.state === 'paused') s = 'paused';
      else if (st.state === 'done' || st.state === 'skipped') s = 'done';

      // Overlay active ad-hoc followup for this specific workstation session (falling back to agentId for legacy followups)
      const latestFollow = [...followups].reverse().find(f =>
        f.parentStepId ? f.parentStepId === st.id : f.agentId === st.agentId
      );
      if (latestFollow && latestFollow.state === 'active') {
        s = 'run';
      }
      const gate = (!isTerminatedStep && st.decisionGate?.status === 'pending') ? st.decisionGate : null;
      let stepNeed = isTerminatedStep ? null : needsByStep.get(st.id);
      if (gate && (!stepNeed || isGate(stepNeed))) {
        stepNeed = { ...gate, kind: 'decision_gate', stepId: st.id, detail: gate.question };
      }
      if (!isTerminatedStep && stepNeed && stepNeed.kind !== 'merge_ready') s = 'wait';

      // Persistent stage: never flip stage columns dynamically just because another step finished!
      let stage = typeof st.stage === 'number' ? st.stage : 1;
      if (st.stage === undefined) {
        if (st.kind === 'plan' || st.role === 'plan') stage = 0;
        else if (st.kind === 'review' || st.kind === 'join') stage = 2;
      }

      const pct = s === 'done' ? 100 : s === 'terminated' ? 100 : s === 'run' ? 62 : s === 'wait' ? 48 : s === 'paused' ? 40 : 0;
      const modelId = st.modelOverride || ag.defaultModel || '';
      const permLevel = st.approvalLevel || (st.readonly ? 'readonly' : (ag.approvalLevel || 'turbo'));
      const effort = typeof st.effort === 'number' ? st.effort : inferEffortForModel(ag.id, modelId);

      let nowText = '';
      if (isGate(stepNeed)) {
        nowText = stepNeed.detail || stepNeed.question;
      } else if (isReviewRejected) {
        nowText = `验收未通过（CHANGES_REQUESTED）：${st.error || st.checkpoint?.comment || '需按审查意见修复后复审'}`;
      } else if (stepNeed) {
        nowText = `${stepNeed.title}${stepNeed.detail ? '：' + stepNeed.detail : ''}`;
      } else if (st.error) {
        nowText = `执行受阻：${st.error}`;
      } else if (s === 'run' && src.liveProgress?.label && (src.liveProgress.stepId ? src.liveProgress.stepId === st.id : (!src.liveProgress.agentId || src.liveProgress.agentId === st.agentId))) {
        nowText = src.liveProgress.label;
      } else if (st.checkpoint?.comment) {
        nowText = st.checkpoint.comment;
      } else if (s === 'terminated') {
        nowText = st.checkpoint?.comment || `已手动终止「${st.title || st.label}」。`;
      } else if (s === 'done') {
        nowText = `已完成「${st.title || st.label}」。`;
      } else {
        nowText = st.prompt || src.preview || '';
      }

      const stepMsg = Array.isArray(src.messages)
        ? [...src.messages].reverse().find(m => m && m.from !== 'me' && m.stepId === st.id)
        : null;
      const rawStepOutput = st.resultText || (stepMsg ? stripStepHeaderPrefix(stepMsg.text, st.title, st.label) : '');
      const stepTools = Array.isArray(st.tools) && st.tools.length
        ? st.tools
        : (Array.isArray(stepMsg?.tools) ? stepMsg.tools : []);
      const stepThinking = st.thinking || stepMsg?.thinking || '';
      const artifactFromText = !st.offloadedArtifact && rawStepOutput
        ? (rawStepOutput.match(/(\.co_agents\/artifacts\/[^\s)`"']+)/)?.[1] || null)
        : null;

      return {
        stepId: st.id,
        agentId: ag.id,
        a: spriteForAgent(ag.id),
        title: cleanDisplayTitle(st.title || st.label || ag.name).slice(0, 36),
        desc: st.prompt || src.title || '',
        kind: st.kind || 'worker',
        role: st.role || (st.kind === 'review' ? 'review' : 'worker'),
        verdict: st.verdict || '',
        approvedByOwner: Boolean(st.approvedByOwner),
        reviewRejected: isReviewRejected,
        stage,
        s,
        pct,
        now: cleanDisplayTitle(nowText).slice(0, 180),
        resultText: rawStepOutput,
        resultDigest: st.resultDigest || '',
        errorText: st.error || '',
        tools: stepTools,
        thinking: stepThinking,
        attempts: st.attempts || 0,
        modelId,
        permLevel,
        effort,
        worktree: st.worktree || null,
        pauseReason: st.pauseReason || null,
        tokenUsage: st.tokenUsage || null,
        offloadedArtifact: st.offloadedArtifact || artifactFromText || null,
        lastOrchestrationChange: st.lastOrchestrationChange || null,
        handoffFrom: st.handoffFrom || null,
        decisionGate: isGate(stepNeed) ? stepNeed : null,
        failed: !isTerminatedStep && (st.state === 'failed' || isReviewRejected),
        circuitBroken: !isTerminatedStep && Boolean(st.circuitBroken),
        dependsOn: Array.isArray(st.dependsOn) ? st.dependsOn : [],
        seatOrdinal: st.seatOrdinal || undefined,
        seatAlias: st.seatAlias || undefined,
        pendingCount: isTerminatedStep ? 0 : (pendingIdsByStep.get(st.id)?.size || (isActionableNeed(stepNeed) ? 1 : 0)),
        waitingAction: stepNeed || null
      };
    });
    decorateJobsMultiSession(jobs);
  } else {
    const aid = (Array.isArray(src.agentIds) && src.agentIds[0]) || 'antigravity';
    const ag = getAgent(aid);
    let s = meta.terminatedAt ? 'terminated' : 'done';
    if (src.status === 'waiting' || waitingAction) s = 'wait';
    else if (src.status === 'running') s = 'run';

    const customStep = meta.customStepMeta || {};
    const modelId = meta.modelOverride || customStep.modelOverride || ag.defaultModel || '';
    const permLevel = meta.approvalLevel || customStep.approvalLevel || ag.approvalLevel || 'turbo';
    const effort = typeof meta.effort === 'number'
      ? meta.effort
      : (typeof customStep.effort === 'number' ? customStep.effort : inferEffortForModel(ag.id, modelId));

    let nowText = '';
    if (waitingAction) {
      nowText = `${waitingAction.title || '等待确认'}${waitingAction.detail ? '：' + waitingAction.detail : ''}`;
    } else if (src.runtimeError) {
      nowText = `上次运行提示：${src.runtimeError}`;
    } else if (src.liveProgress?.label) {
      nowText = src.liveProgress.label;
    } else {
      nowText = src.preview || '点击查看对话详情或继续下达补充指令。';
    }

    const lastSinglePeer = Array.isArray(src.messages)
      ? [...src.messages].reverse().find(m => m && m.from !== 'me')
      : null;

    jobs = [{
      stepId: 'main',
      agentId: ag.id,
      a: spriteForAgent(ag.id),
      title: cleanDisplayTitle(meta.subtaskTitle || customStep.title || meta.intentSummary || src.title).slice(0, 36),
      desc: meta.subtaskDesc || customStep.prompt || src.preview || src.title || '',
      stage: 1,
      s,
      pct: s === 'done' ? 100 : s === 'run' ? 60 : 48,
      now: cleanDisplayTitle(nowText).slice(0, 180),
      resultText: lastSinglePeer?.text || '',
      resultDigest: '',
      errorText: src.runtimeError || '',
      tools: Array.isArray(lastSinglePeer?.tools) ? lastSinglePeer.tools : [],
      thinking: lastSinglePeer?.thinking || '',
      modelId,
      permLevel,
      effort,
      worktree: null,
      decisionGate: null,
      failed: Boolean(src.runtimeError && s !== 'run'),
      circuitBroken: false,
      dependsOn: [],
      pendingCount: pendingNeeds.filter(isActionableNeed).length || (isActionableNeed(waitingAction) ? 1 : 0),
      waitingAction
    }];
  }

  const pct = jobs.length ? Math.round(jobs.reduce((acc, j) => acc + j.pct, 0) / jobs.length) : 100;
  const hasQueued = jobs.some(j => j.s === 'queued');
  const hasRealWait = jobs.some(j => j.s === 'wait');
  const hasRun = jobs.some(j => j.s === 'run');
  const hasPaused = jobs.some(j => j.s === 'paused');
  const roomPhase = hasRealWait
    ? 'wait'
    : (hasRun || (hasQueued && (src.status === 'running' || src.convergence === 'active')))
      ? 'run'
      : (hasPaused || (hasQueued && !src.cancelled && src.status === 'waiting'))
        ? 'paused'
        : 'done';

  const budgetPaused = Boolean(
    src.type === 'collab'
    && Array.isArray(src.steps)
    && src.steps.some(st => st.state === 'paused' && (st.pauseReason === 'budget_cap_exceeded' || st.pauseReason === 'sota_budget_cap_exceeded'))
  );
  const sotaBudgetPaused = Boolean(
    src.type === 'collab'
    && Array.isArray(src.steps)
    && src.steps.some(st => st.state === 'paused' && st.pauseReason === 'sota_budget_cap_exceeded')
  );
  const stagnationPaused = Boolean(
    src.type === 'collab'
    && Array.isArray(src.steps)
    && src.steps.some(st => st.state === 'paused' && st.pauseReason === 'zero_progress_stagnation')
  );

  return {
    id: src.id,
    type: src.type || 'single',
    title: cleanDisplayTitle(meta.intentSummary || src.title).slice(0, 42),
    goal: cleanDisplayTitle(src.messages?.[0]?.text || src.title),
    dir: src.dir || DEFAULT_WORKSPACE,
    projectKey: proj.key,
    projectName: proj.name,
    theme,
    useWorktree: Boolean(src.useWorktree),
    updatedAt: src.updatedAt,
    phase: roomPhase,
    pct,
    jobs,
    orchestrationVersion: src.orchestrationVersion || 1,
    orchestrationHistory: Array.isArray(src.orchestrationHistory) ? src.orchestrationHistory : [],
    economyAlert: src.economyAlert || null,
    cancelled: Boolean(src.cancelled),
    tokenUsage: src.tokenUsage || null,
    budgetPaused,
    sotaBudgetPaused,
    stagnationPaused,
    messages: Array.isArray(src.messages) ? src.messages : [],
    preview: src.preview || '',
    lastAgentReply: src.lastAgentReply || '',
    lastAgentFrom: src.lastAgentFrom || '',
    lastReplyAt: src.lastReplyAt || null,
    hasFailedStep: Boolean(
      !src.cancelled && (
        (src.failedStepCount || 0) > 0
        || (Array.isArray(src.steps) && src.steps.some(st => st?.state === 'failed'))
      )
    ),
    rawPassthrough: Boolean(meta?.rawPassthrough || meta?.directMode),
    liveProgress: src.liveProgress || null,
    waitingAction,
    runtimeError: src.runtimeError || null,
    warRoomMeta: meta
  };
}

function getAllRooms() {
  const rooms = THREADS.map(t => threadToOfficeRoom(t, activeDetail && activeDetail.id === t.id ? activeDetail : null));
  if (view === 'room' && activeDetail?.id === activeThreadId && !rooms.some(r => r.id === activeThreadId)) {
    rooms.push(threadToOfficeRoom(activeDetail));
  }
  return rooms;
}

function getFirstImportantSeat(r) {
  for (const st of ['wait', 'run', 'paused', 'queued', 'done']) {
    const idx = r.jobs.findIndex(j => j.s === st);
    if (idx >= 0) return idx;
  }
  return 0;
}

/* =========================================================================
   4. Top Navigation Header
   ========================================================================= */
function renderHeader() {
  const larkConnected = LARK_STATUS?.enabled;
  const botLabel = WAR_ROOM_CFG.larkBotName || 'Co_Agents 助手';
  const waitCount = NEEDS_YOU.length;
  const unreadCount = getUnreadMessageCount();

  const html = `
    <div class="bar-inner row">
      ${btn('home', brand(), 'logo', '返回任务办公室')}
      <span class="demo desk top-demo" title="飞书双向同步状态">
        <span class="sync-led ${larkConnected ? '' : 'off'}"></span>
        <span>飞书直通：${esc(botLabel)}</span>
      </span>
      <nav class="row" aria-label="主视图切换">
        ${btn('home', i('building-2', 17) + '办公室', view !== 'plan' ? 'sel' : '')}
        ${btn('plan', i('workflow', 17) + '任务编排', view === 'plan' ? 'sel' : '')}
      </nav>
      <span class="spacer"></span>
      ${btn('inbox', i('messages-square', 17) + `<span class="desk top-lbl">消息</span><b class="${unreadCount ? 'unread' : ''}">${unreadCount}</b>`, 'pending inbox-trigger', '查看任务完成消息与 Agents 答复')}
      ${btn('pending', i('bell', 17) + `<span class="desk top-lbl">待处理</span><b>${waitCount}</b>`, 'pending' + (waitCount ? ' show' : ''), '查看所有待处理审批与提问')}
      <span class="sep desk top-sep"></span>
      ${ib('defaults:0', 'settings', 'Agent 默认模型与审批设置', '', 19)}
      ${ib('hub-menu', 'ellipsis', '配额、远程配对与常驻 Bots 控制台', 'more-btn', 20)}
    </div>
  `;
  if (html === lastHeaderHtml) return;
  patchElementHtml(TOP, html);
  lastHeaderHtml = html;
}

/* =========================================================================
   5. View 1: 任务办公室 Lobby (view === 'home')
   ========================================================================= */
function renderOfficeMiniCard(r) {
  const focusSeat = r.jobs[getFirstImportantSeat(r)] || r.jobs[0];
  let brief = '';
  if (r.phase === 'wait') {
    brief = `${getAgent(focusSeat.agentId).name} 等你确认：${short(focusSeat.now, 44)}`;
  } else if (r.phase === 'run') {
    const runningTitles = r.jobs.filter(j => j.s === 'run').map(j => `${getAgent(j.agentId).name} · ${j.title}`);
    brief = runningTitles.join(' / ') || focusSeat.now;
  } else if (r.phase === 'paused') {
    brief = r.budgetPaused
      ? '💰 触发单任务 Token 预算护栏暂停，进入办公室可一键放行'
      : r.stagnationPaused
        ? '🛑 触发多轮零进展空转止损，建议转交 T1 主力接手'
        : '工位已暂停，进入办公室可一键恢复';
  } else {
    const replySnippet = getThreadReplySnippet(r);
    const sender = r.lastAgentFrom ? `${getAgent(r.lastAgentFrom).name}：` : '';
    brief = replySnippet
      ? short(`${sender}${replySnippet}`, 56)
      : short(r.jobs[r.jobs.length - 1]?.now || '全部工位已完成，点击查看完整对话', 48);
  }
  const unreadMark = r.phase === 'done' && isRoomUnread(r)
    ? `<span class="recent-done-note"><em class="inbox-dot" style="margin-top:0;"></em>新答复</span>`
    : '';

  const tokChip = r.tokenUsage?.totalTokens > 0
    ? `<span class="sep"></span><span title="SOTA 净耗 ${formatCompactTokens(r.tokenUsage.sotaNetTokens || 0)} · 交互税 ${r.tokenUsage.interactionPct || 0}% · Cache ${r.tokenUsage.cacheHitPct || 0}%">🪙 ${r.tokenUsage.sotaNetTokens > 0 ? 'SOTA ' + formatCompactTokens(r.tokenUsage.sotaNetTokens) : (r.tokenUsage.source === 'estimated' ? '~' : '') + formatCompactTokens(r.tokenUsage.totalTokens)}</span>`
    : '';

  return btn(
    `enter:${encodeURIComponent(r.id)}`,
    `<div class="thumbnail">${officeArt(-1, r.jobs, r.theme)}</div>
     <div class="rm-info">
       <div class="between card-head-row">
         <span class="project row">${i('folder', 15)}<span class="one">${esc(r.projectName)}</span>${r.useWorktree ? '<span class="proj-wt">· 🌿</span>' : ''}${unreadMark}</span>
         ${badge(r.phase)}
       </div>
       <div class="between rm-title">
         <h2 class="one">${esc(r.title)}</h2>
         ${i('arrow-up-right', 19)}
       </div>
       <div class="brief one ${r.phase === 'wait' ? 'needs' : ''}">${esc(brief)}</div>
       <div class="row mini-progress">
         ${bar(r.pct)}
         <strong>${r.pct}%</strong>
         <span class="sep"></span>
         ${i('armchair', 15)}${r.jobs.length} 个工位${tokChip}
       </div>
     </div>`,
    'mini',
    `进入办公室 · ${r.title}`,
    `room:${r.id}`
  );
}

function renderLobby() {
  const allRooms = getAllRooms();

  // Build project options merging discovered local projects + active room projects
  const projMap = new Map();
  for (const p of PROJECTS) projMap.set(p.key, p.name);
  for (const r of allRooms) if (!projMap.has(r.projectKey)) projMap.set(r.projectKey, r.projectName);

  const byProject = allRooms.filter(r => projectFilter === 'all' || r.projectKey === projectFilter);
  const byAgent = agentFilter === 'all'
    ? byProject
    : byProject.filter(r => r.jobs.some(j => j.agentId === agentFilter));
  const bySearch = searchQuery.trim()
    ? byAgent.filter(r => `${r.title} ${r.projectName} ${r.jobs.map(j => j.title + ' ' + getAgent(j.agentId).name).join(' ')}`.toLowerCase().includes(searchQuery.trim().toLowerCase()))
    : byAgent;

  const filtered = bySearch.filter(r => filter === 'all' || r.phase === filter);

  let showcase = [];
  let foldedDone = [];
  if (filter === 'all') {
    const activeOnes = filtered.filter(r => r.phase !== 'done');
    const doneOnes = filtered.filter(r => r.phase === 'done');
    const nowMs = Date.now();
    const keepDone = [];
    const olderDone = [];
    for (const d of doneOnes) {
      const evMs = getThreadEventMs(d);
      const isRecent = evMs > 0 && (nowMs - evMs) <= RECENT_DONE_KEEP_MS;
      const isUnread = isRoomUnread(d);
      if ((isUnread || isRecent) && keepDone.length < RECENT_DONE_KEEP_MAX) {
        keepDone.push(d);
      } else {
        olderDone.push(d);
      }
    }
    if (activeOnes.length > 0 || keepDone.length > 0) {
      showcase = [...activeOnes, ...keepDone];
      foldedDone = olderDone;
    } else {
      // Keep top 3 recent offices visible when idle so the lobby always feels alive
      showcase = doneOnes.slice(0, 3);
      foldedDone = doneOnes.slice(3);
    }
  } else {
    showcase = filtered.slice(0, 24);
  }

  const triageBarHtml = lobbyTriageHint
    ? `<div class="triage-hint-bar">
         <span>
           <strong>📁 ${esc(lobbyTriageHint.isDefaultFallback
             ? `暂落默认：${lobbyTriageHint.projectName}（启动后由主控分流）`
             : `匹配项目：${lobbyTriageHint.projectName}`)}</strong>
           &nbsp;·&nbsp;
           ${lobbyTriageHint.explicitAgentsText
             ? `<strong>🎯 已点名：${esc(lobbyTriageHint.explicitAgentsText)}</strong>`
             : `<strong>🧠 由主控 Agent（${esc(lobbyTriageHint.commanderName || 'Antigravity')}）自动判断是否编排</strong>`}
         </span>
         <span class="small muted">点「直接启动」由主控自动编排并开跑，点「编排任务」可先预览微调</span>
       </div>`
    : '';

  const tabs = [
    ['all', '全部', bySearch.length],
    ['run', '进行中', bySearch.filter(r => r.phase === 'run').length],
    ['wait', '待处理', bySearch.filter(r => r.phase === 'wait').length],
    ['paused', '已暂停', bySearch.filter(r => r.phase === 'paused').length],
    ['done', '已完成', bySearch.filter(r => r.phase === 'done').length]
  ].filter(([k, , cnt]) => k !== 'paused' || cnt > 0);

  return `
    <div class="lobby">
      <div class="between lobby-title">
        <h1>任务办公室</h1>
        <div class="row">
          ${btn('toggle-direct', i('terminal', 15) + (directComposeOpen ? '返回编排模式' : '⚡ 直连单机'), directComposeOpen ? 'butter' : 'outline', '绕过办公室编排，100% 原样转发指令给单机 Agent（零提示词拼接）')}
          ${btn('examples', i('sparkles', 15) + '试试示例', 'ghost')}
          ${btn('new', i('plus', 16) + '新建任务', 'outline')}
        </div>
      </div>

      ${NEEDS_YOU.length ? `
        <button type="button" class="waiting-strip" data-act="pending">
          <em class="light wait"></em>
          <span class="grow one">有 <strong>${NEEDS_YOU.length}</strong> 个工位正在等待你确认或授权，点击立即处理</span>
          ${i('chevron-right', 15)}
        </button>
      ` : ''}

      ${directComposeOpen ? `
        <div class="compose-shell direct-shell">
          <div class="direct-head between">
            <div class="row" style="gap:8px;flex-wrap:wrap;">
              <span class="direct-pill">⚡ 直连单机应急通道</span>
              <span class="small muted">100% 原样转发你的指令 · 不拼接任何角色、记忆或编排提示词</span>
            </div>
            <span class="small muted desk">飞书应急口令：<code>/raw @agent 指令</code> 或 <code>/raw on</code></span>
          </div>
          <div class="direct-controls row">
            <label class="direct-select row">
              <span>单机 Agent</span>
              <select id="directAgentSelect" aria-label="选择直连单机 Agent">
                ${getPrimaryAgents().map(a => option(a.id, `${a.name}${a.defaultModel ? ' · ' + getModelLabel(a.id, a.defaultModel) : ''}`, directAgentId)).join('')}
              </select>
            </label>
            <label class="direct-select grow row">
              <span>工作目录</span>
              <select id="directDirSelect" aria-label="选择直连工作目录">
                ${option('', `默认目录 (${DEFAULT_WORKSPACE})`, directCustomDir)}
                ${PROJECTS.map(p => option(p.dir, `${p.name} (${p.dir})`, directCustomDir)).join('')}
                ${RECENT_WORKSPACES.filter(d => !PROJECTS.some(p => p.dir === d)).map(d => option(d, d, directCustomDir)).join('')}
              </select>
            </label>
          </div>
          <div class="direct-input-row">
            ${renderAttachmentTrigger('lobby')}
            <textarea id="direct-prompt-input" rows="2" placeholder="输入原始指令（将一字不改直发所选单机 Agent，不附加任何提示词）…" aria-label="直连单机原始指令">${esc(directPromptText)}</textarea>
            <button type="button" class="primary" data-act="direct-launch" ${dispatching ? 'disabled' : ''}>${i('zap', 15)}${dispatching && dispatchingMode === 'direct' ? '直发中…' : '原样直发'}</button>
          </div>
          ${renderAttachmentTray('lobby')}
        </div>
      ` : `
        <div class="compose-shell">
          <div data-mention-slot="goal">${renderMentionPopover('goal')}</div>
          <form id="quick" class="compose row">
            ${bot(0, 41)}
            ${renderAttachmentTrigger('lobby')}
            <input id="goal" name="goal" maxlength="400" aria-label="任务目标" placeholder="描述任务、粘贴截图或传文件…（支持 @Agent 或 #项目）" autocomplete="off" value="${esc(composeGoal)}" />
            <button type="button" class="outline" data-act="quick-launch" title="由主控 Agent 自动判断是否需要编排并立即启动" ${dispatching ? 'disabled' : ''}>${i('zap', 15)}${dispatching && dispatchingMode === 'quick' ? '主控编排中…' : '直接启动'}</button>
            <button type="submit" class="primary" ${dispatching ? 'disabled' : ''}>编排任务 ${i('arrow-right', 17)}</button>
          </form>
          ${renderAttachmentTray('lobby')}
        </div>
        ${triageBarHtml}
      `}

      <div class="between filters">
        <div class="row tab-filter">
          ${tabs.map(([s, n, cnt]) => btn(`filter:${s}`, `${n}<span>${cnt}</span>`, s === filter ? 'sel' : '')).join('')}
        </div>
        <div class="filter-right">
          <label class="lobby-search" aria-label="搜索办公室">
            ${i('search', 14)}
            <input id="lobbySearch" type="search" placeholder="搜索任务或模型…" value="${esc(searchQuery)}" />
          </label>
          <label class="projectfilter row">
            ${i('bot', 15)}
            <select id="agentFilter" aria-label="按 Agent 筛选">
              ${option('all', '所有 Agent', agentFilter)}
              ${AGENTS.map(a => option(a.id, `${a.name}${a.status === 'running' ? ' · 运行中' : a.status === 'waiting' ? ' · 待处理' : ''}`, agentFilter)).join('')}
            </select>
            ${i('chevron-down', 14)}
          </label>
          <label class="projectfilter row">
            ${i('folder', 15)}
            <select id="projectFilter" aria-label="按本地项目筛选">
              ${option('all', `所有项目 (${PROJECTS.length || projMap.size})`, projectFilter)}
              ${Array.from(projMap.entries()).map(([k, name]) => option(k, name, projectFilter)).join('')}
            </select>
            ${i('chevron-down', 14)}
          </label>
        </div>
      </div>

      ${showcase.length
        ? `<div class="rooms">${showcase.map(renderOfficeMiniCard).join('')}</div>`
        : `<div class="blank section">当前筛选条件下暂无办公室。${btn('show-all', '查看全部办公室', 'link')}</div>`}

      ${foldedDone.length ? `
        <div class="completed">
          ${btn(
            'fold',
            `${i(openedCompleted ? 'chevron-down' : 'chevron-right', 15)}${i('circle-check', 17)}更早的已完成办公室 <strong>${foldedDone.length}</strong><span class="spacer"></span><span class="desk one">${esc(foldedDone.slice(0, 3).map(r => r.title).join('　/　'))}</span>`,
            'fold'
          )}
          ${openedCompleted ? `
            <div class="rooms">${foldedDone.slice(0, completedLimit).map(renderOfficeMiniCard).join('')}</div>
            ${foldedDone.length > completedLimit ? `<div class="center" style="margin-top:18px;">${btn('more-done', `加载更多历史办公室（剩余 ${foldedDone.length - completedLimit} 个）`, 'outline')}</div>` : ''}
          ` : ''}
        </div>
      ` : ''}
    </div>
  `;
}

function scheduleLobbyTriageHint() {
  clearTimeout(lobbyTriageTimer);
  const text = composeGoal.trim();
  if (!text) {
    lobbyTriageHint = null;
    const barEl = $('.triage-hint-bar');
    if (barEl) barEl.remove();
    return;
  }
  lobbyTriageTimer = setTimeout(async () => {
    try {
      const res = await fetch('/api/war-room/triage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: text, projectOnly: true, allowLlmTriage: false })
      });
      if (!res.ok) return;
      const plan = await res.json();
      const commanderName = getAgent(plan.commanderAgentId || WAR_ROOM_CFG.commanderAgentId || 'antigravity').name;
      lobbyTriageHint = {
        projectName: plan.project?.name || plan.projectName || '默认工作区',
        isDefaultFallback: Boolean(plan.isDefaultWorkspaceFallback),
        explicitAgentsText: (plan.explicitAgentIds || []).map(id => getAgent(id).name).join(' + '),
        commanderName
      };
      if (view === 'home') {
        const form = $('#quick');
        if (form) {
          const existing = $('.triage-hint-bar');
          const projLabel = lobbyTriageHint.isDefaultFallback
            ? `暂落默认：${lobbyTriageHint.projectName}（启动后由主控分流）`
            : `匹配项目：${lobbyTriageHint.projectName}`;
          const orchLabel = lobbyTriageHint.explicitAgentsText
            ? `<strong>🎯 已点名：${esc(lobbyTriageHint.explicitAgentsText)}</strong>`
            : `<strong>🧠 由主控 Agent（${esc(lobbyTriageHint.commanderName)}）自动判断是否编排</strong>`;
          const html = `<div class="triage-hint-bar">
            <span>
              <strong>📁 ${esc(projLabel)}</strong>
              &nbsp;·&nbsp;
              ${orchLabel}
            </span>
            <span class="small muted">点「直接启动」由主控自动编排并开跑，点「编排任务」可先预览微调</span>
          </div>`;
          if (existing) existing.outerHTML = html;
          else form.insertAdjacentHTML('afterend', html);
        }
      }
    } catch {}
  }, 220);
}

/* =========================================================================
   6. View 2: 任务编排 Interactive Stage & DAG Editor (view === 'plan')
   ========================================================================= */
function buildDraftJobFromAgent(agentId, title, desc, stage = 1, modelOverride = '', extra = {}) {
  const ag = getAgent(agentId);
  const modelId = modelOverride || ag.defaultModel || getAgentModels(ag.id)[0]?.id || '';
  const rawRole = String(extra?.role || '').trim();
  const isDefaultReadonlyRole = rawRole === 'review' || rawRole === 'plan' || (!rawRole && stage === 2);
  const resolvedPerm = extra?.permLevel
    || (typeof extra?.readonly === 'boolean'
        ? (extra.readonly ? 'readonly' : (ag.approvalLevel || 'turbo'))
        : (isDefaultReadonlyRole ? 'readonly' : (ag.approvalLevel || 'turbo')));
  return {
    ...(extra?.stepId ? { stepId: extra.stepId } : {}),
    agentId: ag.id,
    a: spriteForAgent(ag.id),
    title: title || '执行任务',
    desc: desc || '',
    role: rawRole || (stage === 2 && resolvedPerm === 'readonly' ? 'review' : (stage === 0 && resolvedPerm === 'readonly' ? 'plan' : 'worker')),
    ...(extra?.kind ? { kind: extra.kind } : {}),
    ...(Array.isArray(extra?.dependsOn) ? { dependsOn: extra.dependsOn } : {}),
    stage,
    modelId,
    permLevel: resolvedPerm,
    effort: inferEffortForModel(ag.id, modelId)
  };
}

function planToDraft(plan, rawGoal, method = 'auto', theme = 0, fixedProjectKey = '') {
  const goal = String(rawGoal || plan?.prompt || '').trim();
  const isDefaultFallback = Boolean(!fixedProjectKey && plan?.isDefaultWorkspaceFallback);
  const projectKey = fixedProjectKey || (isDefaultFallback ? '' : (plan?.project?.key || ''));
  const matchedProjectName = plan?.project?.name || plan?.projectName || '';
  const levelNum = plan?.difficulty === 'L3' ? 3 : plan?.difficulty === 'L2' ? 2 : 1;
  let jobs = [];

  if (Array.isArray(plan?.precomputedTasks) && plan.precomputedTasks.length) {
    jobs = plan.precomputedTasks.slice(0, 8).map((t, idx) => {
      const stg = typeof t.stage === 'number'
        ? t.stage
        : (t.role === 'review' ? 2 : (t.role === 'plan' ? 0 : 1));
      return buildDraftJobFromAgent(
        t.agentId || 'claude-code',
        t.title || `子任务 ${idx + 1}`,
        t.prompt || goal,
        stg,
        t.modelOverride,
        {
          stepId: t.id,
          role: t.role,
          kind: t.kind,
          dependsOn: t.dependsOn,
          permLevel: t.approvalLevel,
          readonly: t.readonly
        }
      );
    });
  } else if (plan?.mode === 'review' && Array.isArray(plan?.agentIds) && plan.agentIds.length >= 1) {
    const bAid = plan.agentIds[0] || 'claude-code';
    const rAid = plan.agentIds[1] || bAid;
    const bMod = plan.seatModels?.build || plan.modelOverrides?.[bAid] || '';
    const rMod = plan.seatModels?.review || (rAid === bAid ? pickComplementaryModelClient(rAid, bMod, 2) : (plan.modelOverrides?.[rAid] || ''));
    jobs = [
      buildDraftJobFromAgent(bAid, '代码实现与自测', goal, 1, bMod),
      buildDraftJobFromAgent(rAid, rAid === bAid ? '同端异模新会话复核' : '异构代码复核', `针对以下任务目标在独立新会话中审查前序代码改动、边界条件与回归测试：\n${goal}`, 2, rMod)
    ];
  } else if (Array.isArray(plan?.agentIds) && plan.agentIds.length > 1) {
    const workers = plan.agentIds.filter(id => id !== 'antigravity' && id !== 'dsh');
    const workerIds = workers.length ? workers.slice(0, 3) : ['claude-code', 'codex-worker'];
    jobs = [
      buildDraftJobFromAgent('antigravity', '拆解需求', `梳理目录结构与并行分工边界：${goal}`, 0),
      ...workerIds.map((id, k) =>
        buildDraftJobFromAgent(id, k === 0 ? '主模块实现' : '并行子模块与校验', goal, 1, plan.modelOverrides?.[id])
      ),
      buildDraftJobFromAgent('dsh', '代码复核', `交叉复核各并行工位的代码一致性与异常分支：${goal}`, 2)
    ].slice(0, 8);
  } else {
    const aid = plan?.agentIds?.[0] || 'claude-code';
    jobs = [
      buildDraftJobFromAgent(aid, cleanDisplayTitle(plan?.title || goal).slice(0, 24) || '执行主任务', goal, 1, plan?.modelOverrides?.[aid] || plan?.recommendedModel || '')
    ];
  }
  decorateJobsMultiSession(jobs);

  return {
    goal,
    sourceGoal: goal,
    title: cleanDisplayTitle(plan?.title || goal).slice(0, 36),
    projectKey,
    matchedProjectName,
    projectMatchSource: plan?.projectMatchSource || '',
    projectMatchConfidence: plan?.projectMatchConfidence || '',
    isDefaultWorkspaceFallback: isDefaultFallback,
    reroutedFromDefault: Boolean(plan?.reroutedFromDefault),
    customDir: '',
    fixedProject: Boolean(fixedProjectKey),
    method,
    level: levelNum,
    theme,
    reason: plan?.reason || '',
    triageSource: plan?.triageSource || '',
    triageMeta: plan?.triageMeta || null,
    jobs,
    edited: false,
    loadingTriage: false
  };
}

async function openPlanWithGoal(rawGoal = '', requestedMethod = 'auto', forceLlm = false) {
  const goal = String(rawGoal || composeGoal || draft?.goal || '').trim();
  const curTheme = draft?.theme ?? (THREADS.length % 4);
  const fixedProj = draft?.fixedProject ? draft.projectKey : (projectFilter !== 'all' ? projectFilter : '');
  const prevCustomDir = draft?.customDir || '';
  const shouldUseCommander = requestedMethod === 'auto' || Boolean(forceLlm);

  if (lobbyFiles.length) {
    planFiles = [...planFiles, ...lobbyFiles].slice(0, 10);
    lobbyFiles = [];
  }

  if (!draft || goal !== draft.goal || requestedMethod !== draft.method || forceLlm) {
    draft = planToDraft(
      {
        title: goal.slice(0, 32) || planFiles[0]?.name || '新建任务编排',
        difficulty: requestedMethod === 'l3' ? 'L3' : requestedMethod === 'l2' ? 'L2' : 'L1',
        mode: requestedMethod === 'l2' ? 'review' : 'single',
        agentIds: requestedMethod === 'l3' ? ['antigravity', 'claude-code', 'codex-worker', 'dsh'] : requestedMethod === 'l2' ? ['claude-code', 'dsh'] : ['antigravity'],
        triageSource: goal && shouldUseCommander ? 'commander_pending' : ''
      },
      goal,
      requestedMethod,
      curTheme,
      fixedProj
    );
    draft.customDir = prevCustomDir;
    draft.loadingTriage = Boolean(goal);
    draftIndex = Math.min(draft.jobs.length - 1, draft.level === 3 && draft.jobs.length > 1 ? 1 : 0);
  }
  composeGoal = '';
  lobbyTriageHint = null;
  go('plan');

  if (goal) {
    const seq = ++planTriageSeq;
    try {
      const res = await fetch('/api/war-room/triage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: goal,
          dir: draft?.customDir || '',
          projectKey: fixedProj,
          strategy: requestedMethod,
          allowLlmTriage: shouldUseCommander
        })
      });
      if (seq !== planTriageSeq) return;
      if (res.ok) {
        const livePlan = await res.json();
        if (draft && (!draft.edited || forceLlm)) {
          const keepCustomDir = draft.customDir || '';
          draft = planToDraft(livePlan, goal, requestedMethod, curTheme, fixedProj);
          draft.customDir = keepCustomDir;
          draft.loadingTriage = false;
          draftIndex = Math.min(draft.jobs.length - 1, draft.level === 3 && draft.jobs.length > 1 ? 1 : 0);
          if (view === 'plan') render();
        }
      } else if (draft) {
        draft.loadingTriage = false;
        if (view === 'plan') render();
      }
    } catch {
      if (seq === planTriageSeq && draft) {
        draft.loadingTriage = false;
        if (view === 'plan') render();
      }
    }
  }
}

function stagesOf(r) {
  return [0, 1, 2]
    .map(k => r.jobs.map((t, j) => ({ t, j })).filter(e => e.t.stage === k))
    .filter(group => group.length);
}

function renderTopology(r, isDraft = false) {
  const cols = stagesOf(r);
  const sel = isDraft ? draftIndex : seatIndex;
  const rows = Math.max(1, ...cols.map(c => c.length));
  return `
    <div class="topology" style="--columns:${cols.length};--rows:${rows}">
      <svg class="wiring" aria-hidden="true"></svg>
      ${cols.map(group => `
        <div class="lane" data-sync-key="lane:${group[0].t.stage}">
          <div class="g-label">${STEPS_LABELS[group[0].t.stage] || '执行'}${group.length > 1 ? ' · ' + group.length + ' 路并行' : ''}</div>
          <div class="col-tasks">
            ${group.map(({ t, j }) => `
              <button type="button" class="g-node ${sel === j ? 'chosen' : ''}" data-act="${isDraft ? 'pick' : 'seat'}:${j}" data-sync-key="node:${esc(t.stepId || j)}" aria-pressed="${sel === j}">
                ${renderNodeInner(t, isDraft)}
              </button>
            `).join('')}
          </div>
        </div>
      `).join('')}
    </div>
  `;
}

function renderNodeInner(t, isDraft) {
  const ag = getAgent(t.agentId);
  const nameWithOrd = t.seatOrdinal ? `${ag.name} #${t.seatOrdinal}` : ag.name;
  return `
    <span class="who row">${bot(t.a, 33)}<b>${esc(nameWithOrd)}</b></span>
    <strong class="node-task one">${esc(t.title || '未命名步骤')}</strong>
    ${isDraft
      ? `<span class="node-md row"><span class="one">${esc(getModelLabel(t.agentId, t.modelId))}</span><em>${POWERS[t.effort] || '标准'}</em></span>`
      : `<span class="between">${badge(t.s)}<small>${t.pct}%</small></span>`}
  `;
}

function drawWires() {
  const el = $('.topology');
  if (!el) return;
  const svg = el.querySelector('svg.wiring');
  const box = el.getBoundingClientRect();
  if (!svg || box.width === 0) return;
  const cols = Array.from(el.querySelectorAll('.lane'), l => Array.from(l.querySelectorAll('.g-node')));
  const vert = matchMedia('(max-width:700px)').matches;
  let links = '';
  for (let x = 1; x < cols.length; x++) {
    for (const a of cols[x - 1]) {
      for (const b of cols[x]) {
        const u = a.getBoundingClientRect(), v = b.getBoundingClientRect();
        const sel = a.classList.contains('chosen') || b.classList.contains('chosen');
        let x1 = u.right - box.x, y1 = u.top + u.height / 2 - box.y;
        let x2 = v.left - box.x, y2 = v.top + v.height / 2 - box.y;
        if (vert) {
          x1 = u.left + u.width / 2 - box.x; y1 = u.bottom - box.y;
          x2 = v.left + v.width / 2 - box.x; y2 = v.top - box.y;
        }
        const mid = (x1 + x2) / 2, midY = (y1 + y2) / 2;
        const d = vert
          ? `M${x1} ${y1}C${x1} ${midY + 10},${x2} ${midY - 10},${x2} ${y2}`
          : `M${x1} ${y1}C${mid + 14} ${y1},${mid - 14} ${y2},${x2} ${y2}`;
        links += `<g stroke="${sel ? '#168065' : '#87a99b'}" fill="none" stroke-width="${sel ? 2.6 : 1.8}">
          <path d="${d}"/>
          ${sel ? `<path d="${d}" stroke="#ffe089" stroke-dasharray="5 48" class="flow"/>` : ''}
          <circle cx="${x1}" cy="${y1}" r="4.3" fill="#fffce9"/>
          <circle cx="${x2}" cy="${y2}" r="4.3" fill="#fffce9"/>
        </g>`;
      }
    }
  }
  const nextViewBox = `0 0 ${box.width} ${box.height}`;
  if (svg.dataset?.lastWires !== links || svg.getAttribute('viewBox') !== nextViewBox) {
    svg.innerHTML = links;
    svg.setAttribute('viewBox', nextViewBox);
    if (svg.dataset) svg.dataset.lastWires = links;
  }
}

const resizeGraph = new ResizeObserver(drawWires);
function watchGraph() {
  const el = $('.topology');
  if (!el) {
    if (observedGraphEl) {
      resizeGraph.disconnect();
      observedGraphEl = null;
    }
    return;
  }
  if (observedGraphEl !== el) {
    resizeGraph.disconnect();
    resizeGraph.observe(el);
    observedGraphEl = el;
  }
  requestAnimationFrame(drawWires);
  if (!fontsWired && document.fonts?.ready) {
    fontsWired = true;
    document.fonts.ready.then(drawWires);
  }
}

function renderThemeChoices(d) {
  return `<div class="tones row" aria-label="办公室主题外观">
    ${TONES.map((n, k) => btn(`tone:${k}`, d.theme === k ? i('check', 13) : '', `tone tone${k}${k === d.theme ? ' sel' : ''}`, n)).join('')}
  </div>`;
}

function renderRoutineInputs(t, scopeNote = '仅当前子任务') {
  const fleet = getPrimaryAgents();
  const modelCatalog = getAgentModels(t.agentId);
  return `
    <div class="pair row">
      <label class="field grow">负责的 Agent
        <select name="agent">
          ${fleet.map(a => option(a.id, a.name, t.agentId)).join('')}
        </select>
      </label>
      <label class="field grow">审批权限
        <select name="perm">
          ${APPROVAL_IDS.map((id, idx) => option(id, APPROVAL_NAMES[idx], t.permLevel)).join('')}
        </select>
      </label>
    </div>
    <label class="field">执行模型
      <select name="model">
        ${modelCatalog.map(m => option(m.id, m.label, t.modelId)).join('')}
      </select>
    </label>
    <div class="field">
      <div class="between"><span>模型强度</span><span class="muted thin small">${esc(scopeNote)}</span></div>
      <div class="power row">
        ${POWERS.map((n, j) => btn(`power:${j}`, i(['zap', 'gauge', 'layers'][j], 15) + n, t.effort === j ? 'on' : '')).join('')}
      </div>
    </div>
  `;
}

function estimateDraftEconomicsClient(d) {
  const jobs = d?.jobs || [];
  if (!jobs.length) return null;
  decorateJobsMultiSession(jobs);
  const baseWork = d.level === 3 ? 52000 : d.level === 2 ? 34000 : 22000;
  const parallelWorkers = jobs.filter(j => j.stage === 1).length;
  const workers = Math.max(1, jobs.filter(j => j.stage !== 0 && j.stage !== 2).length);
  const perWorker = Math.round(baseWork / Math.pow(workers, 0.72));
  let sotaNet = 0, bulkNet = 0, interNet = 0, multiWeighted = 0, interWeighted = 0, sotaSeats = 0;
  jobs.forEach((j, idx) => {
    const seatTier = inferClientSeatTier(j.agentId, j.modelId);
    const isSota = seatTier === 'T1';
    const w = seatTier === 'T1' ? 1.0 : (seatTier === 'T2' ? 0.12 : 0.06);
    if (isSota) sotaSeats++;
    const isCoord = (j.stage === 0 || j.stage === 2) && jobs.length > 1;
    const core = isCoord ? 0 : perWorker;
    const inter = isCoord ? 19000 : (idx === 0 ? 0 : 20000);
    const tot = core + inter;
    interNet += inter;
    if (isSota) sotaNet += tot; else bulkNet += tot;
    multiWeighted += Math.round(tot * w);
    interWeighted += Math.round(inter * w);
  });
  const totalNet = Math.max(1, sotaNet + bulkNet);
  const interPct = Math.round((interNet / totalNet) * 100);
  const singleIsSota = sotaSeats > 0;
  const singleWeighted = Math.round(baseWork * 1.05 * (singleIsSota ? 1.0 : 0.06));
  const multiModule = /(?:全栈|多模块|前后端|同时修改|并行开发|多开|拆解成|分阶段|多个子系统|multi-agent)/i.test(d.goal || '');
  const hasGenuineParallel = parallelWorkers >= 2 && sotaSeats <= 1;
  const collapse = jobs.length > 1 && sotaSeats >= 1 && !multiModule && !hasGenuineParallel && (interWeighted >= Math.round(singleWeighted * 0.85) || (sotaSeats >= 2 && multiWeighted > Math.round(singleWeighted * 1.3)));
  const excessSota = jobs.length >= 3 && sotaSeats >= 2;
  const savePct = multiWeighted > singleWeighted ? Math.max(15, Math.min(85, Math.round(((multiWeighted - singleWeighted) / multiWeighted) * 100))) : 45;
  return { sotaNet, bulkNet, interPct, sotaSeats, collapse, excessSota, savePct };
}

function renderDraftStepEditor() {
  const d = draft;
  if (!d.editingRoomId && d.loadingTriage && !d.edited && d.method === 'auto') {
    const commanderName = getAgent(d.triageMeta?.commanderAgentId || WAR_ROOM_CFG.commanderAgentId || 'antigravity').name;
    return `
      <aside class="section side col-form" id="step-editor">
        <div class="between">
          <h2 class="row">${bot(spriteForAgent(WAR_ROOM_CFG.commanderAgentId || 'antigravity'), 35)}主控自动编排中</h2>
        </div>
        <div class="callout small">正在由主控 Agent（${esc(commanderName)}）自主判断是否需要多工位编排，以及每个工位的 Agent 与模型配比。返回后可在此微调任意工位。</div>
        <div class="row small muted saved">${i('sparkles', 15)}无需等待预览也可以直接点击「创建并启动」，系统仍由主控完成自动编排</div>
      </aside>
    `;
  }
  const t = d.jobs[draftIndex] || d.jobs[0];
  const lockedDone = Boolean(t?.lockedDone);
  return `
    <aside class="section side col-form" id="step-editor">
      <div class="between">
        <h2 class="row">${bot(t.a, 35)}${lockedDone ? '已完成工位（持久保留）' : '编辑子任务'}</h2>
        <div class="row">
          ${!lockedDone && d.jobs.length > 1 ? ib('remove-node', 'trash-2', '移除这个子任务', 'delete', 16) : ''}
          ${ib('pick-prev', 'chevron-left', '上一个工位', 'sm', 16)}
          <span class="small muted">${draftIndex + 1} / ${d.jobs.length}</span>
          ${ib('pick-next', 'chevron-right', '下一个工位', 'sm', 16)}
        </div>
      </div>
      ${lockedDone ? `<div class="callout small">🔒 该工位已执行完毕（${STATE_LABELS[t.prevState] || '已完成'}），重编排时将完整保留其会话记录与代码产出，不会重置刷新。</div>` : ''}
      <label class="field">任务名称
        <input name="title" maxlength="40" value="${esc(t.title)}" ${lockedDone ? 'disabled' : ''} placeholder="这个工位要完成什么？" />
      </label>
      <label class="field">具体要求
        <textarea name="desc" rows="3" maxlength="1200" ${lockedDone ? 'disabled' : ''} placeholder="输入做法、约束或验收标准…">${esc(t.desc)}</textarea>
      </label>
      ${lockedDone ? '' : renderRoutineInputs(t, '仅当前子任务')}
      <label class="field">执行阶段
        <select name="stage" ${lockedDone ? 'disabled' : ''}>
          ${['准备 · 优先执行', '执行 · 同阶段可并行', '复核 · 前序完成后开始'].map((v, j) => option(j, v, t.stage)).join('')}
        </select>
      </label>
      <div class="row small muted saved">${i('check-check', 15)}${d.editingRoomId ? '保存后将生成带前后对比的编排版本记录' : '修改会实时同步到左侧分工图'}</div>
    </aside>
  `;
}

function renderPlanBoard() {
  const d = draft;
  const commanderName = getAgent(d.triageMeta?.commanderAgentId || WAR_ROOM_CFG.commanderAgentId || 'antigravity').name;
  const sourceBadge = d.editingRoomId
    ? ''
    : d.loadingTriage
      ? `<span class="triage-source-pill pending">主控 ${esc(commanderName)} 正在判断并编排…</span>`
      : d.triageSource === 'antigravity_llm'
        ? `<span class="triage-source-pill commander">主控 ${esc(commanderName)} 自动编排${d.triageMeta?.latencyMs ? ` · ${(d.triageMeta.latencyMs / 1000).toFixed(1)}s` : ''}</span>`
        : d.triageSource === 'explicit_mention'
          ? `<span class="triage-source-pill">按 @点名编排</span>`
          : d.triageSource === 'heuristic_fallback'
            ? `<span class="triage-source-pill fallback">主控暂不可用 · 规则兜底</span>`
            : '';
  const showPendingBoard = Boolean(!d.editingRoomId && d.loadingTriage && !d.edited && d.method === 'auto');
  return `
    <div class="section planboard column">
      <div class="between paneltop">
        <div class="row wrap" style="gap:8px;">
          <h2>${d.editingRoomId ? `持久编排演进（当前 v${d.orchestrationVersion || 1} → v${(d.orchestrationVersion || 1) + 1}）` : '分工预览'}</h2>
          ${showPendingBoard ? '' : `<span class="counter">${d.jobs.length} 个工位</span>`}
          ${sourceBadge}
        </div>
        ${d.jobs.length < 8
          ? `<div class="row wrap" style="gap:6px;">
               ${btn('clone-agent-node', i('copy-plus', 14) + '同端多开会话', 'outline tiny', '为当前选中 Agent 多开一个独立新会话，并自动搭配互补专长模型')}
               ${btn('add-node', i('plus', 15) + '添加子任务', 'outline tiny')}
             </div>`
          : '<span class="small muted">上限 8 个工位</span>'}
      </div>
      ${d.reason && !showPendingBoard && !d.editingRoomId ? `<div class="plan-decision-strip">${esc(d.reason)}</div>` : ''}
      <div class="board column grow" id="board">
        ${showPendingBoard
          ? `<div class="triage-loading-board">
               <em class="light run"></em>
               <strong>主控 Agent（${esc(commanderName)}）正在自主判断是否需要编排并分配工位…</strong>
               <span class="small muted">不使用写死分流规则；完成后自动呈现工位拓扑，也可直接点右上角「创建并启动」</span>
             </div>`
          : renderTopology(d, true)}
      </div>
      <div class="between panel-foot">
        <span class="row">${i('git-branch', 15)}${d.editingRoomId ? '已完成工位自动锁定保留，仅对未完成/新增工位应用变更并记录前后对比' : '同阶段自动开启 Git Worktree 并行，全部完成后零额外 Token 汇总'}</span>
        <span class="desk">点击任意节点编辑分工与模型</span>
      </div>
    </div>
  `;
}

function renderPlanView() {
  if (!draft) {
    draft = planToDraft(null, '', 'auto', 0, '');
  }
  const d = draft;
  const isEditingRoom = Boolean(d.editingRoomId);
  return `
    <div class="title-row between">
      <div class="row">
        ${ib(isEditingRoom ? 'back-room' : 'home', 'arrow-left', '返回办公室', 'back')}
        <h1>${isEditingRoom ? `编辑当前办公室编排 · ${short(d.title, 24)}` : '任务编排'}</h1>
      </div>
      <div class="row">
        ${isEditingRoom
          ? `${btn('detach-new-plan', i('plus', 15) + '另存为新任务', 'outline')}${btn('commit-reorchestrate', i('check', 16) + '保存编排变更并继续', 'primary start')}`
          : `${btn('examples', i('sparkles', 16) + '示例', 'ghost')}${btn('start-plan', i('play', 16) + (dispatching ? '正在启动…' : '创建并启动'), 'primary start')}`}
      </div>
    </div>
    <div class="main-grid plan-layout">
      <div class="column planleft">
        <div class="section planbrief">
          ${isEditingRoom ? `
            <div class="between">
              <strong>🧭 编排变更说明（将持久化记入本办公室编排演进账本，不会清空既有进展）</strong>
              <span class="orch-diff-pill">已完成 ${d.jobs.filter(j => j.lockedDone).length} / 总计 ${d.jobs.length} 工位</span>
            </div>
            <input id="reorch-reason" class="textbox" maxlength="240" value="${esc(d.reorchReason || '跟进当前实际执行结果，调整剩余未完成工位分工与模型配比')}" placeholder="说明本次重编排的原因与预期（例如：前序接口已就绪，合并剩余测试工位并降档至 T3）…" style="margin-top:8px;" />
          ` : `
            <div class="between wrap" style="gap:8px;">
              <label for="mission" class="row"><strong>任务目标</strong></label>
              <div class="row wrap" style="gap:8px;">
                ${renderAttachmentTrigger('plan', '图片 / 视频 / 附件')}
                ${btn('rematch', i('refresh-cw', 14) + 'AI 重新拆解', 'link')}
              </div>
            </div>
            <textarea id="mission" maxlength="1200" rows="2" placeholder="输入新任务或粘贴截图，例如「优化飞书审批卡片，前端页面和回调接口并行开发，最后由 DSH 复核代码」">${esc(d.goal)}</textarea>
            ${renderAttachmentTray('plan')}
            <div class="row planoptions wrap">
              <label class="row">
                ${i('folder', 16)}
                <select aria-label="目标本地项目" id="mission-project">
                  ${option('', d.customDir ? '使用下方自选 Mac 目录' : (d.isDefaultWorkspaceFallback ? `暂落默认 · ${d.matchedProjectName || '默认目录'}（待分流）` : '自动匹配本地项目'), d.customDir ? '' : d.projectKey)}
                  ${PROJECTS.map(p => option(p.key, `${p.name}${p.existingAgents?.length ? ' (' + p.existingAgents.length + '端)' : ''}`, d.customDir ? '' : d.projectKey)).join('')}
                </select>
              </label>
              ${d.reroutedFromDefault && d.matchedProjectName && !d.fixedProject && !d.customDir ? `<span class="small muted" title="初始暂落默认目录，已由参谋按意图分流">已分流至「${esc(d.matchedProjectName)}」</span>` : ''}
              ${btn('open-dir-picker', i('folder-open', 14) + '浏览 Mac 目录', 'outline tiny', '浏览本机 Mac 文件夹、切换最近目录或新建文件夹')}
              <label class="row">
                ${i('workflow', 16)}
                <select aria-label="调度策略" id="mission-method">
                  ${MODES.map(m => option(m.id, m.id === 'auto' ? (d.loadingTriage ? '主控自动编排 · 分析中…' : `主控自动编排 · L${d.level}`) : m.label, d.method)).join('')}
                </select>
              </label>
              <span class="spacer"></span>
              <span class="small muted desk">办公室外观</span>
              ${renderThemeChoices(d)}
            </div>
            ${d.customDir ? `
              <div class="custom-dir-pill row" style="margin-top:10px;">
                ${i('folder-open', 14)}
                <span class="one" title="${esc(d.customDir)}">自选目录：<code>${esc(d.customDir)}</code></span>
                ${btn('clear-custom-dir', '×', 'attach-remove', '清除自选目录')}
              </div>
            ` : ''}
          `}
        </div>
        ${renderPlanBoard()}
      </div>
      ${renderDraftStepEditor()}
    </div>
  `;
}

/* =========================================================================
   7. View 3: 办公室内页 Live Workstation Room (view === 'room')
   ========================================================================= */
function renderMarkdownInline(line = '') {
  let s = esc(line);
  s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|file:\/\/[^\s)]+)\)/g, (_m, label, url) => {
    if (url.startsWith('http')) {
      return `<a class="md-link" href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    }
    return `<span class="md-file-ref">${label}</span>`;
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?]|$)/g, '$1<em>$2</em>');
  return s;
}

function renderMarkdownLite(raw = '') {
  if (!raw) return '';
  const text = String(raw).replace(/\r\n/g, '\n');
  const blocks = [];
  const placeholderText = text.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
    const idx = blocks.length;
    const langTag = lang ? `<div class="md-code-lang">${esc(lang)}</div>` : '';
    blocks.push(`<div class="md-code-block">${langTag}<pre><code>${esc(code.replace(/\n$/, ''))}</code></pre></div>`);
    return `\n@@CODE_${idx}@@\n`;
  });

  const lines = placeholderText.split('\n');
  const out = [];
  let inUl = false;
  let inOl = false;
  const closeLists = () => {
    if (inUl) { out.push('</ul>'); inUl = false; }
    if (inOl) { out.push('</ol>'); inOl = false; }
  };

  for (let idx = 0; idx < lines.length; idx++) {
    const rawLine = lines[idx];
    const trimmed = rawLine.trim();
    if (!trimmed) { closeLists(); continue; }

    const cb = trimmed.match(/^@@CODE_(\d+)@@$/);
    if (cb) { closeLists(); out.push(blocks[Number(cb[1])] || ''); continue; }

    if (trimmed.includes('|') && idx + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[idx + 1])) {
      closeLists();
      const splitCells = row => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => renderMarkdownInline(c.trim()));
      const headers = splitCells(rawLine);
      idx += 2;
      const bodyRows = [];
      while (idx < lines.length && lines[idx].trim().includes('|')) {
        bodyRows.push(splitCells(lines[idx]));
        idx++;
      }
      idx--;
      out.push(
        `<div class="md-table-wrap"><table class="md-table"><thead><tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${bodyRows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
      );
      continue;
    }

    if (/^---+$/.test(trimmed)) { closeLists(); out.push('<hr class="md-hr" />'); continue; }
    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      closeLists();
      const lvl = hMatch[1].length;
      out.push(`<h${lvl} class="md-h md-h${lvl}">${renderMarkdownInline(hMatch[2])}</h${lvl}>`);
      continue;
    }
    const bqMatch = trimmed.match(/^>\s?(.*)$/);
    if (bqMatch) { closeLists(); out.push(`<blockquote class="md-quote">${renderMarkdownInline(bqMatch[1])}</blockquote>`); continue; }

    const ulMatch = rawLine.match(/^\s*[-*•]\s+(.+)$/);
    if (ulMatch) {
      if (inOl) { out.push('</ol>'); inOl = false; }
      if (!inUl) { out.push('<ul class="md-ul">'); inUl = true; }
      out.push(`<li>${renderMarkdownInline(ulMatch[1])}</li>`);
      continue;
    }
    const olMatch = rawLine.match(/^\s*\d+[.)]\s+(.+)$/);
    if (olMatch) {
      if (inUl) { out.push('</ul>'); inUl = false; }
      if (!inOl) { out.push('<ol class="md-ol">'); inOl = true; }
      out.push(`<li>${renderMarkdownInline(olMatch[1])}</li>`);
      continue;
    }
    closeLists();
    out.push(`<p class="md-p">${renderMarkdownInline(trimmed)}</p>`);
  }
  closeLists();
  return out.join('');
}

function renderFloorView(r) {
  const list = r.jobs, n = list.length;
  if (n > 8) return `<div class="board column">${renderTopology(r, false)}</div>`;
  return `
    <div class="floor">
      ${officeArt(seatIndex, list, r.theme)}
      ${officeCoords(n).map(([x, y], j) => {
        const t = list[j];
        const ag = getAgent(t.agentId);
        const plaqueLabel = t.seatOrdinal ? `${ag.name} #${t.seatOrdinal}` : ag.name;
        return `
          <button type="button" class="deskspot ${seatIndex === j ? 'sel' : ''}" data-act="seat:${j}"
            aria-label="${esc(plaqueLabel + ' · ' + t.title + ' · ' + STATE_LABELS[t.s])}"
            aria-pressed="${seatIndex === j}"
            style="left:${x / 9}%;bottom:${100 - (y + 32) / 5.4}%;height:${(155 * officeScale(n) + 32) / 5.4}%;width:${23 * officeScale(n)}%">
            <span class="plaque"><em class="light ${t.s}"></em><span class="plaque-name one">${esc(plaqueLabel)}</span></span>
          </button>
        `;
      }).join('')}
    </div>
  `;
}

function renderArtifactExpandBlock(threadId, artifactRelPath, syncPrefix = 'art') {
  if (!threadId || !artifactRelPath) return '';
  const cacheKey = `${threadId}:${artifactRelPath}`;
  const loaded = artifactCache.get(cacheKey);
  const loading = artifactLoading.has(cacheKey);
  const encTid = encodeURIComponent(threadId);
  const encPath = encodeURIComponent(artifactRelPath);
  if (loaded) {
    return `
      <details class="trace-fold artifact-fold" open data-sync-key="${esc(syncPrefix)}:${esc(artifactRelPath)}">
        <summary>📄 完整归档输出（${esc(artifactRelPath)} · ${loaded.length} 字）</summary>
        <div class="step-output-scroll">${renderMarkdownLite(loaded)}</div>
      </details>
    `;
  }
  return `
    <div style="margin-top:7px;">
      ${btn(`load-artifact:${encTid}:${encPath}`, i('file-text', 13) + (loading ? '正在加载完整输出…' : '展开完整归档输出'), 'outline tiny')}
    </div>
  `;
}

function renderChatStage(r) {
  const msgs = r.messages || [];
  const lp = r.liveProgress;
  const encTid = encodeURIComponent(r.id);

  // Per-step execution result overview bar for multi-step rooms so every step's status & output is 1-click visible
  const stepOverviewHtml = r.type === 'collab' && r.jobs.length > 1
    ? `<div class="step-digest-strip" data-sync-key="step-strip:${esc(r.id)}">
         <div class="step-digest-head between">
           <span class="small"><strong>各步执行结果总览</strong>（点击步骤切换查看输出与控制）</span>
           <span class="small muted">${r.jobs.filter(j => j.s === 'done').length}/${r.jobs.length} 已完成</span>
         </div>
         <div class="step-digest-pills">
           ${r.jobs.map((j, jIdx) => {
             const ag = getAgent(j.agentId);
             const hasOut = Boolean(j.resultText || j.errorText);
             const icon = j.s === 'done' ? '✓' : j.s === 'run' ? '●' : j.s === 'wait' ? '⚠' : j.s === 'paused' ? '⏸' : j.s === 'terminated' ? '⏹' : '○';
             return btn(
               `focus-step-output:${jIdx}`,
               `<span class="step-pill-dot ${j.s}">${icon}</span><span>${jIdx + 1}. ${esc(short(j.title, 14))}</span><em class="muted">${esc(ag.name)}${hasOut ? ' · 有输出' : ''}</em>`,
               `step-digest-pill ${jIdx === seatIndex ? 'sel' : ''}`,
               `${ag.name} · ${j.title}`
             );
           }).join('')}
         </div>
       </div>`
    : '';

  const entriesHtml = msgs.length
    ? msgs.map((m, idx) => {
        const msgKey = `msg:${r.id}:${idx}:${m.from || 'peer'}:${m.time || ''}`;
        if (isSystemTimelineMessage(m)) {
          const rawSys = String(m.text || '').trim();
          const lines = rawSys.split(/\r?\n/).filter(Boolean);
          const headline = lines[0].replace(/\*\*/g, '').slice(0, 96);
          const detailLines = lines.slice(1).join('\n').trim();
          if (!detailLines && rawSys.length <= 110) {
            return `<div class="sys-event-chip" data-sync-key="${esc(msgKey)}"><span>${esc(headline)}</span>${m.time ? `<time>${esc(m.time)}</time>` : ''}</div>`;
          }
          return `
            <details class="sys-event-fold" data-sync-key="${esc(msgKey)}">
              <summary><span>${esc(headline)}</span>${m.time ? `<time>${esc(m.time)}</time>` : ''}</summary>
              <div class="sys-event-body">${renderMarkdownLite(detailLines || rawSys)}</div>
            </details>
          `;
        }
        if (m.from === 'me') {
          const atts = Array.isArray(m.attachments) ? m.attachments : [];
          const parsedPrompt = splitUserPromptAndInjectedContext(m, atts.length > 0);
          const cleanText = parsedPrompt.userText;
          const promptFoldHtml = parsedPrompt.injectedText
            ? `<details class="trace-fold prompt-fold" data-sync-key="pfold:${idx}">
                 <summary>已折叠自动拼接提示词（${esc(parsedPrompt.injectedLabel)} · ${parsedPrompt.injectedText.length} 字）</summary>
                 <div class="trace-body">${esc(parsedPrompt.injectedText)}</div>
               </details>`
            : '';
          const attHtml = atts.length
            ? `<div class="msg-atts">${atts.map(att => {
                const pv = att.previewUrl || (att.id ? localPreviewById.get(att.id) : '');
                const kindLabel = att.kind === 'video' ? '视频' : att.kind === 'audio' ? '音频' : att.kind === 'image' ? '图片' : '文件';
                return `
                  <div class="msg-att-chip" title="${esc(att.path || att.name || '')}">
                    ${att.kind === 'image' && pv
                      ? `<img src="${esc(pv)}" alt="${esc(att.name || '图片')}" class="msg-att-thumb" />`
                      : `<span class="attach-badge ${esc(att.kind || 'file')}">${kindLabel}</span>`}
                    <span class="msg-att-name one">${esc(att.name || '附件')}</span>
                    ${att.size ? `<span class="msg-att-size">${formatFileSize(att.size)}</span>` : ''}
                  </div>
                `;
              }).join('')}</div>`
            : '';
          return `
            <div class="chat-entry me" data-sync-key="${esc(msgKey)}">
              <div class="chat-bubble-wrap">
                <div class="chat-meta">我${r.rawPassthrough ? ' · <span class="direct-inline-tag">原样直发</span>' : ''}${m.time ? ' · ' + esc(m.time) : ''}</div>
                ${attHtml}
                ${cleanText ? `<div class="chat-bubble">${renderMarkdownLite(cleanText)}</div>` : ''}
                ${promptFoldHtml}
              </div>
            </div>
          `;
        }
        const ag = getAgent(m.from);
        const matchedSeatIdx = m.stepId ? (r.jobs || []).findIndex(j => j.stepId === m.stepId) : -1;
        const matchedSeat = matchedSeatIdx >= 0 ? r.jobs[matchedSeatIdx] : null;
        const senderTitle = matchedSeat
          ? `步骤 ${matchedSeatIdx + 1}/${r.jobs.length} · ${matchedSeat.title} (${ag.name}${matchedSeat.seatOrdinal ? ' #' + matchedSeat.seatOrdinal : ''})`
          : ag.name;
        const stepBadgeHtml = matchedSeat
          ? `<span class="msg-step-badge ${matchedSeat.s}">${STATE_LABELS[matchedSeat.s] || '执行'}${matchedSeat.worktree?.changedCount ? ` · 改动 ${matchedSeat.worktree.changedCount} 文件` : ''}</span>`
          : '';
        const thinkHtml = m.thinking
          ? `<details class="trace-fold" data-sync-key="think"><summary>思考过程（已折叠）</summary><div class="trace-body">${esc(m.thinking)}</div></details>`
          : '';
        const toolsHtml = Array.isArray(m.tools) && m.tools.length
          ? `<details class="trace-fold" data-sync-key="tools"><summary>工具执行轨迹 · ${m.tools.length} 步</summary><div class="trace-body">${m.tools.map(tc => `• ${esc(tc.name)}${tc.summary ? '：' + esc(tc.summary) : ''}`).join('\n')}</div></details>`
          : '';
        const rawReply = matchedSeat ? stripStepHeaderPrefix(m.text, matchedSeat.title, '') : String(m.text || '');
        const inlineArtifact = rawReply.match(/(\.co_agents\/artifacts\/[^\s)`"']+)/)?.[1] || matchedSeat?.offloadedArtifact || '';
        const isLongReply = rawReply.length > 2400;
        const headReply = isLongReply ? rawReply.slice(0, 1500) : rawReply;
        const tailReply = isLongReply ? rawReply.slice(1500) : '';
        const bodyHtml = isLongReply
          ? `${renderMarkdownLite(headReply)}
             <details class="trace-fold output-more-fold" data-sync-key="more:${idx}">
               <summary>展开其余详细输出（剩余 ${tailReply.length} 字）</summary>
               <div class="step-output-scroll">${renderMarkdownLite(tailReply)}</div>
             </details>`
          : renderMarkdownLite(rawReply);

        return `
          <div class="chat-entry" id="${matchedSeat ? `step-msg-${esc(matchedSeat.stepId)}` : ''}" data-sync-key="${esc(msgKey)}">
            ${bot(spriteForAgent(ag.id), 34)}
            <div class="chat-bubble-wrap">
              <div class="chat-meta"><strong>${esc(senderTitle)}</strong> ${stepBadgeHtml}${m.time ? ' · ' + esc(m.time) : ''}</div>
              ${thinkHtml}
              ${toolsHtml}
              <div class="chat-bubble">${bodyHtml}${inlineArtifact ? renderArtifactExpandBlock(r.id, inlineArtifact, `chatart:${idx}`) : ''}</div>
            </div>
          </div>
        `;
      }).join('')
    : `<div class="empty" data-sync-key="chat-empty">正在等待工位产出首条流式消息…</div>`;

  const liveBody = lp ? (lp.liveText || lp.text || '') : '';
  const liveTools = lp && Array.isArray(lp.tools) && lp.tools.length ? lp.tools.slice(-5) : [];
  const liveHtml = lp
    ? `<div class="callout live-stream-card" data-sync-key="live-stream">
         <div class="between" style="gap:8px;">
           <strong class="one">● 实时执行流 · ${esc(lp.label || '处理中')}</strong>
           <div class="row" style="gap:8px;flex-shrink:0;">
             <span class="small muted desk">流式同步中</span>
             ${btn(`stop-room:${encTid}`, i('square', 12) + '中止', 'outline danger-btn tiny')}
           </div>
         </div>
         ${lp.thinking ? `<details class="trace-fold" data-sync-key="live-think" style="margin-top:8px;"><summary>实时思考过程</summary><div class="trace-body">${esc(short(lp.thinking, 600))}</div></details>` : ''}
         ${liveTools.length ? `<div class="trace-body" style="margin-top:7px;">${liveTools.map(tc => `• ${esc(tc.name)}${tc.summary ? '：' + esc(tc.summary) : ''}`).join('\n')}</div>` : ''}
         ${liveBody ? `<div style="margin-top:8px;font-size:13px;">${renderMarkdownLite(liveBody)}</div>` : ''}
       </div>`
    : '';

  const errorHtml = r.runtimeError
    ? `<div class="runtime-err-card" data-sync-key="runtime-err">
         <div class="row" style="gap:6px;">${i('alert-triangle', 15)}<strong>上次执行返回异常</strong></div>
         <div class="small" style="margin-top:4px;white-space:pre-wrap;">${esc(r.runtimeError)}</div>
       </div>`
    : '';

  return `<div class="chat-stage" id="chat-stage-scroll" data-sync-key="chat:${esc(r.id)}">${stepOverviewHtml}${entriesHtml}${liveHtml}${errorHtml}</div>`;
}

function renderCrewRow(r) {
  return `
    <div class="crew" style="--n:${r.jobs.length}">
      ${r.jobs.map((t, j) => {
        const ag = getAgent(t.agentId);
        const crewName = t.seatOrdinal ? `${ag.name} #${t.seatOrdinal}` : ag.name;
        return btn(
          `seat:${j}`,
          `<div class="between"><span class="row">${bot(t.a, 23)}<b class="one">${esc(crewName)}</b></span><em class="light ${t.s}"></em></div>
           <strong class="one">${esc(t.title)}</strong>
           <div class="between"><span class="small">${STATE_LABELS[t.s]}</span><span class="small">${t.pct}%</span></div>
           ${bar(t.pct)}`,
          `crew-item ${j === seatIndex ? 'sel' : ''}`,
          `${crewName} · ${t.title}`,
          `crew:${t.stepId || j}`
        );
      }).join('')}
    </div>
  `;
}

function renderDependencies(r, t) {
  if (r.jobs.length <= 1) return '';
  const same = r.jobs.filter(x => x !== t && x.stage === t.stage);
  const nextStages = r.jobs.filter(x => x.stage > t.stage).map(x => x.stage);
  const minAfter = nextStages.length ? Math.min(...nextStages) : -1;
  const next = minAfter >= 0 ? r.jobs.filter(x => x.stage === minAfter) : [];
  const prev = r.jobs.filter(x => x.stage < t.stage && x.s !== 'done');
  const pair = (label, list) => list.length
    ? `<div class="row"><span>${label}</span>${list.slice(0, 3).map(z => btn(`seat:${r.jobs.indexOf(z)}`, bot(z.a, 19) + esc(getAgent(z.agentId).name), '', '切换至 ' + z.title)).join('')}</div>`
    : '';
  const firstRow = pair('并行工位', same) || pair('等待前序', prev);
  const secondRow = pair('下一阶段', next);
  if (!firstRow && !secondRow) return '';
  return `<div class="deps column">${firstRow}${secondRow}</div>`;
}

function desktopPrompt(wa) {
  return wa?.actionType === 'desktop_prompt' || wa?.interactive === false
    || wa?.kind === 'approval_needed' || (wa?.kind === 'ask_user' && !wa.interactive);
}

function currentWaitingAction(tid, id) {
  const room = getAllRooms().find(r => r.id === tid);
  const seat = room?.jobs[seatIndex];
  const direct = [seat?.decisionGate, seat?.waitingAction, room?.type !== 'collab' ? room?.waitingAction : null]
    .find(x => x && requestIdOf(x) === id);
  if (activeThreadId === tid && direct && !isReqResolved(id)) return direct;
  // A new item can arrive between touchstart and click. Keep targeting the
  // exact still-pending request the user saw, never the new queue head.
  if (activeThreadId === tid && seat && id && !isReqResolved(id)) {
    const original = NEEDS_YOU.find(n => n.threadId === tid && requestIdOf(n) === id);
    const addressable = original && (original.actionType === 'respond' || isGate(original) || desktopPrompt(original));
    if (addressable && (!original.stepId || original.stepId === seat.stepId)) return original;
  }
  toast('待处理项已变化，请核对最新状态');
  render();
  void fetchBootstrap(true);
  return null;
}

function responseTarget(wa) {
  return {
    requestId: requestIdOf(wa),
    ...(wa.childThreadId ? { childThreadId: wa.childThreadId } : {}),
    ...(wa.stepId ? { stepId: wa.stepId } : {})
  };
}

function questionKey(tid, reqId, qid) {
  return JSON.stringify([tid, reqId, qid]);
}

function renderWaitingControls(r, t) {
  const wa = t.decisionGate || t.waitingAction || (r.type !== 'collab' && t.s === 'wait' ? r.waitingAction : null);
  if (!wa || ['collab_failed', 'circuit_broken', 'review_rejected', 'merge_ready'].includes(wa.kind)) return '';

  const id = requestIdOf(wa);
  const target = `${encodeURIComponent(r.id)}:${encodeURIComponent(id)}`;
  const warning = wa.securityWarning || wa.policyReason;
  const extraPending = Math.max(0, (t.pendingCount || 0) - 1);
  const wrap = html => `
    <div class="answers column" data-sync-key="answers:${esc(id || t.stepId || 'wait')}">
      ${extraPending > 0 ? `<div class="small muted">本工位另有 ${extraPending} 项待确认（当前优先处理此项）</div>` : ''}
      ${warning ? `<strong class="command-error">${esc(warning)}</strong>` : ''}
      ${wa.detail && !t.now?.includes(wa.detail) ? `<div class="note">${esc(wa.detail)}</div>` : ''}
      ${html}
    </div>
  `;

  if (isGate(wa) || t.decisionGate) {
    const sid = wa.stepId || t.stepId;
    if (!id || !sid || r.type !== 'collab') return wrap('决策信息不完整，请刷新后重试。');
    const opts = wa.options?.length ? wa.options : [
      { id: 'approve', label: '同意并继续执行' },
      { id: 'reject', label: '跳过本工位' }
    ];
    const gateTarget = `${target}:${encodeURIComponent(sid)}`;
    return wrap(opts.map((o, idx) => {
      const value = typeof o === 'string' ? o : (o.id || o.label);
      return btn(`gate-ans:${gateTarget}:${encodeURIComponent(value)}`, esc(o.label || value), idx === 0 ? 'butter' : 'outline');
    }).join('') + `
      <input class="textbox gate-decision" data-tid="${esc(r.id)}" data-req="${esc(id)}"
        placeholder="或输入自定义裁决说明…" value="${esc(qaDrafts[questionKey(r.id, id, 'gate')] || '')}" />
      ${btn(`gate-custom:${gateTarget}`, '提交自定义裁决', 'ghost small')}
    `);
  }

  const desktop = desktopPrompt(wa);
  if (desktop && !wa.questions?.length) {
    return wrap(`
      <div class="small muted">请在原桌面应用中确认。接管会发送续聊指令，原权限框仍需在桌面处理。</div>
      ${btn(`waiting-takeover:${target}`, '在管理台接管并继续', 'butter')}
      ${btn('waiting-custom', '自定义新指令', 'outline')}
    `);
  }
  if (!desktop && (!id || (!wa.interactive && wa.actionType !== 'respond' && !wa.requestId))) {
    return wrap('暂时无法在此处理，请刷新或返回原会话确认。');
  }

  if (Array.isArray(wa.questions) && wa.questions.length) {
    return wrap(`
      ${desktop ? '<div class="small muted">原提问在桌面端，提交后将通过管理台发送续聊消息。</div>' : ''}
      ${wa.questions.map((q, idx) => {
        const qid = String(q.id || `q${idx + 1}`);
        const picked = qaDrafts[questionKey(r.id, id, qid)] || [];
        const opts = Array.isArray(q.options) ? q.options : [];
        const multiple = q.isMultiSelect || q.is_multi_select;
        return `
          <strong>${esc(q.question || '')}${multiple ? '（多选）' : ''}</strong>
          ${opts.map(o => {
            const label = typeof o === 'string' ? o : (o.label || o.value || '');
            const selected = picked.includes(label);
            return btn(`qa-pick:${target}:${encodeURIComponent(qid)}:${encodeURIComponent(label)}`, (selected ? '✓ ' : '') + esc(label), selected ? 'butter' : 'outline');
          }).join('')}
          <input class="textbox qa-live-input" data-tid="${esc(r.id)}" data-req="${esc(id)}" data-qid="${esc(qid)}" placeholder="或直接输入自定义答复…" value="${esc(picked.join('、'))}" />
        `;
      }).join('')}
      ${btn(`qa-submit:${target}`, desktop ? '接管并发送答复' : '提交答复并继续执行', 'primary')}
    `);
  }

  const opts = (Array.isArray(wa.options) ? wa.options : []).filter(o => o?.id);
  if (!opts.length) return wrap('未收到可用选项，请刷新或返回原会话确认。');
  const primaryAllowId = pickPrimaryAllowOptionId(opts);
  const canAutoApprove = primaryAllowId && wa.kind === 'permission' && wa.allowAutoApprove === true && !warning;
  return wrap(`
    ${opts.map((o, idx) => btn(`perm-ans:${target}:${encodeURIComponent(o.id)}`, esc(o.label || o.id), idx === 0 ? 'butter' : 'outline')).join('')}
    ${canAutoApprove ? btn(`perm-auto:${target}:${encodeURIComponent(primaryAllowId)}`, '允许并将本会话设为自动放行', 'ghost small') : ''}
  `);
}

function renderStepExecutionOutputCard(r, t) {
  const encTid = encodeURIComponent(r.id);
  const encSid = encodeURIComponent(t.stepId);
  const outputText = String(t.resultText || '').trim();
  const errText = String(t.errorText || '').trim();
  const changedFiles = Array.isArray(t.worktree?.changedFiles) ? t.worktree.changedFiles : [];
  const tools = Array.isArray(t.tools) ? t.tools : [];

  if (!outputText && !errText && !changedFiles.length && !tools.length && !t.offloadedArtifact) {
    if (t.s === 'run' && r.liveProgress?.liveText) {
      return `
        <div class="step-result-card">
          <div class="between"><strong class="small">● 本步实时输出</strong><span class="small muted">执行中</span></div>
          <div class="step-output-scroll">${renderMarkdownLite(short(r.liveProgress.liveText, 900))}</div>
        </div>
      `;
    }
    return '';
  }

  return `
    <div class="step-result-card" data-sync-key="stepout:${esc(t.stepId)}">
      <div class="between" style="gap:6px;">
        <strong class="small">📋 本步执行结果与输出</strong>
        <div class="row" style="gap:6px;">
          ${outputText.length > 180 ? btn(`open-step-output:${encTid}:${encSid}`, '全屏查看', 'link small') : ''}
          ${roomMode !== 'chat' ? btn('open-chat-room', '对话流', 'link small') : ''}
        </div>
      </div>
      ${errText && t.s !== 'done' ? `<div class="step-err-box">${esc(errText)}</div>` : ''}
      ${changedFiles.length ? `<div class="small muted" style="margin-top:4px;">🌿 变更 ${changedFiles.length} 个文件：<code>${esc(changedFiles.slice(0, 4).join(', '))}${changedFiles.length > 4 ? '…' : ''}</code></div>` : ''}
      ${outputText ? `<div class="step-output-scroll">${renderMarkdownLite(short(outputText, 1200))}</div>` : ''}
      ${t.offloadedArtifact ? renderArtifactExpandBlock(r.id, t.offloadedArtifact, `sideart:${t.stepId}`) : ''}
      ${tools.length ? `<details class="trace-fold" style="margin-top:6px;" data-sync-key="sidetools:${esc(t.stepId)}"><summary>工具调用明细 · ${tools.length} 步</summary><div class="trace-body">${tools.map(tc => `• ${esc(tc.name)}${tc.summary ? '：' + esc(tc.summary) : ''}`).join('\n')}</div></details>` : ''}
    </div>
  `;
}

function openStepOutputModal(threadId, stepId) {
  const r = getAllRooms().find(x => x.id === threadId);
  if (!r) return;
  const t = r.jobs.find(j => j.stepId === stepId) || r.jobs[seatIndex] || r.jobs[0];
  if (!t) return;
  const ag = getAgent(t.agentId);
  const changedFiles = Array.isArray(t.worktree?.changedFiles) ? t.worktree.changedFiles : [];
  const artKey = t.offloadedArtifact ? `${r.id}:${t.offloadedArtifact}` : '';
  const fullBody = (artKey && artifactCache.get(artKey)) || t.resultText || t.errorText || '暂无文本输出';
  openModal(`${ag.name} · ${t.title}（执行结果）`, `
    <div class="column" style="gap:12px;">
      <div class="between" style="flex-wrap:wrap;gap:8px;">
        <span class="row" style="gap:8px;">${bot(t.a, 30)}<strong>${esc(ag.name)}</strong>${badge(t.s)}</span>
        ${t.worktree?.branch ? `<code class="tag-code">🌿 ${esc(t.worktree.branch)}（${changedFiles.length} 文件）</code>` : ''}
      </div>
      ${changedFiles.length ? `<div class="small muted">变更文件：${esc(changedFiles.join('、'))}</div>` : ''}
      <div class="step-modal-output">${renderMarkdownLite(fullBody)}</div>
      ${t.offloadedArtifact && !artifactCache.has(artKey)
        ? `<div class="row right">${btn(`load-artifact-modal:${encodeURIComponent(r.id)}:${encodeURIComponent(t.offloadedArtifact)}:${encodeURIComponent(t.stepId)}`, i('file-text', 14) + '加载完整归档产物全文', 'primary')}</div>`
        : ''}
    </div>
  `, true);
}

function renderConsoleSidebar(r, t) {
  const ag = getAgent(t.agentId);
  const closed = t.s === 'done';
  const encTid = encodeURIComponent(r.id);
  const encSid = encodeURIComponent(t.stepId);
  const waitHtml = renderWaitingControls(r, t);
  const hasWtChanges = Boolean(t.worktree && t.worktree.mode === 'worktree' && t.worktree.hasChanges && !t.worktree.merged && !t.worktree.discarded);
  const wtVerify = t.worktree?.verification;
  const verifyHtml = wtVerify
    ? `<div class="small" style="margin-top:6px;padding:5px 8px;border-radius:7px;background:${wtVerify.ok ? 'rgba(21,128,61,0.08)' : 'rgba(185,28,28,0.08)'};color:${wtVerify.ok ? '#15803d' : '#b91c1c'};">
         ${wtVerify.ok ? `✓ 合并前语法门禁通过（已校验 ${wtVerify.checkedFiles || 0} 个变更文件）` : `⚠ ${esc(short(wtVerify.error || '验证门禁未通过', 96))}`}
       </div>`
    : '';
  const roomTok = r.tokenUsage;
  const tokHtml = roomTok?.totalTokens > 0
    ? `<div class="finops-card">
         <div class="between">
           <span>🎯 <strong>SOTA 净耗：${formatCompactTokens(roomTok.sotaNetTokens || 0)}</strong> <span class="muted">(Cache ${roomTok.cacheHitPct || 0}%)</span></span>
           <span class="muted">管饱 T3：${formatCompactTokens(roomTok.bulkTokens || 0)}</span>
         </div>
       </div>`
    : '';
  const seatChangeHtml = t.lastOrchestrationChange
    ? `<div class="small" style="margin-top:7px;padding:6px 9px;border-radius:7px;background:#eef5ee;color:#235343;">
         <strong>🧭 工位编排演进</strong>：${esc(t.lastOrchestrationChange.before)} → <strong>${esc(t.lastOrchestrationChange.after)}</strong>
         ${t.lastOrchestrationChange.reason ? `<div class="muted" style="margin-top:2px;">原因：${esc(short(t.lastOrchestrationChange.reason, 95))}</div>` : ''}
       </div>`
    : '';
  const seatUnfinished = t.s !== 'done' && t.s !== 'terminated';

  return `
    <aside class="section side control column" id="console">
      <div class="row agent-title">
        ${bot(t.a, 49)}
        <div class="grow">
          <h2>${esc(ag.name)}${SOTA_AGENT_SET.has(ag.id) ? ' <span class="orch-diff-pill">SOTA</span>' : ''}</h2>
          <span class="small muted">工位 ${seatIndex + 1} / ${r.jobs.length}${t.worktree?.branch ? ' · 🌿 ' + esc(t.worktree.branch) : ''}</span>
        </div>
        ${badge(t.s)}
      </div>

      <div class="job-part">
        <div class="between">
          <h3 class="titlewrap">${esc(t.title)}</h3>
          ${ib('modify-seat', 'pencil-line', '调整本工位任务、模型与审批档位', 'sm', 16)}
        </div>
        <p class="titlewrap">${esc(t.now || t.desc || '准备就绪')}</p>
        ${waitHtml || `<div class="row progress">${bar(t.pct)}<b>${t.pct}%</b></div>`}
        ${renderStepExecutionOutputCard(r, t)}
        ${verifyHtml}
        ${seatChangeHtml}
        ${tokHtml}
        ${r.budgetPaused ? `<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">${btn(`approve-budget:${encTid}`, i('check', 14) + (r.sotaBudgetPaused ? '放行 SOTA 预算继续' : '放行 Token 预算继续'), 'primary grow')}</div>` : ''}
        ${(t.failed || t.reviewRejected || (t.kind === 'review' && t.verdict === 'CHANGES_REQUESTED' && t.s !== 'done' && t.s !== 'terminated')) ? `<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">${(t.reviewRejected || t.kind === 'review') && r.type === 'collab' ? btn(`approve-review:${encTid}:${encSid}`, i('check', 14) + '人工批准通过', 'primary grow') + btn(`review-rework:${encTid}:${encSid}`, i('rotate-cw', 14) + '打回上游修复', 'butter grow') + btn(`retry-step:${encTid}:${encSid}`, '重新复审', 'outline') : btn(`retry-step:${encTid}:${encSid}`, i('rotate-cw', 14) + (t.circuitBroken ? '重置并重试' : '重试本工位'), 'butter grow')}${r.type === 'collab' && t.kind !== 'review' ? btn(`skip-step:${encTid}:${encSid}`, '跳过并继续', 'outline') : ''}</div>` : ''}
      </div>

      <div class="run-model">
        <div class="between">
          <strong>执行模型</strong>
          ${btn('modify-seat', i('sliders-horizontal', 14) + '调整', 'link')}
        </div>
        <div class="row model-value">
          <span class="one" title="${esc(t.modelId)}">${esc(getModelLabel(t.agentId, t.modelId))}</span>
          <span class="sep"></span>
          <span class="small">${esc(approvalLabel(t.permLevel))}</span>
        </div>
        <div class="levels row">
          <button type="button" data-act="weaker" ${t.effort === 0 ? 'disabled' : ''}>${i('chevrons-down', 16)}降级</button>
          <span class="strength row"><span class="power-icon p${t.effort}"><b></b><b></b><b></b></span>${POWERS[t.effort] || '标准'}</span>
          <button type="button" data-act="stronger" ${t.effort === 2 ? 'disabled' : ''}>${i('chevrons-up', 16)}升级</button>
        </div>
        <div class="tip">仅此工位，${closed ? '接续对话' : '下一轮'}生效（不重置已执行状态）</div>
      </div>

      <div class="ctrl-buttons row" style="flex-wrap:wrap;">
        ${r.type === 'collab' && (t.s === 'paused' || t.s === 'terminated') ? btn(`resume-step:${encTid}:${encSid}`, i('play', 16) + (t.s === 'terminated' ? '重新激活' : '继续执行'), 'outline grow') : ''}
        ${r.type === 'collab' && t.s === 'run' ? btn(`pause-step:${encTid}:${encSid}`, i('pause', 15) + '暂停', 'outline grow') : ''}
        ${btn('handoff-seat', i('arrow-right-left', 15) + '原位转交', 'outline grow')}
        ${seatUnfinished
          ? (r.type === 'collab'
              ? btn(`terminate-one:${encTid}:${encSid}`, i('square', 13) + '结束此工位', 'outline danger-btn grow')
              : btn(`stop-room:${encTid}`, i('square', 13) + '结束任务', 'outline danger-btn grow'))
          : ''}
      </div>

      ${hasWtChanges ? `
        <div class="ctrl-buttons row" style="margin-top:-6px;">
          ${btn(`open-diff:${encTid}:${encSid}`, i('git-compare-arrows', 15) + '审查 Diff', 'outline grow')}
          ${btn(`merge-wt:${encTid}:${encSid}`, i('git-merge', 15) + '合并分支', 'primary grow')}
        </div>
      ` : ''}

      ${renderDependencies(r, t)}

      <form id="intervene" class="column">
        <div class="between">
          <label for="orders">${closed ? '接续任务' : '补充指令'}</label>
          ${r.jobs.length > 1 ? `
            <span class="row">
              ${btn('scope:one', '当前工位', replyScope === 'one' ? 'on' : '')}
              ${btn('scope:all', '全室 (@所有人)', replyScope === 'all' ? 'on' : '')}
            </span>
          ` : '<span class="small muted">Enter 发送 · Shift+Enter 换行</span>'}
        </div>
        ${renderAttachmentTray('room')}
        <div class="order-anchor">
          <div data-mention-slot="orders">${renderMentionPopover('orders')}</div>
          <div class="orderbox">
            ${renderAttachmentTrigger('room')}
            <textarea id="orders" rows="2" name="orders" maxlength="2000" enterkeyhint="send"
              placeholder="${replyScope === 'all' && r.jobs.length > 1 ? '发指令、粘贴截图，或输入 @ 选择 Agent…' : closed ? '继续发消息、传图片/视频/文件，或输入 @…' : '告诉 ' + ag.name + ' 如何调整，或发送图片/视频/文件…'}">${esc(replyCache[`${r.id}:${replyScope === 'all' ? 'all' : seatIndex}`] || '')}</textarea>
            <button type="submit" class="primary" aria-label="发送指令" title="Enter 发送 · Shift+Enter 换行">${i('arrow-up', 17)}</button>
          </div>
        </div>
      </form>
    </aside>
  `;
}

function renderOrchestrationRevisionStrip(r) {
  const hist = r.orchestrationHistory || [];
  if (!hist.length) return '';
  const latest = hist[hist.length - 1];
  return `
    <div class="orch-rev-bar">
      <div class="between" style="flex-wrap:wrap;gap:8px;">
        <span class="row" style="gap:7px;">
          <span class="orch-diff-pill">持久编排 v${r.orchestrationVersion || hist.length}</span>
          <strong>${esc(latest.title || '任务编排记录')}</strong>
          <span class="muted">（触发状态：${esc(latest.triggerStatus || '状态演进')}）</span>
        </span>
        <div class="row" style="gap:8px;">
          ${r.type === 'collab' ? btn('edit-room-plan', i('pencil-line', 13) + '调整当前编排', 'outline tiny') : ''}
          ${hist.length > 1 ? btn('room-log', `全部 ${hist.length} 次变更记录`, 'link small') : ''}
        </div>
      </div>
      ${latest.beforeSummary && latest.afterSummary && latest.beforeSummary !== latest.afterSummary
        ? `<div class="muted">变更对比：<span>${esc(short(latest.beforeSummary, 88))}</span> → <strong style="color:var(--ink);">${esc(short(latest.afterSummary, 96))}</strong></div>`
        : ''}
      ${latest.reason ? `<div class="muted">变更说明：${esc(latest.reason)}</div>` : ''}
    </div>
  `;
}

function renderRoomView() {
  const rooms = getAllRooms();
  const r = rooms.find(x => x.id === activeThreadId);
  if (!r) {
    return `<div class="section column">
      <p role="status">${esc(detailError || '正在读取目标办公室…')}</p>
      ${detailError ? btn('reload-room', '重新加载', 'primary') : ''}
      ${btn('home', '返回办公室', 'outline')}
    </div>`;
  }
  if (seatIndex >= r.jobs.length) seatIndex = 0;
  const t = r.jobs[seatIndex];
  const encTid = encodeURIComponent(r.id);
  const unfinishedCount = r.jobs.filter(j => j.s !== 'done' && j.s !== 'terminated').length;
  const restartableCount = r.type === 'collab'
    ? r.jobs.filter(j => j.s === 'terminated' || j.s === 'paused' || j.failed || j.reviewRejected).length
    : 0;
  const anyActivelyRunning = r.jobs.some(j => j.s === 'run');
  const singleCodexAgent = r.type !== 'collab' && r.jobs.length === 1 && getAgent(r.jobs[0].agentId).type === 'codex'
    ? r.jobs[0].agentId
    : '';

  return `
    <div class="title-row between roomtop">
      <div class="row">
        <div class="row r-name">
          ${ib('home', 'arrow-left', '返回全部办公室', 'back')}
          <h1 class="one">${esc(r.title)}</h1>
          ${r.rawPassthrough ? '<span class="direct-pill">⚡ 纯净直连 · 零拼接</span>' : ''}
        </div>
        <span class="sep desk"></span>
        <span class="project row desk">${i('folder', 15)}${esc(r.projectName)}</span>
      </div>
      <div class="row btns">
        ${singleCodexAgent ? btn(`sync-desktop:${encodeURIComponent(singleCodexAgent)}`, i('monitor', 15) + (syncDesktopBusy ? '同步中…' : '同步到桌面'), 'outline', '无感刷新桌面端侧边栏会话列表') : ''}
        ${btn('room-log', i('history', 16) + '动态与记录', 'outline')}
        ${r.type === 'collab'
          ? btn('edit-room-plan', i('workflow', 15) + `编排 v${r.orchestrationVersion || 1}`, 'outline', '在当前办公室内连贯调整编排（保留已完成工位）')
          : btn('copy-plan', i('repeat-2', 15) + '复用编排', 'outline')}
        ${restartableCount > 0 && !anyActivelyRunning
          ? btn(`restart-room:${encTid}`, i('play', 14) + `重启未完成 (${restartableCount})`, 'primary', '保留已完成工位成果，一键重启所有失败/暂停/已终止工位')
          : ''}
        ${unfinishedCount > 0
          ? (r.type === 'collab' && r.jobs.length > 1
              ? btn(`open-terminate:${encTid}`, i('square', 14) + `一键结束 (${unfinishedCount})`, 'danger-solid', '一键结束全部或勾选部分 Agent 任务')
              : btn(`stop-room:${encTid}`, i('square', 14) + '一键结束', 'danger-solid', '直接终止当前任务'))
          : (restartableCount > 0 ? '' : btn('copy-plan', i('repeat-2', 15) + '复用编排', 'primary'))}
      </div>
    </div>

    <div class="main-grid inroom">
      <div class="column roomleft">
        <div class="section roomwrap">
          <div class="between roomnav">
            <div class="row toggle">
              ${btn('mode:office', i('armchair', 16) + '工位', roomMode === 'office' ? 'sel' : '')}
              ${btn('mode:graph', i('workflow', 16) + `分工${r.orchestrationVersion > 1 ? ' v' + r.orchestrationVersion : ''}`, roomMode === 'graph' ? 'sel' : '')}
              ${btn('mode:chat', i('messages-square', 16) + `对话${r.messages.length ? ' (' + r.messages.length + ')' : ''}`, roomMode === 'chat' ? 'sel' : '')}
            </div>
            <div class="row overall">
              <span>总进度</span>
              ${bar(r.pct)}
              <strong>${r.pct}%</strong>
            </div>
          </div>
          ${roomMode === 'office'
            ? renderFloorView(r)
            : roomMode === 'graph'
              ? `<div class="board column">${renderTopology(r, false)}</div>${renderOrchestrationRevisionStrip(r)}`
              : renderChatStage(r)}
        </div>
        ${renderCrewRow(r)}
      </div>
      ${renderConsoleSidebar(r, t)}
    </div>

    <div class="between roomfoot">
      <span>${r.jobs.length} 个工位　${r.jobs.filter(x => x.s === 'done').length} 项已完成${r.jobs.some(x => x.s === 'terminated') ? ` · ${r.jobs.filter(x => x.s === 'terminated').length} 项已终止` : ''} · <span class="nowrap-lbl">目录：</span><code class="tag-code">${esc(r.dir)}</code></span>
      ${btn('copy-plan', i('repeat-2', 14) + '复用这份编排新开任务', 'ghost')}
    </div>
  `;
}

/* =========================================================================
   8. Native Dialogs (<dialog id="popup">) & Toast
   ========================================================================= */
function toast(msg, opts = null) {
  const el = $('#notice');
  if (!el) return;
  toastActionFn = (opts && typeof opts.onAction === 'function') ? opts.onAction : null;
  if (toastActionFn && opts?.actionLabel) {
    el.classList.add('actionable');
    el.innerHTML = `<span>${esc(msg)}</span><button type="button" class="notice-action" data-act="toast-action">${esc(opts.actionLabel)}</button>`;
  } else {
    el.classList.remove('actionable');
    el.textContent = msg;
  }
  el.classList.add('up');
  clearTimeout(el._timer);
  const ms = Number(opts?.duration) || (toastActionFn ? 7000 : 2800);
  el._timer = setTimeout(() => {
    el.classList.remove('up', 'actionable');
    toastActionFn = null;
  }, ms);
}

function openModal(title, bodyHtml, wide = false) {
  inboxOpen = false;
  POP.classList.remove('inbox-drawer');
  POP.classList.toggle('wide', Boolean(wide));
  POP.innerHTML = `
    <div class="between dialog-title">
      <h1 id="popup-title">${esc(title)}</h1>
      ${closeBtn()}
    </div>
    <div class="modalbody">${bodyHtml}</div>
  `;
  if (!POP.open) POP.showModal();
  POP.scrollTop = 0;
}

function renderInboxDialogBody() {
  const allItems = buildMessageFeed();
  const counts = {
    all: allItems.length,
    unread: allItems.filter(x => x.unread).length,
    done: allItems.filter(x => x.kind === 'done').length,
    need: allItems.filter(x => x.kind === 'need').length,
    failed: allItems.filter(x => x.kind === 'failed').length
  };
  const visible = allItems.filter(x => {
    if (inboxFilter === 'unread') return x.unread;
    if (inboxFilter === 'done') return x.kind === 'done';
    if (inboxFilter === 'need') return x.kind === 'need';
    if (inboxFilter === 'failed') return x.kind === 'failed';
    return true;
  }).slice(0, 60);

  const notifSupported = typeof window !== 'undefined' && 'Notification' in window;
  const notifOn = notifSupported && sysNotifEnabled && Notification.permission === 'granted';
  const tabs = [
    ['all', '全部', counts.all],
    ['unread', '未读', counts.unread],
    ['done', '完成', counts.done],
    ['need', '待处理', counts.need],
    ['failed', '异常', counts.failed]
  ].filter(([k, , cnt]) => k !== 'failed' || cnt > 0);

  const listHtml = visible.length
    ? `<div class="inbox-list">${visible.map(item => {
        const pillLabel = item.kind === 'need' ? '待处理' : item.kind === 'failed' ? '异常' : '已完成';
        const targetSeat = encodeURIComponent(item.targetSeat || '');
        const targetMode = encodeURIComponent(item.preferredMode || 'chat');
        return btn(
          `inbox-open:${encodeURIComponent(item.threadId)}:${targetSeat}:${targetMode}:${encodeURIComponent(item.requestId || '')}`,
          `${bot(spriteForAgent(item.agentId), 34)}
           <div class="inbox-item-body">
             <div class="inbox-item-top">
               <span class="inbox-item-title">${esc(item.title)}</span>
               <span class="inbox-item-time">${esc(formatRelTime(item.timeRaw))}</span>
             </div>
             <div class="inbox-item-meta">
               <span class="inbox-pill ${item.kind}">${pillLabel}</span>
               <span>${esc(item.agentName)}</span>
               ${item.projectName ? `<span>· ${esc(item.projectName)}</span>` : ''}
             </div>
             <div class="inbox-item-reply">${esc(item.summary)}</div>
           </div>
           ${item.unread ? `<em class="inbox-dot ${item.kind === 'need' ? 'need' : item.kind === 'failed' ? 'failed' : ''}" aria-label="未读"></em>` : ''}`,
          `inbox-item kind-${item.kind}${item.unread ? ' unread' : ''}`,
          '',
          `inbox:${item.id}`
        );
      }).join('')}</div>`
    : `<div class="inbox-empty">${inboxFilter === 'unread' ? '当前没有未读消息。' : '暂无匹配的消息记录。'}</div>`;

  return `
    <div class="inbox-toolbar">
      <div class="inbox-tabs">
        ${tabs.map(([k, label, cnt]) => btn(`inbox-filter:${k}`, `${label}<span>${cnt}</span>`, k === inboxFilter ? 'sel' : '')).join('')}
      </div>
      <div class="inbox-actions">
        ${notifSupported ? btn('inbox-toggle-notif', i('bell', 13) + (notifOn ? '桌面提醒开' : '桌面提醒'), `inbox-notif-btn${notifOn ? ' on' : ''}`, '开启或关闭后台任务完成系统弹窗提醒') : ''}
        ${counts.unread > 0 ? btn('inbox-read-all', '全部已读', 'inbox-readall-btn') : ''}
      </div>
    </div>
    ${listHtml}
  `;
}

function openInboxDialog(keepScroll = false) {
  const bodyHtml = renderInboxDialogBody();
  if (keepScroll && POP.open && POP.classList.contains('inbox-drawer')) {
    if (bodyHtml === lastInboxHtml) return;
    const existingBody = POP.querySelector('.modalbody');
    if (existingBody) {
      const prevScroll = existingBody.scrollTop ?? 0;
      const prevTabScroll = existingBody.querySelector('.inbox-tabs')?.scrollLeft ?? null;
      patchElementHtml(existingBody, bodyHtml);
      lastInboxHtml = bodyHtml;
      if (existingBody.scrollTop !== prevScroll) existingBody.scrollTop = prevScroll;
      const tabsEl = existingBody.querySelector('.inbox-tabs');
      if (prevTabScroll !== null && tabsEl && tabsEl.scrollLeft !== prevTabScroll) {
        tabsEl.scrollLeft = prevTabScroll;
      }
      return;
    }
  }
  const prevScroll = keepScroll ? POP.querySelector('.modalbody')?.scrollTop ?? 0 : 0;
  inboxOpen = true;
  POP.classList.remove('wide');
  POP.classList.add('inbox-drawer');
  POP.innerHTML = `
    <div class="between dialog-title">
      <h1 id="popup-title">消息列表</h1>
      ${closeBtn()}
    </div>
    <div class="modalbody">${bodyHtml}</div>
  `;
  lastInboxHtml = bodyHtml;
  if (!POP.open) POP.showModal();
  const body = POP.querySelector('.modalbody');
  if (body) body.scrollTop = prevScroll;
}

async function toggleSystemNotifications() {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    toast('当前浏览器不支持系统通知');
    return;
  }
  if (sysNotifEnabled && Notification.permission === 'granted') {
    sysNotifEnabled = false;
    writeStorageValue(SYS_NOTIF_KEY, 'false');
    toast('已关闭桌面提醒');
    if (inboxOpen) openInboxDialog(true);
    return;
  }
  if (Notification.permission === 'denied') {
    toast('浏览器已禁止通知权限，请在地址栏站点设置中允许');
    return;
  }
  let perm = Notification.permission;
  if (perm === 'default') {
    try {
      perm = await Notification.requestPermission();
    } catch {
      perm = 'denied';
    }
  }
  if (perm === 'granted') {
    sysNotifEnabled = true;
    writeStorageValue(SYS_NOTIF_KEY, 'true');
    toast('已开启桌面提醒，切到后台时任务完成会弹窗');
  } else {
    sysNotifEnabled = false;
    writeStorageValue(SYS_NOTIF_KEY, 'false');
    toast('未授予通知权限，将继续使用页面内提示条');
  }
  if (inboxOpen) openInboxDialog(true);
}

function openConfirm(title, text, actionLabel, fn) {
  onConfirmAction = fn;
  openModal(title, `
    <p class="muted">${esc(text)}</p>
    <div class="row right">
      ${btn('close', '取消', 'outline')}
      ${btn('confirm-ok', actionLabel, 'primary')}
    </div>
  `);
}

function openPendingDialog() {
  if (!NEEDS_YOU.length) {
    openModal('待处理审批与提问', '<p class="muted">当前所有办公室均无挂起项，运行顺畅。</p>');
    return;
  }
  const itemsHtml = NEEDS_YOU.map(item => {
    const ag = getAgent(item.agentId || (item.threadId || '').split(':')[0]);
    const targetSeatKey = item.stepId || ag.id;
    return btn(
      `jump-need:${encodeURIComponent(item.threadId)}:${encodeURIComponent(targetSeatKey)}:${encodeURIComponent(requestIdOf(item))}`,
      `${bot(spriteForAgent(ag.id), 38)}
       <div class="grow">
         <b class="one">${esc(item.threadTitle || item.title)}</b>
         <p>${esc(item.stepLabel ? `${ag.name} (${item.stepLabel})` : ag.name)} · ${esc(short(item.detail || item.title, 86))}</p>
       </div>
       ${i('chevron-right', 16)}`,
      'choice'
    );
  }).join('');
  openModal(`待处理 (${NEEDS_YOU.length})`, itemsHtml);
}

function openExamplesDialog() {
  const p0 = PROJECTS[0]?.name || 'Interview';
  const p1 = PROJECTS[1]?.name || 'Mapping';
  const samples = [
    ['多路并行协作 (L3)', `优化 ${p0} 项目的核心交互与边界校验，前端页面和单测并行开发，最后由 DSH 复核代码。`, 0],
    ['常规开发与异构审查 (L2)', `梳理 ${p1} 项目的导出统计逻辑，修复重复记录边界并补充回归单元测试。`, 3],
    ['轻快单兵排查 (L1)', `检查 Co_Agents 当前各网关连接状态与最近日志报错摘要，给出排查结论。`, 4]
  ];
  openModal('试试这些真实编排任务', samples.map(([tag, text, sp], k) =>
    btn(`pick-example:${k}`, `${bot(sp, 36)}<div class="grow"><b>${esc(tag)}</b><p>${esc(text)}</p></div>${i('arrow-right', 17)}`, 'choice')
  ).join(''));
  POP._examples = samples.map(s => s[1]);
}

function openDefaultsDialog(tabIdx = 0) {
  const fleet = getPrimaryAgents();
  const ag = fleet[tabIdx] || fleet[0];
  if (!ag) return;
  editCtx = {
    kind: 'defaults',
    tabIdx,
    value: {
      agentId: ag.id,
      a: spriteForAgent(ag.id),
      modelId: ag.defaultModel || getAgentModels(ag.id)[0]?.id || '',
      permLevel: ag.approvalLevel || 'turbo',
      effort: inferEffortForModel(ag.id, ag.defaultModel)
    }
  };
  renderEditDialog();
}

function openSeatEditDialog(kind = 'modify') {
  const rooms = getAllRooms();
  const r = rooms.find(x => x.id === activeThreadId);
  if (!r) return;
  const cur = r.jobs[seatIndex] || r.jobs[0];
  const fleet = getPrimaryAgents();

  let targetAgentId = cur.agentId;
  if (kind === 'handoff') {
    // Recommend Codex or Antigravity when upgrading from T3, or Claude when offloading
    targetAgentId = cur.agentId === 'codex-personal' ? 'antigravity' : 'codex-personal';
  }
  const targetAg = getAgent(targetAgentId);

  editCtx = {
    kind,
    roomId: r.id,
    roomType: r.type,
    stepId: cur.stepId,
    sourceAgentName: getAgent(cur.agentId).name,
    sourceTitle: cur.title,
    message: '',
    value: {
      agentId: targetAg.id,
      a: spriteForAgent(targetAg.id),
      title: cur.title,
      desc: cur.desc,
      modelId: kind === 'handoff' ? (targetAg.defaultModel || '') : cur.modelId,
      permLevel: cur.permLevel || 'turbo',
      effort: kind === 'handoff' ? inferEffortForModel(targetAg.id, targetAg.defaultModel) : cur.effort
    }
  };
  renderEditDialog();
}

function renderEditDialog() {
  if (!editCtx) return;
  const { kind, value: t } = editCtx;
  const isDefaults = kind === 'defaults';
  const isHandoff = kind === 'handoff';
  const fleet = getPrimaryAgents();

  const tabsHtml = isDefaults
    ? `<div class="tabs">${fleet.map((a, idx) => btn(`defaults:${idx}`, `${bot(spriteForAgent(a.id), 32)}<span class="tab-agent-name">${esc(a.name)}</span>`, idx === editCtx.tabIdx ? 'sel' : '')).join('')}</div>`
    : '';

  const introHtml = isHandoff
    ? `<div class="callout">由 <strong>${esc(editCtx.sourceAgentName)}</strong> 原位交出「${esc(editCtx.sourceTitle)}」。系统将在<strong>当前办公室连贯保留既有编排与全部已完成工位</strong>，自动挂载五维结构化蒸馏包无缝接续，并记录变更前后对比。</div>`
    : isDefaults
      ? `<p class="muted small">保存后立即同步至本机 Hub 与飞书「${esc(WAR_ROOM_CFG.larkBotName || 'Co_Agents 助手')}」全局默认配置；T3 推荐保持豆包与 DeepSeek 防误烧 GPT。</p>`
      : `<label class="field">子任务名称<input required name="title" maxlength="42" value="${esc(t.title)}" /></label>
         <label class="field">具体要求<textarea name="desc" rows="3" maxlength="1200">${esc(t.desc)}</textarea></label>`;

  openModal(
    isDefaults ? 'Agent 默认模型与审批设置' : isHandoff ? '原位跨模型转交接续（保持当前编排）' : '调整当前工位（保持当前执行状态）',
    `${tabsHtml}
     <form class="column formdialog" id="editnode">
       ${introHtml}
       ${renderRoutineInputs(t, isDefaults ? '全局新任务默认' : '本工位生效')}
       ${isHandoff ? `<label class="field">转交原因与补充要求（将记入编排变更账本）<textarea name="extra" rows="2" maxlength="800" placeholder="可选：说明转交原因或接手模型需要重点解决的卡点…">${esc(editCtx.message)}</textarea></label>` : ''}
       <div class="between confirm" style="margin-top:6px;">
         <span class="small muted">${isDefaults ? '持久化保存至 Hub 状态库' : isHandoff ? '在当前办公室原位接力并记录编排变更' : '仅更新配置并记录变更，不刷新重置任务编排'}</span>
         <button type="submit" class="primary">${isDefaults ? '保存默认配置' : isHandoff ? '确认原位转交' : '应用工位调整'}</button>
       </div>
     </form>`
  );

  if (isDefaults) {
    const agentSel = $('#editnode select[name=agent]');
    if (agentSel) agentSel.parentElement.remove();
  } else if (!isHandoff) {
    const agentSel = $('#editnode select[name=agent]');
    if (agentSel && editCtx.roomType !== 'collab') agentSel.disabled = true;
  }
}

function openTerminateDialog(roomId) {
  const r = getAllRooms().find(x => x.id === roomId);
  if (!r) return;
  const unfinished = r.jobs.filter(j => j.s !== 'done' && j.s !== 'terminated');
  const encTid = encodeURIComponent(r.id);
  if (!unfinished.length) {
    toast('当前办公室所有工位均已结束');
    return;
  }
  const focusedJob = r.jobs[seatIndex];
  const defaultCheckedId = (focusedJob && focusedJob.s !== 'done' && focusedJob.s !== 'terminated')
    ? focusedJob.stepId
    : unfinished[0].stepId;

  openModal(`结束任务 · ${short(r.title, 26)}`, `
    <div class="column" style="gap:16px;">
      <div class="callout" style="background:#fff6f4;border-color:#ebcdc7;">
        <div class="between" style="gap:12px;flex-wrap:wrap;">
          <div>
            <strong>⏹ 一键结束全部未完成任务（共 ${unfinished.length} 个工位）</strong>
            <div class="small muted">立即终止所有运行中、已暂停与待开始进程，完整保留已完成工位的产出与记录</div>
          </div>
          ${btn(`terminate-all:${encTid}`, i('square', 14) + `一键结束全部 (${unfinished.length})`, 'danger-solid')}
        </div>
      </div>

      <div class="column" style="gap:9px;">
        <div class="between">
          <strong>或勾选需要单独结束的部分 Agent 工位</strong>
          <span class="small muted">未勾选的工位将继续保留原编排推进</span>
        </div>
        <div class="term-list" id="term-step-list">
          ${unfinished.map(j => {
            const ag = getAgent(j.agentId);
            const checked = j.stepId === defaultCheckedId ? 'checked' : '';
            return `
              <label class="term-item">
                <input type="checkbox" value="${esc(j.stepId)}" ${checked} />
                ${bot(j.a, 34)}
                <div class="grow">
                  <div class="between">
                    <strong>${esc(ag.name)} · ${esc(j.title)}</strong>
                    ${badge(j.s)}
                  </div>
                  <div class="small muted one">${esc(j.now || j.desc || '')}</div>
                </div>
              </label>
            `;
          }).join('')}
        </div>
      </div>

      <div class="between hub-wrap-row" style="border-top:1px solid var(--line);padding-top:12px;">
        <span class="small muted">终止动作将同步记录至本办公室编排演进账本</span>
        <div class="row wrap">
          ${btn('close', '取消', 'outline')}
          ${btn(`terminate-selected:${encTid}`, '结束所选工位', 'outline danger-btn')}
        </div>
      </div>
    </div>
  `, true);
}

function openEditExistingRoomPlan(r) {
  if (!r) return;
  draft = {
    editingRoomId: r.id,
    orchestrationVersion: r.orchestrationVersion || 1,
    reorchReason: '跟进当前实际执行结果，调整剩余未完成工位分工与模型配比',
    goal: r.goal || r.title,
    sourceGoal: r.goal || r.title,
    title: r.title,
    projectKey: r.projectKey !== 'default' && !r.projectKey.startsWith('dir:') ? r.projectKey : '',
    fixedProject: true,
    method: 'auto',
    level: r.jobs.length >= 3 ? 3 : r.jobs.length === 2 ? 2 : 1,
    theme: r.theme,
    reason: `编辑当前办公室持久编排（v${r.orchestrationVersion || 1}）`,
    jobs: r.jobs.map(j => ({
      stepId: j.stepId,
      lockedDone: (j.s === 'done' && !j.reviewRejected) || j.s === 'terminated',
      prevState: j.s,
      agentId: j.agentId,
      a: j.a,
      title: j.title,
      desc: j.desc,
      role: j.role,
      kind: j.kind,
      dependsOn: j.dependsOn,
      stage: j.stage,
      modelId: j.modelId,
      permLevel: j.permLevel,
      effort: j.effort
    })),
    edited: true
  };
  const firstEditable = draft.jobs.findIndex(j => !j.lockedDone);
  draftIndex = firstEditable >= 0 ? firstEditable : 0;
  go('plan');
}

function openRoomHistoryDialog() {
  const rooms = getAllRooms();
  const r = rooms.find(x => x.id === activeThreadId);
  if (!r) return;
  const msgs = r.messages || [];
  const revs = (r.orchestrationHistory || []).slice().reverse();
  const revsHtml = revs.length
    ? `<div class="callout" style="margin-bottom:14px;">
         <div class="between" style="margin-bottom:8px;">
           <strong>🧭 持久编排演进与状态变更记录（共 ${revs.length} 个版本）</strong>
           <span class="orch-diff-pill">当前 v${r.orchestrationVersion || revs.length}</span>
         </div>
         <div class="column" style="gap:8px;max-height:220px;overflow:auto;">
           ${revs.map(rv => `
             <div style="padding:8px 10px;background:var(--paper);border:1px solid var(--line);border-radius:8px;font-size:12.5px;">
               <div class="between">
                 <strong>v${rv.version} · ${esc(rv.title)}</strong>
                 <span class="small muted">${esc(rv.triggerStatus)} · ${esc(rv.time || '')}</span>
               </div>
               ${rv.beforeSummary && rv.afterSummary && rv.beforeSummary !== rv.afterSummary
                 ? `<div class="small muted" style="margin-top:4px;">变更前：${esc(rv.beforeSummary)}<br/>变更后：<strong style="color:var(--ink);">${esc(rv.afterSummary)}</strong></div>`
                 : ''}
               ${rv.reason ? `<div class="small" style="margin-top:3px;color:#275646;">说明：${esc(rv.reason)}</div>` : ''}
             </div>
           `).join('')}
         </div>
       </div>`
    : '';
  openModal(`办公室动态与编排账本 · ${r.title}`, `
    <p class="goal-record"><strong class="nowrap-lbl">项目目录：</strong><code class="tag-code">${esc(r.dir)}</code></p>
    ${revsHtml}
    <div class="event-list">
      ${r.jobs.map(j => `
        <div>
          <b>${esc(getAgent(j.agentId).name)}</b>
          <span>${esc(j.title)} · ${j.reviewRejected ? '验收未通过' : STATE_LABELS[j.s]} (${j.pct}%)</span>
          <p>${esc(j.now)}</p>
        </div>
      `).join('')}
      ${msgs.slice(-16).reverse().map(m => `
        <div>
          <b>${m.from === 'me' ? '我' : esc(getAgent(m.from).name)}</b>
          <span>${esc(m.time || '')}</span>
          <p>${esc(short(m.text, 220))}</p>
        </div>
      `).join('')}
    </div>
  `, true);
}

async function openHubControlDialog() {
  const lanUrl = NETWORK.lanUrl || location.href;
  const autoOn = WAR_ROOM_CFG.autoTriage !== false;
  const dshOn = WAR_ROOM_CFG.protectDshQuota !== false;
  const runningClients = (HIBERNATION?.clients || []).filter(c => c.running).length;

  openModal('系统调度、远程接入与配额控制台', `
    <div class="column" style="gap:16px;">
      <div class="callout">
        <div class="between hub-wrap-row" style="margin-bottom:8px;">
          <strong>作战室全局调度策略</strong>
          <span class="small muted">飞书通道：${esc(WAR_ROOM_CFG.larkBotName || 'Co_Agents 助手')}</span>
        </div>
        <div class="column" style="gap:8px;">
          <label class="row" style="cursor:pointer;">
            <input type="checkbox" data-toggle-wr="autoTriage" ${autoOn ? 'checked' : ''} />
            <span>启用 Antigravity 参谋自动意图识别与分级拆解</span>
          </label>
          <label class="row" style="cursor:pointer;">
            <input type="checkbox" data-toggle-wr="protectDshQuota" ${dshOn ? 'checked' : ''} />
            <span>保护 DSH 免费 GPT 额度（仅用于异构复核与点名任务）</span>
          </label>
        </div>
      </div>

      <div class="field">
        <div class="between hub-wrap-row">
          <strong>手机局域网与远程调度接入</strong>
          ${btn('copy-lan', '复制手机接入链接', 'link')}
        </div>
        <div class="tag-code titlewrap" id="lan-url-text" style="padding:9px 11px;">${esc(lanUrl)}</div>
        <span class="small muted">${E2EE_STATUS?.enabled ? '🔒 妙搭云中继端到端加密已启用' : '💡 飞书私聊「Co_Agents 助手」或同局域网打开上方链接即可远程派单与审批'}</span>
      </div>

      <div class="field">
        <div class="between hub-wrap-row">
          <strong>🪙 Token 用量与静默智能分流账本</strong>
          <span class="small muted">静默智能分流 · T3 管饱承担 ${TOKEN_ECONOMY?.totals?.t3OffloadPct || 0}%</span>
        </div>
        <div class="callout" style="padding:10px 12px;">
          <div class="between hub-wrap-row" style="font-size:13px;">
            <span>今日 SOTA 净耗：<strong>${formatCompactTokens(TOKEN_ECONOMY?.today?.sotaNetTokens || 0)}</strong>（总 ${formatCompactTokens(TOKEN_ECONOMY?.today?.totalTokens || 0)} · Cache ${TOKEN_ECONOMY?.today?.cacheHitPct || 0}%）</span>
            <span>T3 分流占比：<strong>${TOKEN_ECONOMY?.totals?.t3OffloadPct || 0}%</strong></span>
          </div>
          <div class="small muted" style="margin-top:5px;">
            策略：主力 SOTA 攻克核心难点 · 管饱双擎静默并行 · 遇阻自动升舱 SOTA 兜底（全程零预算弹窗打断）
          </div>
        </div>
      </div>

      <div class="field">
        <div class="between hub-wrap-row">
          <strong>算力配额水位与空闲进程休眠（当前活跃子进程 ${runningClients} 个）</strong>
          <div class="row wrap" style="gap:6px;">
            ${btn('refresh-quota', i('refresh-cw', 13) + '刷新配额', 'ghost small')}
            ${btn('sweep-hibernation', '休眠空闲进程', 'outline tiny')}
          </div>
        </div>
        <div class="column" style="gap:7px;">
          ${(QUOTA || []).map(q => {
            const pct = q.usedPct != null ? Math.max(0, Math.min(100, Number(q.usedPct))) : null;
            const tone = q.status === 'rate_limited' || (pct != null && pct >= 95) ? 'danger' : q.status === 'warning' || (pct != null && pct >= 80) ? 'warn' : '';
            return `
              <div class="quota-card">
                <div class="between hub-wrap-row" style="font-size:12.5px;">
                  <strong>${esc(q.name)}</strong>
                  <span class="muted">${q.status === 'rate_limited' ? '⛔ 已限流' : pct != null ? `已用 ${pct}%` : esc(q.detail || q.status || '正常')}</span>
                </div>
                ${pct != null ? `<div class="quota-track"><b class="${tone}" style="width:${pct}%"></b></div>` : ''}
                ${q.detail && pct != null ? `<div class="small muted">${esc(q.detail)}</div>` : ''}
              </div>
            `;
          }).join('') || '<span class="small muted">各端配额正常</span>'}
        </div>
        ${(HIBERNATION?.clients || []).length ? `
          <div class="column" style="gap:6px;margin-top:8px;">
            <span class="small muted">后台常驻子进程状态（空闲 ${HIBERNATION.idleMinutes || 15} 分钟自动休眠）：</span>
            ${HIBERNATION.clients.map(c => `
              <div class="between hub-wrap-row" style="padding:6px 10px;background:var(--base);border-radius:8px;font-size:12px;">
                <strong>${esc(c.displayName || c.agentType)}</strong>
                <span class="muted">${c.running ? `🟢 运行中 · 空闲 ${c.idleSeconds || 0}s · 活跃 ${c.activeTurns || 0} · 待审 ${c.pendingInteractions || 0}` : '⚪ 已休眠 / 未启动'}</span>
              </div>
            `).join('')}
          </div>
        ` : ''}
      </div>

      <div class="between hub-wrap-row" style="border-top:1px solid var(--line);padding-top:14px;">
        <div class="grow">
          <strong>🧠 项目级双时序共享记忆（REPO_MEMORY.md）</strong>
          <div class="small muted">跨 5 大异构 Agent 共享架构约束与踩坑经验，同槽位冲突自动归档失效</div>
        </div>
        ${btn('open-repo-memory', i('layers', 15) + '管理项目记忆', 'outline')}
      </div>

      <div class="between hub-wrap-row" style="border-top:1px solid var(--line);padding-top:14px;">
        <div class="grow">
          <strong>常驻定时 Bots（SOUL.md + MEMORY.md）</strong>
          <div class="small muted">已配置 ${BOTS.length} 个自动化巡检/晨报 Bot</div>
        </div>
        ${btn('open-bots', i('bot', 15) + '管理常驻 Bots', 'outline')}
      </div>
    </div>
  `);
}

async function openRepoMemoryDialog(targetDir = '') {
  const activeRoom = activeThreadId ? getAllRooms().find(x => x.id === activeThreadId) : null;
  const dir = targetDir || activeRoom?.dir || PROJECTS[0]?.dir || DEFAULT_WORKSPACE;
  let memData = { exists: false, facts: [], markdown: '' };
  try {
    const res = await fetch(`/api/repo-memory?dir=${encodeURIComponent(dir)}`);
    if (res.ok) memData = await res.json();
  } catch {}

  const dirOptions = [];
  const seenDirs = new Set();
  for (const p of PROJECTS) {
    if (p.dir && !seenDirs.has(p.dir)) {
      seenDirs.add(p.dir);
      dirOptions.push({ dir: p.dir, label: `${p.name} — ${p.dir}` });
    }
  }
  if (dir && !seenDirs.has(dir)) {
    dirOptions.unshift({ dir, label: dir });
  }

  openModal('项目级双时序共享记忆 (REPO_MEMORY.md)', `
    <div class="column" style="gap:14px;">
      <label class="field">
        目标项目工作区
        <select id="repo-mem-dir">
          ${dirOptions.map(o => option(o.dir, o.label, dir)).join('')}
        </select>
      </label>

      <div class="callout" style="max-height:220px;overflow:auto;">
        <div class="between" style="margin-bottom:6px;">
          <strong>当前生效记忆（${(memData.facts || []).length} 条）</strong>
          <span class="small muted">自动前置挂载 · 外部群物理隔离</span>
        </div>
        ${(memData.facts || []).length
          ? `<div class="column" style="gap:6px;font-size:12.5px;">
               ${memData.facts.map(f => `<div style="padding:5px 8px;background:var(--card,#fff);border-radius:6px;border:1px solid var(--line);"><code>${esc(f.ref)}</code> ${esc(f.raw)}</div>`).join('')}
             </div>`
          : '<div class="small muted">该项目暂无共享记忆。在下方录入后，5 大异构 Agent 进入该仓库将自动共享。</div>'}
      </div>

      <div class="column" style="gap:8px;border-top:1px solid var(--line);padding-top:12px;">
        <strong>新增或时序更新项目记忆（同槽位旧配置自动归档失效）</strong>
        <div class="row repo-mem-inputs" style="gap:8px;">
          <select id="repo-mem-sec" class="textbox" style="width:170px;">
            <option value="gotchas">踩坑记录 (gotchas)</option>
            <option value="commands">构建与验证命令 (commands)</option>
            <option value="architecture">架构边界 (architecture)</option>
            <option value="conventions">代码规范 (conventions)</option>
          </select>
          <input id="repo-mem-key" class="textbox" placeholder="可选槽位键 (如 test_cmd / server_port)" style="flex:1;" />
        </div>
        <textarea id="repo-mem-text" class="textbox" rows="2" placeholder="输入技术约束、测试命令或历史坑点（无日期 Owner 规则受永久保护）…"></textarea>
        <div class="between hub-wrap-row">
          <span class="small muted">含 API Key / Token 会自动脱敏保护</span>
          ${btn('save-repo-memory', i('plus', 15) + '写入共享记忆', 'primary')}
        </div>
      </div>
    </div>
  `, true);
}

async function openDirPickerDialog(initialDir = '') {
  const startDir = initialDir || draft?.customDir || DEFAULT_WORKSPACE;
  dirBrowser = {
    current: startDir,
    parent: null,
    home: '',
    quickRoots: [],
    recentDirs: RECENT_WORKSPACES || [],
    entries: [],
    loading: true,
    error: '',
    showMkdir: false,
    mkdirName: '',
    mkdirBusy: false
  };
  renderDirPickerDialog();
  await browseHostDir(startDir);
}

async function browseHostDir(targetDir = '') {
  if (!dirBrowser) return;
  dirBrowser.loading = true;
  dirBrowser.error = '';
  renderDirPickerDialog();
  try {
    const q = targetDir ? `?dir=${encodeURIComponent(targetDir)}` : '';
    const res = await fetch(`/api/fs/list${q}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.current) {
      dirBrowser.error = data.error || '读取本机 Mac 目录失败';
    } else {
      dirBrowser.current = data.current;
      dirBrowser.parent = data.parent || null;
      dirBrowser.home = data.home || '';
      dirBrowser.quickRoots = Array.isArray(data.quickRoots) ? data.quickRoots : [];
      dirBrowser.recentDirs = Array.isArray(data.recentDirs) && data.recentDirs.length ? data.recentDirs : (RECENT_WORKSPACES || []);
      dirBrowser.entries = Array.isArray(data.entries) ? data.entries : [];
    }
  } catch (err) {
    dirBrowser.error = err?.message || '网络请求失败';
  } finally {
    dirBrowser.loading = false;
    renderDirPickerDialog();
  }
}

function renderDirPickerDialog() {
  if (!dirBrowser) return;
  const d = dirBrowser;
  const prettyPath = d.current && d.home && d.current.startsWith(d.home)
    ? '~' + d.current.slice(d.home.length)
    : (d.current || '正在读取本机目录…');
  const recentChips = Array.from(new Set([...(d.recentDirs || []), ...(RECENT_WORKSPACES || [])]))
    .filter(p => p && p.startsWith('/'))
    .slice(0, 8);

  openModal('浏览本机 Mac 目录', `
    <div class="column" style="gap:12px;">
      ${d.quickRoots.length ? `
        <div class="row wrap" style="gap:6px;">
          ${d.quickRoots.map(r => btn(`dir-cd:${encodeURIComponent(r.path)}`, esc(r.label), `dir-chip ${d.current === r.path ? 'active' : ''}`)).join('')}
        </div>
      ` : ''}

      ${recentChips.length ? `
        <div class="column" style="gap:5px;">
          <span class="small muted">最近使用工作区</span>
          <div class="row wrap" style="gap:6px;">
            ${recentChips.map(p => {
              const base = p.split('/').filter(Boolean).pop() || p;
              return btn(`dir-select:${encodeURIComponent(p)}`, esc(base), `dir-chip ${draft?.customDir === p ? 'active' : ''}`, p);
            }).join('')}
          </div>
        </div>
      ` : ''}

      <div class="dir-path-bar between">
        <code class="one" title="${esc(d.current)}">${esc(prettyPath)}</code>
        <div class="row" style="gap:6px;flex-shrink:0;">
          ${d.parent ? btn(`dir-cd:${encodeURIComponent(d.parent)}`, '上一级', 'outline tiny') : ''}
          ${btn('dir-toggle-mkdir', i('folder-plus', 14) + '新建文件夹', 'outline tiny')}
        </div>
      </div>

      ${d.showMkdir ? `
        <div class="row" style="gap:8px;">
          <input id="dir-mkdir-input" class="textbox grow" placeholder="输入新文件夹名称…" value="${esc(d.mkdirName)}" />
          ${btn('dir-create', d.mkdirBusy ? '创建中…' : '创建', 'primary tiny')}
        </div>
      ` : ''}

      ${d.error ? `<div class="runtime-err-card">${esc(d.error)}</div>` : ''}

      <div class="dir-list">
        ${d.loading
          ? '<div class="empty" style="padding:24px 0;">正在读取本机 Mac 文件夹…</div>'
          : !d.entries.length
            ? '<div class="empty" style="padding:24px 0;">当前目录下暂无子文件夹，可直接点击下方「选用此目录」</div>'
            : d.entries.map(ent => `
                <button type="button" class="dir-entry" data-act="dir-cd:${encodeURIComponent(ent.path)}">
                  ${i('folder', 15)}
                  <span class="grow one">${esc(ent.name)}</span>
                  ${ent.isGit ? '<span class="orch-diff-pill">Git</span>' : ''}
                  ${i('chevron-right', 14)}
                </button>
              `).join('')}
      </div>

      <div class="between hub-wrap-row" style="border-top:1px solid var(--line);padding-top:12px;">
        <span class="small muted one">${esc(prettyPath)}</span>
        <div class="row" style="gap:8px;flex-shrink:0;">
          ${btn('close', '取消', 'outline')}
          ${btn(`dir-select:${encodeURIComponent(d.current || '')}`, '选用此目录', 'primary')}
        </div>
      </div>
    </div>
  `, true);
}

async function createHostFolder() {
  if (!dirBrowser || !dirBrowser.current || dirBrowser.mkdirBusy) return;
  const name = ($('#dir-mkdir-input')?.value || dirBrowser.mkdirName || '').trim();
  if (!name) {
    $('#dir-mkdir-input')?.focus();
    return;
  }
  dirBrowser.mkdirBusy = true;
  dirBrowser.error = '';
  renderDirPickerDialog();
  try {
    const res = await fetch('/api/fs/mkdir', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parent: dirBrowser.current, name })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok || !data.path) {
      dirBrowser.error = data.error || '新建文件夹失败';
      dirBrowser.mkdirBusy = false;
      renderDirPickerDialog();
      return;
    }
    dirBrowser.showMkdir = false;
    dirBrowser.mkdirName = '';
    dirBrowser.mkdirBusy = false;
    toast(`已新建文件夹「${name}」`);
    await browseHostDir(data.path);
  } catch (err) {
    dirBrowser.error = err?.message || '创建失败';
    dirBrowser.mkdirBusy = false;
    renderDirPickerDialog();
  }
}

async function openBotsDialog() {
  try {
    const res = await fetch('/api/bots');
    if (res.ok) { const d = await res.json(); BOTS = d.bots || []; }
  } catch {}
  const fleet = getPrimaryAgents();
  openModal('常驻定时 Bots 管理', `
    <div class="column" style="gap:14px;">
      <div class="between hub-wrap-row">
        <span class="small muted">基于 SOUL.md + MEMORY.md 的自动化定时巡检/晨报 Bot</span>
        ${btn('toggle-bot-form', botFormOpen ? '收起表单' : i('plus', 14) + '新建 Bot', 'outline tiny')}
      </div>
      ${botFormOpen ? `
        <div class="callout column" style="gap:10px;">
          <div class="row wrap" style="gap:8px;">
            <input id="bot-name" class="textbox grow" placeholder="Bot 名称（如：每日研发巡检）" />
            <select id="bot-agent" class="textbox bot-agent-select" style="width:170px;">
              ${fleet.map(a => option(a.id, `${a.name} (${a.sub || a.id})`, fleet[0]?.id)).join('')}
            </select>
          </div>
          <div class="row wrap" style="gap:8px;">
            <input id="bot-cron" class="textbox grow" placeholder="Cron 表达式（如 0 9 * * 1-5，留空则手动）" />
            <label class="row small" style="cursor:pointer;gap:6px;">
              <input id="bot-sched-on" type="checkbox" />
              <span>启用定时调度</span>
            </label>
          </div>
          <textarea id="bot-soul" class="textbox" rows="2" placeholder="SOUL.md：职责、行为边界与输出格式…"></textarea>
          <textarea id="bot-memory" class="textbox" rows="2" placeholder="MEMORY.md：无日期行受 Owner 永久保护…"></textarea>
          <div class="row right" style="margin-top:2px;">
            ${btn('save-bot', '保存常驻 Bot', 'primary tiny')}
          </div>
        </div>
      ` : ''}
      ${(BOTS || []).map(b => {
        const lastRun = b.lastRun || b.runs?.[0] || null;
        return `
          <div class="callout column" style="gap:6px;">
            <div class="between hub-wrap-row" style="gap:10px;">
              <div class="grow">
                <strong>${esc(b.avatar || '🤖')} ${esc(b.name)}</strong>
                <div class="small muted">
                  Agent: ${esc(b.agentId)} · ${esc(b.schedule?.enabled ? (b.schedule.cron || `每 ${b.schedule.intervalMinutes || 60}m`) : '手动触发')}
                  ${b.memoryStats ? ` · 记忆 ${b.memoryStats.totalFacts || 0} 条` : ''}
                </div>
              </div>
              <div class="row" style="flex-shrink:0;">
                ${btn(`run-bot:${encodeURIComponent(b.id)}`, b.running ? '运行中…' : '立即运行', 'primary tiny')}
              </div>
            </div>
            ${lastRun ? `<div class="small muted">最近结果：${esc(short(lastRun.summary || lastRun.error || '', 140))}</div>` : ''}
          </div>
        `;
      }).join('') || '<p class="muted">暂无常驻定时 Bot，点击上方「+ 新建 Bot」即可创建。</p>'}
      <div class="row right">${btn('hub-menu', '返回控制台', 'outline')}${btn('close', '关闭', 'primary')}</div>
    </div>
  `);
}

async function openWorktreeDiffDialog(threadId, stepId) {
  openModal('加载 Worktree 代码变更…', '<p class="muted">正在读取 Unified Diff…</p>', true);
  const res = await fetch(`/api/threads/${encodeURIComponent(threadId)}/steps/${encodeURIComponent(stepId)}/diff`);
  const data = await res.json().catch(() => ({ ok: false }));
  if (!res.ok || !data.ok) {
    openModal('Worktree Diff', `<p class="muted">${esc(data.error || '无法读取 Diff')}</p>`, true);
    return;
  }
  diffCtx = { threadId, stepId, data };
  const files = data.files || [];
  const allNotes = data.reviewNotes || [];
  const pendingNotes = allNotes.filter(n => !n.resolved);
  openModal(`代码变更审查 · ${data.branch || stepId}`, `
    <div class="between" style="margin-bottom:12px;gap:8px;flex-wrap:wrap;">
      <span class="small muted">点击任意代码行可添加行级审查批注，打包回喂给该工位修订（待发批注：${pendingNotes.length} 条）</span>
      ${pendingNotes.length ? btn('send-diff-notes', `打包发回修订 (${pendingNotes.length})`, 'primary tiny') : ''}
    </div>
    ${allNotes.length ? `
      <div class="column" style="gap:6px;margin-bottom:14px;">
        ${allNotes.map(n => `
          <div class="between hub-wrap-row" style="padding:7px 10px;background:var(--base);border:1px solid var(--line);border-radius:8px;font-size:12.5px;opacity:${n.resolved ? '0.58' : '1'};">
            <span class="grow titlewrap"><strong>${esc(n.file)}:L${n.startLine}</strong> · ${esc(n.comment)}</span>
            <div class="row" style="gap:6px;flex-shrink:0;">
              ${btn(`diff-note-toggle:${encodeURIComponent(n.id)}`, n.resolved ? '重开' : '已解', 'outline tiny')}
              ${btn(`diff-note-del:${encodeURIComponent(n.id)}`, '删除', 'ghost small')}
            </div>
          </div>
        `).join('')}
      </div>
    ` : ''}
    ${files.map((f, fIdx) => `
      <div class="diff-file">
        <div class="diff-head"><span>${esc(f.path)}</span><span>+${f.additions} / -${f.deletions}</span></div>
        ${(f.hunks || []).map((h, hIdx) =>
          (h.lines || []).map((ln, lIdx) => `
            <div class="diff-line ${ln.type}" data-act="diff-note:${fIdx}:${hIdx}:${lIdx}">
              <span class="diff-ln">${ln.oldLine ?? ''}</span>
              <span class="diff-ln">${ln.newLine ?? ''}</span>
              <span>${ln.type === 'add' ? '+' : ln.type === 'del' ? '-' : ' '}</span>
              <span>${esc(ln.content)}</span>
            </div>
          `).join('')
        ).join('')}
      </div>
    `).join('') || '<p class="muted">当前分支暂无未提交代码变更。</p>'}
  `, true);
}

/* =========================================================================
   9. Actions, Dispatch & API Mutations
   ========================================================================= */
async function launchFromPlanOrQuick(isQuick = false) {
  if (dispatching) return;
  let payload = null;
  let usedBucket = isQuick ? 'lobby' : 'plan';

  if (isQuick) {
    const prompt = composeGoal.trim();
    const readyAtts = getReadyAttachmentsForBucket('lobby');
    if (readyAtts === null) return;
    if (!prompt && !readyAtts.length) {
      toast('请先输入任务描述或上传附件');
      $('#goal')?.focus();
      return;
    }
    payload = {
      prompt,
      projectKey: projectFilter !== 'all' && !projectFilter.startsWith('dir:') ? projectFilter : '',
      strategy: 'auto',
      allowLlmTriage: true,
      officeTheme: THREADS.length % 4,
      origin: 'web_task_office',
      ...(readyAtts.length ? { attachments: readyAtts } : {})
    };
  } else {
    const readyAtts = getReadyAttachmentsForBucket('plan');
    if (readyAtts === null) return;
    if (!draft || (!draft.goal.trim() && !readyAtts.length)) {
      toast('请先填写任务目标或上传附件');
      $('#mission')?.focus();
      return;
    }
    const goalText = draft.goal.trim();
    const stillWaitingCommander = Boolean(draft.loadingTriage && !draft.edited && draft.method === 'auto');
    if (!stillWaitingCommander) {
      const invalidIdx = draft.jobs.findIndex(j => !String(j.title || '').trim());
      if (invalidIdx >= 0) {
        draftIndex = invalidIdx;
        render();
        toast('请补充子任务名称');
        return;
      }
    }
    payload = {
      prompt: goalText,
      title: draft.title || (goalText || readyAtts[0]?.name || '附件任务').slice(0, 36),
      projectKey: draft.customDir ? '' : draft.projectKey,
      ...(draft.customDir ? { dir: draft.customDir } : {}),
      strategy: draft.method || 'auto',
      allowLlmTriage: stillWaitingCommander ? true : false,
      officeTheme: draft.theme,
      origin: 'web_task_office',
      ...(readyAtts.length ? { attachments: readyAtts } : {}),
      ...(stillWaitingCommander ? {} : {
        planTriageSource: draft.edited ? 'manual_office_plan' : (draft.triageSource || 'manual_office_plan'),
        planReason: draft.reason || '',
        customTasks: draft.jobs.map(j => ({
          ...(j.stepId ? { id: j.stepId } : {}),
          agentId: j.agentId,
          title: j.title.trim(),
          prompt: j.desc.trim() || goalText,
          stage: j.stage,
          ...(j.role ? { role: j.role } : {}),
          ...(j.kind ? { kind: j.kind } : {}),
          ...(Array.isArray(j.dependsOn) ? { dependsOn: j.dependsOn } : {}),
          modelOverride: j.modelId,
          approvalLevel: j.permLevel,
          effort: j.effort
        }))
      })
    };
  }

  dispatching = true;
  dispatchingMode = isQuick ? 'quick' : 'plan';
  render();
  if (isQuick) {
    toast('主控 Agent 正在判断是否需要编排…');
  }
  try {
    const res = await fetch('/api/war-room/dispatch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      toast(data.error || '启动办公室失败');
      return;
    }
    composeGoal = '';
    lobbyTriageHint = null;
    draft = null;
    setFilesForBucket(usedBucket, []);
    if (data.thread) {
      THREADS = [data.thread, ...THREADS.filter(t => t.id !== data.thread.id)];
      await enterRoom(data.thread.id);
    }
    const pm = data.plan || {};
    const stepCnt = Array.isArray(data.thread?.steps) && data.thread.steps.length ? data.thread.steps.length : (pm.selectedAgents?.length || 1);
    if (pm.triageSource === 'antigravity_llm') {
      toast(pm.needOrchestration || stepCnt > 1
        ? `主控已自动编排（${pm.difficulty || 'L2'} · ${stepCnt} 个工位）并启动`
        : `主控判定单兵直派（${getAgent(pm.selectedAgents?.[0] || 'antigravity').name}）并启动`);
    } else if (pm.triageSource === 'heuristic_fallback') {
      toast(`主控暂不可用已兜底启动（${pm.triageFallbackReason || '超时'}）`);
    } else {
      toast('任务办公室已启动，飞书主机器人 已同步建卡');
    }
    await fetchBootstrap();
  } catch (err) {
    toast('网络请求异常：' + err.message);
  } finally {
    dispatching = false;
    dispatchingMode = '';
    render();
  }
}

function preferredSeat(r, target) {
  if (preferredRequestId) {
    const exact = r.jobs.findIndex(j => requestIdOf(j.waitingAction) === preferredRequestId);
    if (exact >= 0) return exact;
  }
  const hit = target ? r.jobs.findIndex(j => j.stepId === target || j.agentId === target) : -1;
  return hit >= 0 ? hit : getFirstImportantSeat(r);
}

async function enterRoom(threadId, preferredAgentId = '', preferredMode = '', requestId = '') {
  activeThreadId = threadId;
  preferredRequestId = requestId;
  detailError = '';
  replyScope = 'one';
  const preRoom = getAllRooms().find(x => x.id === threadId);
  seatIndex = preRoom ? preferredSeat(preRoom, preferredAgentId) : 0;
  const initialSeat = seatIndex;
  roomMode = preferredMode || (preRoom?.phase === 'done' && !preferredAgentId ? 'chat' : 'office');
  markThreadRead(threadId);
  view = 'room';
  render();
  window.scrollTo(0, 0);
  if (requestId) $('#console .job-part')?.scrollIntoView({ block: 'nearest' });
  await refreshActiveDetail();
  if (view !== 'room' || activeThreadId !== threadId || preferredRequestId !== requestId) return;
  const r = getAllRooms().find(x => x.id === threadId);
  if (r) {
    if (!preferredMode && !preferredAgentId && r.phase === 'done') {
      roomMode = 'chat';
    }
    if (seatIndex === initialSeat) seatIndex = preferredSeat(r, preferredAgentId);
    markThreadRead(threadId);
    render(true);
    if (requestId && !preRoom) $('#console .job-part')?.scrollIntoView({ block: 'nearest' });
    if (roomMode === 'chat' && $('#chat-stage-scroll')) {
      $('#chat-stage-scroll').scrollTop = $('#chat-stage-scroll').scrollHeight;
    }
  } else render(true);
}

async function commitEditDialog() {
  if (!editCtx) return;
  const { kind, value: t } = editCtx;

  if (kind === 'defaults') {
    const res = await fetch('/api/agents/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentId: t.agentId,
        defaultModel: t.modelId,
        approvalLevel: t.permLevel
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      toast(data.error || '保存默认设置失败');
      return;
    }
    POP.close();
    toast(`已更新 ${getAgent(t.agentId).name} 默认模型与审批权限`);
    await fetchBootstrap();
    return;
  }

  if (kind === 'handoff') {
    const res = await fetch('/api/war-room/handoff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourceThreadId: editCtx.roomId,
        stepId: editCtx.stepId || '',
        inPlace: editCtx.roomType === 'collab',
        targetAgentId: t.agentId,
        modelOverride: t.modelId,
        approvalLevel: t.permLevel,
        effort: t.effort,
        instruction: editCtx.message.trim()
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      toast(data.error || '转交接续失败');
      return;
    }
    POP.close();
    toast(data.inPlace
      ? `已在当前办公室原位转交 ${getAgent(t.agentId).name} 接续，编排演进已记录`
      : `已转交给 ${getAgent(t.agentId).name} 接续处理`);
    if (data.inPlace) {
      await fetchBootstrap();
      await enterRoom(editCtx.roomId, editCtx.stepId);
      return;
    }
    if (data.thread) {
      THREADS = [data.thread, ...THREADS.filter(x => x.id !== data.thread.id)];
      await enterRoom(data.thread.id);
    }
    await fetchBootstrap();
    return;
  }

  const settings = { modelOverride: t.modelId, approvalLevel: t.permLevel, effort: t.effort };
  try {
    if (editCtx.roomType === 'collab') {
      await postChecked(`/api/threads/${encodeURIComponent(editCtx.roomId)}/control`, {
        stepId: editCtx.stepId,
        action: 'update_step',
        agentId: t.agentId,
        title: t.title,
        prompt: t.desc,
        ...settings
      });
    } else {
      await postChecked('/api/war-room/thread-meta', {
        threadId: editCtx.roomId,
        subtaskTitle: t.title,
        subtaskDesc: t.desc,
        ...settings
      });
    }
  } catch (err) { return showCommandError(err); }
  POP.close();
  toast('工位设置已保存，下一轮生效');
  await fetchBootstrap();
}

async function adjustSeatStrength(delta) {
  const r = getAllRooms().find(x => x.id === activeThreadId);
  if (!r) return;
  const t = r.jobs[seatIndex];
  if (!t) return;
  const nextEffort = Math.max(0, Math.min(2, t.effort + delta));
  const nextModel = pickModelByEffort(t.agentId, nextEffort, t.modelId);

  const settings = { effort: nextEffort, modelOverride: nextModel };
  try {
    if (r.type === 'collab') {
      await postChecked(`/api/threads/${encodeURIComponent(r.id)}/control`, { stepId: t.stepId, action: 'update_step', ...settings });
    } else {
      await postChecked('/api/war-room/thread-meta', { threadId: r.id, ...settings });
    }
  } catch (err) { return showCommandError(err); }
  toast(`${getAgent(t.agentId).name} 已调至「${POWERS[nextEffort]}」（${getModelLabel(t.agentId, nextModel)}）`);
  await fetchBootstrap();
}

async function sendRoomOrders(rawMessage) {
  const r = getAllRooms().find(x => x.id === activeThreadId);
  if (!r) return;
  const t = r.jobs[seatIndex] || r.jobs[0];
  const readyAtts = getReadyAttachmentsForBucket('room');
  if (readyAtts === null) return;
  const isDirectRaw = Boolean(r.rawPassthrough);
  let text = isDirectRaw ? String(rawMessage ?? '') : String(rawMessage || '').trim();
  if (!text.trim() && !readyAtts.length) return;

  if (!isDirectRaw && r.type === 'collab' && r.jobs.length > 1) {
    const baseText = text || '请查看并处理我发送的附件';
    if (replyScope === 'all') {
      text = baseText.startsWith('@') ? baseText : `@所有人 ${baseText}`;
    } else {
      const ag = getAgent(t.agentId);
      const mentionTag = t.seatAlias
        ? `@${t.seatAlias}`
        : (ag.id === 'codex-worker' ? '@Codex Worker' : ag.id === 'codex-personal' ? '@Codex' : ag.id === 'claude-code' ? '@Claude' : `@${ag.name}`);
      text = baseText.startsWith('@') ? baseText : `${mentionTag} ${baseText}`;
    }
  }

  const key = `${r.id}:${replyScope === 'all' ? 'all' : seatIndex}`;
  const sentFiles = getFilesForBucket('room').filter(f => f.status === 'ready' && f.uploaded);
  const lock = JSON.stringify([r.id, 'messages']);
  if (pendingCommands.has(lock)) return toast('指令正在发送，请稍候');
  pendingCommands.add(lock);
  try {
    await postChecked(`/api/threads/${encodeURIComponent(r.id)}/messages`, {
      text,
      ...(isDirectRaw ? { rawPassthrough: true } : {}),
      targetStepId: replyScope === 'all' ? '' : (t.stepId || ''),
      modelOverride: t.modelId,
      ...(readyAtts.length ? { attachments: readyAtts } : {})
    });
  } catch (err) {
    return showCommandError(err);
  } finally {
    pendingCommands.delete(lock);
    void fetchBootstrap(true);
  }
  if (replyCache[key] === rawMessage) delete replyCache[key];
  roomFilesMap[r.id] = (roomFilesMap[r.id] || []).filter(f => !sentFiles.includes(f));
  if (view === 'room' && activeThreadId === r.id) {
    const orderEl = $('#orders');
    if (orderEl?.value === rawMessage && key === `${r.id}:${replyScope === 'all' ? 'all' : seatIndex}`) {
      orderEl.value = '';
      mentionState.open = false;
    }
    refreshBucketTrayDom('room');
  }
  toast(readyAtts.length ? `已发送指令与 ${readyAtts.length} 个附件` : '指令已送达工位');
}

/* =========================================================================
   10. Global Render (In-Place Keyed DOM Morph) & Event Delegation
   ========================================================================= */
function nodeSyncKey(node) {
  if (!node || node.nodeType !== 1) return '';
  const k = node.getAttribute?.('data-sync-key');
  if (k) return k;
  return node.id ? `#${node.id}` : '';
}

function syncElementAttributes(fromEl, toEl) {
  const tag = fromEl.tagName ? fromEl.tagName.toUpperCase() : '';
  const isDetails = tag === 'DETAILS';
  const isWiringSvg = tag === 'SVG' && fromEl.classList?.contains('wiring');
  const activeFocused = typeof document !== 'undefined' && document.activeElement === fromEl;

  for (const attr of Array.from(toEl.attributes || [])) {
    const name = attr.name;
    if (isDetails && name === 'open') continue;
    if (isWiringSvg && (name === 'viewBox' || name === 'data-last-wires')) continue;
    if (activeFocused && (name === 'value' || name === 'checked')) continue;
    if (fromEl.getAttribute(name) !== attr.value) {
      fromEl.setAttribute(name, attr.value);
    }
  }
  for (const attr of Array.from(fromEl.attributes || [])) {
    const name = attr.name;
    if (isDetails && name === 'open') continue;
    if (isWiringSvg && (name === 'viewBox' || name === 'data-last-wires')) continue;
    if (activeFocused && (name === 'value' || name === 'checked')) continue;
    if (!toEl.hasAttribute(name)) {
      fromEl.removeAttribute(name);
    }
  }

  if (tag === 'INPUT' && fromEl.type !== 'file') {
    if (!activeFocused) {
      if (fromEl.type === 'checkbox' || fromEl.type === 'radio') {
        const nextChecked = toEl.hasAttribute('checked');
        if (fromEl.checked !== nextChecked) fromEl.checked = nextChecked;
      } else {
        const nextVal = toEl.getAttribute('value') ?? '';
        if (fromEl.value !== nextVal) fromEl.value = nextVal;
      }
    }
    const nextDis = toEl.hasAttribute('disabled');
    if (fromEl.disabled !== nextDis) fromEl.disabled = nextDis;
  } else if (tag === 'TEXTAREA') {
    if (!activeFocused) {
      const nextVal = toEl.textContent ?? '';
      if (fromEl.value !== nextVal) fromEl.value = nextVal;
    }
    const nextDis = toEl.hasAttribute('disabled');
    if (fromEl.disabled !== nextDis) fromEl.disabled = nextDis;
  } else if (tag === 'OPTION') {
    const nextSel = toEl.hasAttribute('selected');
    if (fromEl.selected !== nextSel) fromEl.selected = nextSel;
  } else if (tag === 'BUTTON' || tag === 'SELECT') {
    const nextDis = toEl.hasAttribute('disabled');
    if (fromEl.disabled !== nextDis) fromEl.disabled = nextDis;
  }
}

function morphElement(fromEl, toEl) {
  const tag = fromEl.tagName ? fromEl.tagName.toUpperCase() : '';
  if (tag === 'SVG') {
    if (fromEl.classList?.contains('wiring') && toEl.classList?.contains('wiring')) return;
    const fromSig = fromEl.getAttribute?.('data-art-sig');
    const toSig = toEl.getAttribute?.('data-art-sig');
    if (fromSig && fromSig === toSig) return;
    if (!fromSig && !toSig && fromEl.outerHTML === toEl.outerHTML) return;
  }
  syncElementAttributes(fromEl, toEl);
  if (tag === 'TEXTAREA' || tag === 'INPUT') return;
  morphChildNodes(fromEl, toEl);
  if (tag === 'SELECT' && document.activeElement !== fromEl) {
    const selOpt = toEl.querySelector?.('option[selected]');
    const nextVal = selOpt ? selOpt.getAttribute('value') : toEl.value;
    if (nextVal !== undefined && nextVal !== null && fromEl.value !== nextVal) {
      fromEl.value = nextVal;
    }
  }
}

function morphChildNodes(fromParent, toParent) {
  const toChildren = Array.from(toParent.childNodes || []);
  const keyedOld = new Map();
  for (let n = fromParent.firstChild; n; n = n.nextSibling) {
    const k = nodeSyncKey(n);
    if (k && !keyedOld.has(k)) keyedOld.set(k, n);
  }
  const targetKeys = new Set();
  for (const tc of toChildren) {
    const k = nodeSyncKey(tc);
    if (k) targetKeys.add(k);
  }

  let cur = fromParent.firstChild;
  for (const toChild of toChildren) {
    const key = nodeSyncKey(toChild);
    if (key) targetKeys.delete(key);

    if (key && keyedOld.has(key)) {
      const matched = keyedOld.get(key);
      keyedOld.delete(key);
      if (matched.nodeName === toChild.nodeName) {
        if (matched === cur) {
          cur = cur.nextSibling;
        } else {
          fromParent.insertBefore(matched, cur);
        }
        morphElement(matched, toChild);
        continue;
      }
    }

    const curKey = nodeSyncKey(cur);
    if (cur && !key && !curKey && cur.nodeType === toChild.nodeType && cur.nodeName === toChild.nodeName) {
      const nextCur = cur.nextSibling;
      if (cur.nodeType === 3 || cur.nodeType === 8) {
        if (cur.nodeValue !== toChild.nodeValue) cur.nodeValue = toChild.nodeValue;
      } else if (cur.nodeType === 1) {
        morphElement(cur, toChild);
      }
      cur = nextCur;
    } else {
      fromParent.insertBefore(toChild, cur);
    }
  }

  while (cur) {
    const next = cur.nextSibling;
    fromParent.removeChild(cur);
    cur = next;
  }
}

function patchElementHtml(container, html) {
  if (!container) return;
  if (typeof document === 'undefined' || typeof document.createElement !== 'function' || !('childNodes' in container) || typeof container.insertBefore !== 'function') {
    container.innerHTML = html;
    return;
  }
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  morphChildNodes(container, tpl.content);
}

function isInteractionHeld() {
  const now = Date.now();
  if (touchingScreen && now - touchStartedAt > 4000) {
    touchingScreen = false;
  }
  const holdUntil = Math.max(pointerActHoldUntil, scrollHoldUntil);
  return touchingScreen || now < holdUntil;
}

function render(preserveFocus = false) {
  if (preserveFocus) {
    if (pendingCommands.size) return;
    if (isInteractionHeld()) {
      clearTimeout(deferredRenderTimer);
      const holdUntil = Math.max(pointerActHoldUntil, scrollHoldUntil);
      const waitMs = touchingScreen ? 180 : Math.max(60, holdUntil - Date.now() + 25);
      deferredRenderTimer = setTimeout(() => render(true), waitMs);
      return;
    }
    if (inboxOpen && POP.open) openInboxDialog(true);
    const activeEl = document.activeElement;
    if (mentionState.open || (activeEl && APP.contains(activeEl) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(activeEl.tagName))) {
      renderHeader();
      return;
    }
  }
  clearTimeout(deferredRenderTimer);
  deferredRenderTimer = null;
  const prevChatEl = $('#chat-stage-scroll');
  const prevChatScroll = prevChatEl ? prevChatEl.scrollTop : null;
  const prevChatWasAtBottom = prevChatEl
    ? (prevChatEl.scrollHeight - prevChatEl.scrollTop - prevChatEl.clientHeight) <= 48
    : false;
  const prevChatHeight = prevChatEl ? prevChatEl.scrollHeight : 0;
  const prevTabScroll = $('.tab-filter')?.scrollLeft ?? null;

  renderHeader();
  const html = view === 'plan' ? renderPlanView() : view === 'room' ? renderRoomView() : renderLobby();
  if (preserveFocus && html === lastViewHtml) return;
  lastViewHtml = html;
  patchElementHtml(APP, html);
  watchGraph();

  const nextChatEl = $('#chat-stage-scroll');
  if (prevChatScroll !== null && nextChatEl && prevChatEl === nextChatEl) {
    if (preserveFocus && prevChatWasAtBottom && nextChatEl.scrollHeight > prevChatHeight) {
      nextChatEl.scrollTop = nextChatEl.scrollHeight;
    } else if (nextChatEl.scrollTop !== prevChatScroll) {
      nextChatEl.scrollTop = prevChatScroll;
    }
  }
  const nextTabEl = $('.tab-filter');
  if (prevTabScroll !== null && nextTabEl && nextTabEl.scrollLeft !== prevTabScroll) {
    nextTabEl.scrollLeft = prevTabScroll;
  }
}

function go(nextView) {
  if (POP.open) POP.close();
  mentionState.open = false;
  view = nextView;
  lastViewHtml = '';
  render();
  window.scrollTo(0, 0);
}

async function refreshActiveDetail(expectedEpoch = bootEpoch) {
  if (!activeThreadId) return;
  const targetId = activeThreadId;
  const seq = ++detailEpoch;
  lastDetailFetchAt = Date.now();
  const current = () => seq === detailEpoch && expectedEpoch === bootEpoch && activeThreadId === targetId;
  try {
    const res = await fetch(`/api/threads/${encodeURIComponent(targetId)}`);
    const detail = await res.json();
    if (!current()) return;
    if (!res.ok || detail?.id !== targetId) throw new Error(detail?.error || '未找到对应的办公室，请刷新重试');
    detailError = '';
    activeDetail = stripResolvedFromThread(detail);
  } catch (err) {
    if (current()) {
      detailError = err?.message || '读取办公室失败，请重试';
      if (activeDetail?.id === targetId) activeDetail = null;
    }
  }
}

async function runBootstrapFetch(fromSse, myEpoch) {
  try {
    lastBootFetchAt = Date.now();
    const res = await fetch('/api/bootstrap');
    if (myEpoch !== bootEpoch) return;
    if (!res.ok) {
      if (!fromSse || res.status === 413) {
        const error = await res.json().catch(() => null);
        if (myEpoch === bootEpoch) toast(error?.error || `同步工作台失败 (HTTP ${res.status})`);
      }
      return;
    }
    const data = await res.json();
    if (myEpoch !== bootEpoch) return;

    AGENTS = data.agents || [];
    APPROVAL_LEVELS = data.approvalLevels || [];
    WAR_ROOM_CFG = data.warRoom || {};
    PROJECTS = data.projects || [];
    THREADS = (data.threads || []).map(stripResolvedFromThread);
    NEEDS_YOU = (data.needsYou || []).filter(n => !isReqResolved(requestIdOf(n)));
    QUOTA = data.quota || [];
    TOKEN_ECONOMY = data.tokenEconomy || null;
    BOTS = data.bots || [];
    HIBERNATION = data.hibernation || null;
    E2EE_STATUS = data.e2ee || null;
    LARK_STATUS = data.lark || null;
    NETWORK = data.network || {};
    DEFAULT_WORKSPACE = data.defaultWorkspace || '~';
    RECENT_WORKSPACES = data.recentWorkspaces || [];

    if (view === 'room' && activeThreadId) {
      await refreshActiveDetail(myEpoch);
      if (myEpoch !== bootEpoch) return;
      if (roomMode === 'chat') {
        markThreadRead(activeThreadId);
      }
    }
    detectCompletionTransitions(THREADS);
    // Do not clobber user's draft while editing in Plan View on background SSE ticks
    if (fromSse && view === 'plan') {
      if (!pendingCommands.size && !isInteractionHeld()) {
        renderHeader();
        if (inboxOpen && POP.open) openInboxDialog(true);
      }
      return;
    }
    render(fromSse || pendingCommands.size > 0 || Date.now() < pointerActHoldUntil);
  } catch (err) {
    console.error('[Bootstrap Error]', err);
  }
}

async function fetchBootstrap(fromSse = false) {
  if (fromSse && pendingCommands.size) return;
  if (fromSse && bootInFlight) {
    bootQueuedSse = true;
    return bootInFlight;
  }
  const myEpoch = ++bootEpoch;
  bootQueuedSse = false;
  const task = runBootstrapFetch(fromSse, myEpoch).finally(() => {
    if (bootInFlight === task) {
      bootInFlight = null;
      if (bootQueuedSse) {
        bootQueuedSse = false;
        void fetchBootstrap(true);
      }
    }
  });
  bootInFlight = task;
  return task;
}

function closestActionEl(target) {
  const el = typeof target?.closest === 'function' ? target : target?.parentElement;
  return el?.closest?.('[data-act]') || null;
}

function holdActionTarget(e) {
  if (e.type === 'touchstart') {
    touchingScreen = true;
    touchStartedAt = Date.now();
  }
  if (closestActionEl(e.target)) {
    pointerActHoldUntil = Date.now() + 5000;
  }
}

function holdScrollMotion() {
  scrollHoldUntil = Date.now() + 280;
}

function releaseActionTarget(e) {
  if (e.type === 'touchend' || e.type === 'touchcancel') {
    touchingScreen = false;
  }
  // Keep the original node alive through the WebView's synthetic click (including keyboard dismiss).
  if (pointerActHoldUntil) pointerActHoldUntil = e.type?.endsWith('cancel') ? 0 : Date.now() + 600;
  if (deferredRenderTimer) {
    clearTimeout(deferredRenderTimer);
    const holdUntil = Math.max(pointerActHoldUntil, scrollHoldUntil);
    deferredRenderTimer = setTimeout(() => render(true), Math.max(60, holdUntil - Date.now() + 25));
  }
}
document.addEventListener('pointerdown', holdActionTarget, true);
document.addEventListener('touchstart', holdActionTarget, { capture: true, passive: true });
document.addEventListener('touchmove', holdScrollMotion, { capture: true, passive: true });
document.addEventListener('scroll', holdScrollMotion, { capture: true, passive: true });
for (const event of ['pointerup', 'touchend', 'pointercancel', 'touchcancel']) {
  document.addEventListener(event, releaseActionTarget, { capture: true, passive: true });
}

document.addEventListener('click', async e => {
  const b = closestActionEl(e.target);
  if (!b || b.disabled) return;
  pointerActHoldUntil = 0;
  const parts = b.dataset.act.split(':');
  const act = parts[0], arg1 = parts[1] || '', arg2 = parts[2] || '', arg3 = parts[3] || '';

  switch (act) {
    case 'home':
      go('home');
      break;
    case 'back-room':
      if (activeThreadId) go('room');
      else go('home');
      break;
    case 'plan': {
      // If currently viewing an active/collab office, open THIS office's persistent orchestration instead of wiping to a blank draft!
      if (view === 'room' && activeThreadId) {
        const curRoom = getAllRooms().find(x => x.id === activeThreadId);
        if (curRoom && curRoom.type === 'collab') {
          openEditExistingRoomPlan(curRoom);
          break;
        }
      }
      await openPlanWithGoal(composeGoal);
      break;
    }
    case 'edit-room-plan': {
      const curRoom = getAllRooms().find(x => x.id === activeThreadId);
      if (curRoom) openEditExistingRoomPlan(curRoom);
      break;
    }
    case 'detach-new-plan': {
      if (draft) {
        delete draft.editingRoomId;
        draft.jobs = draft.jobs.map(j => ({ ...j, lockedDone: false, stepId: undefined }));
        render();
        toast('已切换为新建独立办公室草稿（原办公室不受影响）');
      }
      break;
    }
    case 'commit-reorchestrate': {
      if (!draft || !draft.editingRoomId) break;
      const reasonVal = $('#reorch-reason')?.value?.trim() || draft.reorchReason || '跟进当前执行进展调整编排';
      const r = await fetch(`/api/threads/${encodeURIComponent(draft.editingRoomId)}/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'reorchestrate',
          reason: reasonVal,
          autoStart: true,
          tasks: draft.jobs.map(j => ({
            stepId: j.stepId || '',
            agentId: j.agentId,
            title: j.title,
            prompt: j.desc,
            stage: j.stage,
            ...(j.role ? { role: j.role } : {}),
            ...(j.kind ? { kind: j.kind } : {}),
            ...(Array.isArray(j.dependsOn) ? { dependsOn: j.dependsOn } : {}),
            modelOverride: j.modelId,
            approvalLevel: j.permLevel,
            effort: j.effort
          }))
        })
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) {
        toast(d.error || '更新编排失败');
        break;
      }
      const targetRoomId = draft.editingRoomId;
      draft = null;
      toast(`编排已更新至 v${d.revision?.version || ''}，已完成工位与变更记录已持久保存`);
      await fetchBootstrap();
      await enterRoom(targetRoomId);
      break;
    }
    case 'economize-draft': {
      if (!draft) break;
      const econ = estimateDraftEconomicsClient(draft);
      if (!econ) break;
      const unlocked = draft.jobs.filter(j => !j.lockedDone);
      if (econ.collapse && !draft.editingRoomId) {
        const bestAid = draft.jobs.find(j => SOTA_AGENT_SET.has(j.agentId))?.agentId || draft.jobs[0]?.agentId || 'claude-code';
        draft.jobs = [buildDraftJobFromAgent(bestAid, draft.title || '单兵一镜到底执行', draft.goal, 1)];
        draft.level = 1;
        draft.edited = true;
        draftIndex = 0;
        toast(`已收敛为单工位一镜到底模式，预估节省 ~${econ.savePct}% SOTA 交互成本`);
      } else if (unlocked.length >= 2) {
        let keptFirstSota = draft.jobs.some(j => j.lockedDone && inferClientSeatTier(j.agentId, j.modelId) === 'T1');
        draft.jobs = draft.jobs.map((j, idx) => {
          if (j.lockedDone || inferClientSeatTier(j.agentId, j.modelId) !== 'T1') return j;
          if (!keptFirstSota) { keptFirstSota = true; return j; }
          const bulkId = idx % 2 === 0 ? 'claude-code' : 'codex-worker';
          const compModel = pickComplementaryModelClient(bulkId, '', j.stage);
          return buildDraftJobFromAgent(bulkId, j.title, j.desc, j.stage, compModel);
        });
        decorateJobsMultiSession(draft.jobs);
        draft.edited = true;
        toast('已保留 1 个 SOTA 核心工位，其余未完成 SOTA 工位已分流至 T3 专长模型会话');
      }
      render();
      break;
    }
    case 'downgrade-sota': {
      await runThreadCommand(b, decodeURIComponent(arg1), 'control', { action: 'downgrade_sota_to_t3' },
        data => `已将 ${data.switchedCount || 0} 个剩余 SOTA 工位切换至 T3 模型继续`);
      break;
    }
    case 'new':
      composeGoal = '';
      draft = null;
      await openPlanWithGoal('');
      $('#mission')?.focus();
      break;
    case 'toggle-direct':
      directComposeOpen = !directComposeOpen;
      render();
      if (directComposeOpen) $('#direct-prompt-input')?.focus();
      else $('#goal')?.focus();
      break;
    case 'direct-launch':
      await launchDirectSingleAgent();
      break;
    case 'load-artifact': {
      await loadStepArtifact(decodeURIComponent(arg1), decodeURIComponent(arg2));
      break;
    }
    case 'load-artifact-modal': {
      const tid = decodeURIComponent(arg1);
      const rel = decodeURIComponent(arg2);
      const sid = decodeURIComponent(arg3);
      await loadStepArtifact(tid, rel);
      openStepOutputModal(tid, sid);
      break;
    }
    case 'open-step-output':
      openStepOutputModal(decodeURIComponent(arg1), decodeURIComponent(arg2));
      break;
    case 'focus-step-output': {
      const idx = Number(arg1) || 0;
      seatIndex = idx;
      render();
      const curRoom = getAllRooms().find(x => x.id === activeThreadId);
      const targetSid = curRoom?.jobs[idx]?.stepId;
      if (targetSid) {
        const msgEl = document.getElementById(`step-msg-${targetSid}`);
        if (msgEl) msgEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      break;
    }
    case 'restart-room': {
      await runThreadCommand(b, decodeURIComponent(arg1), 'control', { action: 'restart_unfinished' },
        data => data.message || '已重启未完成工位继续执行');
      break;
    }
    case 'quick-launch':
      await launchFromPlanOrQuick(true);
      break;
    case 'start-plan':
      await launchFromPlanOrQuick(false);
      break;
    case 'rematch':
      if (draft) await openPlanWithGoal($('#mission')?.value || draft.goal, draft.method, true);
      toast(draft?.reroutedFromDefault && draft?.matchedProjectName
        ? `已由参谋重新拆解并分流至「${draft.matchedProjectName}」`
        : '已由参谋重新拆解分工');
      break;
    case 'examples':
      openExamplesDialog();
      break;
    case 'pick-example': {
      const sampleText = POP._examples?.[Number(arg1)] || '';
      POP.close();
      draft = null;
      await openPlanWithGoal(sampleText, 'auto', false);
      break;
    }
    case 'inbox':
      openInboxDialog();
      break;
    case 'inbox-filter':
      inboxFilter = arg1 || 'all';
      openInboxDialog(false);
      break;
    case 'inbox-read-all':
      markAllMessagesRead();
      renderHeader();
      openInboxDialog(true);
      if (view === 'home') render();
      break;
    case 'inbox-toggle-notif':
      await toggleSystemNotifications();
      break;
    case 'inbox-open': {
      const tid = decodeURIComponent(arg1);
      const targetSeat = arg2 ? decodeURIComponent(arg2) : '';
      const targetMode = arg3 ? decodeURIComponent(arg3) : 'chat';
      markThreadRead(tid);
      inboxOpen = false;
      POP.close();
      await enterRoom(tid, targetSeat, targetMode, decodeURIComponent(parts[4] || ''));
      break;
    }
    case 'toast-action': {
      const fn = toastActionFn;
      toastActionFn = null;
      const el = $('#notice');
      if (el) {
        clearTimeout(el._timer);
        el.classList.remove('up', 'actionable');
      }
      if (fn) await fn();
      break;
    }
    case 'open-chat-room':
      roomMode = 'chat';
      if (activeThreadId) markThreadRead(activeThreadId);
      render();
      if ($('#chat-stage-scroll')) {
        $('#chat-stage-scroll').scrollTop = $('#chat-stage-scroll').scrollHeight;
      }
      break;
    case 'pending':
      openPendingDialog();
      break;
    case 'jump-need':
      POP.close();
      await enterRoom(decodeURIComponent(arg1), decodeURIComponent(arg2), 'office', decodeURIComponent(arg3));
      break;
    case 'reload-room':
      await enterRoom(activeThreadId, '', roomMode, preferredRequestId);
      break;
    case 'defaults':
      openDefaultsDialog(Number(arg1) || 0);
      break;
    case 'hub-menu':
      await openHubControlDialog();
      break;
    case 'open-bots':
      await openBotsDialog();
      break;
    case 'open-repo-memory':
      await openRepoMemoryDialog();
      break;
    case 'save-repo-memory': {
      const targetDir = $('#repo-mem-dir')?.value || DEFAULT_WORKSPACE;
      const section = $('#repo-mem-sec')?.value || 'gotchas';
      const key = $('#repo-mem-key')?.value?.trim() || '';
      const textVal = $('#repo-mem-text')?.value?.trim() || '';
      if (!textVal) {
        $('#repo-mem-text')?.focus();
        break;
      }
      const r = await fetch('/api/repo-memory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'remember', dir: targetDir, section, key, text: textVal, ownerRule: true })
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d.ok) {
        toast(d.supersededCount ? `已更新共享记忆并自动归档 ${d.supersededCount} 条旧冲突项` : '已写入项目共享记忆');
        await openRepoMemoryDialog(targetDir);
      } else {
        toast(d.error || '写入失败');
      }
      break;
    }
    case 'approve-budget': {
      await runThreadCommand(b, decodeURIComponent(arg1), 'control', { action: 'approve_budget' }, '已放行 Token 预算护栏，恢复后续调度');
      break;
    }
    case 'run-bot': {
      const bid = decodeURIComponent(arg1);
      await fetch(`/api/bots/${encodeURIComponent(bid)}/run`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trigger: 'web' }) });
      toast('已触发常驻 Bot 运行');
      await openBotsDialog();
      break;
    }
    case 'copy-lan':
      navigator.clipboard?.writeText($('#lan-url-text')?.textContent || location.href);
      toast('手机接入链接已复制');
      break;
    case 'refresh-quota': {
      const r = await fetch('/api/quota/refresh', { method: 'POST' });
      if (r.ok) { const d = await r.json(); QUOTA = d.items || QUOTA; }
      await openHubControlDialog();
      toast('配额状态已刷新');
      break;
    }
    case 'sweep-hibernation': {
      const r = await fetch('/api/hibernation/sweep', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ forceIdle: true }) });
      if (r.ok) { const d = await r.json(); HIBERNATION = d.status || HIBERNATION; }
      await openHubControlDialog();
      toast('已回收空闲后台子进程');
      break;
    }
    case 'close':
      POP.close();
      break;
    case 'confirm-ok':
      POP.close();
      if (onConfirmAction) onConfirmAction();
      break;
    case 'filter':
      filter = arg1;
      render();
      break;
    case 'show-all':
      filter = 'all';
      projectFilter = 'all';
      agentFilter = 'all';
      searchQuery = '';
      render();
      break;
    case 'remove-att': {
      const bucket = arg1;
      const localId = arg2;
      const next = getFilesForBucket(bucket).filter(x => x.localId !== localId);
      setFilesForBucket(bucket, next);
      refreshBucketTrayDom(bucket);
      break;
    }
    case 'pick-mention':
      applyMentionSelection(arg1);
      break;
    case 'open-dir-picker':
      await openDirPickerDialog(draft?.customDir || '');
      break;
    case 'dir-cd':
      await browseHostDir(decodeURIComponent(arg1));
      break;
    case 'dir-select': {
      const chosen = decodeURIComponent(arg1);
      if (chosen && draft) {
        draft.customDir = chosen;
        draft.projectKey = '';
        draft.fixedProject = true;
        POP.close();
        render();
        toast(`已选定目录：${chosen}`);
      }
      break;
    }
    case 'clear-custom-dir':
      if (draft) {
        draft.customDir = '';
        draft.fixedProject = false;
        render();
      }
      break;
    case 'dir-toggle-mkdir':
      if (dirBrowser) {
        dirBrowser.showMkdir = !dirBrowser.showMkdir;
        renderDirPickerDialog();
        if (dirBrowser.showMkdir) $('#dir-mkdir-input')?.focus();
      }
      break;
    case 'dir-create':
      await createHostFolder();
      break;
    case 'toggle-bot-form':
      botFormOpen = !botFormOpen;
      await openBotsDialog();
      break;
    case 'save-bot': {
      const name = ($('#bot-name')?.value || '').trim();
      if (!name) {
        toast('请填写 Bot 名称');
        $('#bot-name')?.focus();
        break;
      }
      const res = await fetch('/api/bots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          agentId: $('#bot-agent')?.value || 'claude-code',
          workspace: DEFAULT_WORKSPACE,
          soul: ($('#bot-soul')?.value || '').trim() || undefined,
          memory: ($('#bot-memory')?.value || '').trim() || undefined,
          schedule: {
            enabled: Boolean($('#bot-sched-on')?.checked),
            cron: ($('#bot-cron')?.value || '').trim()
          }
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(data.error || '保存 Bot 失败');
        break;
      }
      botFormOpen = false;
      toast(`已保存常驻 Bot「${name}」`);
      await openBotsDialog();
      break;
    }
    case 'sync-desktop': {
      const aid = decodeURIComponent(arg1);
      syncDesktopBusy = true;
      render();
      try {
        const res = await fetch('/api/sync-desktop', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ agentId: aid })
        });
        const data = await res.json().catch(() => ({}));
        toast(res.ok ? (data.message || '已同步刷新桌面端会话列表') : (data.error || '同步桌面端失败'));
      } finally {
        syncDesktopBusy = false;
        render();
      }
      break;
    }
    case 'waiting-takeover': {
      const tid = decodeURIComponent(arg1);
      const wa = currentWaitingAction(tid, decodeURIComponent(arg2));
      if (!wa || !desktopPrompt(wa)) break;
      await runThreadCommand(b, tid, 'messages', {
        text: '请接续刚才未完成的步骤继续执行（需要权限请直接向当前管理台发起请求）',
        ...(wa.stepId ? { targetStepId: wa.stepId } : {})
      }, '已发送接管指令，桌面端权限仍需在原应用确认');
      break;
    }
    case 'waiting-custom': {
      const el = $('#orders');
      if (el) {
        if (!el.value.trim()) {
          el.value = '跳过刚才卡住的步骤，换替代方案继续';
          replyCache[`${activeThreadId}:${replyScope === 'all' ? 'all' : seatIndex}`] = el.value;
        }
        el.focus();
      }
      break;
    }
    case 'diff-note-toggle':
    case 'diff-note-del': {
      if (!diffCtx) break;
      const noteId = decodeURIComponent(arg1);
      const action = act === 'diff-note-toggle' ? 'toggle_resolve' : 'delete';
      await fetch(`/api/threads/${encodeURIComponent(diffCtx.threadId)}/steps/${encodeURIComponent(diffCtx.stepId)}/review-notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, noteId })
      });
      await openWorktreeDiffDialog(diffCtx.threadId, diffCtx.stepId);
      break;
    }
    case 'fold':
      openedCompleted = !openedCompleted;
      render();
      break;
    case 'more-done':
      completedLimit += 18;
      render();
      break;
    case 'enter':
      await enterRoom(decodeURIComponent(arg1));
      break;
    case 'tone':
      if (draft) {
        draft.theme = Number(arg1) || 0;
        const tEl = $('.tones');
        if (tEl) tEl.outerHTML = renderThemeChoices(draft);
      }
      break;
    case 'pick':
      if (draft) {
        draftIndex = Number(arg1) || 0;
        $('#step-editor').outerHTML = renderDraftStepEditor();
        $$('.g-node').forEach(node => {
          const on = node.dataset.act === `pick:${draftIndex}`;
          node.classList.toggle('chosen', on);
          node.setAttribute('aria-pressed', String(on));
        });
        drawWires();
      }
      break;
    case 'pick-prev':
    case 'pick-next':
      if (draft) {
        draftIndex = (draftIndex + (act === 'pick-prev' ? -1 : 1) + draft.jobs.length) % draft.jobs.length;
        render();
      }
      break;
    case 'clone-agent-node':
      if (draft && draft.jobs.length < 8) {
        const curJob = draft.jobs[draftIndex] || draft.jobs[0];
        const targetAid = curJob?.agentId || 'claude-code';
        const curStage = curJob?.stage ?? 1;
        const compModel = pickComplementaryModelClient(targetAid, curJob?.modelId || '', curStage);
        const newJob = buildDraftJobFromAgent(
          targetAid,
          curStage === 2 ? '同端异模独立复核' : '同端多开并行子模块',
          draft.goal,
          curStage,
          compModel
        );
        draft.jobs.splice(draftIndex + 1, 0, newJob);
        decorateJobsMultiSession(draft.jobs);
        draftIndex++;
        draft.edited = true;
        render();
        toast(`已为 ${getAgent(targetAid).name} 多开独立会话（搭配 ${getModelLabel(targetAid, compModel)}）`);
        $('#step-editor input[name=title]')?.select();
      }
      break;
    case 'add-node':
      if (draft && draft.jobs.length < 8) {
        const curJob = draft.jobs[draftIndex] || draft.jobs[0];
        const curStage = curJob?.stage ?? 1;
        const preferredPool = curStage === 2
          ? ['dsh', 'claude-code', 'codex-worker']
          : ['claude-code', 'codex-worker', curJob?.agentId || 'claude-code'];
        const usedCounts = new Map();
        draft.jobs.forEach(j => usedCounts.set(j.agentId, (usedCounts.get(j.agentId) || 0) + 1));
        const nextAid = preferredPool.find(id => (usedCounts.get(id) || 0) === 0) || preferredPool[0] || 'claude-code';
        const compModel = (usedCounts.get(nextAid) || 0) > 0
          ? pickComplementaryModelClient(nextAid, curJob?.modelId || '', curStage)
          : '';
        draft.jobs.splice(draftIndex + 1, 0, buildDraftJobFromAgent(nextAid, curStage === 2 ? '新增复核工位' : '新增并行工位', draft.goal, curStage, compModel));
        decorateJobsMultiSession(draft.jobs);
        draftIndex++;
        draft.edited = true;
        render();
        $('#step-editor input[name=title]')?.select();
      }
      break;
    case 'remove-node':
      if (draft && draft.jobs.length > 1) {
        draft.jobs.splice(draftIndex, 1);
        decorateJobsMultiSession(draft.jobs);
        draftIndex = Math.min(draftIndex, draft.jobs.length - 1);
        draft.edited = true;
        render();
      }
      break;
    case 'power': {
      const eff = Number(arg1) || 0;
      if (POP.open && editCtx) {
        editCtx.value.effort = eff;
        editCtx.value.modelId = pickModelByEffort(editCtx.value.agentId, eff, editCtx.value.modelId);
        renderEditDialog();
      } else if (draft) {
        const job = draft.jobs[draftIndex];
        job.effort = eff;
        job.modelId = pickModelByEffort(job.agentId, eff, job.modelId);
        draft.edited = true;
        render();
      }
      break;
    }
    case 'mode':
      roomMode = arg1;
      if (roomMode === 'chat' && activeThreadId) markThreadRead(activeThreadId);
      render();
      if (roomMode === 'chat' && $('#chat-stage-scroll')) {
        $('#chat-stage-scroll').scrollTop = $('#chat-stage-scroll').scrollHeight;
      }
      break;
    case 'seat':
      preferredRequestId = '';
      seatIndex = Number(arg1) || 0;
      replyScope = 'one';
      render();
      break;
    case 'scope':
      replyScope = arg1;
      render();
      $('#orders')?.focus();
      break;
    case 'room-log':
      openRoomHistoryDialog();
      break;
    case 'weaker':
      await adjustSeatStrength(-1);
      break;
    case 'stronger':
      await adjustSeatStrength(1);
      break;
    case 'modify-seat':
      openSeatEditDialog('modify');
      break;
    case 'handoff-seat':
      openSeatEditDialog('handoff');
      break;
    case 'skip-step':
    case 'pause-step':
    case 'resume-step':
    case 'retry-step':
    case 'review-rework':
    case 'approve-review':
    case 'merge-wt': {
      const tid = decodeURIComponent(arg1), sid = decodeURIComponent(arg2);
      const [action, success] = {
        'skip-step': ['skip', '已跳过该环节'],
        'pause-step': ['pause', '工位已暂停'],
        'resume-step': ['resume', '工位已恢复调度'],
        'retry-step': ['reopen', '已提交重试'],
        'review-rework': ['review_rework', '已按审查意见打回上游修复并自动复审'],
        'approve-review': ['approve_review', '已人工批准通过，继续推进后续环节'],
        'merge-wt': ['merge', 'Worktree 分支已合并回主目录']
      }[act];
      await runThreadCommand(b, tid, 'control', { stepId: sid, action }, success);
      break;
    }
    case 'open-terminate':
      openTerminateDialog(decodeURIComponent(arg1));
      break;
    case 'terminate-all':
    case 'terminate-selected':
    case 'terminate-one':
    case 'stop-room': {
      const tid = decodeURIComponent(arg1), sid = decodeURIComponent(arg2);
      let body = { action: 'terminate_all' };
      if (act === 'stop-room' && getAllRooms().find(x => x.id === tid)?.type !== 'collab') {
        await runThreadCommand(b, tid, 'cancel', { terminate: true }, data =>
          data.cancelled === false ? '结束指令已提交，尚未确认进程退出' : '已提交结束任务指令');
        break;
      }
      if (act === 'terminate-selected') {
        const stepIds = Array.from(POP.querySelectorAll('#term-step-list input[type="checkbox"]:checked')).map(el => el.value).filter(Boolean);
        if (!stepIds.length) {
          showCommandError(new Error('请至少勾选一个要结束的工位'));
          break;
        }
        body = { action: 'terminate_steps', stepIds };
      } else if (act === 'terminate-one') {
        body = { action: 'terminate_step', stepId: sid, stepIds: [sid] };
      }
      await runThreadCommand(b, tid, 'control', body, data =>
        data.stopVerified === false ? '已提交结束指令，部分进程退出待核实' : data.message || '结束指令已提交');
      break;
    }
    case 'perm-ans':
    case 'perm-auto': {
      const tid = decodeURIComponent(arg1), reqId = decodeURIComponent(arg2);
      const wa = currentWaitingAction(tid, reqId);
      if (!wa || !reqId || desktopPrompt(wa) || isGate(wa)) break;
      const optionId = decodeURIComponent(arg3);
      const opt = wa.options?.find(o => o.id === optionId);
      const auto = act === 'perm-auto';
      if (!opt || (auto && (wa.allowAutoApprove !== true || wa.securityWarning || optionId !== pickPrimaryAllowOptionId(wa.options)))) {
        toast('选项已变更，请重新确认');
        render();
        break;
      }
      await runThreadCommand(b, tid, 'respond', {
        ...responseTarget(wa), optionId, decision: optionId, autoApproveThread: auto
      }, data => {
        if (auto) return data.autoApprovedThread ? '已允许并开启本会话自动放行' : '已提交本次选择，未开启自动放行';
        return `已提交「${opt.label || optionId}」`;
      }, auto ? '正在开启自动放行…' : '正在提交选择…');
      break;
    }
    case 'qa-pick':
    case 'qa-submit': {
      const tid = decodeURIComponent(arg1), reqId = decodeURIComponent(arg2);
      const wa = currentWaitingAction(tid, reqId);
      if (!wa?.questions?.length) break;
      const questions = wa.questions.map((q, idx) => {
        const id = String(q.id || `q${idx + 1}`);
        return { ...q, id, key: questionKey(tid, reqId, id) };
      });
      if (act === 'qa-pick') {
        const q = questions.find(item => item.id === decodeURIComponent(arg3));
        if (!q) break;
        const label = decodeURIComponent(parts[4] || '');
        const prev = qaDrafts[q.key] || [];
        qaDrafts[q.key] = q.isMultiSelect || q.is_multi_select
          ? (prev.includes(label) ? prev.filter(v => v !== label) : [...prev, label])
          : [label];
        render();
        break;
      }
      const answers = Object.create(null);
      for (const q of questions) answers[q.id] = (qaDrafts[q.key] || []).map(v => v.trim()).filter(Boolean);
      if (questions.some(q => !answers[q.id].length)) {
        toast('请先回答每个问题，再提交');
        break;
      }
      const desktop = desktopPrompt(wa);
      const body = desktop
        ? { text: questions.map(q => `${q.question}：${answers[q.id].join('、')}`).join('\n') }
        : { ...responseTarget(wa), answers };
      const sent = await runThreadCommand(b, tid, desktop ? 'messages' : 'respond', body,
        desktop ? '已发送续聊消息，请在原应用核对状态' : '已提交答复', '正在提交答复…');
      if (sent) for (const q of questions) delete qaDrafts[q.key];
      break;
    }
    case 'gate-ans':
    case 'gate-custom': {
      const tid = decodeURIComponent(arg1), gateId = decodeURIComponent(arg2), stepId = decodeURIComponent(arg3);
      const wa = currentWaitingAction(tid, gateId);
      if (!isGate(wa) || !gateId || wa.stepId !== stepId) break;
      const custom = act === 'gate-custom' ? b.closest('.answers')?.querySelector('.gate-decision') : null;
      const decision = act === 'gate-custom'
        ? (custom?.value.trim() || String(qaDrafts[questionKey(tid, gateId, 'gate')] || '').trim())
        : decodeURIComponent(parts[4] || '');
      if (!decision) {
        toast('请填写裁决说明');
        custom?.focus();
        break;
      }
      const sent = await runThreadCommand(b, tid, 'control', {
        action: 'resolve_gate', gateId, stepId, decision, note: decision
      }, data => data.state === 'skipped' ? '已按裁决跳过该步骤' : '已提交裁决', '正在提交裁决…');
      if (sent) delete qaDrafts[questionKey(tid, gateId, 'gate')];
      break;
    }
    case 'open-diff':
      await openWorktreeDiffDialog(decodeURIComponent(arg1), decodeURIComponent(arg2));
      break;
    case 'diff-note': {
      if (!diffCtx) break;
      const f = diffCtx.data.files?.[Number(arg1)];
      const ln = f?.hunks?.[Number(arg2)]?.lines?.[Number(arg3)];
      if (!f || !ln) break;
      const lineNo = ln.newLine || ln.oldLine || 1;
      const comment = window.prompt(`为 ${f.path}:L${lineNo} 添加批注：\n${ln.content.slice(0, 80)}`);
      if (comment && comment.trim()) {
        await fetch(`/api/threads/${encodeURIComponent(diffCtx.threadId)}/steps/${encodeURIComponent(diffCtx.stepId)}/review-notes`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'add', file: f.path, startLine: lineNo, endLine: lineNo, code: ln.content, comment: comment.trim() })
        });
        await openWorktreeDiffDialog(diffCtx.threadId, diffCtx.stepId);
      }
      break;
    }
    case 'send-diff-notes':
      if (diffCtx) {
        await fetch(`/api/threads/${encodeURIComponent(diffCtx.threadId)}/steps/${encodeURIComponent(diffCtx.stepId)}/review-notes`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'send' })
        });
        POP.close();
        toast('审查批注已打包发回工位修订');
        await fetchBootstrap();
      }
      break;

    case 'copy-plan': {
      const r = getAllRooms().find(x => x.id === activeThreadId);
      if (r) {
        draft = {
          goal: r.goal || r.title,
          sourceGoal: r.goal || r.title,
          title: r.title,
          projectKey: r.projectKey !== 'default' && !r.projectKey.startsWith('dir:') ? r.projectKey : '',
          fixedProject: false,
          method: 'auto',
          level: r.jobs.length >= 3 ? 3 : r.jobs.length === 2 ? 2 : 1,
          theme: r.theme,
          reason: '复用现有办公室分工编排',
          jobs: r.jobs.map(j => ({
            agentId: j.agentId,
            a: j.a,
            title: j.title,
            desc: j.desc,
            stage: j.stage,
            modelId: j.modelId,
            permLevel: j.permLevel,
            effort: j.effort
          })),
          edited: true
        };
        draftIndex = 0;
        go('plan');
      }
      break;
    }
  }
});

document.addEventListener('input', e => {
  const el = e.target;
  if (el.id === 'goal') {
    composeGoal = el.value;
    syncMentionFromInput(el);
    scheduleLobbyTriageHint();
    return;
  }
  if (el.id === 'direct-prompt-input') {
    directPromptText = el.value;
    return;
  }
  if (el.id === 'dir-mkdir-input' && dirBrowser) {
    dirBrowser.mkdirName = el.value;
    return;
  }
  if (el.id === 'lobbySearch') {
    searchQuery = el.value;
    const pos = el.selectionStart;
    render();
    const nextEl = $('#lobbySearch');
    if (nextEl) { nextEl.focus(); nextEl.setSelectionRange(pos, pos); }
    return;
  }
  if (el.id === 'orders' && activeThreadId) {
    replyCache[`${activeThreadId}:${replyScope === 'all' ? 'all' : seatIndex}`] = el.value;
    syncMentionFromInput(el);
    return;
  }
  if (el.classList?.contains('qa-live-input')) {
    qaDrafts[questionKey(el.dataset.tid, el.dataset.req, el.dataset.qid)] = el.value.trim() ? [el.value] : [];
    return;
  }
  if (el.classList?.contains('gate-decision')) {
    qaDrafts[questionKey(el.dataset.tid, el.dataset.req, 'gate')] = el.value;
    return;
  }
  if (el.id === 'reorch-reason' && draft) {
    draft.reorchReason = el.value;
    return;
  }
  if (el.id === 'mission' && draft) {
    draft.goal = el.value;
    if (!draft.edited && !e.isComposing && draft.goal.trim()) {
      clearTimeout(planTriageTimer);
      const useCommander = draft.method === 'auto';
      planTriageTimer = setTimeout(async () => {
        const seq = ++planTriageSeq;
        if (useCommander && draft) {
          draft.loadingTriage = true;
          if ($('.planboard')) $('.planboard').outerHTML = renderPlanBoard();
        }
        try {
          const res = await fetch('/api/war-room/triage', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              prompt: draft.goal,
              projectKey: draft.fixedProject ? draft.projectKey : '',
              strategy: draft.method,
              allowLlmTriage: useCommander
            })
          });
          if (seq !== planTriageSeq) return;
          if (res.ok && draft && !draft.edited) {
            const livePlan = await res.json();
            const fresh = planToDraft(livePlan, draft.goal, draft.method, draft.theme, draft.fixedProject ? draft.projectKey : '');
            draft.jobs = fresh.jobs;
            draft.level = fresh.level;
            draft.title = fresh.title;
            draft.reason = fresh.reason;
            draft.triageSource = fresh.triageSource;
            draft.triageMeta = fresh.triageMeta;
            draft.loadingTriage = false;
            if (!draft.fixedProject) {
              draft.projectKey = fresh.projectKey;
              draft.matchedProjectName = fresh.matchedProjectName;
              draft.projectMatchSource = fresh.projectMatchSource;
              draft.projectMatchConfidence = fresh.projectMatchConfidence;
              draft.isDefaultWorkspaceFallback = fresh.isDefaultWorkspaceFallback;
              draft.reroutedFromDefault = fresh.reroutedFromDefault;
              const projSel = $('#mission-project');
              if (projSel) {
                if (projSel.options[0] && !draft.customDir) {
                  projSel.options[0].text = draft.isDefaultWorkspaceFallback
                    ? `暂落默认 · ${draft.matchedProjectName || '默认目录'}（待分流）`
                    : '自动匹配本地项目';
                }
                projSel.value = draft.projectKey;
              }
            }
            draftIndex = Math.min(draft.jobs.length - 1, draft.level === 3 && draft.jobs.length > 1 ? 1 : 0);
            if ($('#mission-method')?.options[0]) $('#mission-method').options[0].text = `主控自动编排 · L${draft.level}`;
            if ($('.planboard')) $('.planboard').outerHTML = renderPlanBoard();
            if ($('#step-editor')) $('#step-editor').outerHTML = renderDraftStepEditor();
            watchGraph();
          } else if (draft) {
            draft.loadingTriage = false;
            if ($('.planboard')) $('.planboard').outerHTML = renderPlanBoard();
          }
        } catch {
          if (seq === planTriageSeq && draft) {
            draft.loadingTriage = false;
            if ($('.planboard')) $('.planboard').outerHTML = renderPlanBoard();
          }
        }
      }, useCommander ? 950 : 260);
    }
    return;
  }
  if (el.closest('#step-editor') && draft && el.tagName !== 'SELECT') {
    const t = draft.jobs[draftIndex];
    if (el.name === 'title' || el.name === 'desc') {
      t[el.name] = el.value;
      draft.edited = true;
      const chosen = $('.g-node.chosen');
      if (chosen) chosen.innerHTML = renderNodeInner(t, true);
    }
    return;
  }
  if (el.closest('#editnode') && editCtx && el.tagName !== 'SELECT') {
    if (el.name === 'extra') editCtx.message = el.value;
    else if (el.name === 'title' || el.name === 'desc') editCtx.value[el.name] = el.value;
  }
});

document.addEventListener('change', async e => {
  const el = e.target;
  if (el.matches?.('input.attach-input[type="file"]')) {
    const bucket = el.dataset.uploadBucket || 'room';
    if (el.files && el.files.length) {
      enqueueUploadFiles(el.files, bucket);
    }
    el.value = '';
    return;
  }
  if (el.dataset?.toggleWr) {
    const key = el.dataset.toggleWr;
    const res = await fetch('/api/war-room/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ [key]: el.checked })
    });
    if (res.ok) {
      const d = await res.json();
      WAR_ROOM_CFG = d.warRoom || WAR_ROOM_CFG;
      toast('作战室策略已更新');
    }
    return;
  }
  if (el.tagName !== 'SELECT') return;
  if (el.id === 'agentFilter') {
    agentFilter = el.value;
    render();
    return;
  }
  if (el.id === 'directAgentSelect') {
    directAgentId = el.value;
    return;
  }
  if (el.id === 'directDirSelect') {
    directCustomDir = el.value;
    return;
  }
  if (el.id === 'projectFilter') {
    projectFilter = el.value;
    filter = 'all';
    render();
    return;
  }
  if (el.id === 'repo-mem-dir') {
    await openRepoMemoryDialog(el.value);
    return;
  }
  if (el.id === 'mission-project' && draft) {
    draft.projectKey = el.value;
    if (el.value) {
      draft.customDir = '';
      draft.isDefaultWorkspaceFallback = false;
      draft.reroutedFromDefault = false;
    }
    draft.fixedProject = Boolean(el.value);
    render();
    return;
  }
  if (el.id === 'mission-method' && draft) {
    draft.method = el.value;
    draft.edited = false;
    await openPlanWithGoal(draft.goal, draft.method, false);
    return;
  }
  if (el.closest('#step-editor') && draft) {
    const t = draft.jobs[draftIndex];
    draft.edited = true;
    if (el.name === 'agent') {
      const ag = getAgent(el.value);
      t.agentId = ag.id;
      t.a = spriteForAgent(ag.id);
      const siblingSame = draft.jobs.find((x, idx) => idx !== draftIndex && x.agentId === ag.id);
      t.modelId = siblingSame
        ? pickComplementaryModelClient(ag.id, siblingSame.modelId, t.stage)
        : (ag.defaultModel || getAgentModels(ag.id)[0]?.id || '');
      t.effort = inferEffortForModel(ag.id, t.modelId);
      decorateJobsMultiSession(draft.jobs);
      render();
    } else if (el.name === 'model') {
      t.modelId = el.value;
      t.effort = inferEffortForModel(t.agentId, t.modelId);
      render();
    } else if (el.name === 'perm') {
      t.permLevel = el.value;
      if (t.permLevel !== 'readonly' && (t.role === 'review' || t.kind === 'review')) {
        t.role = 'worker';
        t.kind = 'worker';
      }
    } else if (el.name === 'stage') {
      t.stage = Number(el.value) || 0;
      delete t.dependsOn;
      render();
    }
    return;
  }
  if (el.closest('#editnode') && editCtx) {
    const t = editCtx.value;
    if (el.name === 'agent') {
      const ag = getAgent(el.value);
      t.agentId = ag.id;
      t.a = spriteForAgent(ag.id);
      t.modelId = ag.defaultModel || getAgentModels(ag.id)[0]?.id || '';
      t.effort = inferEffortForModel(ag.id, t.modelId);
      renderEditDialog();
    } else if (el.name === 'model') {
      t.modelId = el.value;
      t.effort = inferEffortForModel(t.agentId, t.modelId);
      renderEditDialog();
    } else if (el.name === 'perm') {
      t.permLevel = el.value;
    }
  }
});

document.addEventListener('paste', e => {
  const files = e.clipboardData?.files;
  if (!files || !files.length) return;
  const target = e.target;
  if (target?.id === 'goal' || view === 'home') {
    enqueueUploadFiles(files, 'lobby');
  } else if (target?.id === 'mission' || view === 'plan') {
    enqueueUploadFiles(files, 'plan');
  } else if (target?.id === 'orders' || view === 'room') {
    enqueueUploadFiles(files, 'room');
  }
});

document.addEventListener('dragover', e => {
  if (e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes('Files')) {
    const zone = e.target?.closest?.('.compose-shell, .planbrief, #intervene');
    if (zone) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  }
});

document.addEventListener('drop', e => {
  const files = e.dataTransfer?.files;
  if (!files || !files.length) return;
  const zone = e.target?.closest?.('.compose-shell, .planbrief, #intervene');
  if (!zone) return;
  e.preventDefault();
  const bucket = zone.matches('#intervene') ? 'room' : zone.matches('.planbrief') ? 'plan' : 'lobby';
  enqueueUploadFiles(files, bucket);
});

document.addEventListener('submit', async e => {
  e.preventDefault();
  if (e.target.id === 'quick') await openPlanWithGoal(composeGoal);
  else if (e.target.id === 'editnode') await commitEditDialog();
  else if (e.target.id === 'intervene') {
    const val = $('#orders')?.value || '';
    const hasFiles = getFilesForBucket('room').length > 0;
    if (val.trim() || hasFiles) await sendRoomOrders(val);
    else $('#orders')?.focus();
  }
});

function shouldSubmitOnEnter(e) {
  if (!e || e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.repeat || e.key !== 'Enter' || !e.target?.form) {
    return false;
  }
  if (e.metaKey || e.ctrlKey) return true;
  return e.target.id === 'orders' && !e.shiftKey && !e.altKey;
}

document.addEventListener('keydown', e => {
  if (e.isComposing || e.keyCode === 229) return;
  if (mentionState.open && e.target?.id === mentionState.targetId) {
    const cands = getMentionCandidates(mentionState.query);
    if (cands.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        mentionState.idx = (mentionState.idx + 1) % cands.length;
        updateMentionPopoverDom(mentionState.targetId);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        mentionState.idx = (mentionState.idx - 1 + cands.length) % cands.length;
        updateMentionPopoverDom(mentionState.targetId);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        applyMentionSelection((cands[mentionState.idx] || cands[0]).id);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        mentionState.open = false;
        updateMentionPopoverDom(mentionState.targetId);
        return;
      }
    }
  }
  if (e.target?.id === 'dir-mkdir-input' && e.key === 'Enter') {
    e.preventDefault();
    createHostFolder();
    return;
  }
  if (e.target?.id === 'direct-prompt-input' && (e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    void launchDirectSingleAgent();
    return;
  }
  if (shouldSubmitOnEnter(e)) {
    e.preventDefault();
    e.target.form.requestSubmit();
    return;
  }
  if (e.key === 'Escape' && !POP.open && view !== 'home') {
    go('home');
  }
});

POP.addEventListener('close', () => {
  inboxOpen = false;
  lastInboxHtml = '';
  POP.classList.remove('inbox-drawer');
});

// Fallback light-dismiss for browsers without native <dialog closedby="any">
if (!('closedBy' in HTMLDialogElement.prototype)) {
  const isOutside = (ev, dlg) => {
    const rect = dlg.getBoundingClientRect();
    return ev.clientX < rect.left || ev.clientX > rect.right || ev.clientY < rect.top || ev.clientY > rect.bottom;
  };
  let pressedOut = false;
  POP.addEventListener('pointerdown', ev => { pressedOut = isOutside(ev, POP); });
  POP.addEventListener('pointerup', ev => { if (pressedOut && isOutside(ev, POP)) POP.close(); });
}

/* =========================================================================
   11. Real-Time SSE Subscription & Periodic Active Poll
   ========================================================================= */
let sseDebounce = null;
function connectEvents() {
  if (window.__COAGENTS_CLOUD_BRIDGE__) {
    window.addEventListener('coagents-cloud-update', () => {
      clearTimeout(sseDebounce);
      sseDebounce = setTimeout(() => {
        fetchBootstrap(true);
      }, 120);
    });
    return;
  }
  const es = new EventSource('/api/events');
  es.addEventListener('update', () => {
    clearTimeout(sseDebounce);
    sseDebounce = setTimeout(() => {
      fetchBootstrap(true);
    }, 380);
  });
  es.onerror = () => {
    es.close();
    setTimeout(connectEvents, 3000);
  };
}

fetchBootstrap(false).then(() => {
  if (location.hash === '#plan') openPlanWithGoal('');
});
connectEvents();

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !pendingCommands.size) {
    void fetchBootstrap(true);
  }
});

setInterval(() => {
  if (document.hidden || pendingCommands.size) return;
  const anyRunning = THREADS.some(t => t.status === 'running' || t.status === 'waiting');
  if (!anyRunning) return;
  if (window.__COAGENTS_CLOUD_BRIDGE__) {
    // Cloud shell already pushes snapshot diffs every ~2.2s; only poll active room detail when viewing an active room
    if (view === 'room' && activeThreadId && !isInteractionHeld()) {
      const curRoom = getAllRooms().find(x => x.id === activeThreadId);
      const roomActive = !curRoom || curRoom.phase === 'run' || curRoom.phase === 'wait';
      if (roomActive && Date.now() - lastDetailFetchAt >= 2600) {
        const myEpoch = bootEpoch;
        void refreshActiveDetail(myEpoch).then(() => {
          if (myEpoch === bootEpoch && view === 'room' && activeThreadId) render(true);
        });
      }
    }
    return;
  }
  if (Date.now() - lastBootFetchAt >= 2500) {
    fetchBootstrap(true);
  }
}, 3000);

(function initCoAgentsWebPush() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
  if (window.__COAGENTS_CLOUD_BRIDGE__) return;
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;

  function urlB64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    const out = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; i += 1) out[i] = rawData.charCodeAt(i);
    return out;
  }

  window.enableCoAgentsPush = async function enableCoAgentsPush() {
    const reg = await navigator.serviceWorker.register('/sw.js');
    const keyRes = await fetch('/api/push/vapid-public-key').then(r => r.json());
    if (!keyRes?.publicKey) throw new Error('VAPID public key unavailable');
    const existing = await reg.pushManager.getSubscription();
    const sub = existing || await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlB64ToUint8Array(keyRes.publicKey)
    });
    await fetch('/api/push/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subscription: sub })
    });
    return { ok: true, endpoint: sub.endpoint };
  };

  try {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
    navigator.serviceWorker.addEventListener?.('message', ev => {
      if (ev?.data?.type === 'coagents_push_click' && ev.data.data?.threadId) {
        try { enterRoom(ev.data.data.threadId, '', 'chat'); } catch {}
      }
    });
  } catch {}
})();
