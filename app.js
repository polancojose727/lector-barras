/**
 * ============================================================================
 * SISTEMA POS E INVENTARIO - FRONTEND (HTML5 / JS) PARA NETLIFY
 * ============================================================================
 * Reemplaza API_URL con la URL /exec de tu Web App de Google Apps Script.
 */
const API_URL = 'https://script.google.com/macros/s/AKfycby8sgjX-CiFyS4RP2Sj4hbmJ9Xi0P_iE_mcxqN6XtajkHS8dyADmS8fOuUR7QGDwIHX5Q/exec';

const STORAGE_TOKEN_KEY = 'pos_session_token_v1';

const state = {
  token: localStorage.getItem(STORAGE_TOKEN_KEY) || '',
  user: null,
  tasaActiva: { tasa: 1, fechaHora: '' },
  formasPago: [],
  inventario: [],
  clientes: [],
  users: [],
  cart: [],
  payments: [],
  lastReportRows: [],
  lastReportTitle: 'reporte',
  scannerInstance: null
};

/* ============================================================================
 * CLIENTE HTTP (CORS SIMPLE REQUEST SIN PREFLIGHT OPTIONS)
 * ============================================================================ */

async function apiCall(action, payload = {}) {
  if (API_URL.includes('REEMPLAZAR_CON_TU_DEPLOYMENT_ID')) {
    throw new Error('Configura API_URL en app.js con tu URL /exec de Google Apps Script.');
  }

  const res = await fetch(API_URL, {
    method: 'POST',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      action: action,
      token: state.token,
      payload: payload
    })
  });

  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch (err) {
    throw new Error('Respuesta inesperada del servidor. Verifica el despliegue /exec.');
  }

  if (!json.ok) {
    if (json.code === 401 && action !== 'login') {
      forceLocalLogout();
    }
    throw new Error(json.error || 'Error en la operación.');
  }
  return json.data;
}

/* ============================================================================
 * INICIALIZACIÓN Y SESIÓN
 * ============================================================================ */

document.addEventListener('DOMContentLoaded', () => {
  bindEvents();
  initDates();
  if (state.token) {
    loadBootstrap();
  }
});

function initDates() {
  const today = new Date().toLocaleDateString('en-CA');
  document.getElementById('rep-from').value = today;
  document.getElementById('rep-to').value = today;
  document.getElementById('rep-day').value = today;
}

async function handleLoginSubmit(e) {
  e.preventDefault();
  const btn = document.getElementById('login-btn');
  const errEl = document.getElementById('login-error');
  errEl.classList.add('hidden');
  btn.disabled = true;
  btn.textContent = 'Validando...';

  try {
    const usuario = document.getElementById('login-user').value.trim();
    const clave = document.getElementById('login-pass').value;
    const data = await apiCall('login', { usuario, clave });

    state.token = data.token;
    localStorage.setItem(STORAGE_TOKEN_KEY, state.token);
    document.getElementById('login-pass').value = '';
    await loadBootstrap();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Ingresar';
  }
}

async function loadBootstrap() {
  try {
    const data = await apiCall('getBootstrap');
    state.user = data.user;
    state.tasaActiva = data.tasaActiva;
    state.formasPago = data.formasPago;
    state.inventario = data.inventario;
    state.clientes = data.clientes;

    document.getElementById('login-view').classList.add('hidden');
    document.getElementById('app-shell').classList.remove('hidden');

    applyRoleVisibility();
    renderHeader();
    renderInventoryTable();
    renderClientsTable();
    resetPaymentRows();
    renderCart();
    loadPendingCredits();

    if (state.user.rol === 'Administrador') {
      loadAdminCatalogs();
    }
  } catch (err) {
    showToast(err.message, 'error');
    forceLocalLogout();
  }
}

function applyRoleVisibility() {
  const isAdmin = state.user && state.user.rol === 'Administrador';
  document.querySelectorAll('.admin-only').forEach(el => {
    el.classList.toggle('hidden', !isAdmin);
  });
}

function forceLocalLogout() {
  state.token = '';
  state.user = null;
  localStorage.removeItem(STORAGE_TOKEN_KEY);
  document.getElementById('app-shell').classList.add('hidden');
  document.getElementById('login-view').classList.remove('hidden');
}

function renderHeader() {
  document.getElementById('header-rate').textContent =
    `Tasa: ${formatNum(state.tasaActiva.tasa)} Bs/USD`;
  document.getElementById('header-user').textContent =
    `${state.user.nombre} (${state.user.rol})`;
}

/* ============================================================================
 * ESCÁNER DE CÓDIGO DE BARRAS CON CÁMARA (CONSENSO DE 2 LECTURAS + HD)
 * ============================================================================ */

