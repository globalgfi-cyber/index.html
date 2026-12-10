/* GFI Energy Market Data - electricity: generation mix (Eurostat), Finland by source (Fingrid),
   cross-border flows (ENTSO-E). Uses the chart helpers that markets.js exposes as window.GFIviz. */
(function () {
  'use strict';
  var V = window.GFIviz;
  if (!V) return;
  var el = V.el, ticks = V.ticks, tooltip = V.tooltip, row = V.row, tile = V.tile, color = V.color,
    nf0 = V.nf0, nf1 = V.nf1, MON = V.MON, delta = V.delta, pct = V.pct, debounce = V.debounce;
  var $ = function (id) { return document.getElementById(id); };
  var CAT = [1, 2, 3, 4, 5, 6, 7, 8].map(function (i) { return color('--cat-' + i); });
  var ORDER = ['FI', 'DE', 'FR', 'IT', 'ES', 'PL'];
  // label ink on a coloured fill: white on dark slots, near-black on light ones
  var ink = function (hex) {
    var n = parseInt(hex.slice(1), 16), r = n >> 16, g = n >> 8 & 255, b = n & 255;
    return (0.299 * r + 0.587 * g + 0.114 * b) > 150 ? '#191919' : '#ffffff';
  };
  var pick = function () { try { return localStorage.getItem('gfi-power') || 'FI'; } catch (e) { return 'FI'; } };
  var keep = function (c) { try { localStorage.setItem('gfi-power', c); } catch (e) { } };
  var mlabel = function (m) { return MON[+m.slice(5) - 1] + ' ' + m.slice(0, 4); };
  var pos = function (ev, box) {
    var b = box.getBoundingClientRect(), p = ev.touches ? ev.touches[0] : ev;
    return [p.clientX - b.left, p.clientY - b.top];
  };
  function hover(node, box, tip, html) {
    var show = function (ev) { var p = pos(ev, box); tip.show(html(), p[0], p[1]); };
    node.addEventListener('mousemove', show);
    node.addEventListener('touchstart', show, { passive: true });
    node.addEventListener('mouseleave', tip.hide);
  }
  function segButtons(id, items, current, onPick) {
    var box = $(id);
    box.innerHTML = items.map(function (it) {
      return '<button type="button" data-k="' + it[0] + '" aria-pressed="' + (it[0] === current) + '">' + it[1] + '</button>';
    }).join('');
    box.querySelectorAll('button').forEach(function (b) {
      b.addEventListener('click', function () {
        box.querySelectorAll('button').forEach(function (x) { x.setAttribute('aria-pressed', x === b); });
        onPick(b.dataset.k);
      });
    });
  }
  function legend(id, items) {
    $(id).innerHTML = items.map(function (it) { return '<span><i style="background:' + it[1] + '"></i>' + it[0] + '</span>'; }).join('');
  }

  // ---------------- Generation mix by fuel, monthly (Eurostat nrg_cb_pem) ----------------
  function renderMix(P) {
    var G = P.groups, keys = G.map(function (g) { return g[0]; }), names = {};
    G.forEach(function (g) { names[g[0]] = g[1]; });
    var col = {}; keys.forEach(function (k, i) { col[k] = CAT[i]; });
    var codes = ORDER.filter(function (c) { return P.countries[c]; });
    var cur = codes.indexOf(pick()) >= 0 ? pick() : codes[0], range = '36';
    legend('pm-legend', keys.map(function (k) { return [names[k], col[k]]; }));
    legend('pm-share-legend', keys.map(function (k) { return [names[k], col[k]]; }));

    function last12(c) {  // sums over the latest 12 months
      var X = P.countries[c], n = X.months.length, s = { total: 0 }, i0 = Math.max(0, n - 12);
      keys.forEach(function (k) { s[k] = 0; });
      for (var i = i0; i < n; i++) { s.total += X.total[i] || 0; keys.forEach(function (k) { s[k] += X.groups[k][i] || 0; }); }
      s.from = X.months[i0]; s.to = X.months[n - 1];
      return s;
    }
    function tiles() {
      var X = P.countries[cur], n = X.months.length, m = X.months[n - 1], t = X.total[n - 1];
      var ya = X.months.indexOf((+m.slice(0, 4) - 1) + m.slice(4)), s = last12(cur);
      var sh = function (ks) { return ks.reduce(function (a, k) { return a + s[k]; }, 0) / s.total * 100; };
      var per = mlabel(s.from) + '–' + mlabel(s.to);
      $('pm-tiles').innerHTML =
        tile('Generation, ' + mlabel(m), nf1.format(t / 1000) + ' TWh', ya >= 0 ? delta(pct(t, X.total[ya])) + ' vs ' + mlabel(X.months[ya]) : 'Net generation') +
        tile('Nuclear share', nf1.format(sh(['nuclear'])) + ' %', per) +
        tile('Wind and solar share', nf1.format(sh(['wind', 'solar'])) + ' %', per) +
        tile('Fossil and other share', nf1.format(sh(['gas', 'coal', 'other'])) + ' %', 'Gas, coal, oil and other fuels · ' + per);
    }

    var box = $('pm-chart'), tip = tooltip(box);
    function drawMonthly() {
      tip = tooltip(box);
      box.querySelectorAll('svg').forEach(function (n) { n.remove(); });
      var X = P.countries[cur], i0 = range === 'all' ? 0 : Math.max(0, X.months.length - 36);
      var idx = []; for (var i = i0; i < X.months.length; i++) idx.push(i);
      var Wd = box.clientWidth, H = Wd < 600 ? 260 : 320, m = { t: 12, r: 12, b: 28, l: 52 };
      var iw = Wd - m.l - m.r, ih = H - m.t - m.b;
      var vmax = Math.max.apply(null, idx.map(function (i) { return (X.total[i] || 0) / 1000; }));
      var yt = ticks(0, vmax, 4), y1 = yt[yt.length - 1], Y = function (v) { return ih - v / y1 * ih; };
      var svg = el('svg', { viewBox: '0 0 ' + Wd + ' ' + H, role: 'img', 'aria-label': 'Monthly net electricity generation by fuel, ' + X.name + ', TWh' });
      box.insertBefore(svg, box.firstChild);
      var g = el('g', { transform: 'translate(' + m.l + ',' + m.t + ')' }, svg);
      yt.forEach(function (v, k) {
        el('line', { x1: 0, x2: iw, y1: Y(v), y2: Y(v), stroke: v === 0 ? color('--axis') : color('--grid') }, g);
        el('text', { x: -8, y: Y(v) + 4, 'text-anchor': 'end' }, g).textContent = nf0.format(v) + (k === yt.length - 1 ? ' TWh' : '');
      });
      var step = iw / idx.length, bw = Math.max(1, step - (step > 6 ? 2 : 1));
      idx.forEach(function (i, j) {
        var x = j * step + (step - bw) / 2, acc = 0, mo = X.months[i];
        keys.forEach(function (k) {
          var v = (X.groups[k][i] || 0) / 1000;
          if (v <= 0) return;
          el('rect', { x: x, y: Y(acc + v), width: bw, height: Math.max(0, Y(acc) - Y(acc + v)), fill: col[k] }, g);
          acc += v;
        });
        var mi = +mo.slice(5) - 1, every = idx.length > 60 ? 12 : (Wd < 600 ? 6 : 3);
        if (mi % every === 0) el('text', { x: x + bw / 2, y: ih + 18, 'text-anchor': 'middle' }, g).textContent = mi === 0 || every === 12 ? mo.slice(0, 4) : MON[mi];
        var hit = el('rect', { x: j * step, y: 0, width: step, height: ih, fill: 'transparent' }, g);
        hover(hit, box, tip, function () {
          var t = X.total[i], h = '<b>' + mlabel(mo) + '</b>';
          keys.slice().reverse().forEach(function (k) {
            var v = X.groups[k][i];
            if (v) h += row(col[k], names[k], nf0.format(v) + ' GWh · ' + nf1.format(v / t * 100) + ' %');
          });
          return h + row('transparent', 'Total', nf0.format(t) + ' GWh');
        });
      });
    }

    var sbox = $('pm-share'), stip = tooltip(sbox);
    function drawShare() {
      stip = tooltip(sbox);
      sbox.querySelectorAll('svg').forEach(function (n) { n.remove(); });
      var Wd = sbox.clientWidth, small = Wd < 600, rowH = 34, bh = 22;
      var m = { t: 4, r: 8, b: 24, l: small ? 70 : 90 }, iw = Wd - m.l - m.r, H = m.t + m.b + codes.length * rowH;
      var svg = el('svg', { viewBox: '0 0 ' + Wd + ' ' + H, role: 'img', 'aria-label': 'Share of electricity generation by fuel, last 12 months, by country' });
      sbox.insertBefore(svg, sbox.firstChild);
      var g = el('g', { transform: 'translate(' + m.l + ',' + m.t + ')' }, svg), ih = codes.length * rowH;
      [0, 25, 50, 75, 100].forEach(function (v) {
        el('line', { x1: v / 100 * iw, x2: v / 100 * iw, y1: 0, y2: ih, stroke: color('--grid') }, g);
        el('text', { x: v / 100 * iw, y: ih + 16, 'text-anchor': v === 0 ? 'start' : v === 100 ? 'end' : 'middle' }, g).textContent = v + ' %';
      });
      codes.forEach(function (c, r) {
        var s = last12(c), y = r * rowH + (rowH - bh) / 2, x = 0;
        var lbl = el('text', { x: -10, y: y + bh / 2 + 4, 'text-anchor': 'end', class: 'lbl' }, g);
        lbl.textContent = P.countries[c].name;
        if (c === cur) lbl.setAttribute('font-weight', '600');
        keys.forEach(function (k) {
          var w = s[k] / s.total * iw;
          if (w <= 0) return;
          el('rect', { x: x, y: y, width: Math.max(w - 1, 0.5), height: bh, fill: col[k] }, g);  // 1 px surface gap
          if (w > 34) el('text', { x: x + w / 2, y: y + bh / 2 + 4, 'text-anchor': 'middle', style: 'fill:' + ink(col[k]) + ';font-size:11px' }, g).textContent = nf0.format(s[k] / s.total * 100) + '%';
          x += w;
        });
        var hit = el('rect', { x: -m.l, y: r * rowH, width: Wd, height: rowH, fill: 'transparent' }, g);
        hover(hit, sbox, stip, function () {
          var h = '<b>' + P.countries[c].name + '</b><div class="row"><span>' + mlabel(s.from) + '–' + mlabel(s.to) + '</span><span></span></div>';
          keys.forEach(function (k) { if (s[k]) h += row(col[k], names[k], nf1.format(s[k] / s.total * 100) + ' %'); });
          return h + row('transparent', 'Total', nf1.format(s.total / 1000) + ' TWh');
        });
      });
    }
    function all() { tiles(); drawMonthly(); drawShare(); }
    segButtons('pm-country', codes.map(function (c) { return [c, P.countries[c].name]; }), cur, function (c) { cur = c; keep(c); all(); });
    segButtons('pm-range', [['36', '3 years'], ['all', 'Since ' + P.countries[cur].from.slice(0, 4)]], range, function (r) { range = r; drawMonthly(); });
    $('pm-note').textContent = P.note + ' Italy: complete fuel breakdown from ' + (P.countries.IT ? mlabel(P.countries.IT.from) : '2022') + '.';
    all();
    window.addEventListener('resize', debounce(function () { drawMonthly(); drawShare(); }));
  }

  // ---------------- Finland: production by source, hourly (Fingrid) ----------------
  var FP_SERIES = [['nuclear', 'Nuclear', 0], ['chp_dh', 'District heating CHP', 1], ['wind', 'Wind', 2],
    ['other', 'Other, incl. solar and reserve', 3], ['chp_ind', 'Industrial CHP', 4], ['hydro', 'Hydro', 6]];
  function renderFingridPower(F) {
    var Hh = F.hourly || {};
    if (!Hh.production || !Hh.nuclear) return;
    $('fp-soon').hidden = true; $('fp-body').hidden = false; $('fp-src').hidden = false;
    var T = function (s) { return Date.parse(s.length === 17 ? s.replace('Z', ':00Z') : s); };
    var by = {}; Object.keys(Hh).forEach(function (k) { by[k] = {}; Hh[k].forEach(function (p) { by[k][p[0]] = p[1]; }); });
    var hours = Hh.production.map(function (p) { return p[0]; }).filter(function (h) {
      return ['nuclear', 'hydro', 'wind', 'chp_dh', 'chp_ind'].every(function (k) { return by[k] && by[k][h] != null; });
    });
    var val = function (k, h) {
      if (k === 'other') {
        var known = ['nuclear', 'hydro', 'wind', 'chp_dh', 'chp_ind'].reduce(function (a, q) { return a + by[q][h]; }, 0);
        return Math.max(by.production[h] - known, 0);
      }
      return by[k][h] || 0;
    };
    var L = F.latest || {}, lv = function (k) { return L[k] ? L[k][1] : null; };
    var at = L.production ? V.hel(L.production[0], true) : '';
    var net = lv('consumption') != null && lv('production') != null ? lv('consumption') - lv('production') : null;
    $('fp-tiles').innerHTML =
      tile('Production now', lv('production') != null ? nf0.format(lv('production')) + ' MW' : '–', at) +
      tile('Consumption now', lv('consumption') != null ? nf0.format(lv('consumption')) + ' MW' : '–', at) +
      tile(net == null ? 'Net imports now' : net >= 0 ? 'Net imports now' : 'Net exports now', net == null ? '–' : nf0.format(Math.abs(net)) + ' MW', 'Consumption minus production') +
      tile('Nuclear now', lv('nuclear') != null ? nf0.format(lv('nuclear')) + ' MW' : '–', lv('production') ? nf0.format(lv('nuclear') / lv('production') * 100) + ' % of production' : '');
    $('fp-updated').textContent = 'Updated hourly · latest update ' + V.hel(F.generated, true);
    legend('fp-legend', FP_SERIES.map(function (s) { return [s[1], CAT[s[2]]]; }).concat([['Consumption', color('--text-primary')]]));
    $('fp-ids').textContent = Object.keys(F.datasets).map(function (k) { return F.datasets[k].id; }).join(', ');
    var box = $('fp-chart'), tip;
    function draw() {
      tip = tooltip(box);
      box.querySelectorAll('svg').forEach(function (n) { n.remove(); });
      if (hours.length < 2) return;
      var Wd = box.clientWidth, H = Wd < 600 ? 260 : 320, m = { t: 12, r: 12, b: 28, l: 60 };
      var iw = Wd - m.l - m.r, ih = H - m.t - m.b, t0 = T(hours[0]), t1 = T(hours[hours.length - 1]);
      var top = Math.max.apply(null, hours.map(function (h) { return Math.max(by.production[h], by.consumption ? by.consumption[h] || 0 : 0); }));
      var yt = ticks(0, top, 4), y1 = yt[yt.length - 1];
      var X = function (h) { return (T(h) - t0) / (t1 - t0) * iw; }, Y = function (v) { return ih - v / y1 * ih; };
      var svg = el('svg', { viewBox: '0 0 ' + Wd + ' ' + H, role: 'img', 'aria-label': 'Electricity production by source and consumption in Finland, hourly, last seven days, MW' });
      box.insertBefore(svg, box.firstChild);
      var g = el('g', { transform: 'translate(' + m.l + ',' + m.t + ')' }, svg);
      yt.forEach(function (v, k) {
        el('line', { x1: 0, x2: iw, y1: Y(v), y2: Y(v), stroke: v === 0 ? color('--axis') : color('--grid') }, g);
        el('text', { x: -8, y: Y(v) + 4, 'text-anchor': 'end' }, g).textContent = nf0.format(v) + (k === yt.length - 1 ? ' MW' : '');
      });
      var base = hours.map(function () { return 0; });
      FP_SERIES.forEach(function (s) {
        var upper = hours.map(function (h, i) { return base[i] + val(s[0], h); });
        var d = hours.map(function (h, i) { return (i ? 'L' : 'M') + X(h).toFixed(1) + ',' + Y(upper[i]).toFixed(1); }).join('') +
          hours.slice().reverse().map(function (h, i) { var j = hours.length - 1 - i; return 'L' + X(h).toFixed(1) + ',' + Y(base[j]).toFixed(1); }).join('') + 'Z';
        el('path', { d: d, fill: CAT[s[2]], stroke: color('--surface-1'), 'stroke-width': 0.5 }, g);
        base = upper;
      });
      if (by.consumption) {
        var ch = hours.filter(function (h) { return by.consumption[h] != null; });
        el('path', { d: ch.map(function (h, i) { return (i ? 'L' : 'M') + X(h).toFixed(1) + ',' + Y(by.consumption[h]).toFixed(1); }).join(''), fill: 'none', stroke: color('--text-primary'), 'stroke-width': 2, 'stroke-dasharray': '5 3' }, g);
      }
      var DAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Helsinki', day: 'numeric', month: 'short' });
      var HH = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Helsinki', hour: '2-digit', hour12: false });
      hours.forEach(function (h) {
        if (+HH.format(new Date(T(h))) === 0) {
          el('line', { x1: X(h), x2: X(h), y1: ih, y2: ih + 4, stroke: color('--axis') }, g);
          el('text', { x: X(h), y: ih + 18, 'text-anchor': 'middle' }, g).textContent = DAY.format(new Date(T(h)));
        }
      });
      var cross = el('line', { y1: 0, y2: ih, stroke: color('--text-secondary'), opacity: 0 }, g);
      var hit = el('rect', { width: iw, height: ih, fill: 'transparent' }, g);
      function move(ev) {
        var r = svg.getBoundingClientRect(), cx = ev.touches ? ev.touches[0].clientX : ev.clientX;
        var t = t0 + ((cx - r.left) * (Wd / r.width) - m.l) / iw * (t1 - t0), best = hours[0];
        hours.forEach(function (h) { if (Math.abs(T(h) - t) < Math.abs(T(best) - t)) best = h; });
        cross.setAttribute('x1', X(best)); cross.setAttribute('x2', X(best)); cross.setAttribute('opacity', 1);
        var html = '<b>' + V.hel(best, true) + '</b>';
        FP_SERIES.slice().reverse().forEach(function (s) { html += row(CAT[s[2]], s[1], nf0.format(val(s[0], best)) + ' MW'); });
        html += row('transparent', 'Production', nf0.format(by.production[best]) + ' MW');
        if (by.consumption && by.consumption[best] != null) html += row(color('--text-primary'), 'Consumption', nf0.format(by.consumption[best]) + ' MW');
        var bb = box.getBoundingClientRect();
        tip.show(html, (X(best) + m.l) * (r.width / Wd) + r.left - bb.left, (ev.touches ? ev.touches[0].clientY : ev.clientY) - bb.top);
      }
      hit.addEventListener('mousemove', move);
      hit.addEventListener('touchstart', move, { passive: true });
      hit.addEventListener('touchmove', move, { passive: true });
      hit.addEventListener('mouseleave', function () { tip.hide(); cross.setAttribute('opacity', 0); });
    }
    draw();
    window.addEventListener('resize', debounce(draw));
  }

  // ---------------- Cross-border physical flows (ENTSO-E) ----------------
  function renderFlows(E) {
    var codes = ORDER.filter(function (c) { return E.countries[c]; });
    if (!codes.length) return;
    $('fl-soon').hidden = true; $('fl-body').hidden = false; $('fl-src').hidden = false;
    var cur = codes.indexOf(pick()) >= 0 ? pick() : codes[0];
    var IMP = CAT[0], EXP = CAT[1];
    legend('fl-legend', [['Imports', IMP], ['Exports', EXP]]);
    legend('fl-daily-legend', [['Net imports', IMP], ['Net exports', EXP]]);
    $('fl-updated').textContent = 'Latest update ' + V.hel(E.generated, true);
    function days(c) {
      var set = {}, B = E.countries[c].borders;
      Object.keys(B).forEach(function (b) { B[b].forEach(function (r) { set[r[0]] = 1; }); });
      return Object.keys(set).sort();
    }
    function sums(c, from) {
      var B = E.countries[c].borders, out = [];
      Object.keys(B).forEach(function (b) {
        var imp = 0, exp = 0;
        B[b].forEach(function (r) { if (r[0] >= from) { imp += r[1]; exp += r[2]; } });
        out.push({ b: b, name: E.names[b] || b, imp: imp, exp: exp });
      });
      return out.sort(function (a, b) { return (b.imp + b.exp) - (a.imp + a.exp); });
    }
    var bbox = $('fl-borders'), dbox = $('fl-daily');
    function draw() {
      var D = days(cur), from = D[Math.max(0, D.length - 30)], to = D[D.length - 1], S = sums(cur, from);
      var imp = S.reduce(function (a, s) { return a + s.imp; }, 0), exp = S.reduce(function (a, s) { return a + s.exp; }, 0);
      var per = V.hel(from + 'T12:00:00Z', true).split(',')[0] + ' – ' + V.hel(to + 'T12:00:00Z', true).split(',')[0];
      $('fl-tiles').innerHTML =
        tile('Imports, last 30 days', nf0.format(imp / 1000) + ' GWh', per) +
        tile('Exports, last 30 days', nf0.format(exp / 1000) + ' GWh', per) +
        tile(imp >= exp ? 'Net imports' : 'Net exports', nf0.format(Math.abs(imp - exp) / 1000) + ' GWh', E.countries[cur].name + ' was a net ' + (imp >= exp ? 'importer' : 'exporter')) +
        tile('Borders', String(S.length), 'Neighbouring countries and bidding zones');
      $('fl-period').textContent = per;

      // imports (right) and exports (left) per border
      var tip = tooltip(bbox);
      bbox.querySelectorAll('svg').forEach(function (n) { n.remove(); });
      var Wd = bbox.clientWidth, small = Wd < 600, rowH = 30, bh = 18;
      var m = { t: 4, r: 12, b: 24, l: small ? 118 : 170 }, iw = Wd - m.l - m.r, H = m.t + m.b + S.length * rowH, ih = S.length * rowH;
      var mx = Math.max.apply(null, S.map(function (s) { return Math.max(s.imp, s.exp); }).concat([1])) / 1000;
      var xt = ticks(0, mx, small ? 2 : 3), xm = xt[xt.length - 1], X0 = iw / 2, XS = function (v) { return v / xm * iw / 2; };
      var svg = el('svg', { viewBox: '0 0 ' + Wd + ' ' + H, role: 'img', 'aria-label': 'Electricity imports and exports by border, last 30 days, GWh' });
      bbox.insertBefore(svg, bbox.firstChild);
      var g = el('g', { transform: 'translate(' + m.l + ',' + m.t + ')' }, svg);
      xt.forEach(function (v) {
        [-1, 1].forEach(function (sg) {
          if (v === 0 && sg < 0) return;
          var x = X0 + sg * XS(v);
          el('line', { x1: x, x2: x, y1: 0, y2: ih, stroke: v === 0 ? color('--axis') : color('--grid') }, g);
          el('text', { x: x, y: ih + 16, 'text-anchor': 'middle' }, g).textContent = nf0.format(v);
        });
      });
      S.forEach(function (s, r) {
        var y = r * rowH + (rowH - bh) / 2;
        el('text', { x: -10, y: y + bh / 2 + 4, 'text-anchor': 'end', class: 'lbl' }, g).textContent = s.name;
        var wi = XS(s.imp / 1000), we = XS(s.exp / 1000), rr = function (w) { return Math.min(4, w / 2, bh / 2); };
        if (wi > 0.5) el('path', { d: 'M' + X0 + ',' + y + 'H' + (X0 + wi - rr(wi)) + 'Q' + (X0 + wi) + ',' + y + ' ' + (X0 + wi) + ',' + (y + rr(wi)) + 'V' + (y + bh - rr(wi)) + 'Q' + (X0 + wi) + ',' + (y + bh) + ' ' + (X0 + wi - rr(wi)) + ',' + (y + bh) + 'H' + X0 + 'Z', fill: IMP }, g);
        if (we > 0.5) el('path', { d: 'M' + X0 + ',' + y + 'H' + (X0 - we + rr(we)) + 'Q' + (X0 - we) + ',' + y + ' ' + (X0 - we) + ',' + (y + rr(we)) + 'V' + (y + bh - rr(we)) + 'Q' + (X0 - we) + ',' + (y + bh) + ' ' + (X0 - we + rr(we)) + ',' + (y + bh) + 'H' + X0 + 'Z', fill: EXP }, g);
        var hit = el('rect', { x: -m.l, y: r * rowH, width: Wd, height: rowH, fill: 'transparent' }, g);
        hover(hit, bbox, tip, function () {
          return '<b>' + E.countries[cur].name + ' – ' + s.name + '</b>' + row(IMP, 'Imports', nf1.format(s.imp / 1000) + ' GWh') +
            row(EXP, 'Exports', nf1.format(s.exp / 1000) + ' GWh') + row('transparent', s.imp >= s.exp ? 'Net imports' : 'Net exports', nf1.format(Math.abs(s.imp - s.exp) / 1000) + ' GWh');
        });
      });

      // daily net position
      var dtip = tooltip(dbox);
      dbox.querySelectorAll('svg').forEach(function (n) { n.remove(); });
      var DD = D.slice(-90), B = E.countries[cur].borders, net = {};
      DD.forEach(function (d) { net[d] = { imp: 0, exp: 0 }; });
      Object.keys(B).forEach(function (b) { B[b].forEach(function (r) { if (net[r[0]]) { net[r[0]].imp += r[1]; net[r[0]].exp += r[2]; } }); });
      var vals = DD.map(function (d) { return (net[d].imp - net[d].exp) / 1000; });
      var W2 = dbox.clientWidth, H2 = W2 < 600 ? 200 : 240, m2 = { t: 12, r: 12, b: 28, l: 56 }, iw2 = W2 - m2.l - m2.r, ih2 = H2 - m2.t - m2.b;
      var lo = Math.min.apply(null, vals.concat([0])), hi = Math.max.apply(null, vals.concat([0]));
      var yt = ticks(lo, hi || 1, 4), y0 = yt[0], y1 = yt[yt.length - 1], Y = function (v) { return ih2 - (v - y0) / (y1 - y0) * ih2; };
      var svg2 = el('svg', { viewBox: '0 0 ' + W2 + ' ' + H2, role: 'img', 'aria-label': 'Daily net electricity imports, GWh' });
      dbox.insertBefore(svg2, dbox.firstChild);
      var g2 = el('g', { transform: 'translate(' + m2.l + ',' + m2.t + ')' }, svg2);
      yt.forEach(function (v, k) {
        el('line', { x1: 0, x2: iw2, y1: Y(v), y2: Y(v), stroke: v === 0 ? color('--axis') : color('--grid') }, g2);
        el('text', { x: -8, y: Y(v) + 4, 'text-anchor': 'end' }, g2).textContent = nf0.format(v) + (k === yt.length - 1 ? ' GWh' : '');
      });
      var step = iw2 / DD.length, bw = Math.max(1, step - (step > 4 ? 2 : 0.5)), lastM = '';
      DD.forEach(function (d, i) {
        var v = vals[i], x = i * step + (step - bw) / 2;
        el('rect', { x: x, y: Math.min(Y(v), Y(0)), width: bw, height: Math.abs(Y(v) - Y(0)), fill: v >= 0 ? IMP : EXP }, g2);
        if (d.slice(0, 7) !== lastM && +d.slice(8) <= 3) { lastM = d.slice(0, 7); el('text', { x: x, y: ih2 + 18, 'text-anchor': 'start' }, g2).textContent = MON[+d.slice(5, 7) - 1]; }
        var hit = el('rect', { x: i * step, y: 0, width: step, height: ih2, fill: 'transparent' }, g2);
        hover(hit, dbox, dtip, function () {
          return '<b>' + +d.slice(8) + ' ' + MON[+d.slice(5, 7) - 1] + ' ' + d.slice(0, 4) + '</b>' + row(IMP, 'Imports', nf1.format(net[d].imp / 1000) + ' GWh') +
            row(EXP, 'Exports', nf1.format(net[d].exp / 1000) + ' GWh') + row('transparent', v >= 0 ? 'Net imports' : 'Net exports', nf1.format(Math.abs(v)) + ' GWh');
        });
      });
    }
    segButtons('fl-country', codes.map(function (c) { return [c, E.countries[c].name]; }), cur, function (c) { cur = c; keep(c); draw(); });
    draw();
    window.addEventListener('resize', debounce(draw));
  }

  V.load('data/markets/power_mix.json').then(renderMix)
    .catch(function (e) { console.error(e); $('pm-tiles').innerHTML = '<p class="empty">Generation data could not be loaded.</p>'; });
  V.load('data/markets/fingrid_power.json').then(renderFingridPower).catch(function () { /* not yet available */ });
  V.load('data/markets/entsoe_flows.json').then(renderFlows).catch(function () { /* not yet available */ });
})();
