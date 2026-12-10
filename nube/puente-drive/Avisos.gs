// Avisos.gs — aviso por WhatsApp cuando se guarda una conferencia con novedad.
//
// Usa CallMeBot (gratis, uso personal): https://www.callmebot.com/blog/free-api-whatsapp-messages/
// Luis lo configura una sola vez en Apps Script → Configuración del proyecto → Propiedades del script:
//   AVISO_WA_TEL    número con indicativo, ej. +573001234567 (varios separados por coma)
//   AVISO_WA_CLAVE  la apikey que le mandó CallMeBot por WhatsApp (varias separadas por coma, en el mismo orden)
// Las claves nunca salen del puente: la app solo manda los datos de la conferencia.
// Cada conferencia avisa una sola vez (se recuerdan las últimas 400 en AVISO_WA_HECHOS).

const AVISO_URL = 'https://api.callmebot.com/whatsapp.php';

function avisoDestinos() {
  const p = PropertiesService.getScriptProperties();
  const tels = String(p.getProperty('AVISO_WA_TEL') || '').split(',').map(s => s.replace(/[^\d+]/g, '')).filter(Boolean);
  const claves = String(p.getProperty('AVISO_WA_CLAVE') || '').split(',').map(s => s.trim()).filter(Boolean);
  const out = [];
  tels.forEach((t, i) => { const k = claves[i] || claves[0]; if (t && k) out.push({ tel: t, clave: k }); });
  return out;
}

function avisoEnviar(texto) {
  const dest = avisoDestinos();
  if (!dest.length) return { enviado: 0, configurado: false };
  let ok = 0; const fallos = [];
  dest.forEach(d => {
    const url = AVISO_URL + '?phone=' + encodeURIComponent(d.tel) + '&text=' + encodeURIComponent(texto) + '&apikey=' + encodeURIComponent(d.clave);
    try {
      const r = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
      const c = r.getResponseCode(), cuerpo = r.getContentText().slice(0, 300);
      if (c === 200 && !/error|invalid|apikey is not/i.test(cuerpo)) ok++; else fallos.push(c + ' ' + cuerpo.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120));
    } catch (x) { fallos.push(String(x && x.message || x).slice(0, 120)); }
  });
  return { enviado: ok, configurado: true, fallos };
}

const avisoLimpio = (v, n) => String(v == null ? '' : v).replace(/[\r\n]+/g, ' ').trim().slice(0, n || 120);

function avisoTexto(i) {
  const l = ['⚠️ *Novedad en recibo*'];
  const linea = (t, v, n) => { const s = avisoLimpio(v, n); if (s) l.push(t + ': ' + s); };
  linea('Fecha', i.fecha, 20);
  linea('Auditor', i.auditor, 60);
  linea('Proveedor', i.proveedor, 80);
  const art = [i.sap ? 'SAP ' + avisoLimpio(i.sap, 20) : '', avisoLimpio(i.descripcion, 90)].filter(Boolean).join(' – ');
  if (art) l.push('Artículo: ' + art);
  linea('Etiqueta', i.etiqueta, 30);
  linea('Recibidor', i.recibidor, 60);
  const crit = (Array.isArray(i.criterios) ? i.criterios : []).map(c => avisoLimpio(c, 40)).filter(Boolean);
  if (crit.length) l.push('Novedad en: ' + crit.join(', '));
  linea('Observación', i.obs, 300);
  if (i.numero) l.push('Conferencia #' + avisoLimpio(i.numero, 6));
  return l.join('\n').slice(0, 1200);
}

// La app la llama cuando una conferencia queda «Con novedad».
HERRAMIENTAS.aviso_novedad = function (i) {
  const clave = avisoLimpio(i.clave, 120);
  if (!clave) throw new Error('Falta la conferencia');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const p = PropertiesService.getScriptProperties();
    let hechos = []; try { hechos = JSON.parse(p.getProperty('AVISO_WA_HECHOS') || '[]'); } catch (x) { hechos = []; }
    if (hechos.indexOf(clave) >= 0) return { repetido: true, enviado: 0 };
    const r = avisoEnviar(avisoTexto(i));
    if (r.enviado) { hechos.push(clave); p.setProperty('AVISO_WA_HECHOS', JSON.stringify(hechos.slice(-400))); }
    return r;
  } finally { lock.releaseLock(); }
};

// Para la tarjeta de Ajustes: ¿ya está configurado? (no devuelve números ni claves)
HERRAMIENTAS.aviso_estado = function () {
  return { configurado: avisoDestinos().length > 0, destinos: avisoDestinos().length };
};

// Ejecútala desde el editor para probar (y para que Google pida el permiso de conectarse a internet).
function probarAvisoWhatsApp() {
  const r = avisoEnviar('✅ Prueba del aviso de novedades de Seguimiento de Recibo. Si te llegó este mensaje, los avisos ya funcionan.');
  Logger.log(JSON.stringify(r));
  return r;
}
