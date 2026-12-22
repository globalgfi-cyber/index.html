/* GFI Bio-waste & Packaging - Eurostat waste and trade statistics (data built by scripts/markets/build_market_data.py) */
(function () {
  'use strict';
  var css = getComputedStyle(document.querySelector('.viz-root'));
  var color = function (n) { return css.getPropertyValue(n).trim(); };
  var CAT = [1, 2, 3, 4, 5, 6, 7, 8].map(function (i) { return color('--cat-' + i); });
  var GRAY = color('--axis');
  var $ = function (id) { return document.getElementById(id); };
  var NS = 'http://www.w3.org/2000/svg';
  var nf0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
  var nf1 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  var COUNTRY = CAT[0], EU = CAT[1];

  function el(tag, a, p) { var n = document.createElementNS(NS, tag); for (var k in a) n.setAttribute(k, a[k]); if (p) p.appendChild(n); return n; }
  function debounce(fn) { var t; return function () { clearTimeout(t); t = setTimeout(fn, 120); }; }
  function onWidth(fn) {  // phones fire resize when the address bar hides: redraw only on a width change
    var w = window.innerWidth;
    window.addEventListener('resize', debounce(function () {
      if (window.innerWidth === w) return;
      w = window.innerWidth;
      if (window.gfiHoldHeight) window.gfiHoldHeight();
      fn();
    }));
  }
  function ticks(min, max, n) {
    var span = max - min || 1, step = Math.pow(10, Math.floor(Math.log10(span / n)));
    var err = span / n / step;
    step *= err >= 7.5 ? 10 : err >= 3.5 ? 5 : err >= 1.5 ? 2 : 1;
    var out = [], top = Math.ceil(max / step - 1e-9) * step;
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
        t.style.left = (x + 14 + tw > cw ? Math.max(x - tw - 14, 0) : x + 14) + 'px';
        t.style.top = Math.max(y - th - 10, 0) + 'px';
      },
      hide: function () { t.classList.remove('on'); }
    };
  }
  function row(sw, label, value) {
    return '<div class="row"><span><i style="background:' + sw + '"></i>' + label + '</span><span>' + value + '</span></div>';
  }
  function tile(k, v, d) { return '<div class="tile"><div class="k">' + k + '</div><div class="v">' + v + '</div><div class="d">' + d + '</div></div>'; }
  function legend(id, items) {
    $(id).innerHTML = items.map(function (it) { return '<span><i style="background:' + it[1] + '"></i>' + it[0] + '</span>'; }).join('');
  }
  function pos(ev, box) {
    var b = box.getBoundingClientRect(), p = ev.touches ? ev.touches[0] : ev;
    return [p.clientX - b.left, p.clientY - b.top];
  }
  function hover(node, box, tip, html) {
    var show = function (ev) { var p = pos(ev, box); tip.show(html(), p[0], p[1]); };
    node.addEventListener('mousemove', show);
    node.addEventListener('touchstart', show, { passive: true });
    node.addEventListener('mouseleave', tip.hide);
  }
  function clear(box) { box.querySelectorAll('svg').forEach(function (n) { n.remove(); }); }
  function delta(v) { return v == null ? '' : (v >= 0 ? '+' : '−') + nf1.format(Math.abs(v)) + ' %'; }
  // rounded right end, anchored at x0
  function barPath(x0, y, w, h) {
    var r = Math.min(4, w / 2, h / 2);
    return 'M' + x0 + ',' + y + 'H' + (x0 + w - r) + 'Q' + (x0 + w) + ',' + y + ' ' + (x0 + w) + ',' + (y + r) +
      'V' + (y + h - r) + 'Q' + (x0 + w) + ',' + (y + h) + ' ' + (x0 + w - r) + ',' + (y + h) + 'H' + x0 + 'Z';
  }
  function colPath(x, y0, w, h) {  // rounded top, anchored at the baseline y0
    var r = Math.min(4, w / 2, h / 2), y = y0 - h;
    return 'M' + x + ',' + y0 + 'V' + (y + r) + 'Q' + x + ',' + y + ' ' + (x + r) + ',' + y + 'H' + (x + w - r) +
      'Q' + (x + w) + ',' + y + ' ' + (x + w) + ',' + (y + r) + 'V' + y0 + 'Z';
  }

  var W, cur = '', EUK = 'EU27_2020';
  try { cur = localStorage.getItem('gfi-waste-c') || ''; } catch (e) { }  // no country by default: EU-27 only
  var name = function (g) { return W.names[g] || g; };
  function last(vals, years) {  // latest non-empty value
    for (var i = vals.length - 1; i >= 0; i--) if (vals[i] != null) return { y: years[i], v: vals[i], i: i };
    return null;
  }
  function at(vals, years, y) { var i = years.indexOf(y); return i < 0 ? null : vals[i]; }

  // ---------------- horizontal bars, one row per country ----------------
  // items: {k, v, parts?, y}; o: {fmt, colors?, target?, targetLabel?, aria, tip(item)}
  function hbars(box, items, o) {
    clear(box);
    var tip = tooltip(box), Wd = box.clientWidth, small = Wd < 600, rowH = small ? 22 : 24, bh = small ? 13 : 14;
    var m = { t: o.target != null ? 22 : 6, r: small ? 44 : 60, b: 24, l: small ? 112 : 168 };
    var iw = Wd - m.l - m.r, ih = items.length * rowH, H = m.t + m.b + ih;
    var mx = Math.max.apply(null, items.map(function (d) { return d.v; }).concat([o.target || 0, 1]));
    var xt = ticks(0, mx, small ? 3 : 5), xm = xt[xt.length - 1], X = function (v) { return v / xm * iw; };
    var svg = el('svg', { viewBox: '0 0 ' + Wd + ' ' + H, role: 'img', 'aria-label': o.aria });
    box.insertBefore(svg, box.firstChild);
    var g = el('g', { transform: 'translate(' + m.l + ',' + m.t + ')' }, svg);
    xt.forEach(function (v) {
      el('line', { x1: X(v), x2: X(v), y1: 0, y2: ih, stroke: v === 0 ? color('--axis') : color('--grid') }, g);
      el('text', { x: X(v), y: ih + 16, 'text-anchor': 'middle' }, g).textContent = nf0.format(v) + (o.unitTick && v === xm ? o.unitTick : '');
    });
    items.forEach(function (d, r) {
      var y = r * rowH + (rowH - bh) / 2, sel = d.k === cur, eu = d.k === EUK;
      if (sel) el('rect', { x: -m.l, y: r * rowH, width: Wd, height: rowH, fill: '#f1f1f4', rx: 3 }, g);
      var nm = (o.name ? o.name(d) : name(d.k)) + (d.old ? ' (' + d.y + ')' : '');
      if (small && nm.length > 15) nm = nm.slice(0, 14) + '…';
      el('text', { x: -10, y: y + bh / 2 + 4, 'text-anchor': 'end', class: 'lbl', style: sel || eu ? '' : 'fill:' + color('--text-secondary') }, g).textContent = nm;
      if (d.parts) {
        var x0 = 0;
        d.parts.forEach(function (p, j) {
          if (!p) return;
          var w = X(p) - 2;  // 2px surface gap between segments
          if (w > 0.5) el('path', { d: j === d.parts.length - 1 || !d.parts.slice(j + 1).some(Boolean) ? barPath(x0, y, w, bh) : 'M' + x0 + ',' + y + 'h' + w + 'v' + bh + 'h' + -w + 'Z', fill: o.colors[j] }, g);
          x0 += X(p);
        });
      } else if (X(d.v) > 0.5) {
        el('path', { d: barPath(0, y, X(d.v), bh), fill: eu ? EU : COUNTRY }, g);
      }
      if (sel || eu) el('text', { x: X(d.v) + 6, y: y + bh / 2 + 4, class: 'lbl' }, g).textContent = o.label ? o.label(d) : o.fmt(d.v);
      var hit = el('rect', { x: -m.l, y: r * rowH, width: Wd, height: rowH, fill: 'transparent', style: o.noPick || eu ? '' : 'cursor:pointer' }, g);
      hover(hit, box, tip, function () { return o.tip(d); });
      if (!eu && !o.noPick) hit.addEventListener('click', function () { setCountry(d.k); });
    });
    if (o.target != null) {
      var tx = X(o.target);
      el('line', { x1: tx, x2: tx, y1: -6, y2: ih, stroke: color('--text-primary'), 'stroke-dasharray': '4 3', 'stroke-width': 1.5 }, g);
      el('text', { x: tx, y: -10, 'text-anchor': 'middle', class: 'lbl' }, g).textContent = o.targetLabel;
    }
  }

  // ---------------- paired horizontal bars: two values per country ----------------
  // items: {k, a, b, y, old}; o: {cols:[ca, cb], names:[na, nb], fmt, aria}
  function pairbars(box, items, o) {
    clear(box);
    var tip = tooltip(box), Wd = box.clientWidth, small = Wd < 600, rowH = small ? 26 : 28, bh = small ? 9 : 10;
    var m = { t: 6, r: small ? 64 : 84, b: 24, l: small ? 112 : 168 }, iw = Wd - m.l - m.r, ih = items.length * rowH, H = m.t + m.b + ih;
    var mx = Math.max.apply(null, items.map(function (d) { return Math.max(d.a || 0, d.b || 0); }).concat([1]));
    var xt = ticks(0, mx, small ? 3 : 5), xm = xt[xt.length - 1], X = function (v) { return v / xm * iw; };
    var svg = el('svg', { viewBox: '0 0 ' + Wd + ' ' + H, role: 'img', 'aria-label': o.aria });
    box.insertBefore(svg, box.firstChild);
    var g = el('g', { transform: 'translate(' + m.l + ',' + m.t + ')' }, svg);
    xt.forEach(function (v) {
      el('line', { x1: X(v), x2: X(v), y1: 0, y2: ih, stroke: v === 0 ? color('--axis') : color('--grid') }, g);
      el('text', { x: X(v), y: ih + 16, 'text-anchor': 'middle' }, g).textContent = nf0.format(v) + (v === xm ? ' kg' : '');
    });
    items.forEach(function (d, r) {
      var y0 = r * rowH + (rowH - 2 * bh - 2) / 2, sel = d.k === cur, eu = d.k === EUK;
      if (sel || eu) el('rect', { x: -m.l, y: r * rowH, width: Wd, height: rowH, fill: '#f1f1f4', rx: 3 }, g);
      var nm = name(d.k) + (d.old ? ' (' + d.y + ')' : '');
      if (small && nm.length > 15) nm = nm.slice(0, 14) + '…';
      el('text', { x: -10, y: r * rowH + rowH / 2 + 4, 'text-anchor': 'end', class: 'lbl', style: sel || eu ? '' : 'fill:' + color('--text-secondary') }, g).textContent = nm;
      [d.a, d.b].forEach(function (v, j) {
        if (v != null && X(v) > 0.5) el('path', { d: barPath(0, y0 + j * (bh + 2), X(v), bh), fill: o.cols[j] }, g);  // 2px gap between the pair
      });
      if (sel || eu) el('text', { x: X(Math.max(d.a || 0, d.b || 0)) + 6, y: r * rowH + rowH / 2 + 4, class: 'lbl' }, g).textContent = o.fmt(d.a) + ' / ' + o.fmt(d.b) + ' kg';
      var hit = el('rect', { x: -m.l, y: r * rowH, width: Wd, height: rowH, fill: 'transparent', style: eu ? '' : 'cursor:pointer' }, g);
      hover(hit, box, tip, function () { return o.tip(d); });
      if (!eu) hit.addEventListener('click', function () { setCountry(d.k); });
    });
  }

  // ---------------- line chart over years, EU vs the selected country ----------------
  // series: [{name, color, vals}]; o: {fmt, aria, target?, targetLabel?}
  function lines(box, years, series, o) {
    clear(box);
    var tip = tooltip(box), Wd = box.clientWidth, small = Wd < 600, H = small ? 210 : 260;
    var m = { t: 14, r: small || series.length > 2 ? 14 : 110, b: 28, l: 44 }, iw = Wd - m.l - m.r, ih = H - m.t - m.b;
    var all = [];
    series.forEach(function (s) { s.vals.forEach(function (v) { if (v != null) all.push(v); }); });
    if (o.target != null) all.push(o.target);
    var yt = ticks(0, Math.max.apply(null, all.concat([1])), 4), y1 = yt[yt.length - 1];
    var X = function (i) { return years.length < 2 ? iw / 2 : i / (years.length - 1) * iw; }, Y = function (v) { return ih - v / y1 * ih; };
    var svg = el('svg', { viewBox: '0 0 ' + Wd + ' ' + H, role: 'img', 'aria-label': o.aria });
    box.insertBefore(svg, box.firstChild);
    var g = el('g', { transform: 'translate(' + m.l + ',' + m.t + ')' }, svg);
    yt.forEach(function (v) {
      el('line', { x1: 0, x2: iw, y1: Y(v), y2: Y(v), stroke: v === 0 ? color('--axis') : color('--grid') }, g);
      el('text', { x: -8, y: Y(v) + 4, 'text-anchor': 'end' }, g).textContent = nf0.format(v);
    });
    var every = Math.ceil(years.length / (small ? 5 : 9));
    years.forEach(function (yr, i) {
      if ((years.length - 1 - i) % every === 0) el('text', { x: X(i), y: ih + 18, 'text-anchor': 'middle' }, g).textContent = yr;
    });
    if (o.target != null) {
      el('line', { x1: 0, x2: iw, y1: Y(o.target), y2: Y(o.target), stroke: color('--text-primary'), 'stroke-dasharray': '4 3', 'stroke-width': 1.5 }, g);
      el('text', { x: 4, y: Y(o.target) - 6, class: 'lbl' }, g).textContent = o.targetLabel;
    }
    series.forEach(function (s) {
      var d = '', pen = false;
      s.vals.forEach(function (v, i) {
        if (v == null) { pen = false; return; }
        d += (pen ? 'L' : 'M') + X(i) + ',' + Y(v); pen = true;
      });
      var ln = el('path', { d: d, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round' }, g);
      if (s.dash) ln.setAttribute('stroke-dasharray', '6 4');
      s.vals.forEach(function (v, i) {  // isolated points would otherwise be invisible
        if (v != null && s.vals[i - 1] == null && s.vals[i + 1] == null) el('circle', { cx: X(i), cy: Y(v), r: 4, fill: s.color }, g);
      });
      var L = last(s.vals, years);
      if (L && !small && series.length <= 2) el('text', { x: X(L.i) + 8, y: Y(L.v) + 4, class: 'lbl' }, g).textContent = s.name;
    });
    var cross = el('line', { y1: 0, y2: ih, stroke: color('--axis'), visibility: 'hidden' }, g);
    var dots = series.map(function (s) { return el('circle', { r: 4, fill: s.color, stroke: '#fff', 'stroke-width': 2, visibility: 'hidden' }, g); });
    var hit = el('rect', { x: 0, y: 0, width: iw, height: ih, fill: 'transparent' }, g);
    var move = function (ev) {
      var p = pos(ev, box), i = Math.round((p[0] - m.l) / (iw / Math.max(years.length - 1, 1)));
      i = Math.max(0, Math.min(years.length - 1, i));
      cross.setAttribute('x1', X(i)); cross.setAttribute('x2', X(i)); cross.setAttribute('visibility', 'visible');
      var html = '<b>' + years[i] + '</b>';
      series.forEach(function (s, k) {
        var v = s.vals[i];
        if (v == null) { dots[k].setAttribute('visibility', 'hidden'); html += row(s.color, s.name, 'n/a'); return; }
        dots[k].setAttribute('cx', X(i)); dots[k].setAttribute('cy', Y(v)); dots[k].setAttribute('visibility', 'visible');
        html += row(s.color, s.name, o.fmt(v));
      });
      tip.show(html, p[0], p[1]);
    };
    hit.addEventListener('mousemove', move);
    hit.addEventListener('touchstart', move, { passive: true });
    hit.addEventListener('mouseleave', function () { tip.hide(); cross.setAttribute('visibility', 'hidden'); dots.forEach(function (d) { d.setAttribute('visibility', 'hidden'); }); });
  }

  // ---------------- stacked columns over years ----------------
  function columns(box, years, stacks, o) {
    clear(box);
    var tip = tooltip(box), Wd = box.clientWidth, small = Wd < 600, H = small ? 220 : 280;
    var m = { t: 12, r: 12, b: 28, l: 48 }, iw = Wd - m.l - m.r, ih = H - m.t - m.b;
    var tot = years.map(function (_, i) { return stacks.reduce(function (a, s) { return a + (s.vals[i] || 0); }, 0); });
    var yt = ticks(0, Math.max.apply(null, tot.concat([1])), 4), y1 = yt[yt.length - 1], Y = function (v) { return v / y1 * ih; };
    var svg = el('svg', { viewBox: '0 0 ' + Wd + ' ' + H, role: 'img', 'aria-label': o.aria });
    box.insertBefore(svg, box.firstChild);
    var g = el('g', { transform: 'translate(' + m.l + ',' + m.t + ')' }, svg);
    yt.forEach(function (v) {
      el('line', { x1: 0, x2: iw, y1: ih - Y(v), y2: ih - Y(v), stroke: v === 0 ? color('--axis') : color('--grid') }, g);
      el('text', { x: -8, y: ih - Y(v) + 4, 'text-anchor': 'end' }, g).textContent = nf0.format(v);
    });
    var step = iw / years.length, bw = Math.min(step * 0.62, 40);
    years.forEach(function (yr, i) {
      var x = i * step + (step - bw) / 2, base = ih;
      stacks.forEach(function (s, k) {
        var v = s.vals[i] || 0, h = Y(v);
        if (h < 0.5) return;
        var top = k === stacks.length - 1;
        el('path', { d: top ? colPath(x, base, bw, h) : 'M' + x + ',' + base + 'v' + -h + 'h' + bw + 'v' + h + 'Z', fill: s.color }, g);
        base -= h + 2;  // 2px surface gap
      });
      if (!small || i % 2 === (years.length - 1) % 2) el('text', { x: x + bw / 2, y: ih + 18, 'text-anchor': 'middle' }, g).textContent = small ? "'" + String(yr).slice(2) : yr;
      var hit = el('rect', { x: i * step, y: 0, width: step, height: ih, fill: 'transparent' }, g);
      hover(hit, box, tip, function () {
        return '<b>' + yr + '</b>' + stacks.map(function (s) { return row(s.color, s.name, o.fmt(s.vals[i])); }).join('') + row('transparent', 'Total', o.fmt(tot[i]));
      });
    });
  }

  // ---------------- sections ----------------
  // countries with a value in the latest year (or within two years of it, marked with their year), plus EU-27
  function ranked(ser, years, maxAge) {
    var top = last(ser[EUK] || [], years), Y = top ? top.y : years[years.length - 1], out = [];
    Object.keys(ser).forEach(function (g) {
      var L = last(ser[g], years);
      if (L && Y - L.y <= maxAge) out.push({ k: g, v: L.v, y: L.y, old: L.y !== Y });
    });
    return { Y: Y, items: out.sort(function (a, b) { return b.v - a.v; }) };
  }
  function rankOf(items, k) {
    var c = items.filter(function (d) { return d.k !== EUK; });
    for (var i = 0; i < c.length; i++) if (c[i].k === k) return (i + 1) + ' of ' + c.length;
    return null;
  }
  function highTile(items, fmt, label) {  // shown in place of the country tile when no country is selected
    var c = items.filter(function (d) { return d.k !== EUK; }).sort(function (a, b) { return b.v - a.v; })[0];
    return tile(label || 'Highest', c ? fmt(c.v) : 'n/a', c ? name(c.k) + ', ' + c.y + ' · choose a country above to compare' : '');
  }
  function lowTile(items, fmt, unit) {
    var none = items.filter(function (d) { return d.k !== EUK && d.v < 1; });
    if (unit && none.length > 1) {  // several countries at about zero: do not single one out
      return tile('Less than 1 ' + unit, none.length + ' countries', none.map(function (d) { return name(d.k) + (d.old ? ' (' + d.y + ')' : ''); }).join(', '));
    }
    var c = items.filter(function (d) { return d.k !== EUK; }).sort(function (a, b) { return a.v - b.v; })[0];
    return tile('Lowest', c ? fmt(c.v) : 'n/a', c ? name(c.k) + ', ' + c.y + ' · choose a country above to compare' : '');
  }
  function trend(id, years, ser, fmt, aria, o) {
    var s = [{ name: 'EU-27', color: EU, vals: ser[EUK] || [] }];
    if (cur && cur !== EUK && ser[cur]) s.unshift({ name: name(cur), color: COUNTRY, vals: ser[cur] });
    lines($(id), years, s, { fmt: fmt, aria: aria, target: o && o.target, targetLabel: o && o.targetLabel });
  }

  function bio() {
    var M = W.municipal, yrs = M.years, C = M.kg_per_person.compost, G = M.kg_per_person.generated;
    var R = ranked(C, yrs, 2), Y = R.Y, eu = at(C[EUK], yrs, Y), eu10 = at(C[EUK], yrs, Y - 10), gen = at(G[EUK], yrs, Y);
    var mine = R.items.filter(function (d) { return d.k === cur; })[0], best = R.items.filter(function (d) { return d.k !== EUK; })[0];
    var kg = function (v) { return v == null ? 'n/a' : nf0.format(v) + ' kg'; };
    $('bio-tiles').innerHTML =
      tile('EU-27, ' + Y, kg(eu), 'Per person · ' + delta(eu10 ? (eu / eu10 - 1) * 100 : null) + ' vs ' + (Y - 10)) +
      tile('Share of municipal waste', gen ? nf0.format(eu / gen * 100) + ' %' : 'n/a', 'EU-27, of ' + kg(gen) + ' generated per person') +
      (cur ? tile(name(cur), mine ? kg(mine.v) : 'n/a', mine ? 'Per person, ' + mine.y + ' · rank ' + rankOf(R.items, cur) : 'No data for this country') : lowTile(R.items, kg, 'kg')) +
      tile('Highest', best ? kg(best.v) : 'n/a', best ? name(best.k) + ', ' + best.y : '');
    $('bio-year').textContent = Y;
    hbars($('bio-bars'), R.items, {
      fmt: kg, unitTick: ' kg', aria: 'Municipal waste composted or digested per person by country, ' + Y,
      tip: function (d) {
        var g = at(G[d.k] || [], yrs, d.y);
        return '<b>' + name(d.k) + ', ' + d.y + '</b>' + row(d.k === EUK ? EU : COUNTRY, 'Composted or digested', kg(d.v)) +
          (g ? row('transparent', 'Municipal waste generated', kg(g)) + row('transparent', 'Share', nf0.format(d.v / g * 100) + ' %') : '');
      }
    });
    trend('bio-trend', yrs, C, kg, 'Municipal waste composted or digested per person over time, kg');
  }

  function food() {
    var F = W.food, yrs = F.years, T = F.kg_per_person.TOT, S = F.sectors;
    var R = ranked(T, yrs, 2), Y = R.Y, cols = S.map(function (_, i) { return CAT[i]; }).concat([GRAY]);
    R.items.forEach(function (d) {
      var parts = S.map(function (s) { return at(F.kg_per_person[s[0]][d.k] || [], yrs, d.y) || 0; });
      var sum = parts.reduce(function (a, b) { return a + b; }, 0);
      parts.push(d.v - sum > 0.5 ? d.v - sum : 0);  // not broken down (confidential or not reported)
      d.parts = parts;
    });
    var eu = R.items.filter(function (d) { return d.k === EUK; })[0], mine = R.items.filter(function (d) { return d.k === cur; })[0];
    var kg = function (v) { return v == null ? 'n/a' : nf0.format(v) + ' kg'; };
    $('fw-tiles').innerHTML =
      tile('EU-27, ' + Y, eu ? kg(eu.v) : 'n/a', 'Food waste per person, all sectors') +
      tile('From households', eu ? nf0.format(eu.parts[0] / eu.v * 100) + ' %' : 'n/a', eu ? kg(eu.parts[0]) + ' per person in the EU' : '') +
      tile('Restaurants and food services', eu ? kg(eu.parts[1]) : 'n/a', 'Per person, EU-27') +
      (cur ? tile(name(cur), mine ? kg(mine.v) : 'n/a', mine ? 'Per person, ' + mine.y + ' · households ' + kg(mine.parts[0]) : 'No data for this country') : highTile(R.items, kg));
    $('fw-year').textContent = Y;
    legend('fw-legend', S.map(function (s, i) { return [s[1], CAT[i]]; }).concat([['Not broken down', GRAY]]));
    hbars($('fw-bars'), R.items, {
      fmt: kg, unitTick: ' kg', colors: cols, aria: 'Food waste per person by sector and country, ' + Y,
      tip: function (d) {
        return '<b>' + name(d.k) + ', ' + d.y + '</b>' + S.map(function (s, i) { return row(CAT[i], s[1], kg(d.parts[i])); }).join('') +
          (d.parts[S.length] ? row(GRAY, 'Not broken down', kg(d.parts[S.length])) : '') + row('transparent', 'Total', kg(d.v));
      }
    });
  }

  function bags() {
    var B = W.bags, yrs = B.years, P = B.per_person, R = ranked(P, yrs, 2), Y = R.Y;
    var n = function (v) { return v == null ? 'n/a' : nf0.format(v); };
    var eu = at(P[EUK], yrs, Y), eu0 = P[EUK] ? P[EUK][0] : null, mine = R.items.filter(function (d) { return d.k === cur; })[0];
    var c = R.items.filter(function (d) { return d.k !== EUK; }), ok = c.filter(function (d) { return d.v <= B.target; }).length;
    $('bag-tiles').innerHTML =
      tile('EU-27, ' + Y, n(eu), 'Lightweight bags per person · ' + delta(eu0 ? (eu / eu0 - 1) * 100 : null) + ' vs ' + yrs[0]) +
      tile('2025 target', n(B.target), 'Bags per person a year at most') +
      tile('At or below the target', ok + ' of ' + c.length, 'Countries reporting, latest year') +
      (cur ? tile(name(cur), mine ? n(mine.v) : 'n/a', mine ? 'Bags per person, ' + mine.y : 'No data for this country') : lowTile(R.items, n));
    $('bag-year').textContent = Y;
    hbars($('bag-bars'), R.items, {
      fmt: n, aria: 'Lightweight plastic carrier bags per person by country, ' + Y, target: B.target, targetLabel: 'Target ' + B.target,
      tip: function (d) {
        return '<b>' + name(d.k) + ', ' + d.y + '</b>' + row(d.k === EUK ? EU : COUNTRY, 'Bags per person', nf1.format(d.v)) +
          row('transparent', d.v <= B.target ? 'At or below the target' : 'Above the target by', d.v <= B.target ? '' : nf1.format(d.v - B.target));
      }
    });
    trend('bag-trend', yrs, P, function (v) { return nf1.format(v); }, 'Lightweight plastic carrier bags per person over time',
      { target: B.target, targetLabel: 'Target ' + B.target });
  }

  function packaging() {
    var K = W.packaging, yrs = K.years, Rt = K.recycling_rate, Gn = K.generated_kg, R = ranked(Rt, yrs, 2), Y = R.Y;
    var p = function (v) { return v == null ? 'n/a' : nf1.format(v) + ' %'; };
    var eu = at(Rt[EUK], yrs, Y), g = at(Gn[EUK] || [], yrs, Y), g10 = at(Gn[EUK] || [], yrs, Y - 10);
    var c = R.items.filter(function (d) { return d.k !== EUK; }), ok = c.filter(function (d) { return d.v >= K.target; }).length;
    var mine = R.items.filter(function (d) { return d.k === cur; })[0];
    $('pk-tiles').innerHTML =
      tile('EU-27 recycling rate, ' + Y, p(eu), 'Target ' + K.target + ' % by 2025, 55 % by 2030') +
      tile('Plastic packaging waste', g == null ? 'n/a' : nf1.format(g) + ' kg', 'Per person, EU-27 · ' + delta(g10 ? (g / g10 - 1) * 100 : null) + ' vs ' + (Y - 10)) +
      tile('At or above ' + K.target + ' %', ok + ' of ' + c.length, 'Countries reporting, latest year') +
      (cur ? tile(name(cur), mine ? p(mine.v) : 'n/a', mine ? 'Recycling rate, ' + mine.y : 'No data for this country') : highTile(R.items, p));
    $('pk-year').textContent = Y;
    hbars($('pk-bars'), R.items, {
      fmt: p, unitTick: ' %', aria: 'Plastic packaging recycling rate by country, ' + Y, target: K.target, targetLabel: 'Target ' + K.target + ' %',
      tip: function (d) {
        var gg = at(Gn[d.k] || [], yrs, d.y);
        return '<b>' + name(d.k) + ', ' + d.y + '</b>' + row(d.k === EUK ? EU : COUNTRY, 'Recycled', p(d.v)) +
          (gg != null ? row('transparent', 'Waste generated', nf1.format(gg) + ' kg per person') : '');
      }
    });
    trend('pk-trend', yrs, Rt, p, 'Plastic packaging recycling rate over time, percent', { target: K.target, targetLabel: 'Target ' + K.target + ' %' });
    // kilograms per person: generated vs recycled
    var Rk = K.recycled_kg, GEN = CAT[0], RCY = CAT[2], kg = function (v) { return v == null ? 'n/a' : nf1.format(v); };
    var pairs = [];
    Object.keys(Gn).forEach(function (g) {
      var L = last(Gn[g], yrs);
      if (!L || Y - L.y > 2) return;
      var b = at(Rk[g] || [], yrs, L.y);
      if (b == null) return;
      pairs.push({ k: g, y: L.y, old: L.y !== Y, a: L.v, b: b });
    });
    pairs.sort(function (x, z) { return z.a - x.a; });
    $('pk-kg-year').textContent = Y;
    legend('pk-kg-legend', [['Generated', GEN], ['Recycled', RCY]]);
    pairbars($('pk-kg'), pairs, {
      cols: [GEN, RCY], fmt: kg, aria: 'Plastic packaging waste generated and recycled per person by country, kg, ' + Y,
      tip: function (d) {
        return '<b>' + name(d.k) + ', ' + d.y + '</b>' + row(GEN, 'Generated', nf1.format(d.a) + ' kg') + row(RCY, 'Recycled', nf1.format(d.b) + ' kg') +
          row('transparent', 'Not recycled', nf1.format(d.a - d.b) + ' kg');
      }
    });
    var ts = [{ name: 'EU-27 generated', color: EU, vals: Gn[EUK] || [] }, { name: 'EU-27 recycled', color: EU, dash: true, vals: Rk[EUK] || [] }];
    if (cur && Gn[cur]) ts.unshift({ name: name(cur) + ' generated', color: COUNTRY, vals: Gn[cur] }, { name: name(cur) + ' recycled', color: COUNTRY, dash: true, vals: Rk[cur] || [] });
    $('pk-kg-tlegend').innerHTML = ts.map(function (s) {
      return '<span><svg width="22" height="10" style="overflow:visible"><line x1="0" x2="22" y1="5" y2="5" stroke="' + s.color + '" stroke-width="2"' + (s.dash ? ' stroke-dasharray="6 4"' : '') + '/></svg>' + s.name + '</span>';
    }).join('');
    lines($('pk-kg-trend'), yrs, ts, { fmt: function (v) { return nf1.format(v) + ' kg'; }, aria: 'Plastic packaging waste generated and recycled per person over time, kg' });
  }

  function plastic() {
    var P = W.plastic, yrs = P.years, T = P.tonnes, R = ranked(T.treated, yrs, 2), Y = R.Y;
    var PARTS = [['Sent to recycling', CAT[0]], ['Incinerated, incl. energy recovery', CAT[1]], ['Landfill and other', CAT[2]], ['Not broken down', GRAY]];
    var p = function (v) { return v == null ? 'n/a' : nf0.format(v) + ' %'; };
    var items = [], left = [];
    R.items.forEach(function (d) {
      var t = d.v, f = function (k) { return at(T[k][d.k] || [], yrs, d.y) || 0; };
      if (!t) return;
      var gen = at(P.generated_t[d.k] || [], P.gen_years, d.y);
      if (d.k !== EUK && (!gen || t < 0.5 * gen)) { left.push(name(d.k)); return; }  // mostly treated abroad: shares would mislead
      var parts = [f('recycled'), f('energy') + f('incinerated'), f('landfill') + f('backfill')].map(function (x) { return x / t * 100; });
      var sum = parts[0] + parts[1] + parts[2];
      parts.push(sum < 99.5 ? 100 - sum : 0);
      items.push({ k: d.k, y: d.y, old: d.old, tonnes: t, gen: gen, parts: parts, v: sum > 100.5 ? sum : 100, rec: parts[0] });
    });
    items.sort(function (a, b) { return b.rec - a.rec; });
    var eu = items.filter(function (d) { return d.k === EUK; })[0], mine = items.filter(function (d) { return d.k === cur; })[0];
    var G = P.generated_kg, gy = P.gen_years, gL = last(G[EUK] || [], gy), g10 = gL ? at(G[EUK], gy, gL.y - 10) : null;
    $('pl-tiles').innerHTML =
      tile('Sent to recycling, EU-27, ' + Y, eu ? p(eu.parts[0]) : 'n/a', 'Of separately collected plastic waste treated in the EU') +
      tile('Incinerated', eu ? p(eu.parts[1]) : 'n/a', 'EU-27, mostly with energy recovery') +
      tile('Plastic waste generated', gL ? nf0.format(gL.v) + ' kg' : 'n/a', gL ? 'Per person, EU-27, ' + gL.y + ' · ' + delta(g10 ? (gL.v / g10 - 1) * 100 : null) + ' vs ' + (gL.y - 10) : '') +
      (cur ? tile(name(cur), mine ? p(mine.parts[0]) : 'n/a', mine ? 'Sent to recycling, ' + mine.y + ' · incinerated ' + p(mine.parts[1]) : 'No data for this country') : highTile(items.map(function (d) { return { k: d.k, y: d.y, v: d.rec }; }), p, 'Highest recycling share'));
    $('pl-year').textContent = Y;
    $('pl-left').textContent = left.length ? 'Not shown, as less than half of their plastic waste is treated in the country itself: ' + left.sort().join(', ') + '.' : '';
    legend('pl-legend', PARTS);
    hbars($('pl-bars'), items, {
      fmt: p, unitTick: ' %', colors: PARTS.map(function (x) { return x[1]; }), label: function (d) { return p(d.rec); },
      aria: 'Treatment of all plastic waste by country, percent, ' + Y,
      tip: function (d) {
        return '<b>' + name(d.k) + ', ' + d.y + '</b>' + PARTS.map(function (x, i) { return i < 3 || d.parts[3] ? row(x[1], x[0], p(d.parts[i])) : ''; }).join('') +
          row('transparent', 'Treated in the country', nf0.format(d.tonnes / 1000) + ' kt') + (d.gen ? row('transparent', 'Generated in the country', nf0.format(d.gen / 1000) + ' kt') : '');
      }
    });
    trend('pl-trend', gy, G, function (v) { return nf0.format(v) + ' kg'; }, 'Plastic waste generated per person over time, kg');
  }

  var tradeMode = 'value';
  function trade() {
    var T = W.trade, yrs = T.years, codes = Object.keys(T.codes), cc = [CAT[0], CAT[2]], n = yrs.length - 1;
    var key = tradeMode === 'value' ? 'value_eur' : 'tonnes';
    var conv = tradeMode === 'value' ? function (v) { return v == null ? null : v / 1e6; } : function (v) { return v == null ? null : v / 1000; };
    var fmt = tradeMode === 'value' ? function (v) { return v == null ? 'n/a' : '€' + nf0.format(v) + 'm'; } : function (v) { return v == null ? 'n/a' : nf1.format(v) + ' kt'; };
    var sum = function (k, i) { return codes.reduce(function (a, c) { return a + (T.imports[c][k][i] || 0); }, 0); };
    var v1 = sum('value_eur', n), v0 = sum('value_eur', n - 1), t1 = sum('tonnes', n), t0 = sum('tonnes', n - 1);
    // partners: top 10 by both codes together
    var P = {};
    codes.forEach(function (c, j) { T.partners[c].forEach(function (r) { (P[r[0]] = P[r[0]] || { k: r[0], nm: r[1], parts: [0, 0] }).parts[j] = r[2]; }); });
    var plist = Object.keys(P).map(function (k) { var d = P[k]; d.v = d.parts[0] + d.parts[1]; return d; }).sort(function (a, b) { return b.v - a.v; });
    var all = plist.reduce(function (a, d) { return a + d.v; }, 0), topP = plist[0];
    $('tr-tiles').innerHTML =
      tile('EU imports, ' + yrs[n], '€' + nf0.format(v1 / 1e6) + 'm', 'From outside the EU · ' + delta((v1 / v0 - 1) * 100) + ' vs ' + yrs[n - 1]) +
      tile('Volume', nf0.format(t1 / 1000) + ' kt', 'Thousand tonnes · ' + delta((t1 / t0 - 1) * 100) + ' vs ' + yrs[n - 1]) +
      tile('Average import value', '€' + nf1.format(v1 / t1 / 1000) + '/kg', 'Both product codes, ' + yrs[n]) +
      tile('Largest supplier', topP ? topP.nm : 'n/a', topP ? nf0.format(topP.v / all * 100) + ' % of the value, ' + T.partners_year : '');
    legend('tr-legend', codes.map(function (c, j) { return [T.codes[c] + ' (HS ' + c.slice(0, 4) + ' ' + c.slice(4) + ')', cc[j]]; }));
    columns($('tr-cols'), yrs, codes.map(function (c, j) { return { name: T.codes[c], color: cc[j], vals: T.imports[c][key].map(conv) }; }),
      { fmt: fmt, aria: 'EU imports of plastic sacks and bags from outside the EU by year' });
    $('tr-pyear').textContent = T.partners_year;
    var items = plist.slice(0, 10).map(function (d) { return { k: 'p-' + d.k, v: d.v / 1e6, parts: d.parts.map(function (x) { return x / 1e6; }), nm: d.nm }; });
    var names = W.names; items.forEach(function (d) { names[d.k] = d.nm; });
    hbars($('tr-partners'), items, {
      fmt: function (v) { return '€' + nf0.format(v) + 'm'; }, unitTick: 'm', colors: cc, noPick: true, aria: 'Largest suppliers of plastic sacks and bags to the EU, ' + T.partners_year,
      tip: function (d) {
        return '<b>' + d.nm + ', ' + T.partners_year + '</b>' + codes.map(function (c, j) { return row(cc[j], T.codes[c], '€' + nf1.format(d.parts[j]) + 'm'); }).join('') +
          row('transparent', 'Share of EU imports', nf1.format(d.v * 1e6 / all * 100) + ' %');
      }
    });
  }

  function drawAll() { bio(); food(); bags(); plastic(); packaging(); trade(); }
  function setCountry(k) {
    if ((k && !W.names[k]) || k.indexOf('p-') === 0) return;
    cur = k;
    try { localStorage.setItem('gfi-waste-c', k); } catch (e) { }
    $('w-country').value = k;
    if (window.gfiHoldHeight) window.gfiHoldHeight();
    drawAll();
  }

  // ================= Global view: World Bank What a Waste 3.0 =================
  // horizontal bars with several values per row (e.g. 2022, 2030, 2050)
  function groupbars(box, items, o) {
    clear(box);
    var n = o.cols.length, tip = tooltip(box), Wd = box.clientWidth, small = Wd < 600, bh = small ? 7 : 8, rowH = n * (bh + 2) + 12;
    var m = { t: 6, r: 16, b: 24, l: small ? 112 : 190 }, iw = Wd - m.l - m.r, ih = items.length * rowH, H = m.t + m.b + ih;
    var mx = Math.max.apply(null, items.map(function (d) { return Math.max.apply(null, d.vals.map(function (v) { return v || 0; })); }).concat([1]));
    var xt = ticks(0, mx, small ? 3 : 5), xm = xt[xt.length - 1], X = function (v) { return v / xm * iw; };
    var svg = el('svg', { viewBox: '0 0 ' + Wd + ' ' + H, role: 'img', 'aria-label': o.aria });
    box.insertBefore(svg, box.firstChild);
    var g = el('g', { transform: 'translate(' + m.l + ',' + m.t + ')' }, svg);
    xt.forEach(function (v) {
      el('line', { x1: X(v), x2: X(v), y1: 0, y2: ih, stroke: v === 0 ? color('--axis') : color('--grid') }, g);
      el('text', { x: X(v), y: ih + 16, 'text-anchor': 'middle' }, g).textContent = nf0.format(v) + (v === xm ? o.unitTick : '');
    });
    items.forEach(function (d, r) {
      var y0 = r * rowH + 6, nm = d.name;
      if (small && nm.length > 15) nm = nm.slice(0, 14) + '…';
      el('text', { x: -10, y: r * rowH + rowH / 2 + 4, 'text-anchor': 'end', class: 'lbl' }, g).textContent = nm;
      d.vals.forEach(function (v, j) { if (v && X(v) > 0.5) el('path', { d: barPath(0, y0 + j * (bh + 2), X(v), bh), fill: o.cols[j] }, g); });
      var hit = el('rect', { x: -m.l, y: r * rowH, width: Wd, height: rowH, fill: 'transparent' }, g);
      hover(hit, box, tip, function () { return o.tip(d); });
    });
  }

  var GW, gRegion = 'Sub-Saharan Africa', gYears = 'recent', G_RECENT = 2018;
  try { gRegion = localStorage.getItem('gfi-waste-region') || gRegion; } catch (e) { }
  function gOk(y) { return gYears === 'all' || (y && y >= G_RECENT); }
  function pop(c) { return c.t2022 && c.kg2022 ? c.t2022 * 1000 / c.kg2022 : 0; }  // people, from tonnes and kg per person
  function globalView() {
    var C = GW.countries, isos = Object.keys(C), regs = GW.regions;
    var kgy = function (v) { return v == null ? 'n/a' : nf0.format(v) + ' kg'; }, p = function (v) { return v == null ? 'n/a' : nf0.format(v) + ' %'; };
    // world and regional totals: World Bank estimates for one common year (2022) and projections
    function tot(list, y) { return list.reduce(function (a, k) { return a + (C[k]['t' + y] || 0); }, 0); }
    function perPerson(list, y) {
      var t = 0, ppl = 0;
      list.forEach(function (k) { var c = C[k]; if (c['t' + y] && c['kg' + y]) { t += c['t' + y]; ppl += c['t' + y] * 1000 / c['kg' + y]; } });
      return ppl ? t * 1000 / ppl : null;
    }
    var w22 = tot(isos, 2022), w50 = tot(isos, 2050);
    var byReg = regs.map(function (r) { var l = isos.filter(function (k) { return C[k].region === r; }); return { name: r, list: l, vals: [perPerson(l, 2022), perPerson(l, 2030), perPerson(l, 2050)] }; });
    var top = byReg.slice().sort(function (a, b) { return b.vals[0] - a.vals[0]; })[0];
    $('gw-tiles').innerHTML =
      tile('World waste, 2022', nf1.format(w22 / 1e9) + ' bn t', 'Municipal solid waste, ' + isos.length + ' countries and territories') +
      tile('Per person', kgy(perPerson(isos, 2022)), 'A year, world average, 2022') +
      tile('By 2050', delta((w50 / w22 - 1) * 100), nf1.format(w50 / 1e9) + ' bn t projected by the World Bank') +
      tile('Highest per person', kgy(top.vals[0]), top.name + ', 2022');
    var YC = [CAT[0], CAT[1], CAT[2]];
    legend('gw-reg-legend', [['2022', YC[0]], ['2030', YC[1]], ['2050', YC[2]]]);
    groupbars($('gw-regions'), byReg.sort(function (a, b) { return b.vals[0] - a.vals[0]; }), {
      cols: YC, unitTick: ' kg', aria: 'Municipal solid waste per person a year by world region, 2022, 2030 and 2050',
      tip: function (d) {
        return '<b>' + d.name + '</b>' + ['2022', '2030', '2050'].map(function (y, j) { return row(YC[j], y + (j ? ' (projection)' : ' (estimate)'), kgy(d.vals[j])); }).join('') +
          row('transparent', 'Total, 2022', nf1.format(tot(d.list, 2022) / 1e6) + ' Mt');
      }
    });

    // weighted regional averages of composition and treatment, from countries with recent enough data
    var CG = GW.composition_groups, TG = GW.treatment_groups;
    var CCOL = CG.map(function (_, i) { return CAT[i]; }).concat([GRAY]), TCOL = TG.map(function (_, i) { return CAT[i]; }).concat([GRAY]);
    function shares(c, key, groups) {
      var s = groups.map(function (gq) { return c[key][gq[0]] || 0; }), sum = s.reduce(function (a, b) { return a + b; }, 0);
      if (sum > 100) s = s.map(function (v) { return v / sum * 100; });
      s.push(Math.max(0, 100 - Math.min(sum, 100)));
      return s;
    }
    function regAvg(key, yk, groups) {
      return regs.map(function (r) {
        var l = isos.filter(function (k) { return C[k].region === r; }), use = l.filter(function (k) { return C[k][key] && C[k].t2022 && gOk(C[k][yk]); });
        var wsum = use.reduce(function (a, k) { return a + C[k].t2022; }, 0), all = tot(l, 2022), acc = groups.map(function () { return 0; }).concat([0]);
        use.forEach(function (k) { shares(C[k], key, groups).forEach(function (v, i) { acc[i] += v * C[k].t2022 / wsum; }); });
        return { k: 'r-' + r, name: r, parts: wsum ? acc : null, v: 100, n: use.length, of: l.length, cover: all ? wsum / all * 100 : 0 };
      }).filter(function (d) { return d.parts; });
    }
    function avgTip(groups, cols) {
      return function (d) {
        return '<b>' + d.name + '</b>' + groups.map(function (gq, i) { return row(cols[i], gq[1], p(d.parts[i])); }).join('') +
          (d.parts[groups.length] > 0.5 ? row(GRAY, 'Other or not reported', p(d.parts[groups.length])) : '') +
          row('transparent', 'Based on', d.n + ' of ' + d.of + ' countries') + row('transparent', 'Covering', p(d.cover) + ' of the region’s waste');
      };
    }
    var nameOf = function (d) { return d.name; };
    legend('gw-comp-legend', CG.map(function (gq, i) { return [gq[1], CCOL[i]]; }).concat([['Other', GRAY]]));
    hbars($('gw-comp-avg'), regAvg('comp', 'comp_year', CG).sort(function (a, b) { return b.parts[0] - a.parts[0]; }),
      { fmt: p, unitTick: ' %', colors: CCOL, noPick: true, name: nameOf, aria: 'Composition of municipal solid waste by world region, percent', tip: avgTip(CG, CCOL) });
    legend('gw-treat-legend', TG.map(function (gq, i) { return [gq[1], TCOL[i]]; }).concat([['Not reported', GRAY]]));
    hbars($('gw-treat-avg'), regAvg('treat', 'treat_year', TG).sort(function (a, b) { return (b.parts[0] + b.parts[1]) - (a.parts[0] + a.parts[1]); }),
      { fmt: p, unitTick: ' %', colors: TCOL, noPick: true, name: nameOf, aria: 'Treatment of municipal solid waste by world region, percent', tip: avgTip(TG, TCOL) });

    // countries in the chosen region
    var inReg = isos.filter(function (k) { return C[k].region === gRegion; });
    $('gw-reg-name').textContent = gRegion;
    var epr = inReg.filter(function (k) { return C[k].epr_packaging; }).length;
    var drs = inReg.filter(function (k) { return C[k].drs === 'Legally-binding regulations in place'; }).length;
    var rPer = perPerson(inReg, 2022), r22 = tot(inReg, 2022), r50 = tot(inReg, 2050);
    $('gw-reg-tiles').innerHTML =
      tile('Waste per person, 2022', kgy(rPer), 'A year, ' + gRegion) +
      tile('By 2050', delta((r50 / r22 - 1) * 100), 'Total waste generated in the region, projected') +
      tile('Producer responsibility for packaging', epr + ' of ' + inReg.length, 'Countries with an EPR system for packaging') +
      tile('Deposit return for drinks', drs + ' of ' + inReg.length, 'Countries with binding rules in place');
    var gen = inReg.filter(function (k) { return C[k].kg2022; }).map(function (k) { return { k: k, v: C[k].kg2022, name: C[k].name }; })
      .sort(function (a, b) { return b.v - a.v; });
    hbars($('gw-gen'), gen, {
      fmt: kgy, unitTick: ' kg', noPick: true, name: nameOf, aria: 'Municipal solid waste per person a year, ' + gRegion + ', 2022',
      tip: function (d) {
        var c = C[d.k];
        return '<b>' + c.name + '</b>' + row(COUNTRY, '2022 (estimate)', kgy(c.kg2022)) + row('transparent', '2050 (projection)', kgy(c.kg2050)) +
          row('transparent', 'Total, 2022', nf0.format(c.t2022 / 1000) + ' kt');
      }
    });
    function stack(key, yk, groups, cols, sortI) {
      var left = [];
      var items = inReg.filter(function (k) { if (!C[k][key]) return false; if (!gOk(C[k][yk])) { left.push(C[k].name + (C[k][yk] ? ' (' + C[k][yk] + ')' : '')); return false; } return true; })
        .map(function (k) { return { k: k, name: C[k].name, y: C[k][yk], old: !!C[k][yk], parts: shares(C[k], key, groups), v: 100 }; });
      items.sort(function (a, b) { return sortI.reduce(function (s, i) { return s + b.parts[i] - a.parts[i]; }, 0); });
      return { items: items, left: left };
    }
    function stackTip(groups, cols, last) {
      return function (d) {
        return '<b>' + d.name + ', ' + (d.y || 'year n/a') + '</b>' + groups.map(function (gq, i) { return row(cols[i], gq[1], p(d.parts[i])); }).join('') +
          (d.parts[groups.length] > 0.5 ? row(GRAY, last, p(d.parts[groups.length])) : '');
      };
    }
    var sc = stack('comp', 'comp_year', CG, CCOL, [3]), st = stack('treat', 'treat_year', TG, TCOL, [0, 1]);
    var noData = function (id) { clear($(id)); $(id).querySelectorAll('.empty').forEach(function (n) { n.remove(); }); };
    [['gw-comp', sc, CG, CCOL, 'Other', 'Composition of municipal solid waste, ' + gRegion + ', percent'],
     ['gw-treat', st, TG, TCOL, 'Not reported', 'Treatment of municipal solid waste, ' + gRegion + ', percent']].forEach(function (x) {
      noData(x[0]);
      if (x[1].items.length) hbars($(x[0]), x[1].items, { fmt: p, unitTick: ' %', colors: x[3], noPick: true, name: nameOf, aria: x[5], tip: stackTip(x[2], x[3], x[4]) });
      else $(x[0]).insertAdjacentHTML('afterbegin', '<p class="empty">No countries with data for these years.</p>');
      $(x[0] + '-left').textContent = x[1].left.length ? 'Not shown, as the data is older than ' + G_RECENT + ': ' + x[1].left.join(', ') + '.' : '';
    });
  }
  function setupGlobal() {
    var box = $('gw-region');
    box.innerHTML = GW.regions.map(function (r) { return '<button type="button" data-r="' + r + '" aria-pressed="' + (r === gRegion) + '">' + r + '</button>'; }).join('');
    box.querySelectorAll('button').forEach(function (b) {
      b.addEventListener('click', function () {
        gRegion = b.dataset.r;
        try { localStorage.setItem('gfi-waste-region', gRegion); } catch (e) { }
        box.querySelectorAll('button').forEach(function (x) { x.setAttribute('aria-pressed', x === b); });
        if (window.gfiHoldHeight) window.gfiHoldHeight();
        globalView();
      });
    });
    document.querySelectorAll('#gw-years button').forEach(function (b) {
      b.addEventListener('click', function () {
        gYears = b.dataset.y;
        document.querySelectorAll('#gw-years button').forEach(function (x) { x.setAttribute('aria-pressed', x === b); });
        if (window.gfiHoldHeight) window.gfiHoldHeight();
        globalView();
      });
    });
  }
  fetch('data/markets/global_waste.json', { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error('global'); return r.json(); }).then(function (d) {
    GW = d;
    if (GW.regions.indexOf(gRegion) < 0) gRegion = 'Sub-Saharan Africa';
    setupGlobal();
    globalView();
    onWidth(globalView);
  }).catch(function (e) { console.error(e); $('gw-tiles').innerHTML = '<p class="empty">The global data could not be loaded.</p>'; });

  fetch('data/markets/waste.json', { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error('waste'); return r.json(); }).then(function (d) {
    W = d;
    var geos = Object.keys(W.names).filter(function (g) { return g !== EUK; }).sort(function (a, b) { return name(a).localeCompare(name(b)); });
    if (!W.names[cur] || cur === EUK) cur = '';
    var sel = $('w-country');
    sel.innerHTML = '<option value="">No country (EU-27 only)</option>' + geos.map(function (g) { return '<option value="' + g + '">' + name(g) + '</option>'; }).join('');
    sel.value = cur;
    sel.addEventListener('change', function () { setCountry(sel.value); });
    document.querySelectorAll('#tr-mode button').forEach(function (b) {
      b.addEventListener('click', function () {
        tradeMode = b.dataset.m;
        document.querySelectorAll('#tr-mode button').forEach(function (x) { x.setAttribute('aria-pressed', x === b); });
        trade();
      });
    });
    drawAll();
    onWidth(drawAll);
  }).catch(function (e) {
    console.error(e);
    ['bio-tiles', 'fw-tiles', 'bag-tiles', 'pl-tiles', 'pk-tiles', 'tr-tiles'].forEach(function (id) { $(id).innerHTML = '<p class="empty">The data could not be loaded. Please try again later.</p>'; });
  });
})();
