/* GFI BESS Market Monitor - renders data/bess/*.json (built by scripts/bess/build_bess_data.py) */
(function () {
  'use strict';

  var COUNTRY = { US: 'United States', GB: 'United Kingdom', DE: 'Germany', AU: 'Australia' };
  var SHORT = { US: 'US', GB: 'UK', DE: 'DE', AU: 'AU' };
  var STAGES = ['operational', 'construction', 'consented', 'planning'];
  var STAGE_LABEL = { operational: 'Operational', construction: 'Under construction', consented: 'Consented', planning: 'In planning' };
  var css = getComputedStyle(document.querySelector('.viz-root'));
  var color = function (name) { return css.getPropertyValue(name).trim(); };
  var SERIES = { US: color('--series-us'), GB: color('--series-gb'), DE: color('--series-de'), AU: color('--series-au') };
  var STAGE_COLOR = {};
  STAGES.forEach(function (s) { STAGE_COLOR[s] = color('--stage-' + s); });

  var nf0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
  var nf1 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  var gw = function (mw) { return nf1.format(mw / 1000) + ' GW'; };
  var mwf = function (mw) { return mw == null ? '–' : nf0.format(mw) + ' MW'; };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var $ = function (id) { return document.getElementById(id); };
  var SVGNS = 'http://www.w3.org/2000/svg';
  function el(tag, attrs, parent) {
    var n = document.createElementNS(SVGNS, tag);
    for (var k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  }
  // bar with rounded data-end (top for columns, right for rows); r <= 4
  function roundedPath(x, y, w, h, end) {
    if (end === 'none') return 'M' + x + ',' + y + 'h' + w + 'v' + h + 'h' + -w + 'z';
    var r = Math.min(4, end === 'top' ? h : w, (end === 'top' ? w : h) / 2);
    if (r <= 0) return 'M' + x + ',' + y + 'h' + w + 'v' + h + 'h' + -w + 'z';
    if (end === 'top') {
      return 'M' + x + ',' + (y + h) + 'V' + (y + r) + 'Q' + x + ',' + y + ' ' + (x + r) + ',' + y +
        'H' + (x + w - r) + 'Q' + (x + w) + ',' + y + ' ' + (x + w) + ',' + (y + r) + 'V' + (y + h) + 'Z';
    }
    return 'M' + x + ',' + y + 'H' + (x + w - r) + 'Q' + (x + w) + ',' + y + ' ' + (x + w) + ',' + (y + r) +
      'V' + (y + h - r) + 'Q' + (x + w) + ',' + (y + h) + ' ' + (x + w - r) + ',' + (y + h) + 'H' + x + 'Z';
  }
  function niceMax(v) {
    var p = Math.pow(10, Math.floor(Math.log10(v))), m = v / p;
    var n = m <= 1 ? 1 : m <= 1.5 ? 1.5 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10;
    return n * p;
  }

  // ---------- tooltip ----------
  function tooltip(container) {
    container.querySelectorAll('.tip').forEach(function (n) { n.remove(); });
    var t = document.createElement('div');
    t.className = 'tip';
    t.setAttribute('role', 'status');
    container.appendChild(t);
    return {
      show: function (html, x, y) {
        t.innerHTML = html;
        t.classList.add('on');
        var cw = container.clientWidth, tw = t.offsetWidth, th = t.offsetHeight;
        var left = Math.min(Math.max(x + 14, 0), cw - tw);
        if (x + 14 + tw > cw) left = Math.max(x - tw - 14, 0);
        t.style.left = left + 'px';
        t.style.top = Math.max(y - th - 10, 0) + 'px';
      },
      hide: function () { t.classList.remove('on'); }
    };
  }
  function tipRow(sw, label, value) {
    return '<div class="row"><span><i style="background:' + sw + '"></i>' + esc(label) + '</span><span>' + value + '</span></div>';
  }

  // ---------- KPI tiles ----------
  function renderTiles(S) {
    var t = S.total_mw, us = S.countries.US || {};
    var tiles = [
      { k: 'Operational capacity', v: gw(t.operational), d: 'Battery storage in commercial operation' },
      { k: 'Under construction', v: gw(t.construction), d: 'Projects currently being built' },
      { k: 'Consented & in planning', v: gw(t.consented + t.planning), d: 'Approved or seeking approval' },
      { k: 'Projects tracked', v: nf0.format(S.projects), d: us.avg_duration_h ? 'US average duration ' + nf1.format(us.avg_duration_h) + ' h' : '' }
    ];
    $('tiles').innerHTML = tiles.map(function (x) {
      return '<div class="tile"><div class="k">' + x.k + '</div><div class="v">' + x.v + '</div><div class="d">' + x.d + '</div></div>';
    }).join('');
    var sm = S.small_systems && S.small_systems.DE;
    if (sm && $('small-note')) {
      $('small-note').innerHTML = '<b>Not included above:</b> Germany also has ' + nf0.format(sm.units) + ' operational battery systems below ' +
        nf0.format(sm.threshold_mw) + ' MW, mostly household batteries next to rooftop solar, totalling <b>' + gw(sm.mw) + '</b> and ' +
        nf1.format(sm.mwh / 1000) + ' GWh. Other countries\' sources do not cover systems this small, so they are shown separately.';
      $('small-note').hidden = false;
    }
  }

  // ---------- Market growth: stacked columns ----------
  function renderGrowth(S) {
    var box = $('growth');
    var countries = S.growth_countries || Object.keys(S.countries);
    var rows = S.growth.filter(function (r) { return r.year >= 2015; });
    var genYear = new Date(S.meta.generated).getUTCFullYear();
    $('growth-legend').innerHTML = countries.map(function (c) {
      return '<span><i style="background:' + SERIES[c] + '"></i>' + COUNTRY[c] + '</span>';
    }).join('');
    var tip = tooltip(box);

    function draw() {
      box.querySelectorAll('svg').forEach(function (n) { n.remove(); });
      var W = box.clientWidth, H = W < 600 ? 260 : 340;
      var m = { t: 12, r: 36, b: 28, l: 44 };
      var iw = W - m.l - m.r, ih = H - m.t - m.b;
      var totals = rows.map(function (r) { return countries.reduce(function (a, c) { return a + (r[c] || 0); }, 0); });
      var ymax = niceMax(Math.max.apply(null, totals));
      var svg = el('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Annual battery storage additions by country, MW' });
      box.insertBefore(svg, box.firstChild);
      var g = el('g', { transform: 'translate(' + m.l + ',' + m.t + ')' }, svg);
      for (var i = 0; i <= 4; i++) {
        var v = ymax * i / 4, y = ih - ih * i / 4;
        el('line', { x1: 0, x2: iw, y1: y, y2: y, stroke: i === 0 ? color('--axis') : color('--grid'), 'stroke-width': 1 }, g);
        el('text', { x: -8, y: y + 4, 'text-anchor': 'end' }, g).textContent = (v / 1000) + (i === 4 ? ' GW' : '');
      }
      var step = iw / rows.length, bw = Math.max(4, Math.min(36, step * 0.62));
      var every = W < 600 ? 2 : 1;
      rows.forEach(function (r, i) {
        var cx = i * step + step / 2, x = cx - bw / 2, base = ih;
        var drawn = countries.filter(function (c) { return r[c]; });
        drawn.forEach(function (c, j) {
          var h = ih * r[c] / ymax;
          var top = j === drawn.length - 1;
          var gap = j > 0 ? 2 : 0;           // 2px surface gap between stacked segments
          var hh = Math.max(h - gap, 0.5);
          el('path', { d: roundedPath(x, base - h, bw, hh, top ? 'top' : 'none'), fill: SERIES[c] }, g);
          base -= h;
        });
        if ((rows.length - 1 - i) % every === 0) {
          el('text', { x: cx, y: ih + 18, 'text-anchor': 'middle' }, g).textContent = r.year + (r.year === genYear ? '*' : '');
        }
        // direct label on the tallest column only
        if (totals[i] === Math.max.apply(null, totals)) {
          el('text', { x: cx, y: base - 8, 'text-anchor': 'middle', class: 'lbl' }, g).textContent = nf1.format(totals[i] / 1000) + ' GW';
        }
        var hit = el('rect', { x: i * step, y: 0, width: step, height: ih, fill: 'transparent' }, g);
        function show(ev) {
          var html = '<b>' + r.year + (r.year === genYear ? ' (year to date)' : '') + '</b>';
          countries.forEach(function (c) { html += tipRow(SERIES[c], COUNTRY[c], mwf(r[c] || 0)); });
          html += tipRow('transparent', 'Total', mwf(totals[i]));
          var b = box.getBoundingClientRect();
          tip.show(html, (ev.touches ? ev.touches[0].clientX : ev.clientX) - b.left, (ev.touches ? ev.touches[0].clientY : ev.clientY) - b.top);
        }
        hit.addEventListener('mousemove', show);
        hit.addEventListener('touchstart', show, { passive: true });
        hit.addEventListener('mouseleave', tip.hide);
      });
    }
    draw();
    onWidth(draw);
  }

  // ---------- Country analysis: horizontal stacked bars by stage ----------
  function renderCountries(S) {
    var box = $('countries');
    var codes = Object.keys(S.countries).sort(function (a, b) {
      return sumStages(S.countries[b]) - sumStages(S.countries[a]);
    });
    $('stage-legend').innerHTML = STAGES.map(function (s) {
      return '<span><i style="background:' + STAGE_COLOR[s] + '"></i>' + STAGE_LABEL[s] + '</span>';
    }).join('');
    var tip = tooltip(box);

    function draw() {
      box.querySelectorAll('svg').forEach(function (n) { n.remove(); });
      var W = box.clientWidth, row = 44, gapRow = 26;
      var m = { t: 4, r: 70, b: 26, l: W < 600 ? 34 : 130 };
      var H = m.t + m.b + codes.length * row + (codes.length - 1) * gapRow;
      var iw = W - m.l - m.r;
      var xmax = niceMax(Math.max.apply(null, codes.map(function (c) { return sumStages(S.countries[c]); })));
      var svg = el('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Battery storage capacity by country and project stage, MW' });
      box.insertBefore(svg, box.firstChild);
      var g = el('g', { transform: 'translate(' + m.l + ',' + m.t + ')' }, svg);
      var ih = H - m.t - m.b;
      var div = [4, 5, 3, 2].filter(function (n) { return Number.isInteger(xmax / 1000 / n); })[0] || 4;
      for (var i = 0; i <= div; i++) {
        var x = iw * i / div;
        el('line', { x1: x, x2: x, y1: 0, y2: ih, stroke: i === 0 ? color('--axis') : color('--grid') }, g);
        el('text', { x: x, y: ih + 18, 'text-anchor': i === 0 ? 'start' : 'middle' }, g).textContent = (xmax * i / div / 1000) + (i === div ? ' GW' : '');
      }
      codes.forEach(function (c, k) {
        var d = S.countries[c], y = k * (row + gapRow), x0 = 0;
        el('text', { x: -10, y: y + row / 2 + 4, 'text-anchor': 'end', class: 'lbl' }, g).textContent = W < 600 ? SHORT[c] : COUNTRY[c];
        var parts = STAGES.filter(function (s) { return d.mw[s] > 0; });
        var rowHit = el('rect', { x: -m.l, y: y - gapRow / 2, width: W, height: row + gapRow, fill: 'transparent' }, g);
        function showRow(ev) {
          var bb = box.getBoundingClientRect();
          var html = '<b>' + COUNTRY[c] + '</b>';
          STAGES.forEach(function (s) { if (d.mw[s] > 0) html += tipRow(STAGE_COLOR[s], STAGE_LABEL[s], mwf(d.mw[s])); });
          html += tipRow('transparent', 'Total', mwf(sumStages(d)));
          tip.show(html, (ev.touches ? ev.touches[0].clientX : ev.clientX) - bb.left, (ev.touches ? ev.touches[0].clientY : ev.clientY) - bb.top);
        }
        rowHit.addEventListener('mousemove', showRow);
        rowHit.addEventListener('touchstart', showRow, { passive: true });
        rowHit.addEventListener('mouseleave', tip.hide);
        parts.forEach(function (s, j) {
          var w = iw * d.mw[s] / xmax, gap = j > 0 ? 2 : 0;
          var p = el('path', { d: roundedPath(x0 + gap, y, Math.max(w - gap, 0.5), row, j === parts.length - 1 ? 'right' : 'none'), fill: STAGE_COLOR[s] }, g);
          p.style.pointerEvents = 'none';
          x0 += w;
        });
        el('text', { x: x0 + 8, y: y + row / 2 + 4, class: 'lbl' }, g).textContent = nf1.format(sumStages(d) / 1000) + ' GW';
      });
    }
    draw();
    onWidth(draw);

    // table view (exact numbers)
    var head = '<tr><th>Country</th>' + STAGES.map(function (s) { return '<th>' + STAGE_LABEL[s] + ' (MW)</th>'; }).join('') +
      '<th>Projects</th><th>Avg. operational size</th><th>Avg. duration</th></tr>';
    var body = codes.map(function (c) {
      var d = S.countries[c];
      return '<tr><td>' + COUNTRY[c] + '</td>' + STAGES.map(function (s) { return '<td>' + nf0.format(d.mw[s]) + '</td>'; }).join('') +
        '<td>' + nf0.format(d.projects) + '</td><td>' + mwf(d.avg_operational_mw) + '</td><td>' +
        (d.avg_duration_h ? nf1.format(d.avg_duration_h) + ' h' : 'n/a') + '</td></tr>';
    }).join('');
    $('country-table').innerHTML = '<thead>' + head + '</thead><tbody>' + body + '</tbody>';
  }
  function sumStages(d) { return STAGES.reduce(function (a, s) { return a + (d.mw[s] || 0); }, 0); }

  // ---------- Project database ----------
  function renderProjects(P) {
    var all = P.projects, shown = 25, sortKey = 'mw', sortDir = -1;
    var q = $('q'), fc = $('f-country'), fs = $('f-stage');
    fc.innerHTML = '<option value="">All countries</option>' + Object.keys(COUNTRY).map(function (c) { return '<option value="' + c + '">' + COUNTRY[c] + '</option>'; }).join('');
    fs.innerHTML = '<option value="">All stages</option>' + STAGES.map(function (s) { return '<option value="' + s + '">' + STAGE_LABEL[s] + '</option>'; }).join('');

    function filtered() {
      var term = q.value.trim().toLowerCase(), c = fc.value, s = fs.value;
      var rows = all.filter(function (p) {
        if (c && p.c !== c) return false;
        if (s && p.s !== s) return false;
        if (term && (p.n + ' ' + p.o + ' ' + p.r).toLowerCase().indexOf(term) === -1) return false;
        return true;
      });
      rows.sort(function (a, b) {
        var x = a[sortKey], y = b[sortKey];
        if (x == null && y == null) return 0;
        if (x == null) return 1;
        if (y == null) return -1;
        return (typeof x === 'string' ? x.localeCompare(y) : x - y) * sortDir;
      });
      return rows;
    }
    function draw() {
      var rows = filtered();
      $('count').textContent = nf0.format(rows.length) + ' projects · ' + gw(rows.reduce(function (a, p) { return a + p.mw; }, 0));
      var html = rows.slice(0, shown).map(function (p) {
        return '<tr><td>' + esc(p.n) + '<span class="owner">' + esc(p.o) + '</span></td>' +
          '<td class="hide-sm">' + SHORT[p.c] + (p.r ? ' · ' + esc(p.r) : '') + '</td>' +
          '<td><span class="stage"><i style="background:' + STAGE_COLOR[p.s] + '"></i>' + STAGE_LABEL[p.s] + '</span></td>' +
          '<td class="num">' + nf0.format(p.mw) + '</td>' +
          '<td class="num hide-sm">' + (p.mwh ? nf0.format(p.mwh) : '–') + '</td>' +
          '<td class="num hide-sm">' + (p.y || '–') + '</td></tr>';
      }).join('');
      $('ptbody').innerHTML = html || '<tr><td colspan="6" class="empty">No projects match these filters.</td></tr>';
      $('more').hidden = rows.length <= shown;
      document.querySelectorAll('.ptable th button').forEach(function (b) {
        if (b.dataset.k === sortKey) b.setAttribute('aria-sort', sortDir > 0 ? 'ascending' : 'descending');
        else b.removeAttribute('aria-sort');
      });
    }
    var reset = function () { shown = 25; draw(); };
    q.addEventListener('input', debounce(reset, 150));
    fc.addEventListener('change', reset);
    fs.addEventListener('change', reset);
    $('more').addEventListener('click', function () { shown += 50; draw(); });
    document.querySelectorAll('.ptable th button').forEach(function (b) {
      b.addEventListener('click', function () {
        if (sortKey === b.dataset.k) sortDir = -sortDir;
        else { sortKey = b.dataset.k; sortDir = b.dataset.k === 'n' ? 1 : -1; }
        draw();
      });
    });
    $('csv').addEventListener('click', function () {
      var src = { US: 'EIA-860M (public domain)', GB: 'UK REPD (Open Government Licence v3.0)', DE: 'Bundesnetzagentur, Marktstammdatenregister (dl-de/by-2-0); modified by GFI', AU: 'AEMO, NEM Generation Information (AEMO copyright permission); modified by GFI' };
      var lines = [['project', 'operator', 'country', 'region', 'stage', 'mw', 'mwh', 'year', 'latitude', 'longitude', 'source'].join(',')];
      filtered().forEach(function (p) {
        lines.push([p.n, p.o, COUNTRY[p.c], p.r, STAGE_LABEL[p.s], p.mw, p.mwh, p.y, p.lat, p.lon, src[p.c]].map(function (v) {
          v = v == null ? '' : String(v);
          return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
        }).join(','));
      });
      var blob = new Blob([lines.join('\n')], { type: 'text/csv' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'gfi-bess-projects.csv';
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    });
    draw();
  }

  // ---------- Sources ----------
  function renderSources(S) {
    var srcs = S.meta.sources;
    $('sources').innerHTML = Object.keys(srcs).map(function (c) {
      var s = srcs[c];
      return '<div><h4>' + COUNTRY[c] + '</h4><p>' + esc(s.name) + '<br>Licence: <a href="' + esc(s.licence_url) + '" target="_blank" rel="noopener">' +
        esc(s.licence) + '</a><br>' + (s.file ? 'File: <a href="' + esc(s.file) + '" target="_blank" rel="noopener">' + esc(s.file.split('/').pop()) + '</a>' : esc(s.note || '')) +
        (s.attribution ? '<br>' + esc(s.attribution) : '') + '</p></div>';
    }).join('');
    $('notes').innerHTML = S.meta.notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('');
    var d = new Date(S.meta.generated);
    $('updated').textContent = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
    // countries whose source could not be read this time: say that their data is older
    var old = Object.keys(srcs).filter(function (c) { return !srcs[c].file; }).map(function (c) {
      var f = srcs[c].fetched;
      return S.meta.countries[c] + (f ? ' (' + new Date(f).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) + ')' : '');
    });
    if (old.length) {
      $('stale').textContent = 'Except ' + old.join(', ') + ': the source could not be reached, so data from an earlier update is shown.';
      $('stale').hidden = false;
    }
  }

  function debounce(fn, ms) {
    var t;
    return function () { clearTimeout(t); t = setTimeout(fn, ms || 120); };
  }
  function onWidth(fn) {  // redraw only when the width changes: phones fire resize when the address bar hides
    var w = window.innerWidth;
    window.addEventListener('resize', debounce(function () {
      if (window.innerWidth === w) return;
      w = window.innerWidth;
      if (window.gfiHoldHeight) window.gfiHoldHeight();
      fn();
    }));
  }

  fetch('data/bess/summary.json', { cache: 'no-cache' }).then(function (r) { return r.json(); }).then(function (S) {
    renderTiles(S);
    renderGrowth(S);
    renderCountries(S);
    renderSources(S);
    return fetch('data/bess/projects.json', { cache: 'no-cache' }).then(function (r) { return r.json(); }).then(renderProjects);
  }).catch(function (e) {
    console.error(e);
    $('tiles').innerHTML = '<p class="empty">The data could not be loaded. Please try again later.</p>';
  });
})();
