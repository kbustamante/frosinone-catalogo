// Intermediario entre la página y Gemini. La clave NUNCA va en el HTML.
// Guárdala en: Configuración del proyecto > Propiedades de la secuencia de comandos
//   GEMINI_API_KEY = tu clave
const MODELO = 'gemini-3.1-flash-lite';
const LIMITE_DIARIO = 100;

function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);
    const key = PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY');
    if (!key) throw new Error('Falta GEMINI_API_KEY');
    controlarLimite_();

    const t = function (v) { return String(v || '').slice(0, 300); };
    const parts = [{ text: 'Eres un asesor de moda de FROSINONE. Producto: ' + t(d.producto) +
      ' (' + t(d.categoria) + '), color: ' + t(d.color) + ', descripción: ' + t(d.descripcion) +
      ', ocasión: ' + t(d.ocasion) + ', preferencia: ' + t(d.preferencia) +
      '. Si hay imagen, tenla en cuenta. Propón un outfit completo y armonioso en español.' }];
    if (d.imagen && d.imagen.data && d.imagen.data.length < 4000000) {
      parts.push({ inlineData: { mimeType: d.imagen.mimeType, data: d.imagen.data } });
    }

    const campos = ['outfitTitle', 'prendaSuperior', 'prendaInferior', 'calzado', 'accesorios', 'consejoColorimetria'];
    const props = {};
    campos.forEach(function (c) { props[c] = { type: 'STRING' }; });

    const inicio = Date.now();
    const res = UrlFetchApp.fetch(
      'https://generativelanguage.googleapis.com/v1beta/models/' + MODELO + ':generateContent', {
        method: 'post',
        contentType: 'application/json',
        headers: { 'x-goog-api-key': key },
        payload: JSON.stringify({
          contents: [{ parts: parts }],
          generationConfig: {
            responseMimeType: 'application/json',
            responseSchema: { type: 'OBJECT', properties: props, required: campos }
          }
        }),
        muteHttpExceptions: true
      });
    console.log('Gemini tardó ' + (Date.now() - inicio) / 1000 + ' s, código ' + res.getResponseCode());
    if (res.getResponseCode() !== 200) {
      console.error(res.getContentText());
      throw new Error('Gemini respondió ' + res.getResponseCode());
    }
    const texto = JSON.parse(res.getContentText()).candidates[0].content.parts[0].text;
    return json_({ ok: true, outfit: JSON.parse(texto) });
  } catch (err) {
    return json_({ ok: false, error: err.message });
  }
}

function controlarLimite_() {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const p = PropertiesService.getScriptProperties();
    const hoy = Utilities.formatDate(new Date(), 'GMT', 'yyyyMMdd');
    const partes = (p.getProperty('USO') || '').split(':');
    const n = partes[0] === hoy ? Number(partes[1]) : 0;
    if (n >= LIMITE_DIARIO) throw new Error('Límite diario alcanzado');
    p.setProperty('USO', hoy + ':' + (n + 1));
  } finally {
    lock.releaseLock();
  }
}

// Ejecuta esta función una vez desde el editor para autorizar y probar.
function probar() {
  const r = doPost({ postData: { contents: JSON.stringify({ producto: 'Cartera Manuela', color: 'Negro', ocasion: 'Casual Urbano' }) } });
  console.log(r.getContent());
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