async function openCameraScanner(onCodeDetected) {
  const modal = document.getElementById('scanner-modal');
  modal.classList.remove('hidden');

  if (typeof Html5Qrcode === 'undefined') {
    showToast('Librería de escaneo aún cargando o sin conexión.', 'error');
    return;
  }

  await stopCameraScanner();
  const readerEl = document.getElementById('qr-reader');
  const boxWidth = Math.min(300, Math.max(200, (readerEl.clientWidth || 320) - 24));

  const html5QrCode = new Html5Qrcode('qr-reader', {
    verbose: false,
    useBarCodeDetectorIfSupported: true,
    formatsToSupport: [
      Html5QrcodeSupportedFormats.EAN_13,
      Html5QrcodeSupportedFormats.EAN_8,
      Html5QrcodeSupportedFormats.UPC_A,
      Html5QrcodeSupportedFormats.UPC_E,
      Html5QrcodeSupportedFormats.CODE_128,
      Html5QrcodeSupportedFormats.QR_CODE
    ]
  });
  state.scannerInstance = html5QrCode;

  const config = {
    fps: 15,
    qrbox: { width: boxWidth, height: Math.round(boxWidth * 0.45) },
    videoConstraints: {
      facingMode: { ideal: 'environment' },
      width: { ideal: 1280 },
      height: { ideal: 720 },
      focusMode: 'continuous'
    }
  };

  let lastCandidate = '';
  let consecutiveHits = 0;
  let locked = false;

  try {
    await html5QrCode.start(
      { facingMode: 'environment' },
      config,
      async decodedText => {
        if (locked) return;
        const cleanCode = String(decodedText || '').trim();
        if (!cleanCode) return;

        if (cleanCode === lastCandidate) {
          consecutiveHits += 1;
        } else {
          lastCandidate = cleanCode;
          consecutiveHits = 1;
        }

        if (consecutiveHits >= 2) {
          locked = true;
          await stopCameraScanner();
          modal.classList.add('hidden');
          onCodeDetected(cleanCode);
        }
      },
      () => {}
    );
  } catch (err) {
    showToast('No se pudo iniciar la cámara: ' + err, 'error');
  }
}

async function stopCameraScanner() {
  if (state.scannerInstance) {
    try {
      await state.scannerInstance.stop();
      await state.scannerInstance.clear();
    } catch (_) {}
    state.scannerInstance = null;
  }
}

/* ============================================================================
 * MÓDULO POS (VENTAS)
 * ============================================================================ */

function handlePosSearchInput() {
  const q = document.getElementById('pos-sku-input').value.trim().toLowerCase();
  const box = document.getElementById('pos-search-results');
  if (!q) {
    box.classList.add('hidden');
    return;
  }

  const matches = state.inventario
    .filter(p => p.codigo.toLowerCase().includes(q) || p.descripcion.toLowerCase().includes(q))
    .slice(0, 12);

  if (!matches.length) {
    box.innerHTML = '<div class="dropdown-item muted">Sin coincidencias</div>';
  } else {
    box.innerHTML = matches.map(p => `
      <div class="dropdown-item" data-sku="${esc(p.codigo)}">
        <span><strong>${esc(p.codigo)}</strong> - ${esc(p.descripcion)} <small class="muted">(Stock: ${p.stock})</small></span>
        <span>$${formatNum(p.precioUSD)} / Bs ${formatNum(p.precioUSD * state.tasaActiva.tasa)}</span>
      </div>
    `).join('');
  }
  box.classList.remove('hidden');
}

function addSkuToCartByCode(rawCode) {
  const code = String(rawCode || '').trim();
  if (!code) return;

  const exact = state.inventario.find(p => p.codigo.toLowerCase() === code.toLowerCase());
  const item = exact || state.inventario.find(p => p.descripcion.toLowerCase().includes(code.toLowerCase()));

  if (!item) {
    showToast('Artículo no encontrado: ' + code, 'error');
    return;
  }
  if (item.stock <= 0) {
    showToast('Sin existencia en inventario: ' + item.descripcion, 'error');
    return;
  }

  const existing = state.cart.find(c => c.codigo === item.codigo);
  if (existing) {
    if (existing.cantidad + 1 > item.stock) {
      showToast(`Stock máximo alcanzado (${item.stock}) para ${item.descripcion}`, 'error');
      return;
    }
    existing.cantidad = round2(existing.cantidad + 1);
  } else {
    state.cart.push({
      codigo: item.codigo,
      descripcion: item.descripcion,
      precioUSD: item.precioUSD,
      maxStock: item.stock,
      cantidad: 1
    });
  }

  document.getElementById('pos-sku-input').value = '';
  document.getElementById('pos-search-results').classList.add('hidden');
  renderCart();
  showToast('Agregado: ' + item.descripcion, 'success');
}

