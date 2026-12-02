// Intermediario entre la página y Gemini. La clave NUNCA va en el HTML.
// Guárdala en: Configuración del proyecto > Propiedades de la secuencia de comandos
//   GEMINI_API_KEY = tu clave
const MODELO = 'gemini-3.1-flash-lite';
const LIMITE_DIARIO = 100;
const SIN_TEZ = 'No menciones tono de piel, tez ni estación de color, salvo que la preferencia lo pida.';
const SIN_CARTERA = 'La cartera ya es la protagonista del look: NO la incluyas en los accesorios ni la menciones como una prenda más. En accesorios solo pon piezas pequeñas (gafas, joyas, cinturón, pañuelo).';
const CAMPOS = ['outfitTitle', 'prendaSuperior', 'prendaInferior', 'calzado', 'accesorios', 'consejoColorimetria'];

function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);
    if (d.accion) return json_(manejarLooks_(d));
    const key = PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY');
    if (!key) throw new Error('Falta GEMINI_API_KEY');
    controlarLimite_();

    const t = function (v) { return String(v || '').slice(0, 300); };
    const parts = [{ text: 'Eres un asesor de moda de FROSINONE. Producto: ' + t(d.producto) +
      ' (' + t(d.categoria) + '), color: ' + t(d.color) + ', descripción: ' + t(d.descripcion) +
      ', ocasión: ' + t(d.ocasion) + ', preferencia: ' + t(d.preferencia) +
      '. Si hay imagen, tenla en cuenta. Propón un outfit completo y armonioso en español. ' + SIN_TEZ + ' ' + SIN_CARTERA }];
    if (d.imagen && d.imagen.data && d.imagen.data.length < 4000000) {
      parts.push({ inlineData: { mimeType: d.imagen.mimeType, data: d.imagen.data } });
    }

    return json_({ ok: true, outfit: llamarGemini_(parts, key) });
  } catch (err) {
    return json_({ ok: false, error: err.message });
  }
}

function llamarGemini_(parts, key) {
  const props = {};
  CAMPOS.forEach(function (c) { props[c] = { type: 'STRING' }; });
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
          responseSchema: { type: 'OBJECT', properties: props, required: CAMPOS }
        }
      }),
      muteHttpExceptions: true
    });
  console.log('Gemini tardó ' + (Date.now() - inicio) / 1000 + ' s, código ' + res.getResponseCode());
  if (res.getResponseCode() !== 200) {
    console.error(res.getContentText());
    throw new Error('Gemini respondió ' + res.getResponseCode());
  }
  return JSON.parse(JSON.parse(res.getContentText()).candidates[0].content.parts[0].text);
}

// ===================== LOOKS PUBLICADOS =====================
// Propiedad necesaria: ADMIN_PASSWORD (mínimo 10 caracteres)

