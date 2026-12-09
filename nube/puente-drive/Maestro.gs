// Maestro.gs — UN SOLO archivo maestro en la carpeta de Seguimiento de Recibo.
//
// Cada 15 minutos (disparador que se instala una vez con instalarMaestroAutomatico):
//  1. Busca copias del maestro que alguien subió a la carpeta (Excel .xlsx o Google Sheets con «maestro»,
//     «historial» o «seguimiento de recibo» en el nombre). Lee su hoja «Registros», guarda esas filas en
//     «Cambios del maestro (pendientes).json» y manda la copia a la papelera: siempre queda un solo maestro.
//  2. Si el maestro mismo se corrigió por el enlace (abierto en Drive y guardado), también guarda sus filas.
// La app toma esos cambios la próxima vez que actualiza Drive (herramienta maestro_pendientes): pasa SOLO
// los datos que estaban vacíos (recibidor, proveedor, SAP, descripción…) y vuelve a hacer el maestro.
// Nunca borra datos: lo viejo va a la papelera de Drive (30 días) y las filas quedan en el archivo de pendientes.

const MAESTRO_TITULO = 'Archivo maestro - Seguimiento de Recibo.xlsx';
const PENDIENTES = 'Cambios del maestro (pendientes).json';
const RE_COPIA = /maestro|historial completo|seguimiento de recibo/i;
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SHEETS_MIME = 'application/vnd.google-apps.spreadsheet';

// ---------- herramientas para la app ----------
HERRAMIENTAS.maestro_pendientes = function () {
  const d = leerPendientes();
  return { lotes: d.lotes, maestroId: maestroId() };
};

HERRAMIENTAS.maestro_pendientes_listo = function (i) {
  const ids = (i.ids || []).map(String);
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const d = leerPendientes();
    d.lotes = d.lotes.filter((l) => ids.indexOf(String(l.id)) < 0);
    escribirPendientes(d);
    return { quedan: d.lotes.length };
  } finally { lock.releaseLock(); }
};

// La app avisa cuál es el maestro nuevo apenas lo sube (también lo detecta create_file).
HERRAMIENTAS.maestro_registrar = function (i) {
  const id = String(i.id || '');
  const f = DriveApp.getFileById(id);
  if (!dentroDeRaiz(f)) throw new Error('Ese archivo no está en la carpeta de Seguimiento de Recibo');
  registrarMaestro(id);
  return { ok: true };
};

HERRAMIENTAS.maestro_estado = function () {
  const p = PropertiesService.getScriptProperties();
  return {
    maestroId: maestroId(),
    automatico: ScriptApp.getProjectTriggers().some((t) => t.getHandlerFunction() === 'procesarCopiasMaestro'),
    ultimaRevision: p.getProperty('MAESTRO_REVISADO') || '',
    pendientes: leerPendientes().lotes.length,
  };
};

// ---------- el maestro vigente ----------
function registrarMaestro(id) {
  const p = PropertiesService.getScriptProperties();
  p.setProperty('MAESTRO_ID', id);
  p.setProperty('MAESTRO_VISTO', String(DriveApp.getFileById(id).getLastUpdated().getTime()));
}

function maestroId() {
  const id = PropertiesService.getScriptProperties().getProperty('MAESTRO_ID');
  if (id) { try { const f = DriveApp.getFileById(id); if (!f.isTrashed()) return id; } catch (x) { /* ya no existe */ } }
  // sin registro: el más nuevo con el nombre exacto
  let mejor = null;
  const it = DriveApp.getFolderById(RAIZ).getFilesByName(MAESTRO_TITULO);
  while (it.hasNext()) { const f = it.next(); if (!mejor || f.getDateCreated() > mejor.getDateCreated()) mejor = f; }
  if (mejor) registrarMaestro(mejor.getId());
  return mejor ? mejor.getId() : '';
}

// ---------- disparador ----------
function instalarMaestroAutomatico() {
  ScriptApp.getProjectTriggers().filter((t) => t.getHandlerFunction() === 'procesarCopiasMaestro').forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('procesarCopiasMaestro').timeBased().everyMinutes(15).create();
  procesarCopiasMaestro();
  return 'Listo: cada 15 minutos se revisan las copias del maestro.';
}

function procesarCopiasMaestro() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return 'ocupado';
  try {
    const p = PropertiesService.getScriptProperties();
    const raiz = DriveApp.getFolderById(RAIZ);
    const actual = maestroId();
    const d = leerPendientes();
    let hechos = 0;
    const it = raiz.getFiles();
    while (it.hasNext()) {
      const f = it.next();
      const tipo = f.getMimeType(), nombre = f.getName();
      if (f.getId() === actual || nombre === PENDIENTES) continue;
      if ((tipo !== XLSX_MIME && tipo !== SHEETS_MIME) || !RE_COPIA.test(nombre)) continue;
      try {
        const t = leerRegistros(f);
        if (t && t.filas.length) d.lotes.push({ id: f.getId() + '@' + Date.now(), archivo: nombre, fecha: new Date().toISOString(), encabezados: t.encabezados, filas: t.filas });
        f.setTrashed(true);   // la copia ya se leyó: a la papelera (se recupera 30 días)
        hechos++;
      } catch (x) {
        Logger.log('No pude leer ' + nombre + ': ' + x);   // no se toca la copia si no se pudo leer
      }
    }
    // el maestro corregido por el enlace (se guardó después de que la app lo subió)
    if (actual) {
      const m = DriveApp.getFileById(actual);
      const cambio = m.getLastUpdated().getTime(), visto = Number(p.getProperty('MAESTRO_VISTO') || 0);
      if (cambio > visto + 60000) {
        try {
          const t = leerRegistros(m);
          if (t && t.filas.length) d.lotes.push({ id: actual + '@' + cambio, archivo: m.getName() + ' (corregido en Drive)', corregido: true, fecha: new Date().toISOString(), encabezados: t.encabezados, filas: t.filas });
          hechos++;
        } catch (x) { Logger.log('No pude leer el maestro corregido: ' + x); }
        p.setProperty('MAESTRO_VISTO', String(cambio));
      }
    }
    if (hechos) escribirPendientes(d);
    p.setProperty('MAESTRO_REVISADO', new Date().toISOString());
    return hechos;
  } finally { lock.releaseLock(); }
}

