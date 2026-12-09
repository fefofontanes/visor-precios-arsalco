const $ = (id) => document.getElementById(id);
const local = ["127.0.0.1", "localhost"].includes(location.hostname);
const currencyCodes = ["CLP", "UF", "USD", "EUR", "UTM"];
const documents = ["Orden de compra", "Cotización", "Precio manual"];
const kinds = ["Material", "Equipo", "Otro", "Por clasificar"];
const stateKey = "arsalco-precios-v1";
const filters = ["query", "kind", "category", "supplier", "document", "currency", "from", "to"];
const pageSize = 18;
let catalog = [];
let stored = readLocal();
let visible = [];
let page = 0;
let selected = null;
let editId = null;
let imported = [];
let importedFile = null;
let privateStats = {};
let busy = false;
let ocrScript;

const sample = [
  ["Cemento 25 kg", "Cementos", "Material", "saco", "2025-02-12", "Proveedor A", 4100, "001"],
  ["Cemento 25 kg", "Cementos", "Material", "saco", "2025-04-08", "Proveedor B", 4350, "014"],
  ["Acero 12 mm", "Acero y fijaciones", "Material", "barra 6 m", "2025-06-19", "Proveedor B", 5200, "031"],
  ["Arriendo placa compactadora", "Arriendo y maquinaria", "Equipo", "día", "2025-08-14", "Proveedor C", 29000, "044"],
  ["Acero 12 mm", "Acero y fijaciones", "Material", "barra 6 m", "2025-11-25", "Proveedor A", 5400, "071"],
  ["Cemento 25 kg", "Cementos", "Material", "saco", "2026-01-28", "Proveedor A", 4590, "006"],
  ["Arriendo placa compactadora", "Arriendo y maquinaria", "Equipo", "día", "2026-03-11", "Proveedor C", 31500, "020"],
  ["Acero 12 mm", "Acero y fijaciones", "Material", "barra 6 m", "2026-05-22", "Proveedor B", 5850, "033", "Cotización"],
  ["Cemento 25 kg", "Cementos", "Material", "saco", "2026-08-17", "Proveedor B", 4800, "052", "Cotización"],
  ["Arriendo placa compactadora", "Arriendo y maquinaria", "Equipo", "día", "2026-10-07", "Proveedor D", 32000, "066", "Precio manual"],
].map(([item, category, kind, unit, date, supplier, price, reference, document = "Orden de compra"], index) =>
  ({id: "demo-" + index, item, category, kind, unit, date, supplier, price, reference, document, currency: "CLP", tax: "Neto", source: "Muestra ficticia"}));

function readLocal() {
  try {
    const json = JSON.parse(localStorage.getItem(stateKey));
    return Array.isArray(json) ? json : [];
  } catch {
    return [];
  }
}

function saveLocal(next) {
  try {
    localStorage.setItem(stateKey, JSON.stringify(next));
    stored = next;
    return true;
  } catch {
    notice("No se pudo guardar en el navegador. Revisa el espacio disponible.", true);
    return false;
  }
}

function text(value) {
  return String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim().replace(/\s+/g, " ");
}
function safe(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
function number(value, precision = 2) {
  return Number(value).toLocaleString("es-CL", {maximumFractionDigits: precision});
}
function price(value, currency) {
  return currency === "CLP" ? "$" + number(value, 4) : number(value, 4) + " " + currency;
}
function dateLabel(iso) {
  return iso ? iso.split("-").reverse().join("/") : "Sin fecha";
}
function today() {
  const date = new Date();
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}
function seriesKey(row) {
  return [row.item, row.unit, row.currency, row.tax, row.document].map(text).join("|");
}
function records() {
  const all = new Map(catalog.map((row) => [row.id, row]));
  for (const row of stored) all.set(row.id, row);
  return [...all.values()];
}
function notice(message, error = false) {
  const box = $("notice");
  box.textContent = message;
  box.hidden = !message;
  box.dataset.error = String(error);
}
function optionList(element, values, placeholder = null) {
  const previous = element.value;
  const options = [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, "es"));
  const all = options.map((item) => new Option(item, item));
  element.replaceChildren(...(placeholder === null ? all : [new Option(placeholder, ""), ...all]));
  if (options.includes(previous)) element.value = previous;
}
function refreshOptions() {
  const all = records();
  optionList($("kind"), kinds, "Todos");
  optionList($("document"), documents, "Todos");
  optionList($("currency"), all.map((r) => r.currency), "Todas");
  optionList($("category"), all.map((r) => r.category), "Todas");
  optionList($("categories"), all.map((r) => r.category));
  optionList($("suppliers"), all.map((r) => r.supplier));
}