function manejarLooks_(d) {
  if (d.accion === 'listar') {
    const looks = filas_().filter(function (f) {
      return f[1] === d.productoId && norm_(f[2]) === norm_(d.color) && norm_(f[3]) === norm_(d.ocasion);
    }).map(function (f) { return { id: f[0], outfit: JSON.parse(f[4]) }; });
    return { ok: true, looks: looks };
  }
  if (d.accion === 'imagen') {
    const fila = filas_().filter(function (f) { return f[0] === d.id; })[0];
    if (!fila) throw new Error('Look no encontrado');
    const blob = DriveApp.getFileById(fila[5]).getBlob();
    return { ok: true, imagen: 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes()) };
  }

  validarClave_(d.clave);

  if (d.accion === 'todos') {
    return { ok: true, looks: filas_().map(function (f) {
      return { id: f[0], productoId: f[1], color: f[2], ocasion: f[3], outfit: JSON.parse(f[4]) };
    }) };
  }
  if (d.accion === 'describir') {
    validarImagen_(d.imagen);
    return { ok: true, outfit: describirOutfit_(d.producto, d.color, d.ocasion, d.imagen.mimeType, d.imagen.data) };
  }
  if (d.accion && d.accion.indexOf('drive') === 0) return manejarDrive_(d);
  if (d.accion === 'publicar' || d.accion === 'editar') {
    const editando = d.accion === 'editar';
    // Al editar, la imagen es opcional: si no llega, se conserva la actual
    if (!editando || d.imagen) validarImagen_(d.imagen);
    const outfit = limpiarOutfit_(d.outfit);
    const claves = limpiarClaves_(d);
    return conBloqueo_(function () {
      const alm = almacen_();
      let i = -1;
      let anterior = null;
      if (editando) {
        const filas = filas_();
        i = filas.map(function (f) { return f[0]; }).indexOf(d.id);
        if (i < 0) throw new Error('Look no encontrado');
        anterior = filas[i][5];
      }
      const id = editando ? d.id : Utilities.getUuid();
      let archivoId = anterior;
      if (d.imagen) {
        archivoId = alm.carpeta.createFile(Utilities.newBlob(
          Utilities.base64Decode(d.imagen.data), d.imagen.mimeType, 'look-' + id + '.jpg')).getId();
      }
      const fila = [id].concat(claves, [JSON.stringify(outfit), archivoId, new Date()]);
      if (editando) {
        alm.hoja.getRange(i + 2, 1, 1, fila.length).setValues([fila]);
        if (d.imagen) DriveApp.getFileById(anterior).setTrashed(true);
      } else {
        alm.hoja.appendRow(fila);
      }
      return { ok: true, id: id };
    });
  }
  if (d.accion === 'eliminar') {
    return conBloqueo_(function () {
      const filas = filas_();
      for (let i = 0; i < filas.length; i++) {
        if (filas[i][0] === d.id) {
          DriveApp.getFileById(filas[i][5]).setTrashed(true);
          almacen_().hoja.deleteRow(i + 2);
          return { ok: true };
        }
      }
      throw new Error('Look no encontrado');
    });
  }
  throw new Error('Acción desconocida');
}

// Compara sin tildes, sin mayúsculas y tratando guiones como espacios (Marron = Marrón)
function norm_(t) {
  return String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[-_]+/g, ' ').trim();
}

function limpiarOutfit_(o) {
  const outfit = {};
  CAMPOS.forEach(function (c) {
    outfit[c] = String((o || {})[c] || '').trim().slice(0, 600);
    if (!outfit[c]) throw new Error('Falta el campo ' + c);
  });
  return outfit;
}

function limpiarClaves_(d) {
  return [d.productoId, d.color, d.ocasion].map(function (v) {
    v = String(v || '').trim().slice(0, 80);
    if (!v || /^[=+\-@]/.test(v)) throw new Error('Dato no válido');
    return v;
  });
}

function describirOutfit_(producto, color, ocasion, mimeType, base64) {
  const key = PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY');
  if (!key) throw new Error('Falta GEMINI_API_KEY');
  controlarLimite_();
  const texto = 'Eres un asesor de moda de FROSINONE. La imagen muestra un outfit con la cartera ' +
    String(producto).slice(0, 100) + ' color ' + String(color).slice(0, 50) +
    ', para la ocasión ' + String(ocasion).slice(0, 50) +
    '. Describe en español SOLO las prendas, calzado y accesorios que se ven en la imagen. ' +
    'No inventes piezas: si falta alguna categoría, escribe "No incluido en este look". ' +
    SIN_CARTERA + ' ' +
    'Agrega un título y un consejo de color. ' + SIN_TEZ;
  return llamarGemini_([{ text: texto }, { inlineData: { mimeType: mimeType, data: base64 } }], key);
}

// ===================== IMPORTAR OUTFITS DESDE DRIVE =====================
// Lee los outfits que ChatGPT guardó en: 1. Carteras > [cartera] > [ocasión]
// Nombre esperado: CODIGO_Nombre_Color_Ocasion_vN.png  (la columna H de la hoja guarda el archivo origen)
const RAIZ_CARTERAS = '1tgCV5TBC_HCybsBN3dz4EQoPHGgYzKqN';
const OCASIONES_ARCHIVO = {
  'Ejecutivo-Oficina': 'Ejecutivo / Oficina',
  'Casual-Urbano': 'Casual Urbano',
  'Noche-Coctel': 'Noche / Cóctel',
  'Fin-de-Semana': 'Fin de Semana'
};
const ORDEN_OCASIONES = ['Ejecutivo / Oficina', 'Casual Urbano', 'Noche / Cóctel', 'Fin de Semana'];

