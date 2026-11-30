// Conversión de un GTFS (EMT o Metrovalencia) al formato compacto de la app. La usan el script
// scripts/build-data.mjs (al compilar) y la propia app (Para ti › Actualizar horarios).
//
// Los horarios se agrupan en "patrones" (secuencia de paradas + forma) y "perfiles" (tiempos de
// paso relativos a la salida). Cada viaje es solo: línea, servicio, cabecera, patrón, hora de
// salida y perfil. Así 670.000 filas de stop_times ocupan algo más de 1 MB.
export const REDES_GTFS = [
  { id: 'emt', nombre: 'EMT', unidad: 'autobús', unidades: 'autobuses', parada: 'Parada', paradas: 'paradas',
    acento: '#FE0000', prefijo: '', url: 'https://files.mobilitydatabase.org/mdb-795/latest.zip',
    dirs: ['gtfs/emt', '../emt/datos_bus'], maxAndar: 1500 },
  { id: 'metro', nombre: 'Metro', unidad: 'tren', unidades: 'trenes', parada: 'Estación', paradas: 'estaciones',
    acento: '#1d4ed8', prefijo: 'L', porCabeceras: true, url: 'https://files.mobilitydatabase.org/mdb-2830/latest.zip',
    dirs: ['gtfs/metro', '../emt/datos_metro'], maxAndar: 2000 },
];