function render() {
  const filter = Object.fromEntries(filters.map((key) => [key, $(key).value]));
  const words = text(filter.query).split(" ").filter(Boolean);
  visible = records().filter((row) => {
    const haystack = text([row.item, row.code, row.reference, row.category].join(" "));
    return words.every((word) => haystack.includes(word)) &&
      (!filter.kind || row.kind === filter.kind) &&
      (!filter.category || row.category === filter.category) &&
      (!filter.supplier || text(row.supplier).includes(text(filter.supplier))) &&
      (!filter.document || row.document === filter.document) &&
      (!filter.currency || row.currency === filter.currency) &&
      (!filter.from || row.date >= filter.from) &&
      (!filter.to || row.date <= filter.to);
  }).sort((a, b) => b.date.localeCompare(a.date) || a.item.localeCompare(b.item, "es"));
  const visibleKeys = new Set(visible.map(seriesKey));
  if (!visibleKeys.has(selected)) {
    const counts = new Map();
    for (const row of visible) counts.set(seriesKey(row), (counts.get(seriesKey(row)) || 0) + 1);
    const match = visible.find((row) => row.unit && counts.get(seriesKey(row)) >= 2) || visible[0];
    selected = match ? seriesKey(match) : null;
  }
  $("record-count").textContent = number(visible.length, 0);
  $("item-count").textContent = number(new Set(visible.map((r) => text(r.item))).size, 0);
  $("supplier-count").textContent = number(new Set(visible.map((r) => text(r.supplier))).size, 0);
  const maxPage = Math.max(0, Math.ceil(visible.length / pageSize) - 1);
  page = Math.min(page, maxPage);
  const offset = page * pageSize;
  $("table").innerHTML = visible.slice(offset, offset + pageSize).map((row) =>
    '<tr class="' + (seriesKey(row) === selected ? "selected" : "") + '">' +
    '<td class="nowrap">' + safe(dateLabel(row.date)) + '</td>' +
    '<td><button type="button" class="item-button" data-trend="' + safe(row.id) + '">' + safe(row.item) + '</button><small>' +
      safe([row.code, row.category].filter(Boolean).join(" · ")) + '</small></td>' +
    '<td>' + safe(row.supplier) + '</td>' +
    '<td class="nowrap"><strong>' + safe(price(row.price, row.currency)) + '</strong><small>' +
      safe([row.unit || "Unidad sin dato", row.tax, row.currency === "CLP" ? "CLP" : ""].filter(Boolean).join(" · ")) + '</small></td>' +
    '<td>' + safe(row.document) + '<small>' + safe([row.reference, row.source].filter(Boolean).join(" · ")) + '</small></td>' +
    '<td><button type="button" class="secondary compact" data-detail="' + safe(row.id) + '" aria-label="Ver detalle de ' + safe(row.item) + '">Ver</button></td></tr>'
  ).join("") || '<tr><td colspan="6" class="empty">No hay registros con estos filtros.</td></tr>';
  $("page-count").textContent = visible.length ? number(offset + 1, 0) + "–" + number(Math.min(offset + pageSize, visible.length), 0) + " de " + number(visible.length, 0) : "0 resultados";
  $("previous").disabled = page === 0;
  $("next").disabled = page >= maxPage;
  $("export").disabled = !visible.length;
  renderChart();
}