function parsearOutfit_(nombre) {
  const m = /^([A-Z]{2}-\d+)_([^_]+)_([^_]+)_([^_]+)_v(\d+)\.png$/.exec(String(nombre));
  if (!m || !OCASIONES_ARCHIVO[m[4]]) return null;
  return { codigo: m[1], nombre: m[2].replace(/-/g, ' '), color: m[3], ocasion: OCASIONES_ARCHIVO[m[4]], v: Number(m[5]) };
}

function escanearOutfits_() {
  const inicio = Date.now();
  const salida = [];
  const prods = DriveApp.getFolderById(RAIZ_CARTERAS).getFolders();
  while (prods.hasNext()) {
    const subs = prods.next().getFolders();
    while (subs.hasNext()) {
      const archivos = subs.next().getFilesByType(MimeType.PNG);
      while (archivos.hasNext()) {
        const f = archivos.next();
        const info = parsearOutfit_(f.getName());
        if (info) { info.fileId = f.getId(); salida.push(info); }
      }
      if (Date.now() - inicio > 270000) throw new Error('La búsqueda tardó demasiado. Inténtalo otra vez.');
    }
  }
  return salida;
}

function archivoOutfit_(fileId) {
  const f = DriveApp.getFileById(String(fileId));
  const info = parsearOutfit_(f.getName());
  if (!info) throw new Error('El archivo no es un outfit con nombre válido');
  return { f: f, info: info };
}

// JPG liviano para la página (si la conversión falla, usa el PNG original si es chico)
function imagenLiviana_(f) {
  const blob = f.getBlob();
  try {
    const j = blob.getAs('image/jpeg');
    if (j.getBytes().length <= 1500000) return j;
  } catch (e) { console.error('No se pudo convertir a JPG: ' + e.message); }
  if (blob.getBytes().length <= 1900000) return blob;
  throw new Error('La imagen es demasiado grande');
}

function manejarDrive_(d) {
  if (d.accion === 'driveBuscar') {
    const ya = {};
    filas_().forEach(function (f) { if (f[7]) ya[String(f[7])] = true; });
    const ultimas = {};
    let bloqueados = 0;
    escanearOutfits_().forEach(function (o) {
      const k = o.codigo + '|' + o.color + '|' + o.ocasion;
      if (!ultimas[k] || ultimas[k].v < o.v) ultimas[k] = o;
    });
    const items = [];
    let importados = 0;
    Object.keys(ultimas).forEach(function (k) {
      const o = ultimas[k];
      if (/^ColorPorConfirmar$/i.test(o.color)) { bloqueados++; return; }
      if (ya[o.fileId]) { importados++; return; }
      items.push(o);
    });
    items.sort(function (a, b) {
      return a.codigo < b.codigo ? -1 : a.codigo > b.codigo ? 1 :
        ORDEN_OCASIONES.indexOf(a.ocasion) - ORDEN_OCASIONES.indexOf(b.ocasion);
    });
    return { ok: true, items: items, bloqueados: bloqueados, importados: importados };
  }
  if (d.accion === 'driveVer') {
    const f = archivoOutfit_(d.fileId).f;
    const blob = f.getThumbnail() || imagenLiviana_(f);
    return { ok: true, imagen: 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes()) };
  }
  if (d.accion === 'driveTexto') {
    const a = archivoOutfit_(d.fileId);
    const blob = imagenLiviana_(a.f);
    return { ok: true, outfit: describirOutfit_(a.info.nombre, d.color || a.info.color, a.info.ocasion,
      blob.getContentType(), Utilities.base64Encode(blob.getBytes())) };
  }
  if (d.accion === 'drivePublicar') {
    const a = archivoOutfit_(d.fileId);
    const outfit = limpiarOutfit_(d.outfit);
    const claves = limpiarClaves_(d);
    return conBloqueo_(function () {
      const alm = almacen_();
      if (filas_().some(function (f) { return String(f[7]) === a.f.getId(); })) throw new Error('Este outfit ya estaba importado');
      if (!alm.hoja.getRange(1, 8).getValue()) alm.hoja.getRange(1, 8).setValue('origenId');
      const id = Utilities.getUuid();
      const blob = imagenLiviana_(a.f);
      const ext = blob.getContentType() === 'image/png' ? '.png' : '.jpg';
      const archivoId = alm.carpeta.createFile(blob.copyBlob().setName('look-' + id + ext)).getId();
      alm.hoja.appendRow([id].concat(claves, [JSON.stringify(outfit), archivoId, new Date(), a.f.getId()]));
      return { ok: true, id: id };
    });
  }
  throw new Error('Acción desconocida');
}

