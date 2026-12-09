// Puente de Google Drive para Seguimiento de Recibo.
// Se publica como aplicación web en la cuenta de Google dueña de la carpeta "Seguimiento de Recibo":
//   Ejecutar como: Yo   ·   Quién tiene acceso: Cualquier persona
// Solo atiende a quien tenga acceso a la nube del equipo (código de equipo o sesión de Luis),
// y solo trabaja dentro de la carpeta RAIZ y sus subcarpetas. Nunca borra: lo viejo va a la papelera.

const RAIZ = '1FXRhzXK_yKPMdR3s_E5ScwQgDdN89YL0';
const FUNCION = 'https://rastxqzdilvodkncricw.supabase.co/functions/v1/recibo';
const LLAVE = 'sb_publishable_7ssKj4Vy_OBbY2uzDPWo3g_ZTZ1zlpn';
const CARPETA = 'application/vnd.google-apps.folder';
const CARPETA_FOTOS = 'Fotos';

function doGet() {
  return salida({ ok: true, servicio: 'Puente de Google Drive de Seguimiento de Recibo', carpeta: DriveApp.getFolderById(RAIZ).getName() });
}

function doPost(e) {
  let b;
  try { b = JSON.parse(e.postData.contents); } catch (x) { return error('bad_request', 'Cuerpo inválido'); }
  try {
    if (!autorizado(b.equipo, b.token)) return error('sin_acceso', 'Este equipo no tiene acceso a la nube del equipo');
  } catch (x) {
    return error('server_unavailable', 'No se pudo comprobar el acceso');
  }
  const f = HERRAMIENTAS[b.tool];
  if (!f) return error('tool_error', 'Herramienta desconocida: ' + b.tool);
  try {
    return salida({ payload: f(b.input || {}) });
  } catch (x) {
    return error('tool_error', String((x && x.message) || x).slice(0, 300));
  }
}

