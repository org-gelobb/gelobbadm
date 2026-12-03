(() => {
  'use strict';

  const SESSION_KEY = 'gelobb-vendas-sessao';
  const PRICES_KEY = 'gelobb-vendas-precos';
  const PAYMENT_LABELS = { dinheiro: 'Dinheiro', pix: 'PIX', cartao: 'Cartão', a_receber: 'A receber', boleto: 'Boleto' };
  const AVATAR_COLORS = ['#2741b5', '#1f7a4f', '#8a5a00', '#7a2fb5', '#b42318', '#0f6f86', '#5d6676'];
  const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const $ = id => document.getElementById(id);

  const screens = ['screenLoading', 'screenWho', 'screenPin', 'screenSale', 'screenDone'].map($);
  const el = {
    peopleList: $('peopleList'), whoStatus: $('whoStatus'),
    pinBack: $('pinBack'), pinAvatar: $('pinAvatar'), pinName: $('pinName'), pinForm: $('pinForm'),
    pinInput: $('pinInput'), pinStatus: $('pinStatus'), pinSubmit: $('pinSubmit'),
    saleBack: $('saleBack'), stepCount: $('stepCount'), stepTitle: $('stepTitle'), progressBar: $('progressBar'),
    sellerChip: $('sellerChip'), sellerAvatar: $('sellerAvatar'), sellerChipLabel: $('sellerChipLabel'),
    sellerMenu: $('sellerMenu'), sellerMenuName: $('sellerMenuName'), todaySummary: $('todaySummary'), logoutButton: $('logoutButton'),
    saleForm: $('saleForm'), steps: [$('step1'), $('step2'), $('step3')],
    address: $('addressInput'), portaria: $('portariaCheck'),
    iceCard: $('iceCard'), iceQty: $('iceQty'), iceUnit: $('iceUnit'), iceQuick: $('iceQuick'),
    waterCard: $('waterCard'), waterQty: $('waterQty'), waterUnit: $('waterUnit'), waterQuick: $('waterQuick'),
    notes: $('notesInput'), date: $('dateInput'), review: $('review'),
    saleStatus: $('saleStatus'), totalValue: $('totalValue'), nextButton: $('nextButton'),
    doneHeading: $('doneHeading'), doneSheet: $('doneSheet'), doneReview: $('doneReview'), doneToday: $('doneToday'), newSaleButton: $('newSaleButton')
  };

  let session = readSession();
  let chosenEmployee = null;
  let step = 1;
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

  function show(screen) {
    screens.forEach(node => { node.hidden = node !== screen; });
    window.scrollTo(0, 0);
  }

  async function api(method, query, body, auth = true) {
    const headers = {};
    if (body) headers['Content-Type'] = 'application/json';
    if (auth && session) headers.Authorization = `Bearer ${session.token}`;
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
    if (!response.ok) throw Object.assign(new Error(data.error || 'Algo deu errado. Tente de novo.'), { status: response.status });
    return data;
  }

  // ---------- Entrada ----------
  async function showWho() {
    show(screens[1]);
    el.whoStatus.textContent = 'Carregando nomes…';
    el.peopleList.replaceChildren();
    try {
      const { employees } = await api('GET', '?view=employees', null, false);
      el.whoStatus.textContent = employees.length ? '' : 'Nenhum funcionário cadastrado. Peça ao administrador para cadastrar você no painel.';
      employees.forEach(employee => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'person';
        const avatar = document.createElement('span');
        avatar.className = 'avatar';
        avatar.setAttribute('aria-hidden', 'true');
        paintAvatar(avatar, employee.name);
        const name = document.createElement('span');
        name.textContent = employee.name;
        button.append(avatar, name);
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

  function showPin(employee) {
    chosenEmployee = employee;
    el.pinName.textContent = employee.name;
    paintAvatar(el.pinAvatar, employee.name);
    el.pinInput.value = '';
    el.pinStatus.textContent = '';
    show(screens[2]);
    el.pinInput.focus();
  }

  el.pinBack.addEventListener('click', showWho);
  el.pinInput.addEventListener('input', () => {
    el.pinInput.value = el.pinInput.value.replace(/\D/g, '').slice(0, 6);
    el.pinStatus.textContent = '';
  });

  el.pinForm.addEventListener('submit', async event => {
    event.preventDefault();
    const pin = el.pinInput.value;
    if (!/^\d{4,6}$/.test(pin)) {
      el.pinStatus.textContent = 'O PIN tem de 4 a 6 números.';
      el.pinInput.focus();
      return;
    }
    el.pinSubmit.disabled = true;
    el.pinStatus.textContent = '';
    try {
      const data = await api('POST', '', { action: 'login', employeeId: chosenEmployee.id, pin }, false);
      saveSession({ token: data.token, employee: data.employee });
      startSale(data.today);
    } catch (error) {
      el.pinStatus.textContent = error.message;
      el.pinInput.value = '';
      el.pinInput.focus();
    } finally {
      el.pinSubmit.disabled = false;
    }
  });

  function logout() {
    saveSession(null);
    setSellerMenu(false);
    showWho();
  }
  el.logoutButton.addEventListener('click', logout);

  function setSellerMenu(open) {
    el.sellerMenu.hidden = !open;
    el.sellerChip.setAttribute('aria-expanded', String(open));
  }
  el.sellerChip.addEventListener('click', () => setSellerMenu(el.sellerMenu.hidden));
  document.addEventListener('click', event => {
    if (!el.sellerMenu.hidden && !el.sellerMenu.contains(event.target) && !el.sellerChip.contains(event.target)) setSellerMenu(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !el.sellerMenu.hidden) {
      setSellerMenu(false);
      el.sellerChip.focus();
    }
  });

  function renderToday(today) {
    if (!today) return;
    const text = today.count
      ? `Hoje: ${today.count} ${today.count === 1 ? 'venda' : 'vendas'} · ${money.format(today.total)}`
      : 'Hoje: nenhuma venda ainda';
    el.todaySummary.textContent = text;
    el.doneToday.textContent = text;
  }

  // ---------- Venda ----------
  function product() {
    const checked = el.saleForm.querySelector('input[name="product"]:checked');
    return checked ? checked.value : '';
  }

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

  function renderQuick(kind) {
    const container = kind === 'ice' ? el.iceQuick : el.waterQuick;
    const input = kind === 'ice' ? el.iceUnit : el.waterUnit;
    const saved = readPrices()[kind];
    const defaults = kind === 'ice' ? [6, 7, 8, 10] : [15];
    const values = Array.from(new Set([...(Array.isArray(saved) ? saved : []), ...defaults])).slice(0, 5);
    container.replaceChildren();
    values.forEach(value => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = money.format(value);
      button.addEventListener('click', () => {
        input.value = formatMoneyInput(value);
        updateTotal();
      });
      container.append(button);
    });
  }

  function qtyValue(input) {
    const value = Number(input.value);
    return Number.isInteger(value) && value > 0 ? value : 0;
  }

  function currentSale() {
    const kind = product();
    const withIce = kind === 'ice' || kind === 'both';
    const withWater = kind === 'water' || kind === 'both';
    return {
      address: el.portaria.checked ? 'Portaria' : el.address.value.trim(),
      iceQty: withIce ? qtyValue(el.iceQty) : 0,
      iceUnit: withIce ? parseMoney(el.iceUnit.value) : 0,
      waterQty: withWater ? qtyValue(el.waterQty) : 0,
      waterUnit: withWater ? parseMoney(el.waterUnit.value) : 0,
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

  function updateTotal() {
    el.totalValue.textContent = money.format(saleTotal(currentSale()));
  }

  function updateProduct() {
    const kind = product();
    el.iceCard.hidden = !(kind === 'ice' || kind === 'both');
    el.waterCard.hidden = !(kind === 'water' || kind === 'both');
    updateTotal();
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

  const stepTitles = ['Endereço', 'Produto e quantidade', 'Pagamento'];
  function goStep(target) {
    step = target;
    el.steps.forEach((node, index) => { node.hidden = index !== step - 1; });
    el.stepCount.textContent = `Passo ${step} de 3`;
    el.stepTitle.textContent = stepTitles[step - 1];
    el.progressBar.style.width = `${(step / 3) * 100}%`;
    el.nextButton.textContent = step === 3 ? 'Registrar venda' : 'Continuar';
    el.saleStatus.textContent = '';
    if (step === 3) fillReview(el.review, currentSale());
    window.scrollTo(0, 0);
    const focusTarget = step === 1 ? (el.portaria.checked ? el.portaria : el.address)
      : el.steps[step - 1].querySelector('input:checked') || el.steps[step - 1].querySelector('input');
    if (focusTarget) focusTarget.focus({ preventScroll: true });
  }

  function resetSale() {
    el.saleForm.reset();
    el.iceQty.value = '1';
    el.waterQty.value = '1';
    el.address.disabled = false;
    el.date.max = todayIso();
    el.date.min = shiftIso(todayIso(), -7);
    el.date.value = todayIso();
    clientRef = newRef();
    renderQuick('ice');
    renderQuick('water');
    updateProduct();
    goStep(1);
  }

  function startSale(today) {
    const name = session.employee.name;
    paintAvatar(el.sellerAvatar, name);
    el.sellerChipLabel.textContent = `Conta de ${name}`;
    el.sellerMenuName.textContent = name;
    renderToday(today);
    resetSale();
    show(screens[3]);
    goStep(1);
  }

  function fail(message, field) {
    el.saleStatus.textContent = message;
    if (field) field.focus();
    return false;
  }

  function validateStep() {
    const sale = currentSale();
    if (step === 1) {
      if (!sale.address) return fail('Informe o endereço ou marque “Venda na portaria”.', el.address);
      return true;
    }
    if (step === 2) {
      const kind = product();
      if (!kind) return fail('Escolha o que foi vendido.', el.saleForm.querySelector('input[name="product"]'));
      if ((kind === 'ice' || kind === 'both')) {
        if (!sale.iceQty) return fail('Informe a quantidade de gelo.', el.iceQty);
        if (!(sale.iceUnit > 0)) return fail('Informe o valor de cada saco de gelo.', el.iceUnit);
      }
      if ((kind === 'water' || kind === 'both')) {
        if (!sale.waterQty) return fail('Informe a quantidade de água.', el.waterQty);
        if (!(sale.waterUnit > 0)) return fail('Informe o valor de cada água.', el.waterUnit);
      }
      return true;
    }
    if (!sale.payment) return fail('Escolha a forma de pagamento.', el.saleForm.querySelector('input[name="payment"]'));
    return true;
  }

  el.portaria.addEventListener('change', () => {
    el.address.disabled = el.portaria.checked;
    if (el.portaria.checked) el.address.value = '';
    else el.address.focus();
    el.saleStatus.textContent = '';
  });
  el.saleForm.addEventListener('change', event => {
    if (event.target.name === 'product') updateProduct();
    if (event.target.name === 'payment' || event.target === el.notes || event.target === el.date) {
      el.saleStatus.textContent = '';
      fillReview(el.review, currentSale());
    }
  });
  el.saleForm.addEventListener('input', event => {
    if ([el.iceQty, el.iceUnit, el.waterQty, el.waterUnit].includes(event.target)) updateTotal();
    if (event.target === el.address) el.saleStatus.textContent = '';
  });
  el.saleForm.addEventListener('click', event => {
    const button = event.target.closest('[data-step]');
    if (!button) return;
    const input = button.dataset.step === 'ice' ? el.iceQty : el.waterQty;
    input.value = String(Math.max(1, qtyValue(input) + Number(button.dataset.delta)));
    updateTotal();
  });
  [el.iceUnit, el.waterUnit].forEach(input => input.addEventListener('blur', () => {
    const value = parseMoney(input.value);
    if (value > 0) input.value = formatMoneyInput(value);
  }));

  el.saleBack.addEventListener('click', () => {
    if (step > 1) goStep(step - 1);
    else if (el.address.value.trim() === '' || window.confirm('Descartar esta venda?')) resetSale();
  });

  el.saleForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (submitting || !validateStep()) return;
    if (step < 3) {
      goStep(step + 1);
      return;
    }
    const sale = currentSale();
    submitting = true;
    el.nextButton.disabled = true;
    el.nextButton.textContent = 'Registrando…';
    el.saleStatus.textContent = '';
    try {
      const data = await api('POST', '', { action: 'sale', clientRef, ...sale });
      if (sale.iceQty) rememberPrice('ice', sale.iceUnit);
      if (sale.waterQty) rememberPrice('water', sale.waterUnit);
      showDone(sale, data);
    } catch (error) {
      if (error.status === 401) {
        window.alert(`${error.message} A venda não foi registrada.`);
        logout();
        return;
      }
      el.saleStatus.textContent = `${error.message} A venda ainda não foi registrada.`;
    } finally {
      submitting = false;
      el.nextButton.disabled = false;
      el.nextButton.textContent = step === 3 ? 'Registrar venda' : 'Continuar';
    }
  });

  function showDone(sale, data) {
    fillReview(el.doneReview, sale, [['Total', money.format(data.sale.total)]]);
    el.doneSheet.textContent = data.sale.sheetStatus === 'synced'
      ? `Já está na planilha (${data.sale.sheetTab || 'aba do mês'}).`
      : 'Venda salva. A planilha será atualizada pelo administrador.';
    renderToday(data.today);
    show(screens[4]);
    el.doneHeading.focus();
  }

  el.newSaleButton.addEventListener('click', () => {
    resetSale();
    show(screens[3]);
    goStep(1);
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
      el.todaySummary.textContent = error.offline ? 'Sem internet no momento' : error.message;
    }
  }

  boot();
})();
