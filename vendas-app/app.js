(() => {
  'use strict';

  const SESSION_KEY = 'gelobb-vendas-sessao';
  const PRICES_KEY = 'gelobb-vendas-precos';
  const LAST_KEY = 'gelobb-vendas-ultimo';
  const QUEUE_KEY = 'gelobb-vendas-fila';
  const ACCESS_KEY = 'gelobb-vendas-acessos';
  const EMPLOYEES_KEY = 'gelobb-vendas-funcionarios';
  const PAYMENT_LABELS = { dinheiro: 'Dinheiro', pix: 'PIX', cartao: 'Cartão', a_receber: 'A receber', boleto: 'Boleto' };
  const AVATAR_COLORS = ['#2741b5', '#1f7a4f', '#8a5a00', '#7a2fb5', '#b42318', '#0f6f86', '#5d6676'];
  const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const $ = id => document.getElementById(id);

  const screens = ['screenLoading', 'screenWho', 'screenPin', 'screenSale', 'screenDone'].map($);
  const el = {
    peopleList: $('peopleList'), whoStatus: $('whoStatus'),
    pinBack: $('pinBack'), pinAvatar: $('pinAvatar'), pinName: $('pinName'),
    pinDots: $('pinDots'), pinStatus: $('pinStatus'), keypad: $('keypad'), pinSubmit: $('pinSubmit'),
    sellerAvatar: $('sellerAvatar'), sellerName: $('sellerName'), todaySummary: $('todaySummary'), logoutButton: $('logoutButton'),
    saleForm: $('saleForm'), address: $('addressInput'), portaria: $('portariaToggle'),
    notes: $('notesInput'), date: $('dateInput'), more: document.querySelector('.more'),
    saleStatus: $('saleStatus'), saleSummary: $('saleSummary'), totalValue: $('totalValue'), nextButton: $('nextButton'),
    doneHeading: $('doneHeading'), doneSheet: $('doneSheet'), doneReview: $('doneReview'),
    todayTiles: $('todayTiles'), todayCount: $('todayCount'), todayTotal: $('todayTotal'), newSaleButton: $('newSaleButton'),
    doneMark: document.querySelector('.done-mark'), syncBar: $('syncBar'), syncText: $('syncText')
  };
  const products = {
    ice: { name: 'Gelo', unit: 'Sacos', card: $('iceCard'), qty: $('iceQty'), sub: $('iceSub'), price: $('icePrice'), quick: $('iceQuick'), wrap: $('iceUnitWrap'), input: $('iceUnit'), defaults: [6, 7, 8, 10] },
    water: { name: 'Água', unit: 'Unidades', card: $('waterCard'), qty: $('waterQty'), sub: $('waterSub'), price: $('waterPrice'), quick: $('waterQuick'), wrap: $('waterUnitWrap'), input: $('waterUnit'), defaults: [15] }
  };

  let session = readSession();
  let chosenEmployee = null;
  let pin = '';
  let clientRef = newRef();
  let submitting = false;

  // ---------- Utilidades ----------
  function readSession() {
    try {
      const value = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
      return value && typeof value.token === 'string' && value.employee ? value : null;
    } catch {
      return null;
    }
  }

  function saveSession(value) {
    session = value;
    if (value) localStorage.setItem(SESSION_KEY, JSON.stringify(value));
    else localStorage.removeItem(SESSION_KEY);
  }

  function newRef() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  function todayIso() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  }

  function shiftIso(iso, days) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
  }

  function formatDate(iso) {
    const [y, m, d] = iso.split('-');
    return `${d}/${m}/${y}`;
  }

  function parseMoney(text) {
    const clean = String(text || '').trim().replace(/\s|R\$/g, '');
    if (!clean) return NaN;
    const normalized = clean.includes(',') ? clean.replace(/\./g, '').replace(',', '.') : clean;
    const value = Number(normalized);
    return Number.isFinite(value) ? Math.round(value * 100) / 100 : NaN;
  }

  function formatMoneyInput(value) {
    return value.toFixed(2).replace('.', ',');
  }

  function avatarColor(name) {
    let hash = 0;
    for (const char of name) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
    return AVATAR_COLORS[hash % AVATAR_COLORS.length];
  }

  function paintAvatar(node, name) {
    node.textContent = name.trim().charAt(0).toLocaleUpperCase('pt-BR') || '?';
    node.style.backgroundColor = avatarColor(name);
  }

  function bump(node) {
    node.classList.remove('bump');
    void node.offsetWidth;
    node.classList.add('bump');
  }

  function show(screen) {
    screens.forEach(node => { node.hidden = node !== screen; });
    renderSyncBar();
    window.scrollTo(0, 0);
  }

  async function api(method, query, body, auth = true) {
    const headers = {};
    if (body) headers['Content-Type'] = 'application/json';
    const token = typeof auth === 'string' ? auth : auth && session ? session.token : '';
    if (token) headers.Authorization = `Bearer ${token}`;
    let response;
    try {
      response = await fetch(`/api/sales${query}`, {
        method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store', credentials: 'same-origin'
      });
    } catch {
      throw Object.assign(new Error('Sem internet. Confira a conexão e tente de novo.'), { offline: true });
    }
    let data = {};
    try { data = await response.json(); } catch { data = {}; }
    if (!response.ok) {
      // Erro do servidor (5xx) conta como "sem conexão": a venda fica na fila e tenta de novo.
      throw Object.assign(new Error(data.error || 'Algo deu errado. Tente de novo.'), { status: response.status, offline: response.status >= 500 });
    }
    return data;
  }

  function readJson(key, fallback) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || 'null');
      return value === null ? fallback : value;
    } catch {
      return fallback;
    }
  }

  function writeJson(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }

  // ---------- Entrada sem internet ----------
  // Depois de entrar uma vez com internet, o celular guarda um resumo do PIN (nunca o PIN)
  // e a sessão do funcionário, para ele conseguir entrar de novo sem conexão.
  const toBase64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
  const fromBase64 = text => Uint8Array.from(atob(text), char => char.charCodeAt(0));

  async function pinDigest(pinValue, salt) {
    if (!window.crypto || !crypto.subtle) return '';
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pinValue), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 150000 }, key, 256);
    return toBase64(bits);
  }

  async function rememberAccess(employee, pinValue, token) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const digest = await pinDigest(pinValue, salt);
    if (!digest) return;
    const accesses = readJson(ACCESS_KEY, {});
    accesses[employee.id] = { employee, token, salt: toBase64(salt), digest };
    writeJson(ACCESS_KEY, accesses);
  }

  async function offlineAccess(employee, pinValue) {
    const access = readJson(ACCESS_KEY, {})[employee.id];
    if (!access) return null;
    const digest = await pinDigest(pinValue, fromBase64(access.salt));
    return digest && digest === access.digest ? access : null;
  }

  function forgetAccess(employeeId) {
    const accesses = readJson(ACCESS_KEY, {});
    delete accesses[employeeId];
    writeJson(ACCESS_KEY, accesses);
  }

  // ---------- Fila de vendas ----------
  // Toda venda entra primeiro na fila do celular e sai dela quando o servidor confirma.
  // O servidor ignora reenvios da mesma venda (clientRef), então tentar de novo é seguro.
  let flushing = null;

  function readQueue() {
    const queue = readJson(QUEUE_KEY, []);
    return Array.isArray(queue) ? queue : [];
  }

  function writeQueue(queue) {
    writeJson(QUEUE_KEY, queue);
    renderSyncBar();
  }

  function updateQueued(clientRefValue, changes) {
    writeQueue(readQueue().map(item => item.clientRef === clientRefValue ? { ...item, ...changes } : item));
  }

  function removeQueued(clientRefValue) {
    writeQueue(readQueue().filter(item => item.clientRef !== clientRefValue));
  }

  function renderSyncBar(sending = false) {
    const queue = readQueue();
    const failed = queue.filter(item => item.error);
    const needLogin = queue.filter(item => !item.error && item.needsLogin);
    const waiting = queue.length - failed.length;
    el.syncBar.hidden = queue.length === 0 || !screens[0].hidden;
    el.syncBar.classList.toggle('is-sending', sending);
    el.syncBar.classList.toggle('is-error', !sending && failed.length > 0);
    const plural = count => `${count} ${count === 1 ? 'venda' : 'vendas'}`;
    if (sending) el.syncText.textContent = `Enviando ${plural(waiting)} para a planilha…`;
    else if (failed.length) el.syncText.textContent = `${plural(failed.length)} não ${failed.length === 1 ? 'foi aceita' : 'foram aceitas'} · toque para ver`;
    else if (needLogin.length) el.syncText.textContent = `${plural(needLogin.length)} na fila · entre de novo para enviar`;
    else el.syncText.textContent = `${plural(waiting)} ${waiting === 1 ? 'aguardando' : 'aguardando'} internet`;
  }

  async function sendQueued(item) {
    try {
      const data = await api('POST', '', { action: 'sale', clientRef: item.clientRef, ...item.sale }, item.token);
      removeQueued(item.clientRef);
      if (item.sale.iceQty) rememberPrice('ice', item.sale.iceUnit);
      if (item.sale.waterQty) rememberPrice('water', item.sale.waterUnit);
      if (session && session.employee.id === item.employee.id) renderToday(data.today);
      return { ok: true, data };
    } catch (error) {
      if (error.offline) return { offline: true };
      if (error.status === 401) {
        updateQueued(item.clientRef, { needsLogin: true });
        if (session && session.token === item.token) {
          forgetAccess(item.employee.id);
          saveSession(null);
        }
        return { needsLogin: true, error };
      }
      updateQueued(item.clientRef, { error: error.message });
      return { failed: true, error };
    }
  }

  function flushQueue() {
    if (flushing) return flushing;
    flushing = (async () => {
      let sent = 0;
      const pending = readQueue().filter(item => !item.error && !item.needsLogin);
      if (pending.length) renderSyncBar(true);
      for (const item of pending) {
        const result = await sendQueued(item);
        if (result.offline) break;
        if (result.ok) sent += 1;
      }
      return sent;
    })().finally(() => {
      flushing = null;
      renderSyncBar();
    });
    return flushing;
  }

  el.syncBar.addEventListener('click', () => {
    const failed = readQueue().filter(item => item.error);
    if (!failed.length) {
      flushQueue();
      return;
    }
    failed.forEach(item => {
      const total = money.format(saleTotal(item.sale));
      const text = `Venda de ${formatDate(item.sale.saleDate)} (${item.employee.name}, ${total}) não foi aceita:\n${item.error}\n\nOK = descartar esta venda · Cancelar = manter na fila e tentar de novo`;
      if (window.confirm(text)) removeQueued(item.clientRef);
      else updateQueued(item.clientRef, { error: '' });
    });
    flushQueue();
  });
  window.addEventListener('online', () => flushQueue());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) flushQueue(); });
  setInterval(() => { if (readQueue().length && navigator.onLine !== false) flushQueue(); }, 30000);

  // ---------- Entrada ----------
  async function showWho() {
    show(screens[1]);
    el.whoStatus.textContent = 'Carregando nomes…';
    el.peopleList.replaceChildren();
    try {
      let employees;
      try {
        ({ employees } = await api('GET', '?view=employees', null, false));
        writeJson(EMPLOYEES_KEY, employees);
        el.whoStatus.textContent = employees.length ? '' : 'Nenhum funcionário cadastrado. Peça ao administrador para cadastrar você no painel.';
      } catch (error) {
        employees = readJson(EMPLOYEES_KEY, []);
        if (!error.offline || !employees.length) throw error;
        el.whoStatus.textContent = 'Sem internet. Entra quem já usou este celular antes.';
      }
      const lastId = localStorage.getItem(LAST_KEY);
      employees.forEach((employee, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'person';
        button.style.animationDelay = `${Math.min(index, 10) * 0.05}s`;
        const avatar = document.createElement('span');
        avatar.className = `avatar tone-${index % 4}`;
        avatar.setAttribute('aria-hidden', 'true');
        avatar.textContent = employee.name.trim().charAt(0).toLocaleUpperCase('pt-BR') || '?';
        const name = document.createElement('span');
        name.className = 'person-name';
        name.textContent = employee.name;
        button.append(avatar, name);
        if (lastId && String(employee.id) === lastId) {
          const badge = document.createElement('span');
          badge.className = 'person-badge';
          badge.textContent = 'Último';
          button.append(badge);
          button.setAttribute('aria-label', `${employee.name} (último a vender neste aparelho)`);
        }
        button.addEventListener('click', () => showPin(employee));
        el.peopleList.append(button);
      });
    } catch (error) {
      el.whoStatus.textContent = error.message;
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'link-button';
      retry.textContent = 'Tentar de novo';
      retry.addEventListener('click', showWho);
      el.peopleList.append(retry);
    }
  }

  function renderPin() {
    el.pinDots.replaceChildren();
    const slots = Math.max(4, pin.length);
    for (let i = 0; i < slots; i++) {
      const dot = document.createElement('span');
      if (i < pin.length) dot.className = 'on';
      el.pinDots.append(dot);
    }
    el.pinDots.setAttribute('aria-label', pin.length ? `${pin.length} ${pin.length === 1 ? 'dígito digitado' : 'dígitos digitados'}` : 'Nenhum dígito digitado');
    el.pinSubmit.disabled = pin.length < 4;
  }

  function showPin(employee) {
    chosenEmployee = employee;
    el.pinName.textContent = employee.name;
    paintAvatar(el.pinAvatar, employee.name);
    pin = '';
    el.pinStatus.textContent = '';
    renderPin();
    show(screens[2]);
  }

  function pressKey(key) {
    if (el.pinSubmit.dataset.busy) return;
    el.pinStatus.textContent = '';
    if (key === 'back') pin = pin.slice(0, -1);
    else if (key === 'enter') return submitPin();
    else if (/^\d$/.test(key) && pin.length < 6) pin += key;
    renderPin();
  }

  async function submitPin() {
    if (!/^\d{4,6}$/.test(pin)) {
      el.pinStatus.textContent = 'O PIN tem de 4 a 6 números.';
      return;
    }
    el.pinSubmit.dataset.busy = '1';
    el.pinSubmit.disabled = true;
    el.pinSubmit.textContent = 'Entrando…';
    try {
      let data;
      try {
        data = await api('POST', '', { action: 'login', employeeId: chosenEmployee.id, pin }, false);
      } catch (error) {
        if (!error.offline) throw error;
        const access = await offlineAccess(chosenEmployee, pin);
        if (!access) {
          throw new Error(readJson(ACCESS_KEY, {})[chosenEmployee.id]
            ? 'PIN incorreto.'
            : 'Sem internet. Na primeira vez neste celular é preciso entrar com internet.');
        }
        data = { token: access.token, employee: access.employee, today: null };
      }
      saveSession({ token: data.token, employee: data.employee });
      localStorage.setItem(LAST_KEY, String(chosenEmployee.id));
      if (data.today) {
        await rememberAccess(data.employee, pin, data.token);
        // Vendas guardadas com uma sessão antiga deste funcionário passam a usar a nova.
        writeQueue(readQueue().map(item => item.employee.id === data.employee.id ? { ...item, token: data.token, needsLogin: false } : item));
      }
      startSale(data.today);
      flushQueue();
    } catch (error) {
      el.pinStatus.textContent = error.message;
      pin = '';
      el.pinDots.classList.remove('shake');
      void el.pinDots.offsetWidth;
      el.pinDots.classList.add('shake');
    } finally {
      delete el.pinSubmit.dataset.busy;
      el.pinSubmit.textContent = 'Entrar';
      renderPin();
    }
  }

  el.pinBack.addEventListener('click', showWho);
  el.keypad.addEventListener('click', event => {
    const button = event.target.closest('[data-key]');
    if (button && !button.disabled) pressKey(button.dataset.key);
  });
  document.addEventListener('keydown', event => {
    if (screens[2].hidden || event.altKey || event.ctrlKey || event.metaKey) return;
    if (/^\d$/.test(event.key)) pressKey(event.key);
    else if (event.key === 'Backspace') pressKey('back');
    else if (event.key === 'Enter' && pin.length >= 4) { event.preventDefault(); pressKey('enter'); }
  });

  function saleHasData() {
    const sale = currentSale();
    return Boolean(el.address.value.trim() || sale.iceQty || sale.waterQty || sale.payment);
  }

  function logout() {
    saveSession(null);
    showWho();
  }
  el.logoutButton.addEventListener('click', () => {
    if (saleHasData() && !window.confirm('Descartar esta venda e trocar de funcionário?')) return;
    logout();
  });

  function renderToday(today) {
    if (!today) {
      el.todayTiles.hidden = true;
      el.todaySummary.textContent = 'Sem internet';
      return;
    }
    el.todaySummary.textContent = today.count
      ? `Hoje: ${today.count} ${today.count === 1 ? 'venda' : 'vendas'}`
      : 'Hoje: nenhuma venda';
    el.todayCount.textContent = String(today.count || 0);
    el.todayTotal.textContent = money.format(today.total || 0);
    el.todayTiles.hidden = false;
  }

  // ---------- Venda ----------
  function payment() {
    const checked = el.saleForm.querySelector('input[name="payment"]:checked');
    return checked ? checked.value : '';
  }

  function readPrices() {
    try { return JSON.parse(localStorage.getItem(PRICES_KEY) || '{}') || {}; } catch { return {}; }
  }

  function rememberPrice(kind, value) {
    const prices = readPrices();
    const list = (Array.isArray(prices[kind]) ? prices[kind] : []).filter(item => item !== value);
    prices[kind] = [value, ...list].slice(0, 4);
    localStorage.setItem(PRICES_KEY, JSON.stringify(prices));
  }

  function savedPrices(kind) {
    const saved = readPrices()[kind];
    return Array.isArray(saved) ? saved.filter(value => value > 0) : [];
  }

  function quickValues(kind) {
    return Array.from(new Set([...savedPrices(kind), ...products[kind].defaults])).slice(0, 4);
  }

  function renderQuick(kind) {
    const item = products[kind];
    const current = parseMoney(item.input.value);
    const values = quickValues(kind);
    const isOther = item.wrap.dataset.other === '1' || (current > 0 && !values.includes(current));
    item.quick.replaceChildren();
    values.forEach(value => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = money.format(value);
      button.setAttribute('aria-pressed', String(!isOther && current === value));
      button.addEventListener('click', () => {
        item.wrap.dataset.other = '';
        item.input.value = formatMoneyInput(value);
        refresh();
      });
      item.quick.append(button);
    });
    const other = document.createElement('button');
    other.type = 'button';
    other.className = 'other';
    other.textContent = 'Outro';
    other.setAttribute('aria-pressed', String(isOther));
    other.addEventListener('click', () => {
      item.wrap.dataset.other = '1';
      item.input.value = '';
      refresh();
      item.input.focus();
    });
    item.quick.append(other);
    item.wrap.hidden = !isOther;
  }

  function qtyValue(input) {
    const value = Number(input.value);
    return Number.isInteger(value) && value > 0 ? value : 0;
  }

  function isPortaria() {
    return el.portaria.getAttribute('aria-pressed') === 'true';
  }

  function currentSale() {
    const iceQty = qtyValue(products.ice.qty);
    const waterQty = qtyValue(products.water.qty);
    return {
      address: isPortaria() ? 'Portaria' : el.address.value.trim(),
      iceQty,
      iceUnit: iceQty ? parseMoney(products.ice.input.value) : 0,
      waterQty,
      waterUnit: waterQty ? parseMoney(products.water.input.value) : 0,
      payment: payment(),
      notes: el.notes.value.trim(),
      saleDate: el.date.value || todayIso()
    };
  }

  function saleTotal(sale) {
    const ice = sale.iceQty > 0 && sale.iceUnit > 0 ? sale.iceQty * sale.iceUnit : 0;
    const water = sale.waterQty > 0 && sale.waterUnit > 0 ? sale.waterQty * sale.waterUnit : 0;
    return Math.round((ice + water) * 100) / 100;
  }

  // O que ainda falta para registrar a venda: [mensagem, campo a focar].
  function missing(sale) {
    if (!sale.iceQty && !sale.waterQty) return ['Adicione um produto', products.ice.card.querySelector('.plus')];
    if (sale.iceQty && !(sale.iceUnit > 0)) return ['Escolha o valor do gelo', products.ice.quick.querySelector('button')];
    if (sale.waterQty && !(sale.waterUnit > 0)) return ['Escolha o valor da água', products.water.quick.querySelector('button')];
    if (!sale.payment) return ['Escolha o pagamento', el.saleForm.querySelector('input[name="payment"]')];
    if (!sale.address) return ['Informe o endereço', el.address];
    return null;
  }

  function refresh() {
    const sale = currentSale();
    Object.keys(products).forEach(kind => {
      const item = products[kind];
      const qty = kind === 'ice' ? sale.iceQty : sale.waterQty;
      const unit = kind === 'ice' ? sale.iceUnit : sale.waterUnit;
      item.card.classList.toggle('active', qty > 0);
      item.price.hidden = qty === 0;
      item.sub.textContent = qty && unit > 0 ? `${qty} × ${money.format(unit)}` : item.unit;
      if (qty) renderQuick(kind);
    });
    const parts = [];
    if (sale.iceQty) parts.push(`${sale.iceQty} gelo`);
    if (sale.waterQty) parts.push(`${sale.waterQty} água`);
    el.saleSummary.textContent = parts.length ? parts.join(' + ') : 'Total';
    const total = money.format(saleTotal(sale));
    if (el.totalValue.textContent !== total) {
      el.totalValue.textContent = total;
      bump(el.totalValue);
    }
    const need = missing(sale);
    if (!submitting) el.nextButton.textContent = need ? need[0] : 'Registrar venda';
    el.nextButton.classList.toggle('incomplete', Boolean(need));
  }

  function setQty(kind, value) {
    const item = products[kind];
    const before = qtyValue(item.qty);
    const next = Math.max(0, Math.min(100000, value));
    item.qty.value = String(next);
    if (before === 0 && next > 0 && !(parseMoney(item.input.value) > 0)) {
      const last = savedPrices(kind)[0];
      if (last) item.input.value = formatMoneyInput(last);
    }
    if (next === 0) {
      item.input.value = '';
      item.wrap.dataset.other = '';
    }
    bump(item.qty);
    el.saleStatus.textContent = '';
    refresh();
  }

  function fillReview(list, sale, extra) {
    const rows = [
      ['Funcionário', session ? session.employee.name : ''],
      ['Endereço', sale.address],
      sale.iceQty ? ['Gelo', `${sale.iceQty} × ${money.format(sale.iceUnit)}`] : null,
      sale.waterQty ? ['Água', `${sale.waterQty} × ${money.format(sale.waterUnit)}`] : null,
      sale.payment ? ['Pagamento', PAYMENT_LABELS[sale.payment]] : null,
      ['Data', formatDate(sale.saleDate)],
      sale.notes ? ['Observação', sale.notes] : null,
      ...(extra || [])
    ].filter(Boolean);
    list.replaceChildren();
    rows.forEach(([label, value]) => {
      const row = document.createElement('div');
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = value;
      row.append(dt, dd);
      list.append(row);
    });
  }

  function setPortaria(on) {
    el.portaria.setAttribute('aria-pressed', String(on));
    el.address.hidden = on;
    if (on) el.address.value = '';
  }

  function resetSale() {
    el.saleForm.reset();
    Object.values(products).forEach(item => {
      item.qty.value = '0';
      item.input.value = '';
      item.wrap.dataset.other = '';
    });
    setPortaria(false);
    el.more.open = false;
    el.date.max = todayIso();
    el.date.min = shiftIso(todayIso(), -7);
    el.date.value = todayIso();
    el.saleStatus.textContent = '';
    clientRef = newRef();
    refresh();
    window.scrollTo(0, 0);
  }

  function startSale(today) {
    const name = session.employee.name;
    paintAvatar(el.sellerAvatar, name);
    el.sellerName.textContent = name;
    renderToday(today);
    resetSale();
    show(screens[3]);
  }

  el.portaria.addEventListener('click', () => {
    setPortaria(!isPortaria());
    if (!isPortaria()) el.address.focus();
    el.saleStatus.textContent = '';
    refresh();
  });
  el.saleForm.addEventListener('click', event => {
    const button = event.target.closest('[data-step]');
    if (!button) return;
    const kind = button.dataset.step;
    setQty(kind, qtyValue(products[kind].qty) + Number(button.dataset.delta));
  });
  el.saleForm.addEventListener('change', event => {
    if (event.target.name === 'payment') refresh();
    if (event.target === products.ice.qty || event.target === products.water.qty) {
      const kind = event.target === products.ice.qty ? 'ice' : 'water';
      setQty(kind, qtyValue(event.target));
    }
  });
  el.saleForm.addEventListener('input', event => {
    el.saleStatus.textContent = '';
    if (event.target === products.ice.input || event.target === products.water.input || event.target === el.address) {
      const sale = currentSale();
      el.totalValue.textContent = money.format(saleTotal(sale));
      const need = missing(sale);
      el.nextButton.textContent = need ? need[0] : 'Registrar venda';
      el.nextButton.classList.toggle('incomplete', Boolean(need));
      Object.values(products).forEach(item => {
        const qty = qtyValue(item.qty), unit = parseMoney(item.input.value);
        item.sub.textContent = qty && unit > 0 ? `${qty} × ${money.format(unit)}` : item.unit;
      });
    }
  });
  Object.values(products).forEach(item => item.input.addEventListener('blur', () => {
    const value = parseMoney(item.input.value);
    if (value > 0) item.input.value = formatMoneyInput(value);
  }));

  el.saleForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (submitting) return;
    const sale = currentSale();
    const need = missing(sale);
    if (need) {
      el.saleStatus.textContent = `${need[0]}.`;
      if (need[1]) need[1].focus();
      return;
    }
    submitting = true;
    el.nextButton.disabled = true;
    el.nextButton.textContent = 'Registrando…';
    el.saleStatus.textContent = '';
    const item = { clientRef, sale, employee: session.employee, token: session.token, savedAt: new Date().toISOString() };
    writeQueue([...readQueue().filter(entry => entry.clientRef !== clientRef), item]);
    try {
      await flushing;
      const result = await sendQueued(item);
      if (result.ok) showDone(sale, result.data);
      else if (result.offline) showDone(sale, null);
      else if (result.needsLogin) {
        window.alert(`${result.error.message} A venda ficou guardada no celular e será enviada quando você entrar de novo.`);
        showWho();
      } else {
        removeQueued(clientRef);
        el.saleStatus.textContent = `${result.error.message} A venda ainda não foi registrada.`;
      }
    } finally {
      submitting = false;
      el.nextButton.disabled = false;
      refresh();
      flushQueue();
    }
  });

  function showDone(sale, data) {
    const offline = !data;
    fillReview(el.doneReview, sale, [['Total', money.format(offline ? saleTotal(sale) : data.sale.total)]]);
    el.doneMark.classList.toggle('is-offline', offline);
    el.doneHeading.textContent = offline ? 'Venda guardada' : 'Venda registrada';
    el.doneSheet.textContent = offline
      ? 'Sem internet agora. A venda fica no celular e vai para a planilha sozinha quando a conexão voltar.'
      : data.sale.sheetStatus === 'synced'
        ? `Já está na planilha (${data.sale.sheetTab || 'aba do mês'}).`
        : 'Venda salva. A planilha será atualizada pelo administrador.';
    if (offline) el.todayTiles.hidden = true;
    else renderToday(data.today);
    show(screens[4]);
    el.doneHeading.focus();
  }

  el.newSaleButton.addEventListener('click', () => {
    resetSale();
    show(screens[3]);
  });

  // ---------- Início ----------
  async function boot() {
    if (!session) {
      showWho();
      return;
    }
    try {
      const data = await api('GET', '?view=me');
      saveSession({ token: session.token, employee: data.employee });
      startSale(data.today);
    } catch (error) {
      if (error.status === 401) {
        saveSession(null);
        showWho();
        return;
      }
      // Sem internet ou servidor fora do ar: mantém o login e deixa preencher a venda.
      startSale(null);
      el.todaySummary.textContent = error.offline ? 'Sem internet' : error.message;
    }
  }

  boot().finally(() => {
    renderSyncBar();
    flushQueue();
  });

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
  }
})();