// ── CSV (con comillas; sin saltos de línea dentro de campos, como en estos GTFS) ──
function partirLinea(l) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < l.length; i++) {
    const c = l[i];
    if (q) { if (c === '"') { if (l[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}
export function leerCsv(texto) {
  if (texto == null) return null;
  const lineas = texto.replace(/^﻿/, '').split(/\r?\n/).filter(x => x.length);
  const cab = partirLinea(lineas[0]).map(s => s.trim());
  return lineas.slice(1).map(l => { const v = partirLinea(l); const o = {}; cab.forEach((k, i) => { o[k] = (v[i] ?? '').trim(); }); return o; });
}
const segs = t => { if (!t) return NaN; const [h, m, s] = t.split(':').map(Number); return h * 3600 + m * 60 + (s || 0); };

// ── Colores: los del GTFS o, si casi todas las líneas comparten color (EMT), una paleta HCL como en R ──
function hcl2hex(h, c, l) {
  const hr = h * Math.PI / 180, U = c * Math.cos(hr), V = c * Math.sin(hr);
  const Xn = 95.047, Yn = 100, Zn = 108.883, un = 4 * Xn / (Xn + 15 * Yn + 3 * Zn), vn = 9 * Yn / (Xn + 15 * Yn + 3 * Zn);
  const Y = l > 8 ? Yn * Math.pow((l + 16) / 116, 3) : Yn * l / 903.3;
  const u = U / (13 * l) + un, v = V / (13 * l) + vn;
  const X = 9 * Y * u / (4 * v), Z = -X / 3 - 5 * Y + 3 * Y / v;
  const lin = [3.240479 * X - 1.537150 * Y - 0.498535 * Z, -0.969256 * X + 1.875992 * Y + 0.041556 * Z, 0.055648 * X - 0.204043 * Y + 1.057311 * Z]
    .map(x => x / 100);
  const g = x => { x = Math.max(0, Math.min(1, x)); return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055; };
  return '#' + lin.map(x => Math.round(g(x) * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
}
const lum = hex => { const n = parseInt(hex.slice(1), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; };
function ordenNatural(a, b) {
  const la = /[A-Za-z]/.test(a), lb = /[A-Za-z]/.test(b);
  if (la !== lb) return la ? 1 : -1;
  const pa = la ? a.replace(/\d.*$/, '') : '', pb = lb ? b.replace(/\d.*$/, '') : '';
  if (pa !== pb) return pa < pb ? -1 : 1;
  const na = parseInt(a.replace(/\D/g, ''), 10), nb = parseInt(b.replace(/\D/g, ''), 10);
  const xa = isNaN(na) ? 99999 : na, xb = isNaN(nb) ? 99999 : nb;
  return xa !== xb ? xa - xb : (a < b ? -1 : a > b ? 1 : 0);
}

// ── Polilínea codificada (algoritmo de Google, 5 decimales) ──
function codificar(pts) {
  let out = '', pla = 0, plo = 0;
  const enc = v => { v = v < 0 ? ~(v << 1) : v << 1; let s = ''; while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
  for (const [la, lo] of pts) { const a = Math.round(la * 1e5), o = Math.round(lo * 1e5); out += enc(a - pla) + enc(o - plo); pla = a; plo = o; }
  return out;
}

// leer(nombre) → texto del fichero del GTFS (o null si no está)
export function construir(red, leer) {
  const L = f => leerCsv(leer(f));
  const routes = L('routes.txt'), stopsR = L('stops.txt'), tripsR = L('trips.txt');
  const stR = L('stop_times.txt'), shapesR = L('shapes.txt') || [];
  const cal = L('calendar.txt') || [], calD = L('calendar_dates.txt') || [];

  // Paradas (solo las que se usan como parada, no accesos ni estaciones padre sin horarios)
  const usadas = new Set(stR.map(r => r.stop_id));
  const stops = stopsR.filter(s => usadas.has(s.stop_id));
  const stopIdx = new Map(stops.map((s, i) => [s.stop_id, i]));

  // Líneas por nombre corto (con prefijo en metro: L1, L2…)
  const rutaShort = new Map(), rutaLong = new Map(), rutaColor = new Map();
  for (const r of routes) {
    const sh = red.prefijo + r.route_short_name;
    rutaShort.set(r.route_id, sh);
    if (!rutaLong.has(sh)) rutaLong.set(sh, r.route_long_name.replace(/^\d+ - |^[A-Z]\d+ - /, ''));
    if (/^[0-9A-Fa-f]{6}$/.test(r.route_color || '') && !rutaColor.has(sh)) rutaColor.set(sh, '#' + r.route_color.toUpperCase());
  }
  const shorts = [...new Set(routes.map(r => red.prefijo + r.route_short_name))].sort(ordenNatural);
  let colores = shorts.map(s => rutaColor.get(s) || null);
  if (colores.some(c => !c) || new Set(colores).size < 0.5 * shorts.length)
    colores = shorts.map((_, i) => hcl2hex(((i + 1) * 137.508) % 360, 65, 42));
  const nombres = shorts.map(s => rutaLong.get(s) || '');
  if (red.porCabeceras) {          // metro: se nombra por sus cabeceras más frecuentes
    const cuenta = new Map();
    for (const t of tripsR) {
      const sh = rutaShort.get(t.route_id); if (!sh || !t.trip_headsign) continue;
      const m = cuenta.get(sh) || new Map(); m.set(t.trip_headsign, (m.get(t.trip_headsign) || 0) + 1); cuenta.set(sh, m);
    }
    shorts.forEach((s, i) => { const m = cuenta.get(s); if (m) nombres[i] = [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(x => x[0]).join(' / '); });
  }
  const lineIdx = new Map(shorts.map((s, i) => [s, i]));

  // Servicios
  const svcIds = [...new Set([...cal.map(c => c.service_id), ...calD.map(c => c.service_id), ...tripsR.map(t => t.service_id)])];
  const svcIdx = new Map(svcIds.map((s, i) => [s, i]));
  const dias = new Array(svcIds.length).fill(0), ini = new Array(svcIds.length).fill(0), fin = new Array(svcIds.length).fill(0);
  const DN = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
  for (const c of cal) {
    const i = svcIdx.get(c.service_id);
    dias[i] = DN.reduce((m, d, k) => m | (Number(c[d]) === 1 ? 1 << k : 0), 0);
    ini[i] = Number(c.start_date) || 0; fin[i] = Number(c.end_date) || 0;
  }
  const exc = calD.map(c => [svcIdx.get(c.service_id), Number(c.date), Number(c.exception_type)]);
  const finDatos = Math.max(0, ...fin, ...exc.filter(e => e[2] === 1).map(e => e[1]));

  // Formas
  const shapePts = new Map();
  for (const s of shapesR) {
    const a = shapePts.get(s.shape_id) || []; a.push([Number(s.shape_pt_sequence), Number(s.shape_pt_lat), Number(s.shape_pt_lon)]); shapePts.set(s.shape_id, a);
  }
  const shapeIds = [...shapePts.keys()], shapeIdx = new Map(shapeIds.map((s, i) => [s, i]));
  const shapes = shapeIds.map(id => codificar(shapePts.get(id).sort((a, b) => a[0] - b[0]).map(p => [p[1], p[2]])));

  // Horarios por viaje
  const porViaje = new Map();
  for (const r of stR) { const a = porViaje.get(r.trip_id) || []; a.push(r); porViaje.set(r.trip_id, a); }
  const heads = [], headIdx = new Map(), pats = [], patIdx = new Map(), profs = [], profIdx = new Map();
  const T = { line: [], svc: [], head: [], pat: [], t0: [], prof: [] };
  const filas = [];
  for (const t of tripsR) {
    const st = porViaje.get(t.trip_id); if (!st || st.length < 2) continue;
    st.sort((a, b) => Number(a.stop_sequence) - Number(b.stop_sequence));
    const dep = st.map(r => segs(r.departure_time || r.arrival_time)), arr = st.map((r, k) => { const v = segs(r.arrival_time); return isNaN(v) ? dep[k] : v; });
    if (dep.some(isNaN)) continue;
    const t0 = dep[0];
    const sIdx = st.map(r => stopIdx.get(r.stop_id));
    const sh = shapeIdx.has(t.shape_id) ? shapeIdx.get(t.shape_id) : -1;
    const pk = sIdx.join(',') + '|' + sh;
    if (!patIdx.has(pk)) { patIdx.set(pk, pats.length); pats.push({ s: sIdx, sh }); }
    const prof = []; for (let k = 0; k < st.length; k++) prof.push(arr[k] - t0, dep[k] - t0);
    const fk = prof.join(',');
    if (!profIdx.has(fk)) { profIdx.set(fk, profs.length); profs.push(prof); }
    const h = t.trip_headsign || '';
    if (!headIdx.has(h)) { headIdx.set(h, heads.length); heads.push(h); }
    filas.push([lineIdx.get(rutaShort.get(t.route_id)), svcIdx.get(t.service_id), headIdx.get(h), patIdx.get(pk), t0, profIdx.get(fk)]);
  }
  filas.sort((a, b) => a[3] - b[3] || a[4] - b[4]);         // por patrón y hora: búsquedas rápidas
  for (const f of filas) { T.line.push(f[0]); T.svc.push(f[1]); T.head.push(f[2]); T.pat.push(f[3]); T.t0.push(f[4]); T.prof.push(f[5]); }

  const out = {
    id: red.id, nombre: red.nombre, unidad: red.unidad, unidades: red.unidades, parada: red.parada, paradas: red.paradas,
    acento: red.acento, maxAndar: red.maxAndar, fin: finDatos, generado: new Date().toISOString().slice(0, 10),
    stops: {
      id: stops.map(s => s.stop_id), code: stops.map(s => s.stop_code || ''), name: stops.map(s => s.stop_name),
      lat: stops.map(s => Math.round(Number(s.stop_lat) * 1e6)), lon: stops.map(s => Math.round(Number(s.stop_lon) * 1e6)),
    },
    lines: shorts.map((s, i) => ({ s, n: nombres[i], c: colores[i], f: lum(colores[i]) > 0.6 ? '#000000' : '#FFFFFF' })),
    svc: { dias, ini, fin }, exc, shapes, heads, pats, profs, trips: T,
  };
  return out;
}

// A veces el GTFS nuevo trae una línea sin ningún viaje (en noviembre de 2026 EMT publicó la C3 y la
// 64 vacías). Si los horarios anteriores de esa línea siguen vigentes, se copian al nuevo para que
// no desaparezca. Trabaja sobre el formato compacto (sin enriquecer). Devuelve los nombres copiados.
export function completarLineas(nuevo, viejo, hoyNum) {
  const cuenta = a => { const c = new Map(); for (const l of a.trips.line) c.set(l, (c.get(l) || 0) + 1); return c; };
  const cN = cuenta(nuevo), cV = cuenta(viejo);
  const lnN = new Map(nuevo.lines.map((l, i) => [l.s, i]));
  const vigente = new Set();                      // servicios viejos que aún circulan algún día
  viejo.svc.fin.forEach((f, i) => { if (f >= hoyNum && viejo.svc.dias[i]) vigente.add(i); });
  for (const [s, d, t] of viejo.exc) if (t === 1 && d >= hoyNum) vigente.add(s);
  // Líneas vacías (o que ya no están) en el nuevo, con viajes vigentes en el viejo
  const copiar = new Map();                       // línea vieja → línea nueva
  viejo.lines.forEach((l, i) => {
    if (!cV.get(i)) return;
    const j = lnN.get(l.s);
    if (j != null && cN.get(j)) return;
    let hay = false;
    for (let t = 0; t < viejo.trips.line.length && !hay; t++) hay = viejo.trips.line[t] === i && vigente.has(viejo.trips.svc[t]);
    if (!hay) return;
    if (j == null) { lnN.set(l.s, nuevo.lines.length); nuevo.lines.push({ ...l }); }
    copiar.set(i, lnN.get(l.s));
  });
  if (!copiar.size) return [];
  const mStop = new Map(), mSvc = new Map(), mSh = new Map(), mPat = new Map(), mHead = new Map(), mProf = new Map();
  const SN = nuevo.stops, SV = viejo.stops, idN = new Map(SN.id.map((x, i) => [x, i]));
  const parada = i => {
    if (!mStop.has(i)) {
      let k = idN.get(SV.id[i]);
      if (k == null) { k = SN.id.length; for (const c of ['id', 'code', 'name', 'lat', 'lon']) SN[c].push(SV[c][i]); idN.set(SV.id[i], k); }
      mStop.set(i, k);
    }
    return mStop.get(i);
  };
  const svc = i => {
    if (!mSvc.has(i)) {
      const k = nuevo.svc.dias.length;
      nuevo.svc.dias.push(viejo.svc.dias[i]); nuevo.svc.ini.push(viejo.svc.ini[i]); nuevo.svc.fin.push(viejo.svc.fin[i]);
      for (const [s, d, t] of viejo.exc) if (s === i) nuevo.exc.push([k, d, t]);
      mSvc.set(i, k);
    }
    return mSvc.get(i);
  };
  const forma = i => { if (i < 0) return -1; if (!mSh.has(i)) { mSh.set(i, nuevo.shapes.length); nuevo.shapes.push(viejo.shapes[i]); } return mSh.get(i); };
  const patron = i => { if (!mPat.has(i)) { const P = viejo.pats[i]; mPat.set(i, nuevo.pats.length); nuevo.pats.push({ s: P.s.map(parada), sh: forma(P.sh) }); } return mPat.get(i); };
  const headIdx = new Map(nuevo.heads.map((h, i) => [h, i]));
  const cab = i => {
    if (!mHead.has(i)) { const h = viejo.heads[i]; if (!headIdx.has(h)) { headIdx.set(h, nuevo.heads.length); nuevo.heads.push(h); } mHead.set(i, headIdx.get(h)); }
    return mHead.get(i);
  };
  const perfil = i => { if (!mProf.has(i)) { mProf.set(i, nuevo.profs.length); nuevo.profs.push(viejo.profs[i]); } return mProf.get(i); };
  const T = nuevo.trips, V = viejo.trips, filas = [];
  for (let t = 0; t < T.t0.length; t++) filas.push([T.line[t], T.svc[t], T.head[t], T.pat[t], T.t0[t], T.prof[t]]);
  for (let t = 0; t < V.t0.length; t++) {
    if (!copiar.has(V.line[t]) || !vigente.has(V.svc[t])) continue;
    filas.push([copiar.get(V.line[t]), svc(V.svc[t]), cab(V.head[t]), patron(V.pat[t]), V.t0[t], perfil(V.prof[t])]);
  }
  filas.sort((a, b) => a[3] - b[3] || a[4] - b[4]);         // por patrón y hora, como en construir()
  for (const k of ['line', 'svc', 'head', 'pat', 't0', 'prof']) T[k] = [];
  for (const f of filas) { T.line.push(f[0]); T.svc.push(f[1]); T.head.push(f[2]); T.pat.push(f[3]); T.t0.push(f[4]); T.prof.push(f[5]); }
  const nombres = [...copiar.keys()].map(i => viejo.lines[i].s);
  nuevo.conservadas = [...new Set([...(nuevo.conservadas || []), ...nombres])];
  return nombres;
}