function renderCart() {
  const tbody = document.getElementById('cart-tbody');
  if (!state.cart.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="muted center">Sin artículos en el carrito</td></tr>';
  } else {
    const tasa = state.tasaActiva.tasa;
    tbody.innerHTML = state.cart.map((c, idx) => {
      const subUSD = round2(c.precioUSD * c.cantidad);
      const subBs = round2(subUSD * tasa);
      return `
        <tr>
          <td><strong>${esc(c.descripcion)}</strong><br><small class="muted">${esc(c.codigo)} | Disp: ${c.maxStock}</small></td>
          <td>
            <div class="qty-ctrl">
              <button type="button" class="btn btn-outline btn-sm" onclick="changeCartQty(${idx}, -1)">-</button>
              <input type="number" step="0.01" min="0.01" value="${c.cantidad}" onchange="setCartQty(${idx}, this.value)" />
              <button type="button" class="btn btn-outline btn-sm" onclick="changeCartQty(${idx}, 1)">+</button>
            </div>
          </td>
          <td>$${formatNum(c.precioUSD)}</td>
          <td><strong>$${formatNum(subUSD)}</strong><br><small class="muted">Bs ${formatNum(subBs)}</small></td>
          <td><button type="button" class="btn btn-danger btn-sm" onclick="removeCartItem(${idx})">X</button></td>
        </tr>
      `;
    }).join('');
  }
  updatePosTotals();
}

window.changeCartQty = (idx, delta) => {
  const item = state.cart[idx];
  if (!item) return;
  const next = round2(item.cantidad + delta);
  if (next <= 0) {
    state.cart.splice(idx, 1);
  } else if (next > item.maxStock) {
    showToast('Excede stock disponible (' + item.maxStock + ')', 'error');
    return;
  } else {
    item.cantidad = next;
  }
  renderCart();
};

window.setCartQty = (idx, val) => {
  const item = state.cart[idx];
  const n = round2(Number(val));
  if (!item || isNaN(n) || n <= 0) return renderCart();
  if (n > item.maxStock) {
    showToast('Excede stock disponible (' + item.maxStock + ')', 'error');
    return renderCart();
  }
  item.cantidad = n;
  renderCart();
};

window.removeCartItem = idx => {
  state.cart.splice(idx, 1);
  renderCart();
};

function getCartTotalUSD() {
  return round2(state.cart.reduce((acc, it) => acc + round2(it.precioUSD * it.cantidad), 0));
}

function resetPaymentRows() {
  const active = state.formasPago.filter(fp => fp.activa);
  const first = active[0] || { nombre: 'Efectivo USD', monedaSugerida: 'USD' };
  state.payments = [{
    formaPago: first.nombre,
    moneda: first.monedaSugerida,
    montoOriginal: '',
    referencia: ''
  }];
  renderPaymentRows();
}

function renderPaymentRows() {
  const container = document.getElementById('pos-payments-list');
  const active = state.formasPago.filter(fp => fp.activa);

  container.innerHTML = state.payments.map((p, idx) => `
    <div class="payment-row">
      <select onchange="updatePaymentField(${idx}, 'formaPago', this.value)">
        ${active.map(fp => `<option value="${esc(fp.nombre)}" ${fp.nombre === p.formaPago ? 'selected' : ''}>${esc(fp.nombre)}</option>`).join('')}
      </select>
      <select onchange="updatePaymentField(${idx}, 'moneda', this.value)">
        <option value="USD" ${p.moneda === 'USD' ? 'selected' : ''}>USD</option>
        <option value="Bs" ${p.moneda === 'Bs' ? 'selected' : ''}>Bs</option>
      </select>
      <input type="number" step="0.01" min="0" placeholder="Monto" value="${esc(p.montoOriginal)}" oninput="updatePaymentField(${idx}, 'montoOriginal', this.value)" />
      <input type="text" placeholder="Ref." value="${esc(p.referencia)}" oninput="updatePaymentField(${idx}, 'referencia', this.value)" />
      <button type="button" class="btn btn-danger btn-sm" onclick="removePaymentRow(${idx})">X</button>
    </div>
  `).join('');

  updatePosTotals();
}

window.updatePaymentField = (idx, field, val) => {
  const row = state.payments[idx];
  if (!row) return;
  row[field] = val;
  if (field === 'formaPago') {
    const found = state.formasPago.find(f => f.nombre === val);
    if (found) {
      row.moneda = found.monedaSugerida;
      renderPaymentRows();
      return;
    }
  }
  updatePosTotals();
};

window.removePaymentRow = idx => {
  state.payments.splice(idx, 1);
  if (!state.payments.length) resetPaymentRows();
  else renderPaymentRows();
};

function updatePosTotals() {
  const tasa = state.tasaActiva.tasa;
  const totalUSD = getCartTotalUSD();
  const totalBs = round2(totalUSD * tasa);

  document.getElementById('pos-total-usd').textContent = '$' + formatNum(totalUSD);
  document.getElementById('pos-total-bs').textContent = 'Bs ' + formatNum(totalBs);

  let paidUSD = 0;
  state.payments.forEach(p => {
    const amt = Number(p.montoOriginal || 0);
    if (amt > 0) {
      paidUSD = round2(paidUSD + (p.moneda === 'USD' ? amt : amt / tasa));
    }
  });

  document.getElementById('pos-paid-usd').textContent = '$' + formatNum(paidUSD);
  const diff = round2(totalUSD - paidUSD);
  const lbl = document.getElementById('pos-balance-label');
  if (diff >= 0) {
    lbl.innerHTML = `Restante: <strong id="pos-remaining-usd">$${formatNum(diff)} (Bs ${formatNum(diff * tasa)})</strong>`;
  } else {
    lbl.innerHTML = `Vuelto: <strong id="pos-remaining-usd">$${formatNum(Math.abs(diff))}</strong>`;
  }
}

