// The drawing has the width it is shown at (so the axis text keeps its size in narrow cards and on phones), measured
// when it is drawn. 640 is used while the host has no width yet.
// When that width changes later (a phone is turned, a window is resized) the chart is drawn again.
const shown = new WeakMap(); // host -> { w, draw }
const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver((list) => {
  for (const { target, contentRect } of list) {
    const s = shown.get(target), w = Math.round(contentRect.width);
    if (!s || !target.isConnected) { sizes.unobserve(target); continue; }
    if (!w || w === s.w) continue;
    const first = s.w === undefined;
    s.w = w;
    if (!first) requestAnimationFrame(() => target.isConnected && s.draw());
  }
});
const follow = (chart) => (host, ...rest) => {
  chart(host, ...rest);
  const s = shown.get(host), draw = () => chart(host, ...rest);
  if (s) s.draw = draw;
  else { shown.set(host, { w: undefined, draw }); sizes?.observe(host); }
};

function dims(host, ticks, perLabel, n) {
  host.innerHTML = '<div class="chart"><svg viewBox="0 0 640 220"></svg></div>';
  const seen = host.querySelector('svg').getBoundingClientRect().width;
  const W = seen >= 200 ? Math.min(Math.round(seen), 900) : 640;
  const H = W < 480 ? 190 : 220;
  const PAD = { l: Math.max(30, 12 + 6.2 * Math.max(...ticks.map((t) => t.length))), r: 20, t: 18, b: 28 };
  const band = (W - PAD.l - PAD.r) / Math.max(n, 1);
  const every = (want) => Math.max(want, Math.ceil(perLabel / band));
  return { W, H, PAD, every };
}

function niceCeil(v) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}
const fmt = (v) => (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('en-US') : String(+v.toFixed(2)));

function frame(host, inner, label, { W, H }) {
  host.innerHTML = `<div class="chart">
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${label}" tabindex="0">${inner}</svg>
    <div class="tip" role="presentation"><b></b><span></span></div>
  </div>`;
  return { svg: host.querySelector('svg'), tip: host.querySelector('.tip'), wrap: host.querySelector('.chart'), W, H };
}

const ticksOf = (max) => [0, max / 2, max];
function yAxis(max, y, f, { W, PAD }) {
  const ticks = ticksOf(max);
  return `<g class="grid">${ticks.map((t) => `<line x1="${PAD.l}" x2="${W - PAD.r}" y1="${y(t)}" y2="${y(t)}"/>`).join('')}</g>
    <g class="axis">${ticks.map((t) => `<text x="${PAD.l - 8}" y="${y(t) + 3.5}" text-anchor="end">${f(t)}</text>`).join('')}</g>`;
}

function showTip(ctx, px, py, value, label) {
  const r = ctx.svg.getBoundingClientRect();
  const wr = ctx.wrap.getBoundingClientRect();
  const sx = r.width / ctx.W;
  ctx.tip.querySelector('b').textContent = value;
  ctx.tip.querySelector('span').textContent = label;
  const left = Math.min(Math.max(px * sx + (r.left - wr.left), 70), wr.width - 70);
  ctx.tip.style.left = left + 'px';
  ctx.tip.style.top = py * (r.height / ctx.H) + (r.top - wr.top) + 'px';
  ctx.tip.style.opacity = 1;
}

function bindHover(ctx, n, xOf, onIndex) {
  let cur = -1;
  const set = (i) => {
    cur = Math.max(0, Math.min(n - 1, i));
    onIndex(cur);
  };
  const clear = () => {
    cur = -1;
    ctx.tip.style.opacity = 0;
    onIndex(-1);
  };
  ctx.svg.addEventListener('pointermove', (e) => {
    const r = ctx.svg.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * ctx.W;
    let best = 0;
    for (let i = 1; i < n; i++) if (Math.abs(xOf(i) - x) < Math.abs(xOf(best) - x)) best = i;
    set(best);
  });
  ctx.svg.addEventListener('pointerleave', clear);
  ctx.svg.addEventListener('blur', clear);
  ctx.svg.addEventListener('focus', () => set(n - 1));
  ctx.svg.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') { set((cur < 0 ? n : cur) - 1); e.preventDefault(); }
    if (e.key === 'ArrowRight') { set(cur + 1); e.preventDefault(); }
  });
}