const HERRAMIENTAS = {
  create_file(i) {
    const carpeta = carpetaPermitida(i.parentId || RAIZ);
    const titulo = String(i.title || 'archivo').slice(0, 200);
    let f;
    if (i.contentMimeType === CARPETA) {
      f = carpeta.createFolder(titulo);
    } else {
      const bytes = Utilities.base64Decode(String(i.base64Content || ''));
      f = carpeta.createFile(Utilities.newBlob(bytes, i.contentMimeType || 'application/octet-stream', titulo));
    }
    // el maestro nuevo que sube la app queda registrado (Maestro.gs): así las copias se reconocen
    if (carpeta.getId() === RAIZ && titulo === MAESTRO_TITULO) { try { registrarMaestro(f.getId()); } catch (x) { /* sin Maestro.gs */ } }
    return { id: f.getId(), title: f.getName(), viewUrl: f.getUrl() };
  },

  search_files(i) {
    const m = String(i.query || '').match(/parentId\s*=\s*'([A-Za-z0-9_-]+)'/);
    const carpeta = carpetaPermitida(m ? m[1] : RAIZ);
    const tope = Math.min(Number(i.pageSize) || 100, 500);
    const files = [];
    const subs = carpeta.getFolders();
    while (subs.hasNext() && files.length < tope) { const s = subs.next(); files.push({ id: s.getId(), title: s.getName(), mimeType: CARPETA }); }
    const arch = carpeta.getFiles();
    while (arch.hasNext() && files.length < tope) { const a = arch.next(); files.push({ id: a.getId(), title: a.getName(), mimeType: a.getMimeType() }); }
    return { files };
  },

  // Crea la carpeta solo si no existe: así las carpetas por auditor no se duplican.
  crear_carpeta(i) {
    const padre = carpetaPermitida(i.parentId || RAIZ);
    const titulo = String(i.title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!titulo) throw new Error('Falta el nombre de la carpeta');
    const c = subcarpeta(padre, titulo);
    return { id: c.getId(), title: c.getName(), url: 'https://drive.google.com/drive/folders/' + c.getId() };
  },

  // Guarda la foto en Fotos/Semana AAAA-Snn y deja el nombre legible que ya usa la app:
  // "fecha - Evidencia - A1B2C3.jpg" (los últimos 6 caracteres son el final del id de la foto).
  subir_foto(i) {
    const id = String(i.id || '');
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(id)) throw new Error('Identificador de foto inválido');
    const b64 = String(i.base64 || '');
    if (!b64) throw new Error('La foto llegó vacía');
    const bytes = Utilities.base64Decode(b64);
    if (bytes.length > 8 * 1024 * 1024) throw new Error('La foto pesa más de 8 MB');
    const tipo = String(i.tipo || 'image/jpeg');
    if (!/^image\/(jpeg|png|webp)$/.test(tipo)) throw new Error('Formato de foto no permitido');
    const fecha = String(i.fecha || '').slice(0, 10) || Utilities.formatDate(new Date(), 'America/Bogota', 'yyyy-MM-dd');
    const carpeta = carpetaSemana(fecha);
    const sufijo = id.slice(-6);
    const nombre = (fecha + ' - Evidencia - ' + sufijo + '.jpg').slice(0, 120);
    // si ya existe (reintento), se reutiliza: no se duplica la foto
    const ya = carpeta.getFilesByName(nombre);
    if (ya.hasNext()) { const f = ya.next(); return { id: f.getId(), title: f.getName(), url: 'https://drive.google.com/file/d/' + f.getId() + '/view', repetida: true }; }
    const f = carpeta.createFile(Utilities.newBlob(bytes, 'image/jpeg', nombre));
    return { id: f.getId(), title: f.getName(), url: 'https://drive.google.com/file/d/' + f.getId() + '/view' };
  },

  // Devuelve la foto por id de Drive (las que subió la app nueva).
  leer_foto(i) {
    const id = String(i.id || '');
    if (!/^[A-Za-z0-9_-]{10,80}$/.test(id)) return { existe: false };
    let f;
    try { f = DriveApp.getFileById(id); } catch (x) { return { existe: false }; }
    if (f.isTrashed() || !dentroDeRaiz(f)) return { existe: false };
    if (f.getSize() > 8 * 1024 * 1024) return { existe: false };
    return { existe: true, tipo: f.getMimeType(), base64: Utilities.base64Encode(f.getBlob().getBytes()) };
  },

  // Busca una foto vieja por el final de su nombre (las 71 que ya estaban en Drive).
  buscar_foto(i) {
    const id = String(i.id || '');
    if (!id) return { existe: false };
    const porSufijo = mapaDeFotos();
    const clave = id.slice(-6).toUpperCase();
    const fileId = porSufijo[clave];
    if (!fileId) return { existe: false };
    let f;
    try { f = DriveApp.getFileById(fileId); } catch (x) { return { existe: false }; }
    if (f.isTrashed() || !dentroDeRaiz(f)) return { existe: false };
    if (f.getSize() > 8 * 1024 * 1024) return { existe: false };
    return { existe: true, tipo: f.getMimeType(), base64: Utilities.base64Encode(f.getBlob().getBytes()) };
  },

  borrar_foto(i) {
    const id = String(i.id || '');
    if (!/^[A-Za-z0-9_-]{10,80}$/.test(id)) throw new Error('Foto inválida');
    let f;
    try { f = DriveApp.getFileById(id); } catch (x) { return { ok: true }; }
    if (!dentroDeRaiz(f)) throw new Error('La foto no está en Seguimiento de Recibo');
    f.setTrashed(true); // papelera: se puede recuperar
    CacheService.getScriptCache().remove('mapa_fotos');
    return { ok: true };
  },

  // Mueve un archivo a otra carpeta del proyecto (por ejemplo, el PDF del día a la carpeta de su auditor).
  // No borra: solo cambia de carpeta. Si ya está allí, no hace nada.
  mover_archivo(i) {
    const id = String(i.fileId || '');
    if (!/^[A-Za-z0-9_-]{10,80}$/.test(id)) throw new Error('Archivo inválido');
    const destino = carpetaPermitida(i.parentId || RAIZ);
    let f;
    try { f = DriveApp.getFileById(id); } catch (x) { throw new Error('El archivo no existe'); }
    if (!dentroDeRaiz(f)) throw new Error('El archivo no está en Seguimiento de Recibo');
    destino.addFile(f);
    const previos = f.getParents();
    while (previos.hasNext()) {
      const p = previos.next();
      if (p.getId() !== destino.getId()) p.removeFile(f);
    }
    return { ok: true, id: id, title: f.getName(), parentId: destino.getId(), url: 'https://drive.google.com/file/d/' + id + '/view' };
  },

  trash_file(i) {
    const id = String(i.fileId || '');
    if (!id || id === RAIZ) throw new Error('No se puede mandar esa carpeta a la papelera');
    let item;
    try { item = DriveApp.getFileById(id); } catch (x) { item = DriveApp.getFolderById(id); }
    if (!dentroDeRaiz(item)) throw new Error('El archivo no está en Seguimiento de Recibo');
    item.setTrashed(true); // papelera: se puede recuperar
    return { ok: true };
  },
};