function autofillClientByCedula() {
  const ced = document.getElementById('pos-client-cedula').value.trim().toLowerCase();
  if (!ced) return;
  const found = state.clientes.find(c => c.cedula.toLowerCase() === ced);
  if (found) {
    document.getElementById('pos-client-name').value = found.nombre;
    document.getElementById('pos-client-phone').value = found.telefono || '';
  }
}

async function handleCheckout() {
  if (!state.cart.length) {
    return showToast('Agrega al menos un artículo al carrito.', 'error');
  }

  const tipoVenta = document.querySelector('input[name="sale-type"]:checked').value;
  const cedula = document.getElementById('pos-client-cedula').value.trim();
  const nombre = document.getElementById('pos-client-name').value.trim();
  const telefono = document.getElementById('pos-client-phone').value.trim();

  if (tipoVenta === 'Credito' && (!cedula || cedula === '00000000')) {
    return showToast('Para ventas a crédito debes ingresar un cliente registrado.', 'error');
  }

  const btn = document.getElementById('pos-checkout-btn');
  btn.disabled = true;
  btn.textContent = 'Procesando venta...';

  try {
    const payload = {
      tipoVenta,
      cliente: { cedula, nombre, telefono },
      items: state.cart.map(c => ({ codigo: c.codigo, cantidad: c.cantidad })),
      pagos: state.payments
        .filter(p => Number(p.montoOriginal) > 0)
        .map(p => ({
          formaPago: p.formaPago,
          moneda: p.moneda,
          montoOriginal: Number(p.montoOriginal),
          referencia: p.referencia
        }))
    };

    const data = await apiCall('createSale', payload);
    state.inventario = data.inventario;
    state.clientes = data.clientes;
    state.cart = [];
    document.getElementById('pos-client-cedula').value = '';
    document.getElementById('pos-client-name').value = '';
    document.getElementById('pos-client-phone').value = '';
    document.querySelector('input[name="sale-type"][value="Contado"]').checked = true;

    resetPaymentRows();
    renderCart();
    renderInventoryTable();
    renderClientsTable();
    loadPendingCredits();

    const v = data.venta;
    showToast(`Venta ${v.idVenta} registrada ($${formatNum(v.totalUSD)} / ${v.estado}).`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Registrar Venta';
  }
}

/* ============================================================================
 * INVENTARIO
 * ============================================================================ */

function renderInventoryTable() {
  const q = document.getElementById('inv-search-input').value.trim().toLowerCase();
  const lowOnly = document.getElementById('inv-low-stock-filter').checked;
  const tasa = state.tasaActiva.tasa;
  const isAdmin = state.user && state.user.rol === 'Administrador';

  const list = state.inventario.filter(p => {
    const matchText = !q || p.codigo.toLowerCase().includes(q) || p.descripcion.toLowerCase().includes(q);
    const matchLow = !lowOnly || p.stock <= 5;
    return matchText && matchLow;
  });

  const tbody = document.getElementById('inv-tbody');
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="muted center">No hay artículos que coincidan</td></tr>';
    return;
  }

  tbody.innerHTML = list.map(p => {
    const badgeCls = p.stock <= 0 ? 'badge-bad' : p.stock <= 5 ? 'badge-warn' : 'badge-ok';
    return `
      <tr>
        <td><strong>${esc(p.codigo)}</strong></td>
        <td>${esc(p.descripcion)}</td>
        <td><span class="badge ${badgeCls}">${p.stock}</span></td>
        <td>$${formatNum(p.precioUSD)}</td>
        <td>Bs ${formatNum(p.precioUSD * tasa)}</td>
        ${isAdmin ? `<td><button type="button" class="btn btn-outline btn-sm" onclick="openEditProductModal('${esc(p.codigo)}')">Editar</button></td>` : ''}
      </tr>
    `;
  }).join('');
}

window.openEditProductModal = code => {
  const item = state.inventario.find(p => p.codigo === code);
  if (!item) return;
  document.getElementById('prod-modal-title').textContent = 'Editar Artículo';
  document.getElementById('prod-mode').value = 'edit';
  const skuEl = document.getElementById('prod-sku');
  skuEl.value = item.codigo;
  skuEl.readOnly = true;
  document.getElementById('prod-desc').value = item.descripcion;
  document.getElementById('prod-stock').value = item.stock;
  document.getElementById('prod-price').value = item.precioUSD;
  document.getElementById('prod-cost').value = item.costoUSD;
  updateProductBsPreview();
  document.getElementById('product-modal').classList.remove('hidden');
};

function openNewProductModal() {
  document.getElementById('prod-modal-title').textContent = 'Nuevo Artículo';
  document.getElementById('prod-mode').value = 'create';
  const skuEl = document.getElementById('prod-sku');
  skuEl.value = '';
  skuEl.readOnly = false;
  document.getElementById('prod-desc').value = '';
  document.getElementById('prod-stock').value = '0';
  document.getElementById('prod-price').value = '0';
  document.getElementById('prod-cost').value = '0';
  updateProductBsPreview();
  document.getElementById('product-modal').classList.remove('hidden');
}