function renderChart() {
  const rows = visible.filter((r) => seriesKey(r) === selected).reverse();
  const chart = $("chart");
  const first = rows[0];
  const change = $("trend-change");
  change.hidden = true;
  chart.replaceChildren();
  $("trend-caption").textContent = first ? [first.item, first.unit || "Unidad sin dato", first.currency, first.tax, first.document].join(" · ") : "Selecciona un registro para comparar precios equivalentes.";
  if (rows.length < 2 || !first.unit) {
    const note = document.createElement("p");
    note.textContent = first?.unit ? "Se necesitan dos registros comparables para mostrar una variación." : "Selecciona un ítem con precios y unidad informada.";
    chart.setAttribute("aria-label", note.textContent);
    chart.append(note);
    return;
  }
  const last = rows.at(-1);
  const delta = (last.price / first.price - 1) * 100;
  change.textContent = (delta > 0 ? "+" : "") + number(delta, 1) + " %";
  change.hidden = false;
  const high = Math.max(...rows.map((r) => r.price));
  const low = Math.min(...rows.map((r) => r.price));
  const dates = rows.map((r) => Date.parse(r.date));
  const sameDate = dates[0] === dates.at(-1);
  const coords = rows.map((r, i) => [
    66 + 558 * (sameDate ? i / (rows.length - 1) : (dates[i] - dates[0]) / (dates.at(-1) - dates[0])),
    high === low ? 52 : 90 - 74 * (r.price - low) / (high - low),
  ]);
  chart.setAttribute("aria-label", "Variación de " + number(delta, 1) + " por ciento en " + rows.length + " registros de " + first.item);
  chart.innerHTML = '<svg viewBox="0 0 650 111" role="presentation" preserveAspectRatio="none">' +
    '<path class="grid-line" d="M66 16H624 M66 52H624 M66 90H624"/>' +
    '<polyline class="plot-line" points="' + coords.map((p) => p.join(",")).join(" ") + '"/>' +
    coords.map(([x, y], i) => '<circle cx="' + x + '" cy="' + y + '" r="3"><title>' +
      safe(dateLabel(rows[i].date) + " · " + price(rows[i].price, rows[i].currency) + " · " + rows[i].supplier) + '</title></circle>').join("") +
    '<text x="0" y="19">' + safe(number(high, 2)) + '</text><text x="0" y="93">' + safe(number(low, 2)) + '</text>' +
    '<text x="66" y="108">' + safe(dateLabel(first.date)) + '</text><text x="624" y="108" text-anchor="end">' + safe(dateLabel(last.date)) + '</text></svg>';
}

async function api(path, init) {
  const response = await fetch("/api/" + path, init);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "No se pudo completar la operación.");
  return data;
}
async function loadCatalog() {
  if (local) {
    const data = await api("catalog");
    catalog = data.records;
    privateStats = data.stats;
    $("mode").textContent = catalog.length ? "Datos privados de Arsalco" : "Catálogo local";
    $("sync").hidden = false;
    $("ficha-link").href = "/ficha";
    $("review").hidden = !privateStats.skipped;
    $("review").textContent = "Órdenes por revisar (" + number(privateStats.skipped, 0) + ")";
  } else {
    catalog = sample;
    $("mode").textContent = "Datos de ejemplo";
  }
  refreshOptions();
  render();
}

const form = $("price-form");
function fill(fields) {
  for (const [key, value] of Object.entries(fields)) {
    const input = form.elements.namedItem(key);
    if (input && value !== undefined) input.value = value;
  }
}
function openEditor(row, forImport = false) {
  form.reset();
  editId = row?.id || null;
  imported = [];
  importedFile = null;
  $("file").value = "";
  $("batch").hidden = true;
  $("raw-panel").hidden = true;
  $("import-panel").hidden = !forImport;
  $("import-status").textContent = "Revisa los campos antes de guardar.";
  $("editor-title").textContent = forImport ? "Importar documento" : row ? "Editar registro" : "Agregar precio";
  fill({date: today(), category: "Sin clasificar", kind: "Por clasificar", ...(forImport ? {document: "Cotización", tax: "Sin informar"} : {}), ...row});
  $("editor").showModal();
}