function carpetaPermitida(id) {
  const c = DriveApp.getFolderById(id);
  if (id !== RAIZ && !dentroDeRaiz(c)) throw new Error('La carpeta no está en Seguimiento de Recibo');
  return c;
}

// Subcarpeta por nombre: la reutiliza si ya existe (no crea duplicados).
function subcarpeta(padre, nombre) {
  const it = padre.getFoldersByName(nombre);
  return it.hasNext() ? it.next() : padre.createFolder(nombre);
}

// Semana ISO de una fecha AAAA-MM-DD (la misma que usa la app: 2026-S47).
function semanaISO(fecha) {
  const d = new Date(String(fecha || '') + 'T12:00:00');
  if (isNaN(d.getTime())) return '';
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dia = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dia);
  const anio = t.getUTCFullYear();
  const inicio = new Date(Date.UTC(anio, 0, 1));
  const sem = Math.ceil(((t - inicio) / 86400000 + 1) / 7);
  return 'Semana ' + anio + '-S' + (sem < 10 ? '0' + sem : String(sem));
}

// Fotos/Semana AAAA-Snn (se crea si falta).
function carpetaSemana(fecha) {
  const fotos = subcarpeta(DriveApp.getFolderById(RAIZ), CARPETA_FOTOS);
  const nombre = semanaISO(fecha);
  return nombre ? subcarpeta(fotos, nombre) : fotos;
}

// Índice de las fotos que ya estaban en Drive: últimos 6 caracteres del nombre → id del archivo.
// Se guarda 30 minutos en la caché del script para no recorrer la carpeta en cada consulta.
function mapaDeFotos() {
  const cache = CacheService.getScriptCache();
  const guardado = cache.get('mapa_fotos');
  if (guardado) { try { return JSON.parse(guardado); } catch (x) { /* se rehace */ } }
  const mapa = {};
  const fotos = subcarpeta(DriveApp.getFolderById(RAIZ), CARPETA_FOTOS);
  const revisar = (carpeta, nivel) => {
    const arch = carpeta.getFiles();
    while (arch.hasNext()) {
      const f = arch.next();
      const m = f.getName().match(/([A-Za-z0-9]{6})\.(jpe?g|png|webp)$/i);
      if (m) mapa[m[1].toUpperCase()] = f.getId();
    }
    if (nivel <= 0) return;
    const subs = carpeta.getFolders();
    while (subs.hasNext()) revisar(subs.next(), nivel - 1);
  };
  revisar(fotos, 2);
  try { cache.put('mapa_fotos', JSON.stringify(mapa), 1800); } catch (x) { /* mapa grande: se usa igual */ }
  return mapa;
}

function dentroDeRaiz(item) {
  let actual = item;
  for (let n = 0; n < 10; n++) {
    const padres = actual.getParents();
    if (!padres.hasNext()) return false;
    const p = padres.next();
    if (p.getId() === RAIZ) return true;
    actual = p;
  }
  return false;
}

// Pregunta a la función "recibo" si el código de equipo o la sesión de Luis son válidos (se recuerda 10 minutos).
function autorizado(equipo, token) {
  equipo = String(equipo || ''); token = String(token || '');
  if (!equipo && !token) return false;
  const clave = Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, equipo + '|' + token));
  const cache = CacheService.getScriptCache();
  if (cache.get(clave) === '1') return true;
  const h = { apikey: LLAVE };
  if (equipo) h['x-equipo'] = equipo;
  if (token) h.Authorization = 'Bearer ' + token;
  const r = UrlFetchApp.fetch(FUNCION, { method: 'post', contentType: 'application/json', headers: h, payload: JSON.stringify({ accion: 'estado' }), muteHttpExceptions: true });
  if (r.getResponseCode() >= 500) throw new Error('nube');
  let d = {};
  try { d = JSON.parse(r.getContentText()); } catch (x) { /* respuesta rara */ }
  const ok = !!(d.luis || d.equipo);
  if (ok) cache.put(clave, '1', 600);
  return ok;
}

function salida(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function error(code, message) { return salida({ error: { code, message } }); }