// floor: the smallest top of the scale (1 by default; a tiny floor lets fees of a few thousandths fill the chart)
export const areaChart = follow((host, points, { label = 'Chart', xLabelEvery = 2, fmtY = fmt, floor = 1 } = {}) => {
  const n = points.length;
  const max = niceCeil(Math.max(...points.map((p) => p.value), floor));
  const d = dims(host, ticksOf(max).map((t) => String(fmtY(t))), 48, n), { W, H, PAD } = d;
  xLabelEvery = d.every(xLabelEvery);
  const x = (i) => PAD.l + (n === 1 ? 0 : (i * (W - PAD.l - PAD.r)) / (n - 1));
  const y = (v) => PAD.t + (H - PAD.t - PAD.b) * (1 - v / max);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`).join(' ');
  const area = `${line} L${x(n - 1).toFixed(1)} ${y(0)} L${x(0).toFixed(1)} ${y(0)} Z`;
  const gid = 'g' + Math.random().toString(36).slice(2, 8);
  const last = points[n - 1];
  const inner = `
    <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" style="stop-color:var(--chart);stop-opacity:.2"/>
      <stop offset="1" style="stop-color:var(--chart);stop-opacity:0"/>
    </linearGradient></defs>
    ${yAxis(max, y, fmtY, d)}
    <g class="axis">${points.map((p, i) => (i % xLabelEvery === (n - 1) % xLabelEvery ? `<text x="${x(i)}" y="${H - 8}" text-anchor="middle">${p.label}</text>` : '')).join('')}</g>
    <path d="${area}" style="fill:url(#${gid})"/>
    <path d="${line}" style="fill:none;stroke:var(--chart);stroke-width:2;stroke-linejoin:round;stroke-linecap:round"/>
    <circle cx="${x(n - 1)}" cy="${y(last.value)}" r="4" style="fill:var(--chart);stroke:var(--surface);stroke-width:2"/>
    <line class="xh" x1="0" x2="0" y1="${PAD.t}" y2="${H - PAD.b}" style="stroke:var(--text-3);stroke-width:1;opacity:0"/>
    <circle class="xd" r="5" style="fill:var(--chart);stroke:var(--surface);stroke-width:2;opacity:0"/>`;
  const ctx = frame(host, inner, label, d);
  const xh = ctx.svg.querySelector('.xh');
  const xd = ctx.svg.querySelector('.xd');
  bindHover(ctx, n, x, (i) => {
    if (i < 0) { xh.style.opacity = 0; xd.style.opacity = 0; return; }
    const p = points[i];
    xh.setAttribute('x1', x(i)); xh.setAttribute('x2', x(i)); xh.style.opacity = 0.5;
    xd.setAttribute('cx', x(i)); xd.setAttribute('cy', y(p.value)); xd.style.opacity = 1;
    showTip(ctx, x(i), y(p.value), p.tipValue, p.tipLabel);
  });
});

export const barChart = follow((host, points, { label = 'Chart', ref = null, xLabelEvery = 10 } = {}) => {
  const n = points.length;
  const max = niceCeil(Math.max(...points.map((p) => p.value), ref ? ref.value * 1.5 : 1, 1));
  const d = dims(host, ticksOf(max).map(fmt), 58, n), { W, H, PAD } = d;
  xLabelEvery = d.every(xLabelEvery);
  const band = (W - PAD.l - PAD.r) / n;
  const bw = Math.max(2, Math.min(band - 2, band * 0.62));
  const x = (i) => PAD.l + i * band + band / 2;
  const y = (v) => PAD.t + (H - PAD.t - PAD.b) * (1 - v / max);
  const base = y(0);
  const bar = (p, i) => {
    const top = y(p.value);
    const h = Math.max(0, base - top);
    const rr = Math.min(3, bw / 2, h);
    const x0 = x(i) - bw / 2;
    if (h <= 0) return '';
    return `<path data-i="${i}" d="M${x0} ${base} V${top + rr} Q${x0} ${top} ${x0 + rr} ${top} H${x0 + bw - rr} Q${x0 + bw} ${top} ${x0 + bw} ${top + rr} V${base} Z" style="fill:var(--chart);opacity:.9"/>`;
  };
  const inner = `
    ${yAxis(max, y, fmt, d)}
    <g class="axis">${points.map((p, i) => (i % xLabelEvery === (n - 1) % xLabelEvery ? `<text x="${x(i)}" y="${H - 8}" text-anchor="middle">${p.label}</text>` : '')).join('')}</g>
    <g class="bars">${points.map(bar).join('')}</g>
    ${ref ? `<g class="ref"><line class="halo" x1="${PAD.l}" x2="${W - PAD.r}" y1="${y(ref.value)}" y2="${y(ref.value)}"/>
      <line x1="${PAD.l}" x2="${W - PAD.r}" y1="${y(ref.value)}" y2="${y(ref.value)}"/>
      <line x1="${W - PAD.r - 18}" x2="${W - PAD.r}" y1="${PAD.t - 7}" y2="${PAD.t - 7}"/>
      <text x="${W - PAD.r - 24}" y="${PAD.t - 3.5}" text-anchor="end">${ref.label}</text></g>` : ''}`;
  const ctx = frame(host, inner, label, d);
  const bars = [...ctx.svg.querySelectorAll('.bars path')];
  bindHover(ctx, n, x, (i) => {
    for (const b of bars) b.style.opacity = i < 0 ? 0.9 : Number(b.dataset.i) === i ? 1 : 0.45;
    if (i < 0) return;
    const p = points[i];
    showTip(ctx, x(i), y(p.value), p.tipValue, p.tipLabel);
  });
});

// Stacked bars, one per day: points [{ label, tipLabel, values: { key: number } }], series [{ key, label, color }] drawn bottom
// up. The tooltip lists every series of the hovered day and the total.
export const stackChart = follow((host, points, { series, label = 'Chart', xLabelEvery = 5, fmtY = fmt } = {}) => {
  const n = points.length;
  const tot = (p) => series.reduce((s, x) => s + (Number(p.values[x.key]) || 0), 0);
  const max = niceCeil(Math.max(...points.map(tot), 1));
  const d = dims(host, ticksOf(max).map((t) => String(fmtY(t))), 48, n), { W, H, PAD } = d;
  xLabelEvery = d.every(xLabelEvery);
  const band = (W - PAD.l - PAD.r) / Math.max(n, 1);
  const bw = Math.max(2, Math.min(band - 2, band * 0.66));
  const x = (i) => PAD.l + i * band + band / 2;
  const y = (v) => PAD.t + (H - PAD.t - PAD.b) * (1 - v / max);
  const base = y(0);
  const col = (p, i) => {
    let acc = 0;
    return series.map((s) => {
      const v = Number(p.values[s.key]) || 0;
      if (v <= 0) return '';
      const y0 = y(acc);
      acc += v;
      const y1 = y(acc);
      return `<rect data-i="${i}" x="${(x(i) - bw / 2).toFixed(1)}" y="${y1.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0.5, y0 - y1).toFixed(1)}" style="fill:${s.color}"/>`;
    }).join('');
  };
  const inner = `
    ${yAxis(max, y, fmtY, d)}
    <g class="axis">${points.map((p, i) => (i % xLabelEvery === (n - 1) % xLabelEvery ? `<text x="${x(i)}" y="${H - 8}" text-anchor="middle">${p.label}</text>` : '')).join('')}</g>
    <g class="bars">${points.map(col).join('')}</g>
    <line x1="${PAD.l}" x2="${W - PAD.r}" y1="${base}" y2="${base}" style="stroke:var(--border-strong);stroke-width:1"/>`;
  const ctx = frame(host, inner, label, d);
  const rects = [...ctx.svg.querySelectorAll('.bars rect')];
  bindHover(ctx, n, x, (i) => {
    for (const r of rects) r.style.opacity = i < 0 || Number(r.dataset.i) === i ? 1 : 0.4;
    if (i < 0) return;
    const p = points[i];
    const parts = series.filter((s) => Number(p.values[s.key]) > 0).map((s) => `${s.label} ${fmtY(Number(p.values[s.key]))}`);
    showTip(ctx, x(i), y(tot(p)), `${fmtY(tot(p))} total`, `${p.tipLabel}${parts.length ? ' · ' + parts.join(' · ') : ''}`);
  });
});
