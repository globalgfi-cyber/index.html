/* GFI Energy Market Data - oil, uranium and BESS summary (data built by scripts/markets and scripts/bess) */
(function () {
  'use strict';
  var css = getComputedStyle(document.querySelector('.viz-root'));
  var color = function (n) { return css.getPropertyValue(n).trim(); };
  var C = { wti: color('--series-us'), brent: color('--series-gb'), u: color('--series-us'), eu: color('--series-3'), dep: color('--series-us'), depEu: color('--stage-operational') };
  var $ = function (id) { return document.getElementById(id); };
  var NS = 'http://www.w3.org/2000/svg';
  var nf2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  var nf1 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  var nf0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function el(tag, a, p) { var n = document.createElementNS(NS, tag); for (var k in a) n.setAttribute(k, a[k]); if (p) p.appendChild(n); return n; }
  function debounce(fn) { var t; return function () { clearTimeout(t); t = setTimeout(fn, 120); }; }
  function onWidth(fn) {  // redraw only when the width changes: phones fire resize when the address bar hides
    var w = window.innerWidth;
    window.addEventListener('resize', debounce(function () {
      if (window.innerWidth === w) return;
      w = window.innerWidth;
      if (window.gfiHoldHeight) window.gfiHoldHeight();
      fn();
    }));
  }
  function parseDate(s) { var p = s.split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, p[2] ? +p[2] : 15)); }
  function fmtDate(s) { var p = s.split('-'); return (p[2] ? +p[2] + ' ' : '') + MON[+p[1] - 1] + ' ' + p[0]; }
  function pct(a, b) { return b ? (a / b - 1) * 100 : null; }
  function delta(v) {
    if (v == null) return '';
    return (v >= 0 ? '+' : '−') + nf1.format(Math.abs(v)) + ' %';
  }
  function ticks(min, max, n) {
    var span = max - min, step = Math.pow(10, Math.floor(Math.log10(span / n)));
    var err = span / n / step;
    step *= err >= 7.5 ? 10 : err >= 3.5 ? 5 : err >= 1.5 ? 2 : 1;
    var out = [];
    var top = Math.ceil(max / step - 1e-9) * step;
    for (var v = Math.floor(min / step) * step; v <= top + 1e-9; v += step) out.push(+v.toFixed(6));
    return out;
  }
  function tooltip(box) {
    box.querySelectorAll('.tip').forEach(function (n) { n.remove(); });
    var t = document.createElement('div'); t.className = 'tip'; box.appendChild(t);
    return {
      show: function (html, x, y) {
        t.innerHTML = html; t.classList.add('on');
        var cw = box.clientWidth, tw = t.offsetWidth, th = t.offsetHeight;
        var left = x + 14 + tw > cw ? Math.max(x - tw - 14, 0) : x + 14;
        t.style.left = left + 'px'; t.style.top = Math.max(y - th - 10, 0) + 'px';
      },
      hide: function () { t.classList.remove('on'); }
    };
  }
  function row(sw, label, value) {
    return '<div class="row"><span><i style="background:' + sw + '"></i>' + label + '</span><span>' + value + '</span></div>';
  }
  function eur(v) { return (v < 0 ? '−€' : '€') + nf2.format(Math.abs(v)); }
  function tile(k, v, d) { return '<div class="tile"><div class="k">' + k + '</div><div class="v">' + v + '</div><div class="d">' + d + '</div></div>'; }

  // ---------------- Currency (USD / EUR via ECB reference rates) ----------------
  var CUR = { code: 'USD', s: '$' };
  try { if ((new URLSearchParams(location.search).get('cur') || localStorage.getItem('gfi-cur')) === 'EUR') CUR = { code: 'EUR', s: '€' }; } catch (e) { }
  function fxTools(FX) {
    var d = FX.daily, mo = {}, yr = {};
    FX.monthly.forEach(function (x) { mo[x[0]] = x[1]; });
    FX.annual.forEach(function (x) { yr[x[0]] = x[1]; });
    function day(date) {  // latest reference rate on or before the date
      var lo = 0, hi = d.length - 1, best = null;
      while (lo <= hi) { var mid = (lo + hi) >> 1; if (d[mid][0] <= date) { best = d[mid][1]; lo = mid + 1; } else hi = mid - 1; }
      return best;
    }
    return { day: day, month: function (ym) { return mo[ym] || null; }, year: function (y) { return yr[String(y)] || null; } };
  }
  function conv(v, rate) { return v == null || !rate ? null : Math.round(v / rate * 100) / 100; }
  function toEurOil(O, T) {
    var o = JSON.parse(JSON.stringify(O));
    Object.keys(o.series).forEach(function (k) {
      var s = o.series[k];
      s.daily = s.daily.map(function (p) { return [p[0], conv(p[1], T.day(p[0]))]; }).filter(function (p) { return p[1] != null; });
      s.monthly = s.monthly.map(function (p) { return [p[0], conv(p[1], T.month(p[0]))]; }).filter(function (p) { return p[1] != null; });
    });
    return o;
  }
  function toEurImports(E, T) {
    var e = JSON.parse(JSON.stringify(E)), I = e.import_prices;
    I.eu = I.eu.map(function (p) { return [p[0], conv(p[1], T.month(p[0]))]; }).filter(function (p) { return p[1] != null; });
    var ya = (+I.latest.slice(0, 4) - 1) + I.latest.slice(4);
    Object.keys(I.countries).forEach(function (k) {
      var c = I.countries[k]; c.price = conv(c.price, T.month(I.latest)); c.price_year_ago = conv(c.price_year_ago, T.month(ya));
    });
    return e;
  }
  function toEurUranium(U, T) {
    var u = JSON.parse(JSON.stringify(U));
    u.series = u.series.map(function (r) { var x = T.year(r.year); return { year: r.year, total: conv(r.total, x), us_origin: conv(r.us_origin, x), foreign_origin: conv(r.foreign_origin, x) }; })
      .filter(function (r) { return r.total != null; });
    return u;
  }
  function setupCurrency(FX) {
    document.querySelectorAll('.cur-code').forEach(function (n) { n.textContent = CUR.code; });
    var seg = $('cur-switch');
    if (seg) seg.querySelectorAll('button').forEach(function (b) {
      b.setAttribute('aria-pressed', b.dataset.c === CUR.code);
      b.addEventListener('click', function () {
        if (b.dataset.c === CUR.code) return;
        try { localStorage.setItem('gfi-cur', b.dataset.c); } catch (e) { }
        var u = new URL(location.href); u.searchParams.delete('cur'); location.replace(u.toString());
      });
    });
    if (CUR.code === 'EUR') {  // ECB euro rates start in 1999
      var all = document.querySelector('#oil-range button[data-r="all"]'); if (all) all.textContent = 'Since 1999';
      var all2 = document.querySelector('#imp-range button[data-r="all"]'); if (all2) all2.textContent = 'Since 2005';
    }
    var note = $('fx-note');
    if (note && FX && CUR.code === 'EUR') {
      var last = FX.daily[FX.daily.length - 1];
      note.innerHTML = 'Euro prices calculated by GFI with ECB USD/EUR reference rates of the same day, month or year (latest ' + fmtDate(last[0]) + ': ' + last[1].toFixed(4) + ' USD per EUR). Source: <a href="https://data.ecb.europa.eu/data/datasets/EXR" target="_blank" rel="noopener">European Central Bank</a>.';
      note.hidden = false;
    }
  }

  // ---------------- Oil ----------------
  function renderOil(O) {
    var W = O.series.wti, B = O.series.brent;
    var lastW = W.daily[W.daily.length - 1], lastB = B.daily[B.daily.length - 1];
    function ago(series, days) {
      var target = parseDate(series[series.length - 1][0]) - days * 864e5;
      for (var i = series.length - 1; i >= 0; i--) if (parseDate(series[i][0]) <= target) return series[i][1];
      return null;
    }
    var yr = W.daily.filter(function (d) { return parseDate(d[0]) >= parseDate(lastW[0]) - 365 * 864e5; }).map(function (d) { return d[1]; });
    var lo52 = Math.min.apply(null, yr), hi52 = Math.max.apply(null, yr);
    $('oil-tiles').innerHTML =
      tile('WTI spot', CUR.s + nf2.format(lastW[1]), fmtDate(lastW[0]) + ' · ' + delta(pct(lastW[1], ago(W.daily, 30))) + ' 1M · ' + delta(pct(lastW[1], ago(W.daily, 365))) + ' 1Y') +
      tile('Brent spot', CUR.s + nf2.format(lastB[1]), fmtDate(lastB[0]) + ' · ' + delta(pct(lastB[1], ago(B.daily, 30))) + ' 1M · ' + delta(pct(lastB[1], ago(B.daily, 365))) + ' 1Y') +
      tile('Brent–WTI spread', CUR.s + nf2.format(lastB[1] - lastW[1]), 'Per barrel, latest common date') +
      tile('WTI 52-week range', CUR.s + nf0.format(lo52) + '–' + nf0.format(hi52), 'Lowest and highest daily close');
    $('oil-legend').innerHTML = '<span><i style="background:' + C.wti + '"></i>WTI</span><span><i style="background:' + C.brent + '"></i>Brent</span>';

    var box = $('oil-chart'), tip = tooltip(box), range = '1y';
    function data() {
      if (range === 'all') return [W.monthly, B.monthly];
      var days = range === '1y' ? 366 : 5 * 366;
      var cut = parseDate(lastW[0]) - days * 864e5;
      var f = function (s) { return s.filter(function (d) { return parseDate(d[0]) >= cut; }); };
      return [f(W.daily), f(B.daily)];
    }
    function draw() {
      box.querySelectorAll('svg').forEach(function (n) { n.remove(); });
      var d = data(), sw = d[0], sb = d[1];
      var Wd = box.clientWidth, H = Wd < 600 ? 260 : 340, m = { t: 14, r: 56, b: 28, l: 44 };
      var iw = Wd - m.l - m.r, ih = H - m.t - m.b;
      var all = sw.concat(sb);
      var t0 = Math.min(parseDate(sw[0][0]), parseDate(sb[0][0])), t1 = Math.max(parseDate(sw[sw.length - 1][0]), parseDate(sb[sb.length - 1][0]));
      var vmin = Math.min.apply(null, all.map(function (x) { return x[1]; })), vmax = Math.max.apply(null, all.map(function (x) { return x[1]; }));
      var yt = ticks(Math.max(0, vmin - (vmax - vmin) * 0.08), vmax + (vmax - vmin) * 0.05, 4);
      var y0 = yt[0], y1 = yt[yt.length - 1];
      var X = function (s) { return (parseDate(s) - t0) / (t1 - t0) * iw; };
      var Y = function (v) { return ih - (v - y0) / (y1 - y0) * ih; };
      var svg = el('svg', { viewBox: '0 0 ' + Wd + ' ' + H, role: 'img', 'aria-label': 'WTI and Brent crude oil spot prices, ' + CUR.code + ' per barrel' });
      box.insertBefore(svg, box.firstChild);
      var g = el('g', { transform: 'translate(' + m.l + ',' + m.t + ')' }, svg);
      yt.forEach(function (v, i) {
        el('line', { x1: 0, x2: iw, y1: Y(v), y2: Y(v), stroke: i === 0 ? color('--axis') : color('--grid') }, g);
        el('text', { x: -8, y: Y(v) + 4, 'text-anchor': 'end' }, g).textContent = (i === yt.length - 1 ? CUR.s : '') + v;
      });
      // x ticks: years (or months for 1y)
      var start = new Date(t0), end = new Date(t1);
      if (range === '1y') {
        for (var mth = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1)); mth <= end; mth.setUTCMonth(mth.getUTCMonth() + (Wd < 600 ? 3 : 2))) {
          var x = (mth - t0) / (t1 - t0) * iw;
          el('text', { x: x, y: ih + 18, 'text-anchor': 'middle' }, g).textContent = MON[mth.getUTCMonth()] + (mth.getUTCMonth() === 0 ? ' ' + mth.getUTCFullYear() : '');
        }
      } else {
        var step = range === '5y' ? 1 : (Wd < 600 ? 10 : 5);
        for (var yr = Math.ceil(start.getUTCFullYear() / step) * step; yr <= end.getUTCFullYear(); yr += step) {
          var xx = (Date.UTC(yr, 0, 1) - t0) / (t1 - t0) * iw;
          if (xx < 0) continue;
          el('text', { x: xx, y: ih + 18, 'text-anchor': 'middle' }, g).textContent = yr;
        }
      }
      function line(s, c) {
        el('path', { d: s.map(function (p, i) { return (i ? 'L' : 'M') + X(p[0]).toFixed(1) + ',' + Y(p[1]).toFixed(1); }).join(''), fill: 'none', stroke: c, 'stroke-width': 2, 'stroke-linejoin': 'round' }, g);
      }
      line(sw, C.wti); line(sb, C.brent);
      // end labels (direct labels)
      var lw = sw[sw.length - 1], lb = sb[sb.length - 1];
      var yw = Y(lw[1]), yb = Y(lb[1]);
      if (Math.abs(yw - yb) < 14) { if (yw < yb) { yw -= 7; yb += 7; } else { yw += 7; yb -= 7; } }
      el('text', { x: iw + 6, y: yb + 4, class: 'lbl' }, g).textContent = 'Brent';
      el('text', { x: iw + 6, y: yw + 4, class: 'lbl' }, g).textContent = 'WTI';
      // crosshair
      var cross = el('line', { y1: 0, y2: ih, stroke: color('--axis'), opacity: 0 }, g);
      var dw = el('circle', { r: 4, fill: C.wti, stroke: '#fff', 'stroke-width': 2, opacity: 0 }, g);
      var db = el('circle', { r: 4, fill: C.brent, stroke: '#fff', 'stroke-width': 2, opacity: 0 }, g);
      var hit = el('rect', { width: iw, height: ih, fill: 'transparent' }, g);
      var idxB = {}; sb.forEach(function (p) { idxB[p[0]] = p[1]; });
      function move(ev) {
        var r = svg.getBoundingClientRect(), cx = (ev.touches ? ev.touches[0].clientX : ev.clientX);
        var px = (cx - r.left) * (Wd / r.width) - m.l;
        var t = t0 + px / iw * (t1 - t0), best = sw[0];
        for (var i = 0; i < sw.length; i++) { if (Math.abs(parseDate(sw[i][0]) - t) < Math.abs(parseDate(best[0]) - t)) best = sw[i]; }
        var bx = X(best[0]), bv = idxB[best[0]];
        cross.setAttribute('x1', bx); cross.setAttribute('x2', bx); cross.setAttribute('opacity', 1);
        dw.setAttribute('cx', bx); dw.setAttribute('cy', Y(best[1])); dw.setAttribute('opacity', 1);
        if (bv != null) { db.setAttribute('cx', bx); db.setAttribute('cy', Y(bv)); db.setAttribute('opacity', 1); } else db.setAttribute('opacity', 0);
        var b = box.getBoundingClientRect();
        tip.show('<b>' + fmtDate(best[0]) + (range === 'all' ? ' (monthly avg.)' : '') + '</b>' + row(C.brent, 'Brent', bv != null ? CUR.s + nf2.format(bv) : '–') +
          row(C.wti, 'WTI', CUR.s + nf2.format(best[1])), (bx + m.l) * (r.width / Wd) + r.left - b.left, (ev.touches ? ev.touches[0].clientY : ev.clientY) - b.top);
      }
      function leave() { tip.hide(); [cross, dw, db].forEach(function (n) { n.setAttribute('opacity', 0); }); }
      hit.addEventListener('mousemove', move);
      hit.addEventListener('touchstart', move, { passive: true });
      hit.addEventListener('touchmove', move, { passive: true });
      hit.addEventListener('mouseleave', leave);
    }
    document.querySelectorAll('#oil-range button').forEach(function (b) {
      b.addEventListener('click', function () {
        range = b.dataset.r;
        document.querySelectorAll('#oil-range button').forEach(function (x) { x.setAttribute('aria-pressed', x === b); });
        draw();
      });
    });
    draw();
    onWidth(draw);
  }

  // ---------------- Uranium ----------------
  function renderUranium(U) {
    var s = U.series, last = s[s.length - 1], prev = s[s.length - 2];
    var low = s.filter(function (d) { return d.year >= last.year - 10; }).reduce(function (a, b) { return b.total < a.total ? b : a; });
    $('u-tiles').innerHTML =
      tile('Average price ' + last.year, CUR.s + nf2.format(last.total), 'per lb U₃O₈e · ' + delta(pct(last.total, prev.total)) + ' vs ' + prev.year) +
      tile('Foreign-origin ' + last.year, last.foreign_origin ? CUR.s + nf2.format(last.foreign_origin) : '–', 'per lb U₃O₈e') +
      tile('U.S.-origin ' + last.year, last.us_origin ? CUR.s + nf2.format(last.us_origin) : '–', 'per lb U₃O₈e') +
      tile('Change since ' + low.year, delta(pct(last.total, low.total)), 'From the 10-year low of ' + CUR.s + nf2.format(low.total));
    var box = $('u-chart'), tip = tooltip(box);
    function draw() {
      box.querySelectorAll('svg').forEach(function (n) { n.remove(); });
      var Wd = box.clientWidth, H = Wd < 600 ? 240 : 300, m = { t: 22, r: 12, b: 28, l: 44 };
      var iw = Wd - m.l - m.r, ih = H - m.t - m.b;
      var yt = ticks(0, Math.max.apply(null, s.map(function (d) { return d.total; })) * 1.08, 4), ymax = yt[yt.length - 1];
      var svg = el('svg', { viewBox: '0 0 ' + Wd + ' ' + H, role: 'img', 'aria-label': 'Annual weighted-average uranium purchase price, ' + CUR.code + ' per pound' });
      box.insertBefore(svg, box.firstChild);
      var g = el('g', { transform: 'translate(' + m.l + ',' + m.t + ')' }, svg);
      yt.forEach(function (v, i) {
        var y = ih - v / ymax * ih;
        el('line', { x1: 0, x2: iw, y1: y, y2: y, stroke: i === 0 ? color('--axis') : color('--grid') }, g);
        el('text', { x: -8, y: y + 4, 'text-anchor': 'end' }, g).textContent = (i === yt.length - 1 ? CUR.s : '') + v;
      });
      var step = iw / s.length, bw = Math.max(4, Math.min(28, step * 0.6));
      s.forEach(function (d, i) {
        var h = d.total / ymax * ih, x = i * step + (step - bw) / 2, r = Math.min(4, h, bw / 2);
        el('path', { d: 'M' + x + ',' + ih + 'V' + (ih - h + r) + 'Q' + x + ',' + (ih - h) + ' ' + (x + r) + ',' + (ih - h) + 'H' + (x + bw - r) + 'Q' + (x + bw) + ',' + (ih - h) + ' ' + (x + bw) + ',' + (ih - h + r) + 'V' + ih + 'Z', fill: C.u }, g);
        var every = Wd < 600 ? 4 : 2;
        if ((s.length - 1 - i) % every === 0) el('text', { x: x + bw / 2, y: ih + 18, 'text-anchor': 'middle' }, g).textContent = d.year;
        if (i === s.length - 1) el('text', { x: x + bw / 2, y: ih - h - 8, 'text-anchor': 'middle', class: 'lbl' }, g).textContent = CUR.s + nf2.format(d.total);
        var hit = el('rect', { x: i * step, y: 0, width: step, height: ih, fill: 'transparent' }, g);
        function show(ev) {
          var b = box.getBoundingClientRect();
          tip.show('<b>' + d.year + '</b>' + row(C.u, 'All purchases', CUR.s + nf2.format(d.total)) +
            row('transparent', 'Foreign-origin', d.foreign_origin ? CUR.s + nf2.format(d.foreign_origin) : 'withheld') +
            row('transparent', 'U.S.-origin', d.us_origin ? CUR.s + nf2.format(d.us_origin) : 'withheld'),
            (ev.touches ? ev.touches[0].clientX : ev.clientX) - b.left, (ev.touches ? ev.touches[0].clientY : ev.clientY) - b.top);
        }
        hit.addEventListener('mousemove', show);
        hit.addEventListener('touchstart', show, { passive: true });
        hit.addEventListener('mouseleave', tip.hide);
      });
    }
    draw();
    onWidth(draw);
    $('u-note').textContent = (CUR.code === 'EUR' ? U.note.replace('Nominal dollars.', 'Nominal prices, converted to euros by GFI.') : U.note) +
      (U.release ? ' Latest release: ' + U.release + '.' : '');
  }

  // EU prices (Euratom Supply Agency) and origin of uranium: EU vs US
  function renderUraniumMore(U, T) {
    var E = U.esa, O = U.us_origin;
    if (E && $('esa-tiles')) {
      var P = E.prices;
      var val = function (usd, year) {  // USD per lb, or euros with the ECB annual average of that year
        if (usd == null) return null;
        if (!T) return usd;
        var r = T.year(year);
        return r ? usd / r : null;
      };
      var t = function (label, k) {
        var x = P[k], v = val(x.usd_lb, P.year), pv = val(x.prev_usd_lb, P.year - 1);
        return tile(label + ' ' + P.year, v == null ? '–' : CUR.s + nf2.format(v),
          'per lb U₃O₈ · ' + (pv ? delta(pct(v, pv)) + ' vs ' + (P.year - 1) + ' · ' : '') + 'ESA: €' + nf2.format(x.eur_kgu) + '/kgU');
      };
      var us = U.series.filter(function (d) { return d.year === P.year; })[0];
      $('esa-tiles').innerHTML = t('EU spot contracts', 'spot') + t('EU multiannual contracts', 'multiannual') +
        t('EU new multiannual', 'new_multiannual') +
        tile('U.S. average ' + P.year, us && val(us.total, P.year) != null ? CUR.s + nf2.format(val(us.total, P.year)) : '–', 'per lb U₃O₈e, all contracts (EIA), for comparison');
    }
    if (!(E && E.origin && O) || !$('origin-chart')) return;
    var oy = String(E.origin_year), usY = O.countries['Total Purchases'] && O.countries['Total Purchases'][oy] ? oy : String(O.years[O.years.length - 1]);
    var usTot = O.countries['Total Purchases'][usY].klb;
    var euTot = E.origin.filter(function (r) { return r.origin === 'Total'; })[0];
    euTot = euTot ? euTot.tu : E.origin.reduce(function (a, r) { return a + r.tu; }, 0);
    var alias = { 'European Union': 'EU', 'unknown': null, 'Total Foreign': null, 'Total Purchases': null, 'Total': null, 'Other': null };
    var rows = {}, usKnown = 0, euKnown = 0;
    function rowFor(name) { return rows[name] || (rows[name] = { name: name, eu: null, us: null }); }
    E.origin.forEach(function (r) {
      var n = r.origin in alias ? alias[r.origin] : r.origin;
      if (!n || !r.tu) return;
      var x = rowFor(n); x.eu = { share: r.tu / euTot * 100, tu: r.tu, change: r.change }; euKnown += r.tu;
    });
    Object.keys(O.countries).forEach(function (k) {
      var n = k in alias ? alias[k] : k, v = O.countries[k][usY];
      if (!n || !v) return;
      if (v.klb === 'W') { rowFor(n).usW = true; return; }
      if (!v.klb) return;
      var x = rowFor(n); x.us = { share: v.klb / usTot * 100, klb: v.klb, price: v.price }; usKnown += v.klb;
    });
    var list = Object.keys(rows).map(function (k) { return rows[k]; })
      .filter(function (r) { return r.eu || r.us; })
      .sort(function (a, b) { return Math.max(b.eu ? b.eu.share : 0, b.us ? b.us.share : 0) - Math.max(a.eu ? a.eu.share : 0, a.us ? a.us.share : 0); });
    list.push({ name: 'Other or withheld', other: true,
      eu: euTot - euKnown > 0 ? { share: (euTot - euKnown) / euTot * 100, tu: euTot - euKnown } : null,
      us: usTot - usKnown > 0 ? { share: (usTot - usKnown) / usTot * 100, klb: usTot - usKnown } : null });
    $('origin-legend').innerHTML = '<span><i style="background:' + C.eu + '"></i>EU utilities (' + oy + ')</span><span><i style="background:' + C.u + '"></i>U.S. reactor operators (' + usY + ')</span>';
    var box = $('origin-chart'), tip = tooltip(box);
    function draw() {
      box.querySelectorAll('svg').forEach(function (n) { n.remove(); });
      var Wd = box.clientWidth, small = Wd < 600, bh = 12, gap = 2, rowH = bh * 2 + gap + 16;
      var m = { t: 4, r: 52, b: 26, l: small ? 96 : 150 }, iw = Wd - m.l - m.r, H = m.t + m.b + list.length * rowH;
      var xt = ticks(0, Math.max.apply(null, list.map(function (r) { return Math.max(r.eu ? r.eu.share : 0, r.us ? r.us.share : 0); })), 4), xmax = xt[xt.length - 1];
      var svg = el('svg', { viewBox: '0 0 ' + Wd + ' ' + H, role: 'img', 'aria-label': 'Share of uranium deliveries by origin country, EU utilities and U.S. reactor operators' });
      box.insertBefore(svg, box.firstChild);
      var g = el('g', { transform: 'translate(' + m.l + ',' + m.t + ')' }, svg), ih = list.length * rowH;
      xt.forEach(function (v, i) {
        var x = v / xmax * iw;
        el('line', { x1: x, x2: x, y1: 0, y2: ih, stroke: i === 0 ? color('--axis') : color('--grid') }, g);
        el('text', { x: x, y: ih + 18, 'text-anchor': i === 0 ? 'start' : 'middle' }, g).textContent = v + (i === xt.length - 1 ? ' %' : '');
      });
      list.forEach(function (r, k) {
        var y = k * rowH + 6;
        el('text', { x: -10, y: y + bh + 5, 'text-anchor': 'end', class: 'lbl' }, g).textContent = r.name;
        [['eu', C.eu], ['us', C.u]].forEach(function (p, j) {
          var d = r[p[0]], yy = y + j * (bh + gap);
          if (d) {
            var w = Math.max(d.share / xmax * iw, 1), rr = Math.min(4, w, bh / 2);
            el('path', { d: 'M0,' + yy + 'H' + (w - rr) + 'Q' + w + ',' + yy + ' ' + w + ',' + (yy + rr) + 'V' + (yy + bh - rr) + 'Q' + w + ',' + (yy + bh) + ' ' + (w - rr) + ',' + (yy + bh) + 'H0Z', fill: p[1] }, g);
            el('text', { x: w + 6, y: yy + bh - 2 }, g).textContent = nf1.format(d.share) + ' %';
          } else if (p[0] === 'us' && r.usW) {
            el('text', { x: 4, y: yy + bh - 2 }, g).textContent = 'withheld';
          }
        });
        var hit = el('rect', { x: -m.l, y: k * rowH, width: Wd, height: rowH, fill: 'transparent' }, g);
        function show(ev) {
          var b = box.getBoundingClientRect();
          var eu = r.eu ? nf1.format(r.eu.share) + ' % · ' + nf0.format(r.eu.tu) + ' tU' + (r.eu.change != null && !r.other ? ' · ' + delta(r.eu.change) + ' y/y' : '') : '–';
          var usv = r.us ? nf1.format(r.us.share) + ' % · ' + nf1.format(r.us.klb / 1000) + ' M lb' + (r.us.price ? ' · $' + nf2.format(r.us.price) + '/lb' : '') : (r.usW ? 'withheld by EIA' : '–');
          tip.show('<b>' + r.name + '</b>' + row(C.eu, 'EU ' + oy, eu) + row(C.u, 'U.S. ' + usY, usv),
            (ev.touches ? ev.touches[0].clientX : ev.clientX) - b.left, (ev.touches ? ev.touches[0].clientY : ev.clientY) - b.top);
        }
        hit.addEventListener('mousemove', show);
        hit.addEventListener('touchstart', show, { passive: true });
        hit.addEventListener('mouseleave', tip.hide);
      });
    }
    draw();
    onWidth(draw);
  }

  // ---------------- BESS summary ----------------
  function renderBess(S) {
    var t = S.total_mw, gw = function (mw) { return nf1.format(mw / 1000) + ' GW'; };
    $('bess-tiles').innerHTML =
      tile('Operational', gw(t.operational), 'US, UK, Germany and Australia') +
      tile('Under construction', gw(t.construction), 'Projects being built') +
      tile('Consented & in planning', gw(t.consented + t.planning), 'Approved or seeking approval') +
      tile('Projects tracked', nf0.format(S.projects), 'Searchable project database');
  }

  // ---------------- EU crude oil import prices (Eurostat) ----------------
  function renderImports(E, O) {
    var I = E.import_prices, eu = I.eu;
    var brent = {}; if (O) O.series.brent.monthly.forEach(function (d) { brent[d[0]] = d[1]; });
    var last = eu[eu.length - 1], ya = eu.filter(function (d) { return d[0] === (+last[0].slice(0, 4) - 1) + last[0].slice(4); })[0];
    var b = brent[last[0]];
    $('imp-tiles').innerHTML =
      tile('EU import price, ' + fmtDate(last[0]), CUR.s + nf2.format(last[1]), 'per barrel, CIF' + (ya ? ' · ' + delta(pct(last[1], ya[1])) + ' 1Y' : '')) +
      (!O ? '' : tile('Brent, same month', b != null ? CUR.s + nf2.format(b) : '–', 'Monthly average spot price') +
      tile('Import price vs Brent', b != null ? (last[1] >= b ? '+' + CUR.s : '−' + CUR.s) + nf2.format(Math.abs(last[1] - b)) : '–', 'Per barrel')) +
      tile('Countries reporting', String(Object.keys(I.countries).length), 'Published values for ' + fmtDate(last[0]));
    $('imp-legend').innerHTML = !O ? '' : '<span><i style="background:' + C.eu + '"></i>EU import price</span><span><i style="background:' + C.brent + '"></i>Brent spot</span>';
    var box = $('imp-chart'), tip = tooltip(box), range = '5y';
    function draw() {
      box.querySelectorAll('svg').forEach(function (n) { n.remove(); });
      var s1 = eu.slice(range === '5y' ? -60 : 0);
      var first = s1[0][0], lastM = s1[s1.length - 1][0];
      var s2 = !O ? [] : O.series.brent.monthly.filter(function (d) { return d[0] >= first && d[0] <= lastM; });
      var Wd = box.clientWidth, H = Wd < 600 ? 250 : 320, m = { t: 14, r: Wd < 600 ? 44 : 96, b: 28, l: 44 };
      var iw = Wd - m.l - m.r, ih = H - m.t - m.b;
      var all = s1.concat(s2).map(function (d) { return d[1]; });
      var vmin = Math.min.apply(null, all), vmax = Math.max.apply(null, all);
      var yt = ticks(Math.max(0, vmin - (vmax - vmin) * 0.08), vmax + (vmax - vmin) * 0.05, 4), y0 = yt[0], y1 = yt[yt.length - 1];
      var t0 = +parseDate(first), t1 = +parseDate(lastM);  // numbers, so t0 + x stays numeric
      var X = function (s) { return (parseDate(s) - t0) / (t1 - t0) * iw; };
      var Y = function (v) { return ih - (v - y0) / (y1 - y0) * ih; };
      var svg = el('svg', { viewBox: '0 0 ' + Wd + ' ' + H, role: 'img', 'aria-label': 'EU crude oil import price' + (O ? ' compared with Brent, ' : ', ') + CUR.code + ' per barrel' });
      box.insertBefore(svg, box.firstChild);
      var g = el('g', { transform: 'translate(' + m.l + ',' + m.t + ')' }, svg);
      yt.forEach(function (v, i) {
        el('line', { x1: 0, x2: iw, y1: Y(v), y2: Y(v), stroke: i === 0 ? color('--axis') : color('--grid') }, g);
        el('text', { x: -8, y: Y(v) + 4, 'text-anchor': 'end' }, g).textContent = (i === yt.length - 1 ? CUR.s : '') + v;
      });
      var step = range === '5y' ? 1 : (Wd < 600 ? 5 : 3);
      for (var yr = Math.ceil(+first.slice(0, 4) / step) * step; yr <= +lastM.slice(0, 4); yr += step) {
        var xx = (Date.UTC(yr, 0, 1) - t0) / (t1 - t0) * iw;
        if (xx >= 0) el('text', { x: xx, y: ih + 18, 'text-anchor': 'middle' }, g).textContent = yr;
      }
      [[s2, C.brent], [s1, C.eu]].forEach(function (p) {
        el('path', { d: p[0].map(function (d, i) { return (i ? 'L' : 'M') + X(d[0]).toFixed(1) + ',' + Y(d[1]).toFixed(1); }).join(''), fill: 'none', stroke: p[1], 'stroke-width': 2, 'stroke-linejoin': 'round' }, g);
      });
      if (Wd >= 600) {
        var le = s1[s1.length - 1], lb = s2[s2.length - 1], ye = Y(le[1]), yb = lb ? Y(lb[1]) : null;
        if (yb != null && Math.abs(ye - yb) < 14) { if (ye < yb) { ye -= 7; yb += 7; } else { ye += 7; yb -= 7; } }
        el('text', { x: iw + 6, y: ye + 4, class: 'lbl' }, g).textContent = 'EU import';
        if (yb != null) el('text', { x: iw + 6, y: yb + 4, class: 'lbl' }, g).textContent = 'Brent';
      }
      var cross = el('line', { y1: 0, y2: ih, stroke: color('--axis'), opacity: 0 }, g);
      var de = el('circle', { r: 4, fill: C.eu, stroke: '#fff', 'stroke-width': 2, opacity: 0 }, g);
      var db = el('circle', { r: 4, fill: C.brent, stroke: '#fff', 'stroke-width': 2, opacity: 0 }, g);
      var hit = el('rect', { width: iw, height: ih, fill: 'transparent' }, g);
      function move(ev) {
        var r = svg.getBoundingClientRect(), cx = ev.touches ? ev.touches[0].clientX : ev.clientX;
        var px = (cx - r.left) * (Wd / r.width) - m.l, t = t0 + px / iw * (t1 - t0), best = s1[0];
        s1.forEach(function (d) { if (Math.abs(parseDate(d[0]) - t) < Math.abs(parseDate(best[0]) - t)) best = d; });
        var bx = X(best[0]), bv = brent[best[0]];
        cross.setAttribute('x1', bx); cross.setAttribute('x2', bx); cross.setAttribute('opacity', 1);
        de.setAttribute('cx', bx); de.setAttribute('cy', Y(best[1])); de.setAttribute('opacity', 1);
        if (bv != null) { db.setAttribute('cx', bx); db.setAttribute('cy', Y(bv)); db.setAttribute('opacity', 1); } else db.setAttribute('opacity', 0);
        var bb = box.getBoundingClientRect();
        tip.show('<b>' + fmtDate(best[0]) + '</b>' + row(C.eu, 'EU import', CUR.s + nf2.format(best[1])) + (O ? row(C.brent, 'Brent', bv != null ? CUR.s + nf2.format(bv) : '–') : ''),
          (bx + m.l) * (r.width / Wd) + r.left - bb.left, (ev.touches ? ev.touches[0].clientY : ev.clientY) - bb.top);
      }
      hit.addEventListener('mousemove', move);
      hit.addEventListener('touchstart', move, { passive: true });
      hit.addEventListener('touchmove', move, { passive: true });
      hit.addEventListener('mouseleave', function () { tip.hide(); [cross, de, db].forEach(function (n) { n.setAttribute('opacity', 0); }); });
    }
    document.querySelectorAll('#imp-range button').forEach(function (bt) {
      bt.addEventListener('click', function () {
        range = bt.dataset.r;
        document.querySelectorAll('#imp-range button').forEach(function (x) { x.setAttribute('aria-pressed', x === bt); });
        draw();
      });
    });
    draw();
    onWidth(draw);
    var cs = Object.keys(I.countries).map(function (k) { return I.countries[k]; }).sort(function (a, b) { return b.price - a.price; });
    $('imp-ctitle').textContent = 'By importing country, ' + fmtDate(I.latest);
    $('imp-table').innerHTML = '<thead><tr><th scope="col">Country</th><th scope="col">Price (' + CUR.code + '/bbl)</th><th scope="col">Year earlier</th><th scope="col">Change</th><th scope="col" class="hide-sm">Volume (million bbl)</th></tr></thead><tbody>' +
      cs.map(function (c) {
        return '<tr><td>' + c.name + '</td><td>' + nf2.format(c.price) + '</td><td>' + (c.price_year_ago != null ? nf2.format(c.price_year_ago) : '–') + '</td><td>' +
          (c.price_year_ago != null ? delta(pct(c.price, c.price_year_ago)) : '–') + '</td><td class="hide-sm">' + (c.volume_kbbl != null ? nf1.format(c.volume_kbbl / 1000) : '–') + '</td></tr>';
      }).join('') + '</tbody>';
    $('imp-note').textContent = I.note;
  }

  // ---------------- Energy import dependency (Eurostat) ----------------
  function renderDependency(E) {
    var D = E.dependency, years = D.years, li = years.length - 1, fuel = 'TOTAL';
    function v(f, g, i) { return D.values[f][g][i]; }
    function lastIdx(f, g) { for (var i = li; i >= 0; i--) if (v(f, g, i) != null) return i; return -1; }
    var fi = lastIdx('TOTAL', 'EU27_2020');
    $('dep-tiles').innerHTML =
      tile('EU-27, all energy ' + years[fi], nf1.format(v('TOTAL', 'EU27_2020', fi)) + ' %', 'of energy needs met by net imports') +
      tile('EU-27, crude oil', nf1.format(v('O4100_TOT', 'EU27_2020', fi)) + ' %', 'Import dependency ' + years[fi]) +
      tile('EU-27, natural gas', nf1.format(v('G3000', 'EU27_2020', fi)) + ' %', 'Import dependency ' + years[fi]) +
      tile('Finland, all energy', v('TOTAL', 'FI', fi) != null ? nf1.format(v('TOTAL', 'FI', fi)) + ' %' : '–', 'EU-27 average ' + nf1.format(v('TOTAL', 'EU27_2020', fi)) + ' %');
    $('dep-fuel').innerHTML = Object.keys(D.fuels).map(function (f, i) {
      return '<button type="button" data-f="' + f + '" aria-pressed="' + (i === 0) + '">' + D.fuels[f] + '</button>';
    }).join('');
    $('dep-legend').innerHTML = '<span><i style="background:' + C.depEu + '"></i>EU-27 average</span><span><i style="background:' + C.dep + '"></i>Member state</span>';
    var box = $('dep-chart'), tip = tooltip(box);
    function draw() {
      box.querySelectorAll('svg').forEach(function (n) { n.remove(); });
      var rows = Object.keys(D.names).map(function (g) {
        var i = lastIdx(fuel, g);
        return { g: g, name: D.names[g], i: i, val: i >= 0 && years[i] === years[fi] ? v(fuel, g, i) : null, past: v(fuel, g, Math.max(0, fi - 10)) };
      }).filter(function (r) { return r.val != null && !(fuel !== 'TOTAL' && r.val === 0); }).sort(function (a, b) { return b.val - a.val; });
      var hidden = Object.keys(D.names).length - rows.length;
      $('dep-note').textContent = hidden ? hidden + ' countries with no ' + D.fuels[fuel].toLowerCase() + ' imports or consumption, or no data, are not shown.' : '';
      var Wd = box.clientWidth, narrow = Wd < 600, rh = narrow ? 22 : 24, gap = 6;
      var m = { t: 8, r: 56, b: 28, l: narrow ? 92 : 130 }, iw = Wd - m.l - m.r, ih = rows.length * (rh + gap);
      var H = ih + m.t + m.b;
      var vmin = Math.min(0, Math.min.apply(null, rows.map(function (r) { return r.val; })));
      var vmax = Math.max(100, Math.max.apply(null, rows.map(function (r) { return r.val; })));
      var xt = ticks(vmin, vmax, narrow ? 3 : 5), x0 = xt[0], x1 = xt[xt.length - 1];
      var X = function (val) { return (val - x0) / (x1 - x0) * iw; };
      var svg = el('svg', { viewBox: '0 0 ' + Wd + ' ' + H, role: 'img', 'aria-label': 'Energy import dependency by EU country, ' + D.fuels[fuel] + ', ' + years[fi] });
      box.insertBefore(svg, box.firstChild);
      var g = el('g', { transform: 'translate(' + m.l + ',' + m.t + ')' }, svg);
      xt.forEach(function (t) {
        el('line', { x1: X(t), x2: X(t), y1: 0, y2: ih, stroke: t === 0 ? color('--axis') : color('--grid') }, g);
        el('text', { x: X(t), y: ih + 18, 'text-anchor': 'middle' }, g).textContent = t + (t === x1 ? ' %' : '');
      });
      rows.forEach(function (r, k) {
        var y = k * (rh + gap), a = X(Math.min(0, r.val)), b = X(Math.max(0, r.val)), w = Math.max(1, b - a), isEu = r.g === 'EU27_2020';
        var rr = Math.min(4, w / 2), pos = r.val >= 0;
        var d = pos ? 'M' + a + ',' + y + 'H' + (b - rr) + 'Q' + b + ',' + y + ' ' + b + ',' + (y + rr) + 'V' + (y + rh - rr) + 'Q' + b + ',' + (y + rh) + ' ' + (b - rr) + ',' + (y + rh) + 'H' + a + 'Z'
                    : 'M' + b + ',' + y + 'H' + (a + rr) + 'Q' + a + ',' + y + ' ' + a + ',' + (y + rr) + 'V' + (y + rh - rr) + 'Q' + a + ',' + (y + rh) + ' ' + (a + rr) + ',' + (y + rh) + 'H' + b + 'Z';
        el('path', { d: d, fill: isEu ? C.depEu : C.dep }, g);
        var lab = el('text', { x: -8, y: y + rh / 2 + 4, 'text-anchor': 'end' }, g); lab.textContent = r.name;
        if (isEu || r.g === 'FI') lab.setAttribute('class', 'lbl');
        el('text', { x: (pos ? b : X(0)) + 6, y: y + rh / 2 + 4, class: isEu ? 'lbl' : '' }, g).textContent = nf1.format(r.val) + ' %';
        var hit = el('rect', { x: -m.l, y: y - gap / 2, width: Wd, height: rh + gap, fill: 'transparent' }, g);
        function show(ev) {
          var bb = box.getBoundingClientRect(), pi = Math.max(0, fi - 10);
          tip.show('<b>' + r.name + '</b>' + row(isEu ? C.depEu : C.dep, D.fuels[fuel] + ', ' + years[fi], nf1.format(r.val) + ' %') +
            row('transparent', years[pi], r.past != null ? nf1.format(r.past) + ' %' : '–') +
            (isEu ? '' : row('transparent', 'EU-27 ' + years[fi], nf1.format(v(fuel, 'EU27_2020', fi)) + ' %')),
            (ev.touches ? ev.touches[0].clientX : ev.clientX) - bb.left, (ev.touches ? ev.touches[0].clientY : ev.clientY) - bb.top);
        }
        hit.addEventListener('mousemove', show);
        hit.addEventListener('touchstart', show, { passive: true });
        hit.addEventListener('mouseleave', tip.hide);
      });
    }
    document.querySelectorAll('#dep-fuel button').forEach(function (bt) {
      bt.addEventListener('click', function () {
        fuel = bt.dataset.f;
        document.querySelectorAll('#dep-fuel button').forEach(function (x) { x.setAttribute('aria-pressed', x === bt); });
        draw();
      });
    });
    draw();
    onWidth(draw);
  }

  var HEL = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Helsinki', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  var HELH = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Helsinki', hour: '2-digit', minute: '2-digit', hour12: false });
  function hel(iso, withDate) { var d = new Date(iso.length === 17 ? iso.replace('Z', ':00Z') : iso); return (withDate ? HEL : HELH).format(d); }

  function hourChart(box, series, unit, label) {
    var tip = tooltip(box);
    function draw() {
      box.querySelectorAll('svg').forEach(function (n) { n.remove(); });
      var all = []; series.forEach(function (s) { s.pts.forEach(function (p) { all.push(p); }); });
      if (all.length < 2) { box.innerHTML = '<p class="src">No data for the last 48 hours yet.</p>'; return; }
      var T = function (s) { return Date.parse(s.length === 17 ? s.replace('Z', ':00Z') : s); };
      var Wd = box.clientWidth, H = Wd < 600 ? 200 : 240, m = { t: 12, r: 12, b: 28, l: 56 };
      var iw = Wd - m.l - m.r, ih = H - m.t - m.b, vals = all.map(function (p) { return p[1]; });
      var vmin = Math.min.apply(null, vals), vmax = Math.max.apply(null, vals), pad = (vmax - vmin) * 0.08 || 1;
      var yt = ticks(vmin >= 0 ? 0 : vmin - pad, vmax + pad, 4), y0 = yt[0], y1 = yt[yt.length - 1];
      var t0 = Math.min.apply(null, all.map(function (p) { return T(p[0]); })), t1 = Math.max.apply(null, all.map(function (p) { return T(p[0]); }));
      var X = function (t) { return (t - t0) / (t1 - t0) * iw; }, Y = function (v) { return ih - (v - y0) / (y1 - y0) * ih; };
      var svg = el('svg', { viewBox: '0 0 ' + Wd + ' ' + H, role: 'img', 'aria-label': label });
      box.insertBefore(svg, box.firstChild);
      var g = el('g', { transform: 'translate(' + m.l + ',' + m.t + ')' }, svg);
      yt.forEach(function (v, i) {
        el('line', { x1: 0, x2: iw, y1: Y(v), y2: Y(v), stroke: v === 0 ? color('--axis') : color('--grid') }, g);
        el('text', { x: -8, y: Y(v) + 4, 'text-anchor': 'end' }, g).textContent = nf0.format(v) + (i === yt.length - 1 && unit.length <= 3 ? ' ' + unit : '');
      });
      var stepH = Wd < 600 ? 12 : 6;
      for (var t = Math.ceil(t0 / 36e5) * 36e5; t <= t1; t += 36e5) {
        var hh = +HELH.format(new Date(t)).slice(0, 2);
        if (hh % stepH === 0) el('text', { x: X(t), y: ih + 18, 'text-anchor': 'middle' }, g).textContent = hh === 0 ? HEL.format(new Date(t)).split(',')[0] : HELH.format(new Date(t));
      }
      series.forEach(function (s) {
        if (s.pts.length) el('path', { d: s.pts.map(function (p, i) { return (i ? 'L' : 'M') + X(T(p[0])).toFixed(1) + ',' + Y(p[1]).toFixed(1); }).join(''), fill: 'none', stroke: s.col, 'stroke-width': 2, 'stroke-linejoin': 'round' }, g);
      });
      var cross = el('line', { y1: 0, y2: ih, stroke: color('--axis'), opacity: 0 }, g);
      var hit = el('rect', { width: iw, height: ih, fill: 'transparent' }, g);
      function move(ev) {
        var r = svg.getBoundingClientRect(), cx = ev.touches ? ev.touches[0].clientX : ev.clientX;
        var t = t0 + ((cx - r.left) * (Wd / r.width) - m.l) / iw * (t1 - t0), hour = Math.round(t / 36e5) * 36e5;
        var html = '<b>' + HEL.format(new Date(hour)) + '</b>';
        series.forEach(function (s) {
          var p = s.pts.filter(function (q) { return T(q[0]) === hour; })[0];
          html += row(s.col, s.name, p ? nf1.format(p[1]) + ' ' + unit : '–');
        });
        cross.setAttribute('x1', X(hour)); cross.setAttribute('x2', X(hour)); cross.setAttribute('opacity', 1);
        var bb = box.getBoundingClientRect();
        tip.show(html, (X(hour) + m.l) * (r.width / Wd) + r.left - bb.left, (ev.touches ? ev.touches[0].clientY : ev.clientY) - bb.top);
      }
      hit.addEventListener('mousemove', move);
      hit.addEventListener('touchstart', move, { passive: true });
      hit.addEventListener('touchmove', move, { passive: true });
      hit.addEventListener('mouseleave', function () { tip.hide(); cross.setAttribute('opacity', 0); });
    }
    draw();
    onWidth(draw);
  }

  // ---------------- Finland: Fingrid (CC BY 4.0) ----------------
  function renderFingrid(F) {
    var S = F.series || {}, body = $('fi-body');
    if (!S.capacity && !S.discharge && !S.imbalance) return;
    var full = function (a) { return (a || []).filter(function (d) { return d.hours == null || d.hours >= 23; }); };
    var dis = full(S.discharge), chg = full(S.charge), cap = S.capacity || [], imb = (S.imbalance || []).filter(function (d) { return d.n >= 90; });
    var lastCap = cap[cap.length - 1], lastDis = dis[dis.length - 1], lastImb = imb[imb.length - 1];
    var chgBy = {}; chg.forEach(function (d) { chgBy[d.d] = d; });
    body.innerHTML = '<div class="tiles" id="fi-tiles"></div>' +
      '<div class="chart-controls"><div class="seg" id="fi-range" role="group" aria-label="Time range"><button type="button" data-r="90" aria-pressed="true">90 days</button><button type="button" data-r="all" aria-pressed="false">All</button></div>' +
      '<div class="legend"><span><i style="background:' + C.wti + '"></i>Discharged</span><span><i style="background:' + C.brent + '"></i>Charged</span></div></div>' +
      '<div class="chart" id="fi-bess"></div>' +
      '<h4 class="minor">Last 48 hours, hourly averages (Finnish time)</h4>' +
      '<div class="legend" style="margin-bottom:8px"><span><i style="background:' + C.wti + '"></i>Discharging, MW</span><span><i style="background:' + C.brent + '"></i>Charging, MW</span></div>' +
      '<div class="chart" id="fi-48"></div><h4 class="minor">Imbalance price, last 48 hours, EUR/MWh</h4><div class="chart" id="fi-48p"></div>' +
      '<h4 class="minor">Installed battery storage capacity, MW</h4><div class="chart" id="fi-cap"></div>' +
      '<h4 class="minor">Imbalance price, daily average, EUR/MWh</h4><div class="chart" id="fi-imb"></div>';
    $('fi-tiles').innerHTML =
      tile('Installed BESS capacity', lastCap ? nf0.format(lastCap.mw) + ' MW' : '–', lastCap ? fmtDate(lastCap.d) + (cap.length > 1 ? ' · ' + delta(pct(lastCap.mw, cap[0].mw)) + ' since ' + fmtDate(cap[0].d) : '') : '') +
      tile('Discharged', lastDis ? nf0.format(lastDis.mwh) + ' MWh' : '–', lastDis ? fmtDate(lastDis.d) + ' · peak ' + nf0.format(lastDis.max_mw) + ' MW' : '') +
      tile('Charged', lastDis && chgBy[lastDis.d] ? nf0.format(chgBy[lastDis.d].mwh) + ' MWh' : '–', lastDis ? fmtDate(lastDis.d) : '') +
      tile('Imbalance price', lastImb ? eur(lastImb.avg) : '–', lastImb ? fmtDate(lastImb.d) + ' daily average, per MWh' : '');
    if (F.generated) $('fi-updated').textContent = 'Updated hourly · latest update ' + hel(F.generated, true);
    var R = F.recent || {};
    hourChart($('fi-48'), [{ name: 'Discharging', col: C.wti, pts: R.discharge || [] }, { name: 'Charging', col: C.brent, pts: R.charge || [] }], 'MW', 'Battery storage charging and discharging power in Finland, last 48 hours');
    hourChart($('fi-48p'), [{ name: 'Imbalance price', col: C.eu, pts: R.imbalance || [] }], '€/MWh', 'Imbalance price in Finland, last 48 hours');
    $('fi-ids').textContent = Object.keys(F.datasets).map(function (k) { return F.datasets[k].id; }).join(', ');
    $('fi-src').hidden = false;

    var range = '90';
    var bbox = $('fi-bess'), btip = tooltip(bbox);
    function drawBess() {
      bbox.querySelectorAll('svg').forEach(function (n) { n.remove(); });
      var days = dis.slice(range === '90' ? -90 : 0);
      if (!days.length) return;
      var Wd = bbox.clientWidth, H = Wd < 600 ? 240 : 300, m = { t: 12, r: 12, b: 28, l: 56 };
      var iw = Wd - m.l - m.r, ih = H - m.t - m.b;
      var up = Math.max.apply(null, days.map(function (d) { return d.mwh; }));
      var dn = Math.max.apply(null, days.map(function (d) { return chgBy[d.d] ? chgBy[d.d].mwh : 0; }));
      var yt = ticks(-dn, up, 4), y0 = yt[0], y1 = yt[yt.length - 1];
      var Y = function (v) { return ih - (v - y0) / (y1 - y0) * ih; };
      var svg = el('svg', { viewBox: '0 0 ' + Wd + ' ' + H, role: 'img', 'aria-label': 'Daily energy discharged and charged by battery storage in Finland, MWh' });
      bbox.insertBefore(svg, bbox.firstChild);
      var g = el('g', { transform: 'translate(' + m.l + ',' + m.t + ')' }, svg);
      yt.forEach(function (v, i) {
        el('line', { x1: 0, x2: iw, y1: Y(v), y2: Y(v), stroke: v === 0 ? color('--axis') : color('--grid') }, g);
        el('text', { x: -8, y: Y(v) + 4, 'text-anchor': 'end' }, g).textContent = nf0.format(Math.abs(v)) + (i === yt.length - 1 ? ' MWh' : '');
      });
      var step = iw / days.length, bw = Math.max(1, step - (step > 4 ? 2 : 0.5));
      var lastMonth = '';
      days.forEach(function (d, i) {
        var x = i * step + (step - bw) / 2, c = chgBy[d.d];
        el('rect', { x: x, y: Y(d.mwh), width: bw, height: Math.max(0, Y(0) - Y(d.mwh)), fill: C.wti }, g);
        if (c) el('rect', { x: x, y: Y(0), width: bw, height: Math.max(0, Y(-c.mwh) - Y(0)), fill: C.brent }, g);
        var mo = d.d.slice(0, 7);
        if (mo !== lastMonth && +d.d.slice(8) <= 7) {
          lastMonth = mo;
          var mi = +mo.slice(5) - 1, every = range === '90' ? 1 : (Wd < 600 ? 3 : 2);
          if (mi % every === 0) el('text', { x: x, y: ih + 18, 'text-anchor': 'start' }, g).textContent = MON[mi] + (mi === 0 ? ' ' + mo.slice(0, 4) : '');
        }
        var hit = el('rect', { x: i * step, y: 0, width: step, height: ih, fill: 'transparent' }, g);
        function show(ev) {
          var bb = bbox.getBoundingClientRect();
          btip.show('<b>' + fmtDate(d.d) + '</b>' + row(C.wti, 'Discharged', nf0.format(d.mwh) + ' MWh') + row(C.brent, 'Charged', c ? nf0.format(c.mwh) + ' MWh' : '–') +
            row('transparent', 'Peak discharge', nf0.format(d.max_mw) + ' MW'), (ev.touches ? ev.touches[0].clientX : ev.clientX) - bb.left, (ev.touches ? ev.touches[0].clientY : ev.clientY) - bb.top);
        }
        hit.addEventListener('mousemove', show);
        hit.addEventListener('touchstart', show, { passive: true });
        hit.addEventListener('mouseleave', btip.hide);
      });
    }
    function lineChart(box, pts, col, label, fmt) {
      var tip = tooltip(box);
      function draw() {
        box.querySelectorAll('svg').forEach(function (n) { n.remove(); });
        if (pts.length < 2) return;
        var Wd = box.clientWidth, H = Wd < 600 ? 200 : 240, m = { t: 12, r: 12, b: 28, l: 56 };
        var iw = Wd - m.l - m.r, ih = H - m.t - m.b, vals = pts.map(function (p) { return p[1]; });
        var vmin = Math.min.apply(null, vals), vmax = Math.max.apply(null, vals), pad = (vmax - vmin) * 0.08 || 1;
        var yt = ticks(vmin >= 0 ? 0 : vmin - pad, vmax + pad, 4), y0 = yt[0], y1 = yt[yt.length - 1];
        var t0 = +parseDate(pts[0][0]), t1 = +parseDate(pts[pts.length - 1][0]);
        var X = function (s) { return (parseDate(s) - t0) / (t1 - t0) * iw; }, Y = function (v) { return ih - (v - y0) / (y1 - y0) * ih; };
        var svg = el('svg', { viewBox: '0 0 ' + Wd + ' ' + H, role: 'img', 'aria-label': label });
        box.insertBefore(svg, box.firstChild);
        var g = el('g', { transform: 'translate(' + m.l + ',' + m.t + ')' }, svg);
        yt.forEach(function (v) {
          el('line', { x1: 0, x2: iw, y1: Y(v), y2: Y(v), stroke: v === 0 ? color('--axis') : color('--grid') }, g);
          el('text', { x: -8, y: Y(v) + 4, 'text-anchor': 'end' }, g).textContent = nf0.format(v);
        });
        var span = (t1 - t0) / 864e5, every = span > 200 ? (Wd < 600 ? 3 : 2) : 1;
        for (var d = new Date(Date.UTC(new Date(t0).getUTCFullYear(), new Date(t0).getUTCMonth() + 1, 1)); d <= t1; d.setUTCMonth(d.getUTCMonth() + every)) {
          el('text', { x: (d - t0) / (t1 - t0) * iw, y: ih + 18, 'text-anchor': 'middle' }, g).textContent = MON[d.getUTCMonth()] + (d.getUTCMonth() === 0 ? ' ' + d.getUTCFullYear() : '');
        }
        el('path', { d: pts.map(function (p, i) { return (i ? 'L' : 'M') + X(p[0]).toFixed(1) + ',' + Y(p[1]).toFixed(1); }).join(''), fill: 'none', stroke: col, 'stroke-width': 2, 'stroke-linejoin': 'round' }, g);
        var dot = el('circle', { r: 4, fill: col, stroke: '#fff', 'stroke-width': 2, opacity: 0 }, g);
        var hit = el('rect', { width: iw, height: ih, fill: 'transparent' }, g);
        function move(ev) {
          var r = svg.getBoundingClientRect(), cx = ev.touches ? ev.touches[0].clientX : ev.clientX;
          var t = t0 + ((cx - r.left) * (Wd / r.width) - m.l) / iw * (t1 - t0), best = pts[0];
          pts.forEach(function (p) { if (Math.abs(parseDate(p[0]) - t) < Math.abs(parseDate(best[0]) - t)) best = p; });
          dot.setAttribute('cx', X(best[0])); dot.setAttribute('cy', Y(best[1])); dot.setAttribute('opacity', 1);
          var bb = box.getBoundingClientRect();
          tip.show('<b>' + fmtDate(best[0]) + '</b>' + fmt(best), (X(best[0]) + m.l) * (r.width / Wd) + r.left - bb.left, (ev.touches ? ev.touches[0].clientY : ev.clientY) - bb.top);
        }
        hit.addEventListener('mousemove', move);
        hit.addEventListener('touchstart', move, { passive: true });
        hit.addEventListener('mouseleave', function () { tip.hide(); dot.setAttribute('opacity', 0); });
      }
      draw();
      onWidth(draw);
    }
    document.querySelectorAll('#fi-range button').forEach(function (bt) {
      bt.addEventListener('click', function () {
        range = bt.dataset.r;
        document.querySelectorAll('#fi-range button').forEach(function (x) { x.setAttribute('aria-pressed', x === bt); });
        drawBess();
      });
    });
    drawBess();
    onWidth(drawBess);
    lineChart($('fi-cap'), cap.map(function (d) { return [d.d, d.mw]; }), C.wti, 'Installed battery storage capacity in Finland, MW',
      function (p) { return row(C.wti, 'Capacity', nf0.format(p[1]) + ' MW'); });
    var imbBy = {}; imb.forEach(function (d) { imbBy[d.d] = d; });
    lineChart($('fi-imb'), imb.map(function (d) { return [d.d, d.avg]; }), C.eu, 'Daily average imbalance price in Finland, EUR per MWh',
      function (p) { var d = imbBy[p[0]]; return row(C.eu, 'Average', eur(d.avg)) + row('transparent', 'Lowest', eur(d.min)) + row('transparent', 'Highest', eur(d.max)); });
  }

  function load(url) { return fetch(url, { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error(url); return r.json(); }); }
  var fxP = load('data/markets/fx.json').catch(function () { return null; });
  fxP.then(function (FX) {
    if (!FX && CUR.code === 'EUR') CUR = { code: 'USD', s: '$' };  // no rates: fall back to dollars
    setupCurrency(FX);
    var T = FX && CUR.code === 'EUR' ? fxTools(FX) : null;
    // spot prices are shown only if the page has the oil section
    var oilP = $('oil-chart') ? load('data/markets/oil.json') : Promise.resolve(null);
    if ($('oil-chart')) oilP.then(function (O) { renderOil(T ? toEurOil(O, T) : O); })
      .catch(function () { $('oil-tiles').innerHTML = '<p class="empty">Oil data could not be loaded.</p>'; });
    load('data/markets/uranium.json').then(function (U) { renderUranium(T ? toEurUranium(U, T) : U); renderUraniumMore(U, T); })
      .catch(function () { $('u-tiles').innerHTML = '<p class="empty">Uranium data could not be loaded.</p>'; });
    Promise.all([load('data/markets/eurostat.json'), oilP]).then(function (r) {
      renderImports(T ? toEurImports(r[0], T) : r[0], T && r[1] ? toEurOil(r[1], T) : r[1]); renderDependency(r[0]);
    }).catch(function (e) { console.error(e); $('imp-tiles').innerHTML = '<p class="empty">Eurostat data could not be loaded.</p>'; });
  });


  var fgStamp = null;
  function loadFingrid() {
    fetch('data/markets/fingrid.json?t=' + Date.now(), { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('fingrid'); return r.json(); })
      .then(function (F) { if (F.generated !== fgStamp) { if (fgStamp && window.gfiHoldHeight) window.gfiHoldHeight(); fgStamp = F.generated; renderFingrid(F); } })
      .catch(function () { /* no key yet: keep the 'coming soon' note */ });
  }
  loadFingrid();
  setInterval(loadFingrid, 10 * 60 * 1000);  // pick up the hourly update without a page reload
  load('data/bess/summary.json').then(renderBess).catch(function () { $('bess-tiles').innerHTML = ''; });

  // shared chart helpers for power.js
  window.GFIviz = { el: el, debounce: debounce, ticks: ticks, tooltip: tooltip, row: row, tile: tile, color: color,
    nf0: nf0, nf1: nf1, MON: MON, delta: delta, pct: pct, hourChart: hourChart, hel: hel, load: load, onWidth: onWidth };
})();
