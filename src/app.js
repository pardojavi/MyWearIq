/* MyWearIQ · app.js — estado, eventos y pintado.
   Conecta domain.js, rules.js, services.js, charts.js y Leaflet.
   Dos pantallas: formulario (salida) y resultados (qué ponerme). */
(function () {
  'use strict';

  var D = window.Domain, R = window.ClothingRules, S = window.Services;
  var $ = function (id) { return document.getElementById(id); };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function num(v, dec) {
    if (v == null || !isFinite(v)) return '—';
    var s = dec ? Number(v).toFixed(dec) : String(Math.round(v));
    return s.replace('.', ',');
  }
  function dur(min) {
    if (min == null || !isFinite(min)) return '—';
    var h = Math.floor(min / 60), m = Math.round(min - h * 60);
    if (m === 60) { h++; m = 0; }
    return h + ' h ' + (m < 10 ? '0' : '') + m + ' min';
  }
  function durShort(min) {
    var h = Math.floor(min / 60), m = Math.round(min - h * 60);
    if (m === 60) { h++; m = 0; }
    return h + ' h ' + (m < 10 ? '0' : '') + m;
  }
  /* como durShort, pero en minutos si no llega a la hora */
  function durSmart(min) {
    if (min == null || !isFinite(min)) return '—';
    if (min < 60) return Math.round(min) + ' min';
    return durShort(min);
  }

  /* ---------------- estado ---------------- */
  var st = {
    origin: null, dest: null, track: null, samples: null,
    series: null, stats: null, rec: null, profiles: null,
    hourlies: null,
    departureMin: null, arrivalMin: null, windowMin: null, arrivalGiven: null,
    date: null, totalKm: null, hasEle: false, up: 0, down: 0,
    hasBearing: false, xMode: 'km', colorby: 'feel', cursor: 0,
    demo: false, busy: false
  };

  /* ---------------- tema (automático por defecto) ---------------- */
  function readStored(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function writeStored(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* sin storage */ } }
  var THEME_KEY = 'mwiq:theme';
  var mediaDark = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  var themePref = readStored(THEME_KEY);
  if (themePref !== 'light' && themePref !== 'dark') themePref = 'auto';

  function applyTheme() {
    if (themePref === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', themePref);
  }
  function refreshThemePressed() {
    Array.prototype.forEach.call($('theme').querySelectorAll('[data-theme-opt]'), function (b) {
      var on = b.getAttribute('data-theme-opt') === themePref;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.classList.toggle('on', on);
    });
  }
  applyTheme();
  refreshThemePressed();
  $('theme').addEventListener('click', function (ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest('[data-theme-opt]') : null;
    if (!b) return;
    themePref = b.getAttribute('data-theme-opt');
    writeStored(THEME_KEY, themePref);
    applyTheme();
    refreshThemePressed();
    /* los mapas y gráficas leen los tokens CSS al pintar */
    renderMap();
    renderCharts();
  });
  if (mediaDark && mediaDark.addEventListener) {
    mediaDark.addEventListener('change', function () {
      if (themePref === 'auto') { renderMap(); renderCharts(); }
    });
  }

  /* ---------------- mensajes ---------------- */
  function msg(text, kind) {
    var el = $('msg');
    el.textContent = text || '';
    el.className = 'status' + (kind ? ' ' + kind : '');
  }

  /* ---------------- mapa ---------------- */
  var map = null, layerRoute = null, layerMarks = null;
  var SCALES = {
    feel: {
      key: 'feel', name: 'Sensación térmica', unit: '°C',
      stops: [[-5, '#1D4E89'], [8, '#5FA8E0'], [17, '#F0B83F'], [25, '#C2410C']],
      caps: ['-5°', '25°']
    },
    rain: {
      key: 'precip', name: 'Lluvia', unit: 'mm/h',
      stops: [[0, '#9AA7B2'], [0.3, '#6AA2E8'], [1, '#2A73D6'], [3, '#1B3FA0']],
      caps: ['0', '3 mm/h']
    },
    headwind: {
      key: 'headwind', name: 'Viento de cara', unit: 'km/h',
      stops: [[-20, '#2E9E6B'], [0, '#AAB5BD'], [20, '#C8452B']],
      caps: ['−20 de cola', '20 de cara']
    }
  };
  function hexRgb(h) {
    h = h.replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function scaleColor(scale, v) {
    if (v == null || !isFinite(v)) return '#8A98A3';
    var s = scale.stops;
    if (v <= s[0][0]) return s[0][1];
    for (var i = 1; i < s.length; i++) {
      if (v <= s[i][0]) {
        var f = (v - s[i - 1][0]) / (s[i][0] - s[i - 1][0] || 1);
        var a = hexRgb(s[i - 1][1]), b = hexRgb(s[i][1]);
        return 'rgb(' + Math.round(a[0] + (b[0] - a[0]) * f) + ',' +
          Math.round(a[1] + (b[1] - a[1]) * f) + ',' +
          Math.round(a[2] + (b[2] - a[2]) * f) + ')';
      }
    }
    return s[s.length - 1][1];
  }
  function cssToken(name) {
    return (getComputedStyle(document.documentElement).getPropertyValue(name) || '').trim();
  }

  function initMap() {
    if (typeof L === 'undefined') return; /* se ve el texto de reserva */
    $('map').textContent = '';
    map = L.map('map', { zoomControl: true }).setView([40.2, -3.7], 6);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18, attribution: '© colaboradores de OpenStreetMap'
    }).addTo(map);
    layerRoute = L.layerGroup().addTo(map);
    layerMarks = L.layerGroup().addTo(map);
    map.on('click', function (e) {
      if (st.track) return;
      setOrigin(e.latlng.lat, e.latlng.lng, 'Punto marcado en el mapa');
    });
  }

  function clearLayers() {
    if (layerRoute) layerRoute.clearLayers();
    if (layerMarks) layerMarks.clearLayers();
  }

  function renderMap() {
    if (!map || !st.series) return;
    clearLayers();
    var ser = st.series;
    var scale = SCALES[st.colorby] || SCALES.feel;
    var n = ser.length;
    if (n > 1) {
      for (var i = 0; i < n - 1; i++) {
        var v = scale.key === 'headwind'
          ? ((ser[i].headwind != null && ser[i + 1].headwind != null)
            ? (ser[i].headwind + ser[i + 1].headwind) / 2 : null)
          : ser[i][scale.key];
        L.polyline([[ser[i].lat, ser[i].lon], [ser[i + 1].lat, ser[i + 1].lon]], {
          color: scaleColor(scale, v), weight: 5, opacity: 0.95, lineCap: 'round'
        }).addTo(layerRoute);
      }
    }
    var start = ser[0], end = ser[n - 1];
    L.circleMarker([start.lat, start.lon], {
      radius: 7, color: cssToken('--surface') || '#fff', weight: 2,
      fillColor: cssToken('--good') || '#23824F', fillOpacity: 1
    }).addTo(layerMarks).bindTooltip('Salida');
    if (n > 1 && (end.lat !== start.lat || end.lon !== start.lon)) {
      L.circleMarker([end.lat, end.lon], {
        radius: 7, color: cssToken('--surface') || '#fff', weight: 2,
        fillColor: cssToken('--bad') || '#BE3A34', fillOpacity: 1
      }).addTo(layerMarks).bindTooltip('Llegada');
    }
    L.circleMarker([start.lat, start.lon], {
      radius: 5, color: cssToken('--accent') || '#0A6B88', weight: 2,
      fillColor: cssToken('--surface') || '#fff', fillOpacity: 0.9, className: 'cursor-dot'
    }).addTo(layerMarks);

    if (n > 1) {
      var b = L.latLngBounds(ser.map(function (s) { return [s.lat, s.lon]; }));
      map.fitBounds(b, { padding: [22, 22], maxZoom: 14 });
    } else {
      map.setView([start.lat, start.lon], 11);
    }
    moveCursorMarker();
    renderLegend(scale);
  }

  function moveCursorMarker() {
    if (!map || !st.series || !layerMarks) return;
    layerMarks.eachLayer(function (ly) {
      if (ly.options && ly.options.className === 'cursor-dot') {
        var s = st.series[st.cursor];
        if (s) ly.setLatLng([s.lat, s.lon]);
      }
    });
  }

  function renderLegend(scale) {
    var grad = 'linear-gradient(90deg,' + scale.stops.map(function (s, i) {
      return s[1] + ' ' + (i / (scale.stops.length - 1) * 100).toFixed(1) + '%';
    }).join(',') + ')';
    $('legend').innerHTML =
      '<span class="cap">' + esc(scale.caps[0]) + '</span>' +
      '<span class="grad" style="background:' + grad + '"></span>' +
      '<span class="cap">' + esc(scale.caps[1]) + '</span>';
  }

  /* ---------------- geolocalización y búsqueda ---------------- */
  function setOrigin(lat, lon, label) {
    st.origin = { lat: lat, lon: lon, label: label };
    var txt = label + ' · ' + num(lat, 4) + ', ' + num(lon, 4);
    $('here-info').textContent = txt;
    $('here-info').className = 'hint ok';
    $('place-info').textContent = txt;
    $('place-info').className = 'hint ok';
  }
  function setDest(lat, lon, label) {
    st.dest = { lat: lat, lon: lon, label: label };
    $('dest-info').textContent = label + ' · ' + num(lat, 4) + ', ' + num(lon, 4);
    $('dest-info').className = 'hint ok';
  }

  $('locate').addEventListener('click', function () {
    if (!navigator.geolocation) {
      msg('Este navegador no permite la geolocalización. Elige un lugar o carga un track.', 'err');
      return;
    }
    msg('Buscando tu ubicación…', 'ok');
    navigator.geolocation.getCurrentPosition(function (pos) {
      setOrigin(pos.coords.latitude, pos.coords.longitude, 'Mi ubicación');
      msg('Ubicación encontrada.', 'ok');
    }, function () {
      msg('No se ha podido obtener tu ubicación. Elige un lugar o carga un track GPX.', 'err');
    }, { timeout: 15000, maximumAge: 300000 });
  });

  function wireSearch(inputId, goId, listId, infoId, done) {
    var input = $(inputId), go = $(goId), list = $(listId), info = $(infoId);
    function run() {
      var q = input.value.trim();
      if (!q) { info.textContent = ''; list.textContent = ''; return; }
      info.textContent = 'Buscando…'; info.className = 'hint';
      list.textContent = '';
      S.geocode(q).then(function (rs) {
        if (!rs.length) { info.textContent = 'Sin resultados para «' + q + '».'; info.className = 'hint err'; return; }
        info.textContent = 'Elige un resultado:'; info.className = 'hint';
        rs.forEach(function (r) {
          var li = document.createElement('li');
          var b = document.createElement('button');
          b.type = 'button';
          var sub = [r.admin1, r.country].filter(Boolean).join(' · ');
          b.innerHTML = esc(r.name) + (sub ? '<span class="sub2">' + esc(sub) + '</span>' : '');
          b.addEventListener('click', function () {
            done(r.latitude, r.longitude, r.name + (sub ? ' (' + sub + ')' : ''));
            list.textContent = '';
          });
          li.appendChild(b);
          list.appendChild(li);
        });
      }).catch(function (e) {
        info.textContent = e && e.message ? e.message : 'Error de búsqueda.';
        info.className = 'hint err';
      });
    }
    go.addEventListener('click', run);
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); run(); }
    });
  }
  wireSearch('place-q', 'place-go', 'place-results', 'place-info', setOrigin);
  wireSearch('dest-q', 'dest-go', 'dest-results', 'dest-info', setDest);

  /* ---------------- track GPX ---------------- */
  function loadTrackText(text, name) {
    var pts = D.parseGpx(text);
    var tr = D.buildTrack(pts);
    st.track = tr;
    var info = name ? name + ' · ' : '';
    info += tr.pts.length + ' puntos · ' + num(tr.totalKm, 1) + ' km';
    info += tr.hasEle
      ? ' · desnivel +' + Math.round(tr.up) + ' / −' + Math.round(tr.down) + ' m'
      : ' · sin altitud (la usará la previsión)';
    $('track-info').textContent = info;
    $('track-info').className = 'sub ok';
    $('gpx-label').textContent = name || 'Track cargado';
    return tr;
  }
  $('gpx').addEventListener('change', function () {
    var f = this.files && this.files[0];
    if (!f) return;
    var fr = new FileReader();
    fr.onload = function () {
      try {
        loadTrackText(String(fr.result), f.name);
        msg('Track cargado.', 'ok');
        syncOptions();
        updateSummaryLine();
      } catch (e) {
        st.track = null;
        $('gpx-label').textContent = 'Añadir track GPX';
        $('track-info').textContent = 'No se ha podido leer el archivo.';
        $('track-info').className = 'sub err';
        msg(e && e.message ? e.message : 'GPX no válido.', 'err');
      }
    };
    fr.onerror = function () { msg('No se ha podido leer el archivo.', 'err'); };
    fr.readAsText(f);
  });

  /* ---------------- cuándo (Hoy / Mañana / Otro) ---------------- */
  function setDay(day) {
    Array.prototype.forEach.call(document.querySelectorAll('#day [data-day]'), function (b) {
      var on = b.getAttribute('data-day') === day;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.classList.toggle('on', on);
    });
    $('date-wrap').hidden = day !== 'otro';
    if (day === 'hoy') $('date').value = D.addDays(D.today(), 0);
    else if (day === 'man') $('date').value = D.addDays(D.today(), 1);
  }
  Array.prototype.forEach.call(document.querySelectorAll('#day [data-day]'), function (b) {
    b.addEventListener('click', function () {
      setDay(b.getAttribute('data-day'));
    });
  });
  /* duración: chip fijo («1 h»…«5 h») o personalizada («Otra»: horas + minutos) */
  var durKey = '3';
  Array.prototype.forEach.call(document.querySelectorAll('#dur-chips [data-dur]'), function (b) {
    b.addEventListener('click', function () {
      setDurChip(b.getAttribute('data-dur'));
    });
  });
  function setDurChip(h) {
    durKey = h;
    Array.prototype.forEach.call(document.querySelectorAll('#dur-chips [data-dur]'), function (b) {
      var on = b.getAttribute('data-dur') === h;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.classList.toggle('on', on);
    });
    $('dur-custom').hidden = h !== 'otra';
  }
  /* minutos reales del campo personalizado (sin límites: los valida validate) */
  function customMinutes() {
    var h = parseInt($('dur-h').value, 10), m = parseInt($('dur-m').value, 10);
    if (!isFinite(h)) h = 0;
    if (!isFinite(m)) m = 0;
    return Math.max(0, h) * 60 + Math.max(0, m);
  }
  /* horas para resolveWindow: chip fijo o lo personalizado */
  function durationHours() {
    return durKey === 'otra' ? customMinutes() / 60 : parseFloat(durKey);
  }
  /* escribir la fecha a mano fuerza «Otro» */
  $('date').addEventListener('input', function () { setDay('otro'); });

  /* ---------------- desplegable de cambio de salida ---------------- */
  $('place-toggle').addEventListener('click', function () {
    var pane = $('pane-place');
    var open = pane.hidden;
    pane.hidden = !open;
    this.setAttribute('aria-expanded', open ? 'true' : 'false');
    this.textContent = open ? 'Cerrar' : 'Cambiar';
    if (open) $('place-q').focus();
  });

  /* ---------------- opciones (dependen del track, no de un modo) ---------------- */
  function syncOptions() {
    var track = !!st.track;
    var circ = $('circular').checked;
    var showRoute = !track && !circ;
    $('dest-wrap').hidden = !showRoute;
    $('dur-wrap').hidden = track;
    $('speed-wrap').hidden = !track;
    $('ret-label').textContent = track ? 'Hora de llegada (opcional)' : 'Hora de vuelta (opcional)';
  }
  $('circular').addEventListener('change', function () {
    syncOptions();
    updateSummaryLine();
  });

  /* ---------------- pestañas ---------------- */
  Array.prototype.forEach.call(document.querySelectorAll('.tabs [data-tab]'), function (b) {
    b.addEventListener('click', function () {
      Array.prototype.forEach.call(document.querySelectorAll('.tabs [data-tab]'), function (x) {
        x.classList.toggle('on', x === b);
        x.setAttribute('aria-selected', x === b ? 'true' : 'false');
        x.setAttribute('aria-pressed', x === b ? 'true' : 'false');
      });
      var wear = b.getAttribute('data-tab') === 'wear';
      $('tab-route').hidden = wear;
      $('tab-wear').hidden = !wear;
      if (!wear && map) setTimeout(function () { map.invalidateSize(); }, 30);
    });
  });

  /* ---------------- eje horizontal y coloreado ---------------- */
  Array.prototype.forEach.call($('xaxis').querySelectorAll('[data-x]'), function (b) {
    b.addEventListener('click', function () {
      st.xMode = b.getAttribute('data-x');
      Array.prototype.forEach.call($('xaxis').querySelectorAll('[data-x]'), function (x) {
        x.classList.toggle('on', x === b);
        x.setAttribute('aria-pressed', x === b ? 'true' : 'false');
      });
      renderCharts();
      renderReadout();
    });
  });
  $('colorby').addEventListener('change', function () {
    st.colorby = this.value;
    renderMap();
  });

  /* ---------------- tarjeta principal ---------------- */
  function renderHero() {
    var s = st.stats;
    if (!s) return;
    $('hero-label').textContent = st.demo
      ? 'Ejemplo con datos simulados: no es una previsión real'
      : 'Previsión en ruta';
    $('hero-temp-num').textContent = (s.air.min != null && s.air.max != null)
      ? num(s.air.min) + '–' + num(s.air.max) : '—';

    var feelTxt = 'Sensación en bici ';
    if (s.feel.min != null) feelTxt += '<strong>' + num(s.feel.min) + '–' + num(s.feel.max) + '</strong>°';

    var windTxt = 'Viento ';
    var gust = s.gustMax != null && isFinite(s.gustMax) ? num(s.gustMax) : null;
    if (s.headwindMean != null) {
      windTxt += 'de cara ' + num(Math.max(0, s.headwindMean)) + ' km/h' +
        (gust ? ' · rachas ' : ' km/h') + (gust && s.headwindMean != null ? gust + ' km/h' : '');
    } else if (gust) {
      windTxt += '· rachas de ' + gust + ' km/h';
    } else {
      windTxt = 'Viento sin datos';
    }
    var rainTxt = (s.rain.maxProb != null && s.rain.maxProb >= 20)
      ? 'Lluvia ' + num(s.rain.maxProb) + ' %'
      : 'Sin lluvia';

    $('hero-info').innerHTML =
      '<p class="hero-line">' + feelTxt + '</p>' +
      '<p class="hero-line">' + windTxt + ' · ' + rainTxt + '</p>';
  }

  /* ---------------- pestaña Ruta · datos del recorrido ---------------- */
  function renderRouteInfo() {
    var s = st.stats, parts = [];
    if (st.totalKm != null) parts.push(num(st.totalKm, 1) + ' km');
    else parts.push('duración ' + durShort(s.durationMin));
    if (st.hasEle) {
      parts.push('desnivel +' + Math.round(st.up) + ' / −' + Math.round(st.down) + ' m');
    }
    if (!st.track && !$('circular').checked && st.dest) parts.push('hasta ' + st.dest.label);
    if (!st.track && $('circular').checked) parts.push('ida y vuelta');
    parts.push('llegada ' + D.hhmm(s.arrivalMin));
    $('route-info').textContent = parts.join(' · ');
  }

  /* ---------------- pestaña Ruta · luz (salida y puesta de sol) ---------------- */
  function lightWord(v) {
    if (v == null || !isFinite(v)) return 'sin datos';
    if (v >= 85) return 'a pleno día';
    if (v >= 40) return 'con luz';
    if (v >= 12) return 'en penumbra';
    return 'en oscuridad';
  }

  function renderLight() {
    var el = $('lightcard'), rows = $('lightrows');
    var s = st.stats;
    var L = s && s.light;
    if (!st.series || !st.series.length || !L || L.start == null) { el.hidden = true; return; }
    var out = [];
    function row(k, v) {
      out.push('<div class="lrow"><span class="k">' + esc(k) + '</span>' +
        '<span class="v">' + v + '</span></div>');
    }
    if (L.sunrise != null && L.sunset != null) {
      var len = L.sunset - L.sunrise;
      row('Sol del día',
        'Amanece <strong>' + D.hhmm(L.sunrise) + '</strong> · se pone <strong>' +
        D.hhmm(L.sunset) + '</strong>' +
        (len > 0 ? ' <span class="dim">(' + durSmart(len) + ' de luz)</span>' : ''));
    }
    row('Al salir', lightWord(L.start) + ' <span class="dim">· ' + num(L.start) + ' %</span>');
    row('Al llegar', lightWord(L.end) + ' <span class="dim">· ' + num(L.end) + ' %</span>');
    row('Durante la ruta',
      durSmart(L.daylightMin) + ' con luz <span class="dim">· ' +
      durSmart(L.darkMin) + ' en oscuridad</span>');
    (L.events || []).forEach(function (ev) {
      if (ev.kind === 'sunrise') row('Amanece en ruta', '<strong>' + D.hhmm(ev.min) + '</strong>');
      else row('Se pone el sol', '<strong>' + D.hhmm(ev.min) + '</strong>');
    });
    rows.innerHTML = out.join('');
    el.hidden = false;
  }

  /* ---------------- tramos hora a hora ---------------- */
  function nearestIdx(tTargets, t) {
    var best = 0, bestD = Infinity;
    tTargets.forEach(function (s, i) {
      var d = Math.abs(s - t);
      if (d < bestD) { bestD = d; best = i; }
    });
    return best;
  }
  function renderSegments() {
    var el = $('segments');
    if (!st.series) { el.innerHTML = ''; return; }
    var ser = st.series, s = st.stats;
    if (!ser.length) { el.innerHTML = ''; return; }
    var dep = st.departureMin;
    var maxT = s.durationMin;
    var times = ser.map(function (p) { return p.t; });
    var seen = {};
    var html = '<h3>Tramos hora a hora</h3>';
    function rowAt(idx, label) {
      var p = ser[idx];
      var d = [];
      if (p.dist != null) d.push('km ' + num(p.dist, 1));
      if (p.wind != null && isFinite(p.wind)) d.push('viento ' + num(p.wind) + ' km/h');
      if (p.precip != null && isFinite(p.precip) && p.precip > 0) d.push('lluvia ' + num(p.precip, 1) + ' mm');
      if (p.light != null && p.light < 50) d.push('luz ' + num(p.light) + ' %');
      var c = scaleColor(SCALES.feel, p.feel);
      return '<div class="srow"><i style="background:' + c + '" aria-hidden="true"></i>' +
        '<span class="t">' + esc(label) + '</span>' +
        '<span class="d">' + esc(d.join(' · ') || '—') + '</span>' +
        '<span class="temp">' + (p.temp != null ? num(p.temp) + '°' : '—') + '</span></div>';
    }
    function pushRow(tm, forceLabel) {
      var idx = nearestIdx(times, tm);
      if (seen[idx]) return;
      seen[idx] = 1;
      html += rowAt(idx, forceLabel || D.hhmm(dep + tm));
    }
    pushRow(0);
    for (var h = 1; h <= Math.ceil(maxT / 60); h++) pushRow(Math.min(h * 60, maxT));
    pushRow(maxT, D.hhmm(s.arrivalMin)); /* la última fila es la llegada */
    el.innerHTML = html;
  }

  /* ---------------- lectura del cursor ---------------- */
  function renderReadout() {
    var s = st.series && st.series[st.cursor];
    if (!s) { $('readout').textContent = ''; return; }
    var parts = [];
    var head = D.hhmm(st.departureMin + s.t);
    if (s.dist != null) head += ' · km ' + num(s.dist, 1);
    parts.push(head);
    parts.push('Aire ' + num(s.temp) + '° · sensación ' + num(s.feel) + '°');
    var v = 'Viento ' + num(s.wind) + ' km/h';
    if (s.headwind != null) {
      v += s.headwind >= 0
        ? ' · de cara ' + num(s.headwind)
        : ' · de cola ' + num(-s.headwind);
    }
    parts.push(v);
    parts.push('Lluvia ' + num(s.precip, 1) + ' mm · ' + num(s.prob) + ' %');
    if (s.light != null) parts.push('Luz ' + num(s.light) + ' %');
    parts.push('Alt. ' + num(s.ele) + ' m');
    $('readout').textContent = parts.join(' · ');
  }

  /* ---------------- gráficas ---------------- */
  /* Posición en km de un instante: sitúa las marcas de sol en el eje de distancia. */
  function distAtTime(tm) {
    var ser = st.series;
    if (!ser || !ser.length || st.totalKm == null) return null;
    if (tm <= ser[0].tm) return ser[0].dist != null ? ser[0].dist : 0;
    for (var i = 0; i < ser.length - 1; i++) {
      if (tm <= ser[i + 1].tm) {
        var a = ser[i], b = ser[i + 1];
        if (a.dist == null || b.dist == null) return null;
        var span = b.tm - a.tm;
        var f = span > 0 ? (tm - a.tm) / span : 0;
        return a.dist + (b.dist - a.dist) * f;
      }
    }
    return ser[ser.length - 1].dist;
  }
  function sunEvents() {
    var L = st.stats && st.stats.light;
    if (!L || !L.events || !L.events.length) return null;
    return L.events.map(function (ev) {
      return {
        t: ev.t,
        dist: distAtTime(ev.min),
        label: (ev.kind === 'sunrise' ? 'Amanece ' : 'Ocaso ') + D.hhmm(ev.min)
      };
    });
  }

  var charts = null;
  function ensureCharts() {
    if (charts) return charts;
    charts = window.Charts.create($('charts'), {
      onCursor: function (i) { setCursor(i); }
    });
    return charts;
  }
  function renderCharts() {
    if (!st.series) return;
    ensureCharts().update({
      series: st.series,
      xMode: st.xMode,
      hasKm: st.totalKm != null,
      hasEle: st.hasEle || st.series.some(function (s) { return s.ele != null; }),
      departureMin: st.departureMin,
      sunEvents: sunEvents(),
      cursor: st.cursor
    });
  }
  function setCursor(i) {
    if (!st.series || !st.series.length) return;
    st.cursor = Math.max(0, Math.min(i, st.series.length - 1));
    if (charts) charts.setCursor(st.cursor);
    renderReadout();
    moveCursorMarker();
  }

  /* ---------------- tarjetas de velocidad ---------------- */
  function renderSpeedopts() {
    var el = $('speedopts');
    if (!st.track || st.arrivalMin != null || !st.profiles) { el.innerHTML = ''; return; }
    var cur = $('speed').value;
    var html = '<h3>Elige tu velocidad media</h3>';
    st.profiles.forEach(function (p) {
      html += '<button type="button" class="speedopt' + (p.key === cur ? ' on' : '') +
        '" data-speed="' + p.key + '">' +
        '<span class="name">' + esc(p.label) + ' · ' + p.vFlat + ' km/h</span>' +
        '<span class="arr">Llegada ' + D.hhmm(p.arrivalMin) + '</span>' +
        '<span class="meta">' + dur(p.durationMin) + ' · media real ' + num(p.avg, 1) + ' km/h</span>' +
        '</button>';
    });
    el.innerHTML = html;
    Array.prototype.forEach.call(el.querySelectorAll('[data-speed]'), function (b) {
      b.addEventListener('click', function () {
        $('speed').value = b.getAttribute('data-speed');
        recalcWithSpeed(b.getAttribute('data-speed'));
      });
    });
  }

  /* ---------------- pestaña de ropa ---------------- */
  function renderWear() {
    var rec = st.rec, s = st.stats;
    if (!rec) { $('tab-wear').innerHTML = ''; return; }
    var zones = [['torso', 'Torso'], ['base', 'Capa base'], ['piernas', 'Piernas'], ['manos', 'Manos'],
      ['cabeza', 'Cabeza'], ['pies', 'Pies']];
    var html = '<p class="kicker">Franja «' + esc(rec.band) + '» · sensibilidad ' +
      esc($('sens').value) + '</p>';

    /* fila por zona + Extra (bolsillo) */
    html += '<div class="wearlist card">';
    zones.forEach(function (z) {
      var v = rec.garments[z[0]];
      html += '<div class="wrow"><span class="k">' + esc(z[1]) + '</span>' +
        '<span class="v' + (v ? '' : ' none') + '">' + esc(v || '—') + '</span></div>';
    });
    html += '<div class="wrow"><span class="k">Extra</span>' +
      '<span class="v' + (rec.pocket.length ? '' : ' none') + '">' +
      (rec.pocket.length ? esc(rec.pocket.join(' · ')) : '—') + '</span></div>';
    html += '</div>';

    /* durante la ruta: extraíbles, amplitud térmica y lluvia por tramos */
    var during = rec.reasons.filter(function (r) {
      return /^(Prenda extraíble|Amplitud|Lluvia localizada)/i.test(r);
    }).concat(rec.warnings);
    html += '<div class="textcard during card"><span class="k">Durante la ruta</span>';
    if (during.length) {
      html += '<ul>' + during.map(function (p) {
        return '<li>' + esc(p) + '</li>';
      }).join('') + '</ul>';
    } else {
      html += '<p class="muted">Sin cambios relevantes previstos en ruta.</p>';
    }
    html += '</div>';

    /* por qué (plegable) */
    if (rec.reasons.length) {
      html += '<details class="textcard why card"><summary>Por qué</summary>' +
        '<div class="whylist"><ul>' + rec.reasons.map(function (p) {
          return '<li>' + esc(p) + '</li>';
        }).join('') + '</ul></div></details>';
    }
    html += '<button type="button" id="wear-alt">Ver otras combinaciones</button>';
    $('tab-wear').innerHTML = html;
    $('wear-alt').addEventListener('click', openAlts);
  }

  /* ---------------- otras combinaciones (popup) ---------------- */
  function altCard(a) {
    var zones = [['torso', 'Torso'], ['base', 'Capa base'], ['piernas', 'Piernas'], ['manos', 'Manos'],
      ['cabeza', 'Cabeza'], ['pies', 'Pies']];
    var rows = zones.map(function (z) {
      var v = a.garments[z[0]];
      return '<div class="wrow"><span class="k">' + esc(z[1]) + '</span>' +
        '<span class="v' + (v ? '' : ' none') + '">' + esc(v || '—') + '</span></div>';
    }).join('');
    var rem = (a.quitar || []).length
      ? '<p class="altnote"><strong>Quitar en ruta</strong>: ' + esc(a.quitar.join(' · ')) +
        (a.when ? ' (a partir de ' + esc(a.when) + ')' : '') + '.</p>'
      : '';
    var keep = (a.guardar || []).length
      ? '<p class="altnote"><strong>Llevar en el bolsillo</strong>: ' + esc(a.guardar.join(' · ')) +
        (a.when ? ' (te los pones a partir de ' + esc(a.when) + ')' : '') + '.</p>'
      : '';
    return '<div class="card textpad altcard"><h4>' + esc(a.title) + '</h4>' +
      '<div class="wearlist">' + rows + '</div>' + rem + keep +
      '<p class="altwhy">' + esc(a.why) + '</p></div>';
  }
  function openAlts() {
    if (!st.stats || !st.series) return;
    var alts = R.alternatives(st.stats, st.series, { sens: $('sens').value });
    var el = $('alts-list');
    el.innerHTML = alts.length
      ? alts.map(function (a) { return altCard(a); }).join('')
      : '<p class="altintro">No hay combinaciones alternativas razonables para esta ruta.</p>';
    $('alts').hidden = false;
  }
  function closeAlts() { $('alts').hidden = true; }

  /* ---------------- pintado general ---------------- */
  function showResults() {
    document.body.classList.add('show-results');
    $('out').classList.remove('pre');
    $('empty').hidden = true;
  }
  function renderAll() {
    showResults();
    renderHero();
    updateResSummary();
    renderRouteInfo();
    renderLight();
    renderMap();
    renderCharts();
    renderReadout();
    renderSpeedopts();
    renderWear();
    renderSegments();
    setCursor(st.cursor);
  }

  /* ---------------- resumen de la barra superior ---------------- */
  var WD = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
  var MO = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  function fmtDateShort(dateStr) {
    var diff = D.daysBetween(D.today(), dateStr);
    if (diff === 0) return 'Hoy';
    if (diff === 1) return 'Mañana';
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateStr == null ? '' : dateStr));
    if (!m) return '';
    var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return WD[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MO[d.getUTCMonth()];
  }
  function updateResSummary() {
    if (st.departureMin == null) { $('res-summary').textContent = ''; return; }
    var parts = [fmtDateShort(st.date), D.hhmm(st.departureMin)];
    if (st.totalKm != null) parts.push(num(st.totalKm, 1) + ' km');
    else parts.push(durShort(st.stats.durationMin));
    $('res-summary').textContent = parts.join(' · ');
  }

  /* ---------------- línea resumen de ajustes ---------------- */
  function updateSummaryLine() {
    var parts = ['Ajustes', 'Ritmo ' + num(D.V_FLAT[$('speed').value] || 25) + ' km/h'];
    var sv = $('sens').value;
    parts.push('Frío ' + sv);
    if (!st.track && $('circular').checked) parts.push('Ruta circular');
    if (st.track) parts.push('Track ' + num(st.track.totalKm, 1) + ' km');
    $('settings-summary').textContent = parts.join(' · ');
  }

  /* ---------------- validación ---------------- */
  function validate() {
    var date = $('date').value, time = $('time').value;
    if (!date || !time) return { err: 'Indica la fecha y la hora de salida.' };
    var diff = D.daysBetween(D.today(), date);
    if (!(diff >= 0 && diff <= 15)) {
      return { err: 'La previsión cubre desde hoy hasta 15 días. Elige una fecha dentro de ese margen.' };
    }
    if (!st.track && !st.origin) return { err: 'Pulsa «Mi ubicación» o elige un lugar.' };
    if (!st.track && durKey === 'otra') {
      var dh = parseInt($('dur-h').value, 10), dm = parseInt($('dur-m').value, 10);
      if (!isFinite(dh)) dh = 0;
      if (!isFinite(dm)) dm = 0;
      if (dm < 0 || dm > 59) return { err: 'Los minutos de duración van de 0 a 59.' };
      if (dh < 0 || dh > 14) return { err: 'La duración máxima es de 14 horas.' };
      if (dh * 60 + dm < 5) return { err: 'Indica la duración en horas y minutos (mínimo 5 minutos).' };
    }
    return { date: date, dep: D.toMin(date + 'T' + time) };
  }

  function vFlatOf() { return D.V_FLAT[$('speed').value] || D.V_FLAT.media; }

  function buildSamples(dep, windowMin) {
    var vFlat = vFlatOf();
    st.hasEle = false; st.up = 0; st.down = 0;
    if (st.track) {
      var samples = D.sampleTrack(st.track);
      st.totalKm = st.track.totalKm;
      st.hasEle = st.track.hasEle;
      st.up = st.track.up; st.down = st.track.down;
      D.computeTiming(samples, {
        departureMin: dep,
        arrivalMin: st.arrivalGiven ? dep + windowMin : null,
        vFlat: vFlat
      });
      return samples;
    }
    var dest = (!$('circular').checked && st.dest) ? st.dest : null;
    if (dest) {
      var s = D.straightSamples(st.origin, dest, windowMin);
      st.totalKm = s.totalKm;
      D.computeTiming(s, { departureMin: dep, uniform: true, durationMin: windowMin });
      return s;
    }
    var p = D.pointSamples(st.origin, windowMin);
    st.totalKm = null;
    D.computeTiming(p, { departureMin: dep, uniform: true, durationMin: windowMin });
    return p;
  }

  function fetchForecast(samples, durationMin) {
    var start = D.dateOf(st.departureMin);
    var end = D.dateOf(st.departureMin + durationMin + 60);
    return S.forecast({
      lats: samples.map(function (s) { return s.lat; }),
      lons: samples.map(function (s) { return s.lon; }),
      start: start,
      end: end,
      elevations: st.hasEle ? samples.map(function (s) { return Math.round(s.ele); }) : null
    });
  }

  function finishCalculation(samples, hourlies) {
    st.samples = samples;
    st.hourlies = hourlies;
    st.hasBearing = samples.some(function (s) { return s.bearing != null; });
    st.series = D.buildSeries(samples, hourlies, {
      departureMin: st.departureMin, cyclistSpeed: vFlatOf()
    });
    st.stats = D.computeStats(st.series, {
      departureMin: st.departureMin,
      totalKm: st.totalKm, hasEle: st.hasEle, up: st.up, down: st.down
    });
    st.rec = R.recommend(st.stats, st.series, { sens: $('sens').value });
    st.profiles = st.track ? D.speedProfiles(samples, st.departureMin) : null;

    /* eje horizontal */
    var hasKm = st.totalKm != null;
    $('xaxis').querySelector('[data-x="km"]').hidden = !hasKm;
    st.xMode = hasKm ? 'km' : 'time';
    Array.prototype.forEach.call($('xaxis').querySelectorAll('[data-x]'), function (x) {
      x.classList.toggle('on', x.getAttribute('data-x') === st.xMode);
      x.setAttribute('aria-pressed', x.getAttribute('data-x') === st.xMode ? 'true' : 'false');
    });
    /* viento de cara solo con rumbo */
    $('colorby').querySelector('option[value="headwind"]').disabled = !st.hasBearing;
    if (st.colorby === 'headwind' && !st.hasBearing) {
      st.colorby = 'feel';
      $('colorby').value = 'feel';
    }
    st.cursor = Math.floor(st.series.length / 2);
    renderAll();
  }

  function recomputeSeries() {
    var samples = st.samples;
    st.series = D.buildSeries(samples, st.hourlies, {
      departureMin: st.departureMin, cyclistSpeed: vFlatOf()
    });
    st.stats = D.computeStats(st.series, {
      departureMin: st.departureMin,
      totalKm: st.totalKm, hasEle: st.hasEle, up: st.up, down: st.down
    });
    st.rec = R.recommend(st.stats, st.series, { sens: $('sens').value });
    st.profiles = st.track ? D.speedProfiles(samples, st.departureMin) : null;
    renderAll();
  }

  function recalcWithSpeed(key) {
    if (!st.samples || !st.hourlies) { calculate(); return; }
    D.computeTiming(st.samples, {
      departureMin: st.departureMin,
      arrivalMin: st.arrivalMin,
      vFlat: D.V_FLAT[key] || vFlatOf()
    });
    recomputeSeries();
  }

  /* ---------------- cálculo principal ----------------
     opts.hourlies: previsión ya descargada (evita una petición).
     opts.note: mensaje que se muestra al terminar en vez de vaciar #msg. */
  function setIdle() {
    st.busy = false;
    $('go').disabled = false;
    $('prop-light').disabled = false;
    $('prop-pleasant').disabled = false;
  }

  function calculate(opts) {
    opts = opts || {};
    if (st.busy) return;
    var v = validate();
    if (v.err) { msg(v.err, 'err'); return; }
    st.busy = true;
    $('go').disabled = true;
    $('prop-light').disabled = true;
    $('prop-pleasant').disabled = true;
    msg('Calculando…', 'ok');

    st.departureMin = v.dep;
    st.date = v.date;
    var rawRet = $('ret').value ? D.toMin(v.date + 'T' + $('ret').value) : null;
    st.arrivalGiven = rawRet != null;
    st.windowMin = D.resolveWindow(v.dep, rawRet, durationHours());
    st.arrivalMin = st.arrivalGiven ? v.dep + st.windowMin : null;

    var samples, duration;
    try {
      samples = buildSamples(v.dep, st.windowMin);
      duration = samples[samples.length - 1].t;
    } catch (e) {
      setIdle();
      msg(e && e.message ? e.message : 'No se ha podido preparar la ruta.', 'err');
      return;
    }

    var prepare;
    if (opts.hourlies) {
      prepare = Promise.resolve(opts.hourlies);
    } else if (st.demo) {
      prepare = Promise.resolve(D.simulateHourlies(samples, v.date));
    } else {
      prepare = fetchForecast(samples, duration).then(function (entries) {
        return entries.map(function (e) { return D.prepareHourly(e.hourly, e.daily); });
      });
    }

    prepare.then(function (hourlies) {
      /* Track sin altitud: la aporta la previsión y cambian los tiempos */
      if (st.track && !st.hasEle) {
        samples.forEach(function (s, i) {
          var H = hourlies.length === samples.length ? hourlies[i] : hourlies[0];
          if (s.ele == null && H.elevation != null) s.ele = H.elevation;
        });
        D.assignGrades(samples);
        D.computeTiming(samples, {
          departureMin: v.dep,
          arrivalMin: st.arrivalMin,
          vFlat: vFlatOf()
        });
      }
      finishCalculation(samples, hourlies);
      msg(opts.note || '', opts.note ? 'ok' : '');
    }).catch(function (e) {
      msg(e && e.message ? e.message : 'Error inesperado al calcular.', 'err');
    }).then(function () {
      setIdle();
    });
  }

  /* ---------------- propuestas de hora de salida ---------------- */
  function nowMin() {
    var d = new Date();
    return D.toMin(D.today() + 'T' + D.pad2(d.getHours()) + ':' + D.pad2(d.getMinutes()));
  }

  function setNote(text, kind) {
    $('propose-info').textContent = text;
    msg(text, kind || 'ok');
  }

  /* Previsión de todo el día para proponer (una sola petición, cacheada 30 min). */
  function fetchDayForecast(samples, date, durMin) {
    var end = D.dateOf(D.toMin(date + 'T00:00') + D.PROPOSE.to + durMin + 60);
    return S.forecast({
      lats: samples.map(function (s) { return s.lat; }),
      lons: samples.map(function (s) { return s.lon; }),
      start: date,
      end: end,
      elevations: st.hasEle ? samples.map(function (s) { return Math.round(s.ele); }) : null
    }).then(function (entries) {
      return entries.map(function (e) { return D.prepareHourly(e.hourly, e.daily); });
    });
  }

  /* Prueba cada hora candidata (06:00–22:00) y elige la más agradable. */
  function pleasantCandidates(samples, hourlies, dateMin, durMin, now) {
    var lo = dateMin + D.PROPOSE.from;
    if (now != null && now > lo) lo = now;
    var hi = dateMin + D.PROPOSE.to, out = [], t;
    for (t = Math.ceil(lo / D.PROPOSE.step) * D.PROPOSE.step; t <= hi; t += D.PROPOSE.step) {
      var s = D.windowStats(samples, hourlies, t, {
        arrivalMin: t + durMin, vFlat: vFlatOf(), cyclistSpeed: vFlatOf(),
        totalKm: st.totalKm, hasEle: st.hasEle, up: st.up, down: st.down
      });
      out.push({
        min: t,
        feelMin: s.feel ? s.feel.min : null,
        feelMean: s.feel ? s.feel.mean : null,
        precipMax: s.rain ? s.rain.maxPrecip : null,
        probMax: s.rain ? s.rain.maxProb : null
      });
    }
    return D.proposePleasant(out);
  }

  function lightNote(r) {
    if (r.mode === 'am') {
      return 'Propuesta: salir a las ' + D.hhmm(r.min) + ' · amanece a las ' +
        D.hhmm(r.sunrise) + ' y se ve sin luces (luz ' + Math.round(r.lightDep) + ' %)';
    }
    return 'Propuesta: salir a las ' + D.hhmm(r.min) + ' · ocaso a las ' +
      D.hhmm(r.sunset) + ' · llegas a las ' + D.hhmm(r.arrival) +
      ' con luz ' + Math.round(r.lightArr) + ' % (se ve sin luces)';
  }

  function pleasantNote(r) {
    var warm = 'sensación ≥ ' + D.PROPOSE.feel + '° (mín. ' + num(r.feelMin, 0) + '°)';
    var dry = 'sin lluvia', txt;
    if (r.warm && r.dry) txt = 'se cumplen ' + warm + ' y ' + dry;
    else if (r.warm) txt = 'solo se cumple ' + warm + '; lluvia hasta ' + num(r.precipMax, 1) + ' mm';
    else if (r.dry) txt = 'solo se cumple ' + dry + '; ' + warm + ' no se cumple';
    else txt = 'no se cumple ninguna: ' + warm + ' (mín. ' + num(r.feelMin, 0) +
      '°) y lluvia hasta ' + num(r.precipMax, 1) + ' mm';
    return 'Propuesta: salir a las ' + D.hhmm(r.min) + ' · ' + txt;
  }

  function noLightMsg(when, durMin, late) {
    var tail = late ? ' (o ya ha pasado la hora).' : '.';
    if (when === 'am') {
      return 'No amanece lo suficiente antes de las 22:00' + tail;
    }
    return 'Con ' + durSmart(durMin) + ' de ruta no se llega a casa con luz ' +
      'saliendo entre 06:00 y 22:00' + tail;
  }

  /* kind: 'light' (con when 'am'|'pm') o 'pleasant'. Pide la previsión del día,
     fija la hora propuesta en el formulario y recalcula con esa previsión. */
  function propose(kind, when) {
    if (st.busy) return;
    var conflict = retConflictMsg();
    if (conflict) { setNote(conflict, 'warn'); return; }
    var v = validate();
    if (v.err) { msg(v.err, 'err'); return; }

    var dateMin = D.toMin(v.date + 'T00:00');
    var late = v.date === D.today() && nowMin() > dateMin + D.PROPOSE.to;
    var now = v.date === D.today() ? nowMin() : null;

    st.busy = true;
    setProposeBusy(true);
    setNote(kind === 'light' ? 'Buscando la hora con luz…' : 'Buscando la hora más agradable…', 'ok');

    var probe;
    try {
      st.arrivalGiven = false;             /* la propuesta usa la duración fija */
      var winMin = D.resolveWindow(0, null, durationHours());
      probe = buildSamples(dateMin + 10 * 60, winMin);
      /* la duración real de la ruta: la fija (sin track) o la natural (track) */
      var durMin = probe[probe.length - 1].t;
    } catch (e) {
      setIdle();
      msg(e && e.message ? e.message : 'No se ha podido preparar la ruta.', 'err');
      return;
    }

    var handed = false;
    fetchDayForecast(probe, v.date, durMin).then(function (hourlies) {
      var res, note;
      if (kind === 'light') {
        res = D.proposeLight(hourlies[0] && hourlies[0].sun, {
          mode: when, dayStart: dateMin, durMin: durMin, nowMin: now
        });
        if (!res) { setNote(noLightMsg(when, durMin, late), 'warn'); return; }
        note = lightNote(res);
      } else {
        res = pleasantCandidates(probe, hourlies, dateMin, durMin, now);
        if (!res) {
          setNote('No queda franja entre 06:00 y 22:00 para proponer.', 'warn');
          return;
        }
        note = pleasantNote(res);
      }
      $('time').value = D.hhmm(res.min);
      st.demo = false;
      handed = true;
      st.busy = false;                 /* calculate() vuelve a ponerse en marcha */
      $('propose-info').textContent = note;
      calculate({ hourlies: hourlies, note: note });
    }).catch(function (e) {
      setNote(e && e.message ? e.message : 'No se ha podido consultar el tiempo.', 'err');
    }).then(function () {
      if (!handed) setIdle();
    });
  }

  function setProposeBusy(on) {
    $('go').disabled = on;
    $('prop-light').disabled = on;
    $('prop-pleasant').disabled = on;
  }

  /* ---------------- ejemplo con datos simulados ---------------- */
  function runDemo() {
    st.demo = true;
    setDay('man');
    $('time').value = '06:00';   /* sale antes de que amanezca a las 07:00 */
    $('circular').checked = false;
    $('ret').value = '';
    $('speed').value = 'media';
    $('sens').value = 'normal';
    st.dest = null;
    st.origin = null;
    try {
      loadTrackText(D.demoGpxText(), 'Ejemplo');
    } catch (e) {
      st.demo = false;
      msg(e && e.message ? e.message : 'No se ha podido generar el ejemplo.', 'err');
      return;
    }
    syncOptions();
    updateSummaryLine();
    calculate();
  }

  /* ---------------- Ajustes (hoja / panel) ---------------- */
  function openSettings() { $('settings').hidden = false; }
  function closeSettings() { $('settings').hidden = true; }
  $('settings-btn').addEventListener('click', openSettings);
  $('settings-summary').addEventListener('click', openSettings);
  $('settings-close').addEventListener('click', closeSettings);
  $('settings-backdrop').addEventListener('click', closeSettings);
  $('alts-close').addEventListener('click', closeAlts);
  $('alts-backdrop').addEventListener('click', closeAlts);
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') {
      if (!$('settings').hidden) closeSettings();
      if (!$('alts').hidden) closeAlts();
    }
  });

  /* ---------------- volver a la pantalla 1 ---------------- */
  $('back').addEventListener('click', function () {
    document.body.classList.remove('show-results');
    window.scrollTo(0, 0);
  });

  /* ---------------- eventos del formulario ---------------- */
  /* propuestas de hora de salida */
  function retConflictMsg() {
    return $('ret').value
      ? 'Para proponer la hora, quita la «Hora de vuelta» de Ajustes: ' +
        'la propuesta se calcula con la duración fija.'
      : null;
  }
  $('prop-light').addEventListener('click', function () {
    var conflict = retConflictMsg();
    if (conflict) { setNote(conflict, 'warn'); return; }
    $('light-when').hidden = false;
    setNote('¿Sales por la mañana o por la tarde?', 'ok');
  });
  Array.prototype.forEach.call(document.querySelectorAll('#light-when [data-when]'), function (b) {
    b.addEventListener('click', function () {
      var when = b.getAttribute('data-when');
      Array.prototype.forEach.call(document.querySelectorAll('#light-when [data-when]'), function (x) {
        var on = x === b;
        x.setAttribute('aria-pressed', on ? 'true' : 'false');
        x.classList.toggle('on', on);
      });
      propose('light', when);
    });
  });
  $('prop-pleasant').addEventListener('click', function () {
    $('light-when').hidden = true;
    propose('pleasant');
  });

  $('form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    st.demo = false;
    calculate();
  });
  $('demo').addEventListener('click', runDemo);
  $('speed').addEventListener('change', function () {
    updateSummaryLine();
    recalcWithSpeed(this.value);
  });
  $('sens').addEventListener('change', function () {
    updateSummaryLine();
    if (st.series) {
      st.rec = R.recommend(st.stats, st.series, { sens: this.value });
      renderWear();
    }
  });

  /* ---------------- arranque ---------------- */
  setDay('man');
  setDurChip('3');
  $('time').value = '08:00';
  syncOptions();
  updateSummaryLine();
  initMap();
})();