// ---------- archivo de pendientes ----------
function archivoPendientes() {
  const it = DriveApp.getFolderById(RAIZ).getFilesByName(PENDIENTES);
  return it.hasNext() ? it.next() : null;
}
function leerPendientes() {
  const f = archivoPendientes();
  if (!f) return { lotes: [] };
  try { const d = JSON.parse(f.getBlob().getDataAsString('UTF-8')); return { lotes: Array.isArray(d.lotes) ? d.lotes : [] }; } catch (x) { return { lotes: [] }; }
}
function escribirPendientes(d) {
  // máximo 20 lotes (los más nuevos): de sobra, la app los toma en minutos
  const datos = JSON.stringify({ nota: 'Filas de copias del maestro que la app todavía no aplicó. No borrar.', lotes: d.lotes.slice(-20) });
  const f = archivoPendientes();
  if (f) f.setContent(datos); else DriveApp.getFolderById(RAIZ).createFile(PENDIENTES, datos, 'application/json');
}

// ---------- leer la hoja «Registros» ----------
function leerRegistros(f) {
  if (f.getMimeType() === SHEETS_MIME) {
    const h = SpreadsheetApp.openById(f.getId()).getSheetByName('Registros');
    if (!h) throw new Error('no tiene la hoja Registros');
    const v = h.getDataRange().getValues().map((fila) => fila.map((c) => c instanceof Date ? Utilities.formatDate(c, 'America/Bogota', 'yyyy-MM-dd') : c));
    return { encabezados: (v[0] || []).map(String), filas: v.slice(1) };
  }
  if (f.getSize() > 30 * 1024 * 1024) throw new Error('pesa más de 30 MB');
  return registrosDeXlsx(Utilities.unzip(f.getBlob().setContentType('application/zip')));
}

// xlsx = zip con XML. Se lee sin servicios extra: libro → hoja «Registros» → celdas (texto compartido, número o texto).
function registrosDeXlsx(partes) {
  const archivo = {};
  partes.forEach((b) => { archivo[b.getName()] = b; });
  const texto = (n) => archivo[n] ? archivo[n].getDataAsString('UTF-8') : '';
  const libro = texto('xl/workbook.xml');
  let rid = '';
  const reHoja = /<sheet\b[^>]*>/g; let m;
  while ((m = reHoja.exec(libro))) {
    const nombre = (m[0].match(/name="([^"]*)"/) || [])[1];
    if (desXml(nombre || '') === 'Registros') { rid = (m[0].match(/r:id="([^"]*)"/) || [])[1]; break; }
  }
  if (!rid) throw new Error('no tiene la hoja Registros');
  const rels = texto('xl/_rels/workbook.xml.rels');
  const reRel = new RegExp('<Relationship\\b[^>]*Id="' + rid + '"[^>]*>');
  const rel = (rels.match(reRel) || [''])[0];
  let destino = (rel.match(/Target="([^"]*)"/) || [])[1] || '';
  destino = destino.replace(/^\/?xl\//, '');
  const hoja = texto('xl/' + destino);
  return { ...tablaDeHoja(hoja, compartidos(texto('xl/sharedStrings.xml'))) };
}

function compartidos(xml) {
  const lista = [];
  const reSi = /<si>([\s\S]*?)<\/si>/g; let m;
  while ((m = reSi.exec(xml))) {
    let t = ''; const reT = /<t\b[^>]*>([\s\S]*?)<\/t>/g; let n;
    while ((n = reT.exec(m[1]))) t += n[1];
    lista.push(desXml(t));
  }
  return lista;
}

function tablaDeHoja(xml, comp) {
  const filas = [];
  const reFila = /<row\b[^>]*>([\s\S]*?)<\/row>/g; let mf;
  while ((mf = reFila.exec(xml))) {
    const fila = [];
    const reC = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g; let mc;
    while ((mc = reC.exec(mf[1]))) {
      const atr = mc[1], dentro = mc[2] || '';
      const ref = (atr.match(/r="([A-Z]+)\d+"/) || [])[1];
      const t = (atr.match(/t="([^"]*)"/) || [])[1] || '';
      let val = '';
      if (t === 'inlineStr') { const r = /<t\b[^>]*>([\s\S]*?)<\/t>/g; let n; while ((n = r.exec(dentro))) val += desXml(n[1]); }
      else {
        const v = (dentro.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        if (v != null) val = t === 's' ? (comp[Number(v)] || '') : t === 'str' || t === 'e' ? desXml(v) : t === 'b' ? v === '1' : (isNaN(Number(v)) ? desXml(v) : Number(v));
      }
      const col = ref ? columna(ref) : fila.length;
      while (fila.length < col) fila.push('');
      fila[col] = val;
    }
    filas.push(fila);
  }
  return { encabezados: (filas[0] || []).map(String), filas: filas.slice(1) };
}

function columna(letras) { let n = 0; for (let i = 0; i < letras.length; i++) n = n * 26 + (letras.charCodeAt(i) - 64); return n - 1; }
function desXml(s) { return String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (a, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, '&'); }