function updateProductBsPreview() {
  const usd = Number(document.getElementById('prod-price').value || 0);
  document.getElementById('prod-bs-preview').textContent =
    'Bs ' + formatNum(usd * state.tasaActiva.tasa);
}

async function handleSaveProductSubmit(e) {
  e.preventDefault();
  try {
    const updated = await apiCall('saveProduct', {
      mode: document.getElementById('prod-mode').value,
      codigo: document.getElementById('prod-sku').value.trim(),
      descripcion: document.getElementById('prod-desc').value.trim(),
      stock: Number(document.getElementById('prod-stock').value),
      precioUSD: Number(document.getElementById('prod-price').value),
      costoUSD: Number(document.getElementById('prod-cost').value || 0)
    });
    state.inventario = updated;
    renderInventoryTable();
    document.getElementById('product-modal').classList.add('hidden');
    showToast('Artículo guardado en inventario.', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

/* ============================================================================
 * CLIENTES, CRÉDITOS Y ABONOS
 * ============================================================================ */

function renderClientsTable() {
  const tbody = document.getElementById('clients-tbody');
  tbody.innerHTML = state.clientes.map(c => `
    <tr>
      <td>${esc(c.cedula)}</td>
      <td>${esc(c.nombre)}</td>
      <td>${esc(c.telefono || '-')}</td>
      <td><strong>$${formatNum(c.saldoPendienteUSD)}</strong></td>
    </tr>
  `).join('');

  const datalist = document.getElementById('clients-datalist');
  if (datalist) {
    datalist.innerHTML = state.clientes
      .filter(c => c.cedula !== '00000000')
      .map(c => `<option value="${esc(c.cedula)}">${esc(c.nombre)}</option>`)
      .join('');
  }
}

async function handleClientSubmit(e) {
  e.preventDefault();
  try {
    const res = await apiCall('saveClient', {
      cedula: document.getElementById('cli-cedula').value.trim(),
      nombre: document.getElementById('cli-name').value.trim(),
      telefono: document.getElementById('cli-phone').value.trim(),
      limiteCreditoUSD: Number(document.getElementById('cli-limit').value || 0)
    });
    state.clientes = res.clientes;
    renderClientsTable();
    document.getElementById('client-form').reset();
    showToast('Cliente guardado correctamente.', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function quickSavePosClient() {
  const cedula = document.getElementById('pos-client-cedula').value.trim();
  const nombre = document.getElementById('pos-client-name').value.trim();
  const telefono = document.getElementById('pos-client-phone').value.trim();
  try {
    const res = await apiCall('saveClient', { cedula, nombre, telefono, limiteCreditoUSD: 0 });
    state.clientes = res.clientes;
    renderClientsTable();
    showToast('Cliente registrado y listo para crédito.', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function loadPendingCredits() {
  try {
    const query = document.getElementById('credits-search-input').value.trim();
    const list = await apiCall('getPendingCredits', { query });
    const tbody = document.getElementById('credits-tbody');
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="muted center">Sin créditos pendientes</td></tr>';
      return;
    }
    tbody.innerHTML = list.map(c => `
      <tr>
        <td><strong>${esc(c.idVenta)}</strong><br><small class="muted">${esc(c.fechaHora)}</small></td>
        <td>${esc(c.nombreCliente)}<br><small class="muted">${esc(c.cedula)}</small></td>
        <td>$${formatNum(c.totalUSD)}</td>
        <td><strong class="error-text">$${formatNum(c.saldoPendienteUSD)}</strong></td>
        <td><span class="badge badge-warn">${esc(c.estado)}</span></td>
        <td><button type="button" class="btn btn-primary btn-sm" onclick="openAbonoModal('${esc(c.idVenta)}')">Abonar</button></td>
      </tr>
    `).join('');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

window.openAbonoModal = async idVenta => {
  try {
    const detail = await apiCall('getSaleDetail', { idVenta });
    const v = detail.venta;
    const tasa = state.tasaActiva.tasa;

    document.getElementById('abono-sale-id').value = v.idVenta;
    document.getElementById('abono-sale-info').innerHTML = `
      <div>Venta: <strong>${esc(v.idVenta)}</strong> | Cliente: <strong>${esc(v.nombreCliente)} (${esc(v.cedula)})</strong></div>
      <div>Total: $${formatNum(v.totalUSD)} | Pagado: $${formatNum(v.montoPagadoUSD)} |
      Saldo Pendiente: <strong class="error-text">$${formatNum(v.saldoPendienteUSD)} (Bs ${formatNum(v.saldoPendienteUSD * tasa)})</strong></div>
    `;

    const methodSel = document.getElementById('abono-method');
    const active = state.formasPago.filter(fp => fp.activa);
    methodSel.innerHTML = active.map(fp => `<option value="${esc(fp.nombre)}">${esc(fp.nombre)}</option>`).join('');
    if (active[0]) document.getElementById('abono-currency').value = active[0].monedaSugerida;
    document.getElementById('abono-amount').value = v.saldoPendienteUSD;
    document.getElementById('abono-ref').value = '';
    updateAbonoEqPreview();

    const histBody = document.getElementById('abono-history-tbody');
    histBody.innerHTML = detail.pagos.length
      ? detail.pagos.map(p => `<tr><td>${esc(p.fechaHora)}</td><td>${esc(p.formaPago)} (${esc(p.moneda)})</td><td>${formatNum(p.montoOriginal)}</td><td>$${formatNum(p.equivalenteUSD)}</td></tr>`).join('')
      : '<tr><td colspan="4" class="muted center">Sin abonos registrados aún</td></tr>';

    document.getElementById('abono-modal').classList.remove('hidden');
  } catch (err) {
    showToast(err.message, 'error');
  }
};

function updateAbonoEqPreview() {
  const amt = Number(document.getElementById('abono-amount').value || 0);
  const curr = document.getElementById('abono-currency').value;
  const tasa = state.tasaActiva.tasa;
  const eq = curr === 'USD'
    ? `Equivalente: Bs ${formatNum(amt * tasa)}`
    : `Equivalente: $${formatNum(amt / tasa)} (Tasa ${formatNum(tasa)})`;
  document.getElementById('abono-eq-preview').textContent = eq;
}

async function handleAbonoSubmit(e) {
  e.preventDefault();
  try {
    const res = await apiCall('registerAbono', {
      idVenta: document.getElementById('abono-sale-id').value,
      formaPago: document.getElementById('abono-method').value,
      moneda: document.getElementById('abono-currency').value,
      montoOriginal: Number(document.getElementById('abono-amount').value),
      referencia: document.getElementById('abono-ref').value.trim()
    });
    state.clientes = res.clientes;
    renderClientsTable();
    loadPendingCredits();
    document.getElementById('abono-modal').classList.add('hidden');
    showToast(`Abono registrado ($${formatNum(res.abonoUSD)}). Nuevo saldo: $${formatNum(res.saldoPendienteUSD)}.`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

/* ============================================================================
 * REPORTES ADMINISTRATIVOS + EXPORTACIÓN CSV + IMPRESIÓN
 * ============================================================================ */

async function runSelectedReport() {
  const type = document.getElementById('rep-type').value;
  const fromDate = document.getElementById('rep-from').value;
  const toDate = document.getElementById('rep-to').value;
  const date = document.getElementById('rep-day').value;

  try {
    const data = await apiCall('getReport', { type, fromDate, toDate, date });
    state.lastReportTitle = type;
    const container = document.getElementById('rep-output');

    if (type === 'daily_summary') {
      state.lastReportRows = [data];
      container.innerHTML = `
        <h3>Resumen de Venta Diario (${esc(data.fecha)})</h3>
        <div class="summary-cards">
          <div class="summary-kpi"><small>Operaciones</small><strong>${data.operaciones}</strong></div>
          <div class="summary-kpi"><small>Contado USD / Bs</small><strong>$${formatNum(data.contadoUSD)} / Bs ${formatNum(data.contadoBs)}</strong></div>
          <div class="summary-kpi"><small>Crédito USD / Bs</small><strong>$${formatNum(data.creditoUSD)} / Bs ${formatNum(data.creditoBs)}</strong></div>
          <div class="summary-kpi"><small>Total Vendido</small><strong>$${formatNum(data.totalUSD)} / Bs ${formatNum(data.totalBs)}</strong></div>
          <div class="summary-kpi"><small>Abonos Cobrados Hoy</small><strong>$${formatNum(data.abonosCobradosUSD)}</strong></div>
        </div>
      `;
      return;
    }

    state.lastReportRows = Array.isArray(data) ? data : [];
    if (!state.lastReportRows.length) {
      container.innerHTML = '<p class="muted">Sin registros para el criterio seleccionado.</p>';
      return;
    }

    const keys = Object.keys(state.lastReportRows[0]);
    container.innerHTML = `
      <div class="table-responsive">
        <table class="data-table">
          <thead><tr>${keys.map(k => `<th>${esc(k.toUpperCase())}</th>`).join('')}</tr></thead>
          <tbody>
            ${state.lastReportRows.map(r => `<tr>${keys.map(k => `<td>${esc(r[k])}</td>`).join('')}</tr>`).join('')}
          </tbody>
        </table>
      </div>
    `;
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function exportCurrentReportCsv() {
  if (!state.lastReportRows.length) {
    return showToast('Genera un reporte con datos antes de exportar.', 'error');
  }
  const keys = Object.keys(state.lastReportRows[0]);
  const lines = [
    keys.join(','),
    ...state.lastReportRows.map(row => keys.map(k => `"${String(row[k] ?? '').replace(/"/g, '""')}"`).join(','))
  ];
  const csvContent = '\uFEFF' + lines.join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `reporte_${state.lastReportTitle}_${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
}

/* ============================================================================
 * ADMINISTRACIÓN (TASAS, FORMAS DE PAGO Y USUARIOS)
 * ============================================================================ */

async function loadAdminCatalogs() {
  try {
    const [rates, users] = await Promise.all([apiCall('getExchangeRates'), apiCall('getUsers')]);
    state.users = users;
    renderRatesTable(rates);
    renderPaymentMethodsTable();
    renderUsersTable(users);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function renderRatesTable(rates) {
  document.getElementById('rates-tbody').innerHTML = rates.slice(0, 15).map(r => `
    <tr><td>${esc(r.fechaHora)}</td><td><strong>${formatNum(r.tasa)}</strong></td><td>${esc(r.fuenteNota)}</td><td>${esc(r.usuarioCreador)}</td></tr>
  `).join('');
}

async function handleRateSubmit(e) {
  e.preventDefault();
  try {
    const res = await apiCall('createExchangeRate', {
      tasa: Number(document.getElementById('rate-value').value),
      fuenteNota: document.getElementById('rate-note').value.trim()
    });
    state.tasaActiva = res.tasaActiva;
    renderHeader();
    renderRatesTable(res.historial);
    renderInventoryTable();
    renderCart();
    document.getElementById('rate-form').reset();
    showToast('Tasa de cambio actualizada a ' + formatNum(state.tasaActiva.tasa) + ' Bs/USD.', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function renderPaymentMethodsTable() {
  document.getElementById('pm-tbody').innerHTML = state.formasPago.map(fp => `
    <tr>
      <td>${esc(fp.nombre)}</td>
      <td>${esc(fp.monedaSugerida)}</td>
      <td><span class="badge ${fp.activa ? 'badge-ok' : 'badge-bad'}">${fp.activa ? 'Activa' : 'Inactiva'}</span></td>
      <td><button type="button" class="btn btn-outline btn-sm" onclick="togglePaymentMethod('${esc(fp.id)}')">${fp.activa ? 'Desactivar' : 'Activar'}</button></td>
    </tr>
  `).join('');
}

window.togglePaymentMethod = async id => {
  const fp = state.formasPago.find(f => f.id === id);
  if (!fp) return;
  try {
    state.formasPago = await apiCall('savePaymentMethod', {
      id: fp.id,
      nombre: fp.nombre,
      monedaSugerida: fp.monedaSugerida,
      activa: !fp.activa
    });
    renderPaymentMethodsTable();
    resetPaymentRows();
  } catch (err) {
    showToast(err.message, 'error');
  }
};

async function handlePmSubmit(e) {
  e.preventDefault();
  try {
    state.formasPago = await apiCall('savePaymentMethod', {
      nombre: document.getElementById('pm-name').value.trim(),
      monedaSugerida: document.getElementById('pm-currency').value,
      activa: true
    });
    document.getElementById('pm-form').reset();
    renderPaymentMethodsTable();
    resetPaymentRows();
    showToast('Forma de pago agregada.', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function renderUsersTable(users) {
  state.users = users;
  document.getElementById('users-tbody').innerHTML = users.map(u => `
    <tr>
      <td>${esc(u.nombre)}</td>
      <td>${esc(u.usuario)}</td>
      <td>${esc(u.rol)}</td>
      <td><span class="badge ${u.estado === 'Activo' ? 'badge-ok' : 'badge-bad'}">${esc(u.estado)}</span></td>
      <td><button type="button" class="btn btn-outline btn-sm" onclick="openEditUserModalById('${esc(u.id)}')">Editar</button></td>
    </tr>
  `).join('');
}

window.openEditUserModalById = id => {
  const u = state.users.find(x => x.id === id);
  if (!u) return;
  document.getElementById('user-modal-title').textContent = 'Editar Usuario';
  document.getElementById('usr-id').value = u.id;
  document.getElementById('usr-name').value = u.nombre;
  document.getElementById('usr-username').value = u.usuario;
  document.getElementById('usr-pass').value = '';
  document.getElementById('usr-role').value = u.rol;
  document.getElementById('usr-status').value = u.estado;
  document.getElementById('user-modal').classList.remove('hidden');
};

async function handleUserSubmit(e) {
  e.preventDefault();
  try {
    const users = await apiCall('saveUser', {
      id: document.getElementById('usr-id').value,
      nombre: document.getElementById('usr-name').value.trim(),
      usuario: document.getElementById('usr-username').value.trim(),
      clave: document.getElementById('usr-pass').value,
      rol: document.getElementById('usr-role').value,
      estado: document.getElementById('usr-status').value
    });
    renderUsersTable(users);
    document.getElementById('user-modal').classList.add('hidden');
    showToast('Usuario guardado.', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

/* ============================================================================
 * ENLACE DE EVENTOS Y HELPERS
 * ============================================================================ */

function bindEvents() {
  document.getElementById('login-form').addEventListener('submit', handleLoginSubmit);
  document.getElementById('logout-btn').addEventListener('click', async () => {
    try { await apiCall('logout'); } catch (_) {}
    forceLocalLogout();
  });
  document.getElementById('refresh-btn').addEventListener('click', loadBootstrap);

  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const target = btn.dataset.view;
      document.querySelectorAll('.view-section').forEach(s => s.classList.add('hidden'));
      document.getElementById('view-' + target).classList.remove('hidden');
    });
  });

  const skuInput = document.getElementById('pos-sku-input');
  skuInput.addEventListener('input', handlePosSearchInput);
  skuInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addSkuToCartByCode(skuInput.value);
    }
  });
  document.getElementById('pos-add-sku-btn').addEventListener('click', () => addSkuToCartByCode(skuInput.value));
  document.getElementById('pos-search-results').addEventListener('click', e => {
    const row = e.target.closest('.dropdown-item');
    if (row && row.dataset.sku) addSkuToCartByCode(row.dataset.sku);
  });
  document.getElementById('pos-clear-cart-btn').addEventListener('click', () => { state.cart = []; renderCart(); });
  document.getElementById('pos-add-payment-btn').addEventListener('click', () => {
    const active = state.formasPago.filter(fp => fp.activa);
    const first = active[0] || { nombre: 'Efectivo USD', monedaSugerida: 'USD' };
    state.payments.push({ formaPago: first.nombre, moneda: first.monedaSugerida, montoOriginal: '', referencia: '' });
    renderPaymentRows();
  });
  document.getElementById('pos-client-cedula').addEventListener('input', autofillClientByCedula);
  document.getElementById('pos-client-cedula').addEventListener('blur', autofillClientByCedula);
  document.getElementById('pos-quick-client-btn').addEventListener('click', quickSavePosClient);
  document.getElementById('pos-checkout-btn').addEventListener('click', handleCheckout);

  document.getElementById('pos-scan-btn').addEventListener('click', () => openCameraScanner(addSkuToCartByCode));
  document.getElementById('inv-scan-search-btn').addEventListener('click', () => {
    openCameraScanner(code => {
      document.getElementById('inv-search-input').value = code;
      renderInventoryTable();
    });
  });
  document.getElementById('prod-scan-btn').addEventListener('click', () => {
    openCameraScanner(code => { document.getElementById('prod-sku').value = code; });
  });
  document.getElementById('scanner-close-btn').addEventListener('click', async () => {
    await stopCameraScanner();
    document.getElementById('scanner-modal').classList.add('hidden');
  });

  document.getElementById('inv-search-input').addEventListener('input', renderInventoryTable);
  document.getElementById('inv-low-stock-filter').addEventListener('change', renderInventoryTable);
  document.getElementById('inv-new-btn').addEventListener('click', openNewProductModal);
  document.getElementById('prod-price').addEventListener('input', updateProductBsPreview);
  document.getElementById('product-form').addEventListener('submit', handleSaveProductSubmit);

  document.getElementById('client-form').addEventListener('submit', handleClientSubmit);
  document.getElementById('credits-refresh-btn').addEventListener('click', loadPendingCredits);
  document.getElementById('credits-search-input').addEventListener('input', loadPendingCredits);
  document.getElementById('abono-method').addEventListener('change', e => {
    const fp = state.formasPago.find(f => f.nombre === e.target.value);
    if (fp) document.getElementById('abono-currency').value = fp.monedaSugerida;
    updateAbonoEqPreview();
  });
  document.getElementById('abono-amount').addEventListener('input', updateAbonoEqPreview);
  document.getElementById('abono-currency').addEventListener('change', updateAbonoEqPreview);
  document.getElementById('abono-form').addEventListener('submit', handleAbonoSubmit);

  document.getElementById('rep-type').addEventListener('change', e => {
    const isDaily = e.target.value === 'daily_summary';
    const noDate = e.target.value === 'inventory_valuation' || e.target.value === 'credits';
    document.getElementById('rep-single-date').classList.toggle('hidden', !isDaily);
    document.getElementById('rep-date-range').classList.toggle('hidden', isDaily || noDate);
  });
  document.getElementById('rep-run-btn').addEventListener('click', runSelectedReport);
  document.getElementById('rep-export-csv-btn').addEventListener('click', exportCurrentReportCsv);
  document.getElementById('rep-print-btn').addEventListener('click', () => window.print());

  document.getElementById('rate-form').addEventListener('submit', handleRateSubmit);
  document.getElementById('pm-form').addEventListener('submit', handlePmSubmit);
  document.getElementById('user-new-btn').addEventListener('click', () => {
    document.getElementById('user-modal-title').textContent = 'Nuevo Usuario';
    document.getElementById('user-form').reset();
    document.getElementById('usr-id').value = '';
    document.getElementById('user-modal').classList.remove('hidden');
  });
  document.getElementById('user-form').addEventListener('submit', handleUserSubmit);

  document.querySelectorAll('.modal-close').forEach(btn => {
    btn.addEventListener('click', () => {
      document.getElementById(btn.dataset.close).classList.add('hidden');
    });
  });
}

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function formatNum(n) {
  return round2(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

let toastTimer;
function showToast(msg, type = '') {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'toast ' + type;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 4200);
}