function viewDetails(row) {
  const data = [
    ["Ítem", row.item], ["Código", row.code], ["Fecha", dateLabel(row.date)], ["Proveedor", row.supplier],
    ["Precio", price(row.price, row.currency)], ["Unidad", row.unit || "Sin dato"],
    ["Cantidad", row.quantity], ["IVA", row.tax], ["Tipo", row.kind], ["Categoría", row.category],
    ["Registro", row.document], ["Folio", row.reference], ["Vigencia", row.expires && dateLabel(row.expires)],
    ["Estado en OC", row.status], ["Origen", row.source], ["Archivo", row.filename],
  ];
  $("detail-data").innerHTML = data.filter(([, value]) => value).map(([label, value]) => '<dt>' + safe(label) + '</dt><dd>' + safe(value) + '</dd>').join("");
  const link = $("source-link");
  link.hidden = !(local && catalog.some((item) => item.id === row.id));
  link.href = link.hidden ? "#" : "/api/source?id=" + encodeURIComponent(row.id);
  $("edit-price").hidden = row.id.startsWith("demo-");
  $("edit-price").onclick = () => { $("details").close(); openEditor(row); };
  $("details").showModal();
}

function setBusy(value) {
  busy = value;
  $("file").disabled = value;
  $("save-price").disabled = value;
}
function importNote(message) { $("import-status").textContent = message; }
function handleImported(data) {
  imported = data.rows;
  if (imported.length) {
    $("batch").hidden = false;
    $("batch-label").textContent = number(imported.length, 0) + " líneas de orden con cantidad y precio verificados.";
    fill(imported[0]);
  }
}
async function pdfText(file) {
  const base = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/";
  const pdfjs = await import(base + "pdf.min.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = base + "pdf.worker.min.mjs";
  const task = pdfjs.getDocument({data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false});
  try {
    const pdf = await task.promise;
    const output = [];
    for (let pageNumber = 1; pageNumber <= Math.min(pdf.numPages, 6); pageNumber++) {
      const pdfPage = await pdf.getPage(pageNumber);
      const contents = await pdfPage.getTextContent();
      const raw = contents.items.map((item) => (item.str || "") + (item.hasEOL ? "\n" : " ")).join("");
      if (raw.replace(/\s/g, "").length > 12) {
        output.push(raw);
      } else {
        const viewport = pdfPage.getViewport({scale: 1.7});
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await pdfPage.render({canvasContext: canvas.getContext("2d"), viewport}).promise;
        output.push(await imageText(canvas));
      }
    }
    return output.join("\n");
  } finally {
    await task.destroy();
  }
}
async function imageText(image) {
  if (!ocrScript) {
    ocrScript = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.min.js";
      script.onload = resolve;
      script.onerror = () => { ocrScript = null; reject(new Error("No se pudo cargar el lector de imágenes.")); };
      document.head.append(script);
    });
  }
  await ocrScript;
  const worker = await window.Tesseract.createWorker("spa");
  try {
    return (await worker.recognize(image)).data.text;
  } finally {
    await worker.terminate();
  }
}
function readSuggestions(raw) {
  $("raw-panel").hidden = !raw.trim();
  $("raw-panel").open = Boolean(raw.trim());
  $("raw-text").textContent = raw.slice(0, 60_000);
  const when = raw.match(/(?:fecha|emisi[oó]n)\s*:?\s*(\d{1,2})[/-](\d{1,2})[/-](\d{4})/i);
  const supplier = raw.match(/(?:proveedor|raz[oó]n social)\s*:\s*([^\n]+)/i);
  const folio = raw.match(/(?:cotizaci[oó]n|folio)\s*(?:n[°ºo.]?\s*|#\s*|:\s*)?([0-9][\w-]*)/i);
  const unitPrice = raw.match(/(?:precio (?:unitario|un\.)|valor unitario)\s*[:=]\s*\$?\s*([\d.,]+)/i);
  const amount = unitPrice ? Number(unitPrice[1].includes(",") ? unitPrice[1].replaceAll(".", "").replace(",", ".") : unitPrice[1].replace(/\.(?=\d{3}(?:\.|$))/g, "")) : undefined;
  fill({date: when && [when[3], when[2].padStart(2, "0"), when[1].padStart(2, "0")].join("-") || undefined,
    supplier: supplier?.[1].trim(), reference: folio?.[1], price: amount || undefined,
    currency: raw.match(/\b(CLP|UF|USD|EUR|UTM)\b/i)?.[1].toUpperCase()});
}
async function inspectFile(file) {
  imported = [];
  importedFile = file.name;
  $("batch").hidden = true;
  $("raw-panel").hidden = true;
  const suffix = file.name.toLowerCase().split(".").at(-1);
  if (file.size > 30 * 1024 * 1024) {
    importNote("El archivo excede 30 MB. Selecciona un documento más pequeño.");
    return;
  }
  setBusy(true);
  importNote("Leyendo el documento…");
  try {
    if (local && ["pdf", "eml"].includes(suffix)) {
      const data = await api("import?name=" + encodeURIComponent(file.name), {method: "POST", body: file}).catch((error) => {
        if (suffix === "eml") throw error;
        return null;
      });
      if (data?.rows.length) {
        handleImported(data);
        importNote("Confirma las líneas de la orden o revisa y guarda una línea por separado." +
          (data.issues?.length ? " Adjuntos sin lectura automática: " + data.issues.join(", ") + "." : ""));
        return;
      }
      if (data && suffix === "eml") {
        readSuggestions(data.text);
        importNote("Revisa el texto del correo y completa un registro." + (data.issues?.length ? " Puedes importar por separado los adjuntos que no coinciden con el formato de orden." : ""));
        return;
      }
    }
    if (suffix === "eml") {
      importNote("La lectura de correos EML está disponible en el visor local. Aquí puedes cargar el PDF o la foto del adjunto.");
      return;
    }
    const raw = suffix === "pdf" ? await pdfText(file) : file.type.startsWith("image/") ? await imageText(file) : "";
    readSuggestions(raw);
    importNote(raw.trim() ? "Texto leído. Comprueba el ítem, la unidad y el precio antes de guardar." : "No se detectó texto. Puedes completar el precio manualmente.");
  } catch {
    importNote("No se pudo leer el archivo. Puedes revisar el original y completar los campos manualmente.");
  } finally {
    setBusy(false);
  }
}

function storeRows(rows, fromDocument = false) {
  const next = new Map(stored.map((r) => [r.id, r]));
  const existing = new Map(catalog.map((r) => [r.id, r]));
  let updates = 0;
  for (const row of rows) {
    const old = next.get(row.id) || existing.get(row.id);
    const sources = [...new Set([old?.source, row.source].filter(Boolean).flatMap((source) => source.split(" + ")))];
    if (fromDocument && old?.source === sources.join(" + ")) continue;
    next.set(row.id, {...(fromDocument && old ? old : row), source: sources.join(" + ")});
    updates++;
  }
  if (!updates) {
    $("editor").close();
    notice("Las líneas de esta orden ya están registradas.");
    return;
  }
  if (!saveLocal([...next.values()])) return;
  $("editor").close();
  refreshOptions();
  render();
  notice(updates === 1 ? "Registro guardado." : number(updates, 0) + " registros guardados.");
}
form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (busy || !form.reportValidity()) return;
  const fields = Object.fromEntries(new FormData(form));
  for (const key of Object.keys(fields)) fields[key] = fields[key].trim();
  if (!fields.item || !fields.supplier || !fields.unit || !fields.category || Number(fields.price) <= 0) {
    const incomplete = ["item", "supplier", "unit", "category"].find((key) => !fields[key]);
    if (incomplete) {
      const control = form.elements.namedItem(incomplete);
      control.value = "";
      control.reportValidity();
    }
    return;
  }
  const original = records().find((r) => r.id === editId);
  const parsed = imported.find((row) => row.item === fields.item && row.reference === fields.reference &&
    row.date === fields.date && text(row.supplier) === text(fields.supplier) && row.document === fields.document);
  storeRows([{...parsed, ...original, ...fields, id: editId || parsed?.id || crypto.randomUUID(), price: Number(fields.price),
    source: original?.source || (importedFile ? importedFile.toLowerCase().endsWith(".eml") ? "Correo" : "Archivo" : "Manual"),
    filename: original?.filename || importedFile || ""}]);
});
$("file").addEventListener("change", () => { const file = $("file").files[0]; if (file) inspectFile(file); });
$("save-batch").addEventListener("click", () => { if (imported.length) storeRows(imported, true); });
$("open-price").addEventListener("click", () => openEditor());
$("open-document").addEventListener("click", () => openEditor(null, true));
document.querySelectorAll("[data-close]").forEach((button) => button.addEventListener("click", () => {
  if (button.dataset.close === "editor" && busy) {
    importNote("Espera a que termine la lectura del documento.");
    return;
  }
  $(button.dataset.close).close();
}));
$("editor").addEventListener("cancel", (event) => { if (busy) event.preventDefault(); });
$("table").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  const row = visible.find((item) => item.id === (button.dataset.trend || button.dataset.detail));
  if (!row) return;
  if (button.dataset.detail) viewDetails(row);
  else { selected = seriesKey(row); render(); }
});
for (const id of filters) $(id).addEventListener("input", () => { page = 0; render(); });
$("reset").addEventListener("click", () => { for (const id of filters) $(id).value = ""; page = 0; render(); });
$("previous").addEventListener("click", () => { page--; render(); });
$("next").addEventListener("click", () => { page++; render(); });
$("export").addEventListener("click", () => {
  const quote = (value) => {
    const string = String(value ?? "");
    const safeCell = /^[=\-+@\t\r]/.test(string) ? "'" + string : string;
    return '"' + safeCell.replaceAll('"', '""') + '"';
  };
  const columns = ["date", "item", "code", "kind", "category", "supplier", "unit", "price", "currency", "tax", "document", "reference", "source"];
  const headers = ["Fecha", "Ítem", "Código", "Tipo", "Categoría", "Proveedor", "Unidad", "Precio unitario", "Moneda", "IVA", "Registro", "Referencia", "Origen"];
  const body = visible.map((row) => columns.map((key) => quote(key === "price" ? String(row.price).replace(".", ",") : row[key])).join(";"));
  const data = new Blob(["\ufeff" + [headers.map(quote).join(";"), ...body].join("\r\n")], {type: "text/csv;charset=utf-8"});
  const link = document.createElement("a");
  link.href = URL.createObjectURL(data);
  link.download = "precios-arsalco-" + today() + ".csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});

$("sync").addEventListener("click", async () => {
  $("sync").disabled = true;
  try {
    await api("sync", {method: "POST"});
    let status = await api("status");
    while (status.active) {
      notice(status.message);
      await new Promise((resolve) => setTimeout(resolve, 1600));
      status = await api("status");
    }
    if (status.error) throw new Error(status.error);
    await loadCatalog();
    notice("Dropbox actualizado. " + number(privateStats.records, 0) + " líneas en el catálogo.");
  } catch (error) {
    notice(error.message, true);
  } finally {
    $("sync").disabled = false;
  }
});
$("review").addEventListener("click", async () => {
  try {
    const {files} = await api("review");
    $("review-list").innerHTML = files.map((file) => "<li><strong>" + safe(file.file) + "</strong><br>" + safe(file.reason) + "</li>").join("");
    $("review-dialog").showModal();
  } catch (error) { notice(error.message, true); }
});
try {
  await loadCatalog();
} catch {
  $("mode").textContent = "Sin conexión al catálogo";
  notice("No se pudo cargar el catálogo local. Comprueba que el visor esté ejecutándose en este equipo.", true);
  refreshOptions();
  render();
}