// Ejecútala UNA vez desde el editor (y otra vez cuando ChatGPT agregue imágenes modelo nuevas).
// Hace visibles con enlace las imágenes "_modelo.png" de 1. Carteras, para mostrarlas en el catálogo.
function compartirModelos() {
  let n = 0;
  const prods = DriveApp.getFolderById(RAIZ_CARTERAS).getFolders();
  while (prods.hasNext()) {
    const archivos = prods.next().getFilesByType(MimeType.PNG);
    while (archivos.hasNext()) {
      const f = archivos.next();
      if (/_modelo\.png$/.test(f.getName())) {
        f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
        n++;
      }
    }
  }
  console.log('Imágenes modelo compartidas: ' + n);
}

function validarClave_(clave) {
  const real = PropertiesService.getScriptProperties().getProperty('ADMIN_PASSWORD');
  if (!real || real.length < 10) throw new Error('Configura ADMIN_PASSWORD (mínimo 10 caracteres)');
  const cache = CacheService.getScriptCache();
  const fallos = Number(cache.get('FALLOS') || 0);
  if (fallos >= 8) throw new Error('Demasiados intentos. Espera 10 minutos.');
  if (clave !== real) {
    cache.put('FALLOS', String(fallos + 1), 600);
    throw new Error('Contraseña incorrecta');
  }
}

function validarImagen_(img) {
  if (!img || img.mimeType !== 'image/jpeg' || !img.data || img.data.length > 2000000) {
    throw new Error('Imagen no válida o demasiado grande');
  }
}

function conBloqueo_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

// Crea la carpeta y la hoja la primera vez.
function almacen_() {
  const p = PropertiesService.getScriptProperties();
  let carpetaId = p.getProperty('CARPETA_ID');
  if (!carpetaId) {
    carpetaId = DriveApp.createFolder('FROSINONE Looks').getId();
    p.setProperty('CARPETA_ID', carpetaId);
  }
  let hojaId = p.getProperty('HOJA_ID');
  if (!hojaId) {
    const libro = SpreadsheetApp.create('FROSINONE Looks (datos)');
    libro.getSheets()[0].appendRow(['id', 'productoId', 'color', 'ocasion', 'texto', 'archivoId', 'fecha']);
    hojaId = libro.getId();
    p.setProperty('HOJA_ID', hojaId);
  }
  return { carpeta: DriveApp.getFolderById(carpetaId), hoja: SpreadsheetApp.openById(hojaId).getSheets()[0] };
}

function filas_() {
  if (!PropertiesService.getScriptProperties().getProperty('HOJA_ID')) return [];
  return almacen_().hoja.getDataRange().getValues().slice(1);
}

// Ejecútala una vez desde el editor: autoriza Drive y Sheets y crea el almacenamiento.
function prepararAdmin() {
  almacen_();
  console.log('Almacenamiento listo');
}

function controlarLimite_() {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const p = PropertiesService.getScriptProperties();
    const hoy = Utilities.formatDate(new Date(), 'GMT', 'yyyyMMdd');
    const partes = (p.getProperty('USO') || '').split(':');
    const n = partes[0] === hoy ? Number(partes[1]) : 0;
    const tope = Number(p.getProperty('LIMITE_DIARIO')) || LIMITE_DIARIO;
    if (n >= tope) throw new Error('Límite diario alcanzado (' + tope + '). Mañana se reinicia.');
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
