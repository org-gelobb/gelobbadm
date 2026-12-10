// Notas Fiscais > Emitidas: integração com a Brasil NFe pelo servidor (api/fiscal.js).
// O token da Brasil NFe fica só no Vercel; o navegador só envia a sessão Google do painel.
(() => {
  const $ = id => document.getElementById(id);
  const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const page = $('invoiceIssuedPage');
  if (!page || !window.gelobbPanel) return;

  const el = {
    env: $('fiscalEnvironment'),
    sefaz: $('fiscalSefaz'),
    summary: $('fiscalSummary'),
    month: $('fiscalMonth'),
    refresh: $('fiscalRefresh'),
    sefazButton: $('fiscalSefazButton'),
    newButton: $('fiscalNewButton'),
    status: $('fiscalStatus'),
    body: $('fiscalBody'),
    form: $('fiscalForm'),
    formStatus: $('fiscalFormStatus'),
    formCancel: $('fiscalFormCancel'),
    submit: $('fiscalSubmit'),
    model: $('fiscalModel'),
    presence: $('fiscalPresence'),
    operation: $('fiscalOperation'),
    freight: $('fiscalFreight'),
    freightValue: $('fiscalFreightValue'),
    customerHint: $('fiscalCustomerHint'),
    customerSearch: $('fiscalCustomerSearch'),
    customerSearchButton: $('fiscalCustomerSearchButton'),
    customerResults: $('fiscalCustomerResults'),
    document: $('fiscalCustomerDocument'),
    name: $('fiscalCustomerName'),
    ieIndicator: $('fiscalCustomerIeIndicator'),
    ie: $('fiscalCustomerIe'),
    email: $('fiscalCustomerEmail'),
    phone: $('fiscalCustomerPhone'),
    finalConsumer: $('fiscalFinalConsumer'),
    cep: $('fiscalCep'),
    cepButton: $('fiscalCepButton'),
    street: $('fiscalStreet'),
    number: $('fiscalNumber'),
    complement: $('fiscalComplement'),
    district: $('fiscalDistrict'),
    city: $('fiscalCity'),
    cityCode: $('fiscalCityCode'),
    uf: $('fiscalUf'),
    productSearch: $('fiscalProductSearch'),
    productSearchButton: $('fiscalProductSearchButton'),
    addItem: $('fiscalAddItemButton'),
    productResults: $('fiscalProductResults'),
    taxNotice: $('fiscalTaxNotice'),
    items: $('fiscalItems'),
    payment: $('fiscalPayment'),
    total: $('fiscalTotal'),
    notes: $('fiscalNotes'),
    cancelForm: $('fiscalCancelForm'),
    cancelInfo: $('fiscalCancelInfo'),
    cancelReason: $('fiscalCancelReason'),
    cancelStatus: $('fiscalCancelStatus'),
    cancelClose: $('fiscalCancelClose'),
    cancelSubmit: $('fiscalCancelSubmit')
  };

  const modelNames = { 55: 'NF-e', 65: 'NFC-e', 57: 'CT-e', 58: 'MDF-e', 10: 'NFS-e' };
  const statusInfo = { 1: ['Autorizada', ''], 2: ['Cancelada', 'ended'], 3: ['Denegada', 'ended'] };
  let config = null;
  let notes = [];
  let taxes = [];
  let taxesModel = null;
  let internalId = null;
  let cancelling = null;
  let loadedOnce = false;

  // ---------- Comunicação ----------
  async function request(method, query, payload, binary) {
    const token = await window.gelobbPanel.accessToken();
    const response = await fetch(`/api/fiscal${query || ''}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
      body: payload ? JSON.stringify(payload) : undefined,
      credentials: 'same-origin',
      cache: 'no-store'
    });
    if (response.status === 401) {
      await window.gelobbPanel.endSession('Sua sessão expirou. Entre novamente.');
      throw new Error('Sua sessão expirou. Entre novamente.');
    }
    if (binary && response.ok) return response.blob();
    let result = {};
    try {
      result = await response.json();
    } catch {
      result = {};
    }
    if (!response.ok) throw new Error(result.error || 'Não foi possível concluir a operação.');
    return result;
  }

  function say(element, message, tone) {
    element.textContent = message || '';
    element.style.color = tone === 'ok' ? '#1f7a4f' : tone === 'error' ? '#b42318' : '';
  }

  function newId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    const bytes = window.crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  function formatDocument(value) {
    const d = String(value || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
    if (d.length === 11) return d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
    if (d.length === 14) return d.replace(/^(\w{2})(\w{3})(\w{3})(\w{4})(\d{2})$/, '$1.$2.$3/$4-$5');
    return d;
  }

  function formatDateTime(value) {
    const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/);
    if (!match) return '—';
    return `${match[3]}/${match[2]}/${match[1]}${match[4] ? ` ${match[4]}:${match[5]}` : ''}`;
  }

  function parseDecimal(value) {
    const raw = String(value || '').trim();
    if (!raw) return NaN;
    // Aceita 1.234,56 e 1234.56
    const normalized = raw.includes(',') ? raw.replace(/\./g, '').replace(',', '.') : raw;
    return Number(normalized);
  }

  // ---------- Configuração e status ----------
  async function loadConfig() {
    if (config) return config;
    config = await request('GET', '?view=config');
    if (!config.configured) {
      el.env.className = 'fiscal-env warning';
      el.env.textContent = 'A integração com a Brasil NFe ainda não foi configurada: cadastre BRASILNFE_TOKEN nas variáveis do Vercel e faça um novo deploy.';
    } else if (config.environment === 1) {
      el.env.className = 'fiscal-env production';
      el.env.textContent = 'Brasil NFe conectada · Produção: as notas emitidas aqui têm valor fiscal.';
    } else {
      el.env.className = 'fiscal-env ok';
      el.env.textContent = 'Brasil NFe conectada · Homologação: notas de teste, sem valor fiscal.';
    }
    el.newButton.disabled = !config.configured;
    el.sefazButton.disabled = !config.configured;
    el.refresh.disabled = !config.configured;
    el.payment.replaceChildren(...config.paymentMethods.map(item => new Option(item.label, item.code)));
    el.payment.value = '01';
    el.submit.textContent = config.environment === 1 ? 'Emitir nota (produção)' : 'Emitir nota de teste (homologação)';
    return config;
  }

  async function loadSefaz() {
    el.sefaz.hidden = false;
    el.sefaz.textContent = 'Consultando a SEFAZ…';
    el.sefazButton.disabled = true;
    try {
      const result = await request('GET', '?view=sefaz');
      el.sefaz.replaceChildren(...result.services.map(service => {
        const item = document.createElement('span');
        item.className = `contract-status ${service.ok ? '' : 'ended'}`.trim();
        item.textContent = `${modelNames[service.model]}: ${service.message}${service.state ? ` (${service.state})` : ''}`;
        return item;
      }));
    } catch (error) {
      el.sefaz.textContent = error.message;
    } finally {
      el.sefazButton.disabled = false;
    }
  }

  // ---------- Lista de notas ----------
  async function loadNotes() {
    const month = el.month.value;
    if (!/^\d{4}-\d{2}$/.test(month) || !config || !config.configured) return;
    say(el.status, '');
    el.summary.textContent = 'Carregando…';
    el.refresh.disabled = true;
    try {
      const result = await request('GET', `?view=notes&month=${encodeURIComponent(month)}`);
      notes = result.notes;
      const authorized = notes.filter(note => note.status === 1).length;
      el.summary.textContent = notes.length
        ? `${notes.length} ${notes.length === 1 ? 'nota' : 'notas'} · ${authorized} ${authorized === 1 ? 'autorizada' : 'autorizadas'} · ${money.format(result.total)} · ${result.environmentLabel}`
        : `Nenhuma nota emitida neste mês (${result.environmentLabel}).`;
      renderNotes();
    } catch (error) {
      notes = [];
      el.summary.textContent = '—';
      renderNotes(error.message);
    } finally {
      el.refresh.disabled = false;
    }
  }

  function cell(row, value, className) {
    const td = document.createElement('td');
    td.textContent = value;
    if (className) td.className = className;
    row.append(td);
    return td;
  }

  function actionButton(label, action, key, danger) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = danger ? 'contract-end-button' : 'contract-edit-button';
    button.dataset.fiscalAction = action;
    button.dataset.key = key;
    button.textContent = label;
    return button;
  }

  function renderNotes(errorMessage) {
    el.body.replaceChildren();
    if (errorMessage || !notes.length) {
      const row = document.createElement('tr');
      cell(row, errorMessage || 'Nenhuma nota emitida neste mês.', 'empty-row').colSpan = 6;
      el.body.append(row);
      return;
    }
    notes.forEach(note => {
      const row = document.createElement('tr');
      const dateCell = cell(row, formatDateTime(note.issuedAt).slice(0, 10));
      dateCell.title = formatDateTime(note.issuedAt);
      const numberCell = cell(row, `${modelNames[note.model] || 'Doc.'} ${note.number ?? '—'}`);
      numberCell.title = `${note.series !== '' ? `Série ${note.series} · ` : ''}Chave ${note.key}`;
      cell(row, note.customerName ? `${note.customerName}${note.customerDocument ? ` · ${formatDocument(note.customerDocument)}` : ''}` : 'Consumidor não identificado', 'sales-address');
      cell(row, money.format(note.value), 'sales-number');
      const statusCell = document.createElement('td');
      const badge = document.createElement('span');
      const [label, tone] = statusInfo[note.status] || ['Em processamento', 'suspended'];
      badge.className = `contract-status ${tone}`.trim();
      badge.textContent = label;
      statusCell.append(badge);
      row.append(statusCell);
      const actions = document.createElement('td');
      actions.className = 'sales-actions';
      if (note.key) {
        actions.append(actionButton('DANFE', 'pdf', note.key), actionButton('XML', 'xml', note.key));
        if (note.status === 1) actions.append(actionButton('Cancelar', 'cancel', note.key, true));
      }
      row.append(actions);
      el.body.append(row);
    });
  }

  async function download(key, type, button) {
    if (button) button.disabled = true;
    say(el.status, type === 'xml' ? 'Baixando o XML…' : 'Gerando o DANFE…');
    try {
      const blob = await request('GET', `?view=file&key=${encodeURIComponent(key)}&type=${type}`, null, true);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${key}.${type === 'xml' ? 'xml' : 'pdf'}`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      say(el.status, '');
    } catch (error) {
      say(el.status, error.message, 'error');
    } finally {
      if (button) button.disabled = false;
    }
  }

  // ---------- Cancelamento ----------
  function openCancel(note) {
    closeForm();
    cancelling = note;
    el.cancelInfo.textContent = `${modelNames[note.model] || 'Nota'} ${note.number ?? ''} de ${formatDateTime(note.issuedAt)} · ${money.format(note.value)}. A SEFAZ aceita o cancelamento em até 24 horas para NF-e e 30 minutos para NFC-e.`;
    el.cancelReason.value = '';
    say(el.cancelStatus, '');
    el.cancelForm.hidden = false;
    el.cancelForm.scrollIntoView({ block: 'nearest' });
    el.cancelReason.focus();
  }

  function closeCancel() {
    cancelling = null;
    el.cancelForm.hidden = true;
  }

  async function submitCancel(event) {
    event.preventDefault();
    if (!cancelling) return;
    const reason = el.cancelReason.value.trim();
    if (reason.length < 15) {
      say(el.cancelStatus, 'Escreva o motivo com pelo menos 15 caracteres.', 'error');
      el.cancelReason.focus();
      return;
    }
    el.cancelSubmit.disabled = true;
    say(el.cancelStatus, 'Enviando o cancelamento para a SEFAZ…');
    try {
      const { result } = await request('POST', '', { action: 'cancel', key: cancelling.key, reason });
      if (result.ok) {
        closeCancel();
        say(el.status, `Nota cancelada. ${result.message}`, 'ok');
        loadNotes();
      } else {
        say(el.cancelStatus, [result.message, ...result.errors.slice(1)].join(' · '), result.pending ? '' : 'error');
      }
    } catch (error) {
      say(el.cancelStatus, error.message, 'error');
    } finally {
      el.cancelSubmit.disabled = false;
    }
  }

  // ---------- Formulário de emissão ----------
  function isNfce() {
    return el.model.value === '65';
  }

  function syncModel() {
    const nfce = isNfce();
    el.customerHint.textContent = nfce ? 'opcional na NFC-e' : 'obrigatório na NF-e';
    el.finalConsumer.disabled = nfce;
    if (nfce) el.finalConsumer.checked = true;
    const delivery = el.presence.querySelector('option[value="4"]');
    delivery.disabled = !nfce;
    if (!nfce && el.presence.value === '4') el.presence.value = '9';
    syncIe();
    loadTaxes();
  }

  function syncIe() {
    el.ie.disabled = el.ieIndicator.value !== '1';
    if (el.ie.disabled) el.ie.value = '';
  }

  async function loadTaxes() {
    const model = isNfce() ? 65 : 55;
    if (taxesModel === model) return;
    taxesModel = model;
    taxes = [];
    el.taxNotice.textContent = 'Carregando as tributações cadastradas…';
    try {
      const result = await request('GET', `?view=taxes&model=${model}`);
      if (taxesModel !== model) return;
      taxes = result.taxes;
      el.taxNotice.textContent = taxes.length
        ? 'Cada produto usa uma tributação cadastrada na Brasil NFe (Cadastros > Tributação): CFOP, CST e alíquotas saem dela.'
        : `Nenhuma tributação de ${modelNames[model]} cadastrada na Brasil NFe. Cadastre em Cadastros > Tributação no painel da Brasil NFe para poder emitir.`;
    } catch (error) {
      taxesModel = null;
      el.taxNotice.textContent = `Não consegui carregar as tributações: ${error.message}`;
    }
    el.items.querySelectorAll('select[data-field="taxCode"]').forEach(fillTaxSelect);
  }

  function fillTaxSelect(select) {
    const current = select.value || select.dataset.preferred || '';
    select.replaceChildren(new Option(taxes.length ? 'Escolha…' : 'Nenhuma cadastrada', ''));
    taxes.forEach(tax => select.append(new Option(`${tax.cfop ? `${tax.cfop} · ` : ''}${tax.description || tax.code}`, tax.code)));
    if (taxes.some(tax => tax.code === current)) select.value = current;
    else if (taxes.length === 1) select.value = taxes[0].code;
  }

  function itemField(row, label, field, attrs, wide) {
    const wrapper = document.createElement('label');
    wrapper.className = `contract-field${wide ? ' fiscal-span-2' : ''}`;
    wrapper.textContent = label;
    const input = field === 'taxCode' ? document.createElement('select') : document.createElement('input');
    input.dataset.field = field;
    Object.entries(attrs || {}).forEach(([key, value]) => input.setAttribute(key, value));
    wrapper.append(input);
    row.append(wrapper);
    return input;
  }

  function addItem(product) {
    const row = document.createElement('div');
    row.className = 'fiscal-item';
    const index = el.items.children.length + 1;
    const heading = document.createElement('div');
    heading.className = 'fiscal-item-heading';
    const title = document.createElement('strong');
    title.textContent = `Item ${index}`;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'contract-end-button';
    remove.textContent = 'Remover';
    remove.addEventListener('click', () => {
      row.remove();
      renumberItems();
      updateTotal();
    });
    const lineTotal = document.createElement('span');
    lineTotal.className = 'fiscal-item-total sales-number';
    lineTotal.dataset.lineTotal = '';
    heading.append(title, lineTotal, remove);
    row.append(heading);
    const grid = document.createElement('div');
    grid.className = 'contract-form-grid fiscal-grid-4';
    itemField(grid, 'Código', 'code', { type: 'text', maxlength: '60' }).value = product ? product.code : '';
    itemField(grid, 'Descrição', 'description', { type: 'text', maxlength: '120', required: '' }, true).value = product ? product.description : '';
    itemField(grid, 'NCM', 'ncm', { type: 'text', inputmode: 'numeric', maxlength: '10', required: '' }).value = product ? product.ncm : '';
    itemField(grid, 'Unidade', 'unit', { type: 'text', maxlength: '6' }).value = product ? product.unit : 'UN';
    // Quantidade e valor unitário ficam em branco: são informados a cada nota.
    itemField(grid, 'Quantidade', 'quantity', { type: 'text', inputmode: 'decimal', required: '', placeholder: 'Informe' }).value = '';
    itemField(grid, 'Valor unitário (R$)', 'unitPrice', { type: 'text', inputmode: 'decimal', required: '', placeholder: 'Informe' }).value = '';
    const tax = itemField(grid, 'Tributação', 'taxCode', {}, true);
    fillTaxSelect(tax);
    row.append(grid);
    row.addEventListener('input', updateTotal);
    el.items.append(row);
    updateTotal();
    const focusField = product ? row.querySelector('[data-field="quantity"]') : row.querySelector('[data-field="description"]');
    focusField.focus();
    focusField.select && focusField.select();
  }

  function renumberItems() {
    Array.from(el.items.children).forEach((row, i) => {
      row.querySelector('.fiscal-item-heading strong').textContent = `Item ${i + 1}`;
    });
  }

  function readItems() {
    return Array.from(el.items.children).map(row => {
      const value = field => row.querySelector(`[data-field="${field}"]`).value;
      return {
        row,
        code: value('code').trim(),
        description: value('description').trim(),
        ncm: value('ncm').replace(/\D/g, ''),
        unit: value('unit').trim(),
        quantity: parseDecimal(value('quantity')),
        unitPrice: parseDecimal(value('unitPrice')),
        taxCode: value('taxCode')
      };
    });
  }

  function updateTotal() {
    let total = 0;
    readItems().forEach(item => {
      const line = Number.isFinite(item.quantity) && Number.isFinite(item.unitPrice) ? Math.round(item.quantity * item.unitPrice * 100) / 100 : 0;
      total += line;
      item.row.querySelector('[data-line-total]').textContent = line ? money.format(line) : '';
    });
    const freightValue = parseDecimal(el.freightValue.value);
    if (Number.isFinite(freightValue) && freightValue > 0) total += Math.round(freightValue * 100) / 100;
    el.total.textContent = money.format(Math.round(total * 100) / 100);
  }

  function clearCustomer() {
    [el.customerSearch, el.document, el.name, el.ie, el.email, el.phone, el.cep, el.street, el.number, el.complement, el.district, el.city, el.cityCode, el.uf]
      .forEach(input => { input.value = ''; });
    el.ieIndicator.value = '9';
    el.customerResults.hidden = true;
    el.customerResults.replaceChildren();
  }

  function fillAddress(address) {
    if (!address) return;
    if (address.cep) el.cep.value = address.cep.replace(/^(\d{5})(\d{3})$/, '$1-$2');
    if (address.street) el.street.value = address.street;
    if (address.number) el.number.value = address.number;
    if (address.complement) el.complement.value = address.complement;
    if (address.district) el.district.value = address.district;
    if (address.city) el.city.value = address.city;
    if (address.cityCode) el.cityCode.value = address.cityCode;
    if (address.uf) el.uf.value = address.uf;
  }

  function fillCustomer(customer) {
    el.document.value = formatDocument(customer.document);
    el.name.value = customer.name;
    if (customer.ieIndicator) el.ieIndicator.value = String(customer.ieIndicator);
    else el.ieIndicator.value = customer.ie && customer.ie !== 'ISENTO' ? '1' : '9';
    syncIe();
    if (el.ieIndicator.value === '1') el.ie.value = customer.ie;
    el.email.value = customer.email;
    el.phone.value = customer.phone;
    fillAddress(customer.address);
    if (el.ieIndicator.value !== '9') el.finalConsumer.checked = false;
    el.customerResults.hidden = true;
  }

  function renderResults(container, list, describe, onPick, emptyText) {
    container.replaceChildren();
    container.hidden = false;
    if (!list.length) {
      const empty = document.createElement('p');
      empty.className = 'account-notice';
      empty.textContent = emptyText;
      container.append(empty);
      return;
    }
    list.forEach(item => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'fiscal-result';
      const [title, detail] = describe(item);
      const strong = document.createElement('strong');
      strong.textContent = title;
      const small = document.createElement('small');
      small.textContent = detail;
      button.append(strong, small);
      button.addEventListener('click', () => onPick(item));
      container.append(button);
    });
  }

  function describeCustomer(c) {
    return [
      c.name || c.tradeName || formatDocument(c.document),
      [formatDocument(c.document), c.tradeName && c.tradeName !== c.name ? c.tradeName : '', c.address.city && `${c.address.city}/${c.address.uf}`, c.status, c.source === 'brasilapi' ? 'Receita Federal' : ''].filter(Boolean).join(' · ')
    ];
  }

  // ---------- Sugestões de cliente enquanto digita ----------
  let suggestTimer = null;
  let suggestSeq = 0;
  let suggestSource = null;
  let activeSuggestion = -1;

  function customerTermFrom(input) {
    const value = input.value.trim();
    if (input === el.document) {
      const onlyDigits = value.replace(/\D/g, '');
      return onlyDigits.length >= 3 ? onlyDigits : '';
    }
    const onlyDigits = value.replace(/\D/g, '');
    if (/^[\d./\s-]+$/.test(value)) return onlyDigits.length >= 3 ? onlyDigits : '';
    return value.length >= 3 ? value : '';
  }

  function hideSuggestions() {
    clearTimeout(suggestTimer);
    suggestSeq += 1;
    activeSuggestion = -1;
    el.customerResults.hidden = true;
    el.customerResults.replaceChildren();
  }

  function highlightSuggestion(index) {
    const buttons = [...el.customerResults.querySelectorAll('.fiscal-result')];
    if (!buttons.length) return;
    activeSuggestion = (index + buttons.length) % buttons.length;
    buttons.forEach((button, i) => button.classList.toggle('active', i === activeSuggestion));
    buttons[activeSuggestion].scrollIntoView({ block: 'nearest' });
  }

  function pickCustomer(customer) {
    fillCustomer(customer);
    hideSuggestions();
    say(el.formStatus, '');
  }

  async function suggestCustomers(input) {
    const term = customerTermFrom(input);
    if (!term) { hideSuggestions(); return; }
    const seq = ++suggestSeq;
    suggestSource = input;
    try {
      const result = await request('GET', `?view=customers&suggest=1&q=${encodeURIComponent(term)}`);
      if (seq !== suggestSeq || document.activeElement !== input) return;
      activeSuggestion = -1;
      if (!result.customers.length) {
        el.customerResults.replaceChildren();
        el.customerResults.hidden = true;
        return;
      }
      renderResults(el.customerResults, result.customers, describeCustomer, pickCustomer, '');
    } catch {
      // Falha na sugestão não atrapalha a digitação; o botão Buscar mostra o erro.
    }
  }

  function bindCustomerSuggestions(input) {
    input.addEventListener('input', () => {
      clearTimeout(suggestTimer);
      suggestTimer = setTimeout(() => suggestCustomers(input), 300);
    });
    input.addEventListener('keydown', event => {
      const open = !el.customerResults.hidden && suggestSource === input && el.customerResults.querySelector('.fiscal-result');
      if (event.key === 'ArrowDown' && open) { event.preventDefault(); highlightSuggestion(activeSuggestion + 1); }
      else if (event.key === 'ArrowUp' && open) { event.preventDefault(); highlightSuggestion(activeSuggestion - 1); }
      else if (event.key === 'Escape' && open) { event.preventDefault(); hideSuggestions(); }
      else if (event.key === 'Enter') {
        if (open && activeSuggestion >= 0) {
          event.preventDefault();
          el.customerResults.querySelectorAll('.fiscal-result')[activeSuggestion].click();
        } else if (input === el.customerSearch) {
          event.preventDefault();
          searchCustomers();
        }
      }
    });
    input.addEventListener('blur', () => {
      // Espera o clique na sugestão acontecer antes de fechar a lista.
      setTimeout(() => {
        if (suggestSource === input && !el.customerResults.contains(document.activeElement) && document.activeElement !== input) hideSuggestions();
      }, 200);
    });
  }

  async function searchCustomers() {
    const term = el.customerSearch.value.trim();
    if (term.length < 3) {
      say(el.formStatus, 'Digite pelo menos 3 letras ou o CPF/CNPJ para buscar o cliente.', 'error');
      return;
    }
    clearTimeout(suggestTimer);
    const seq = ++suggestSeq;
    suggestSource = el.customerSearch;
    el.customerSearchButton.disabled = true;
    say(el.formStatus, 'Buscando cliente…');
    try {
      const result = await request('GET', `?view=customers&q=${encodeURIComponent(term)}`);
      if (seq !== suggestSeq) return;
      say(el.formStatus, '');
      activeSuggestion = -1;
      renderResults(el.customerResults, result.customers, describeCustomer,
        pickCustomer, 'Nenhum cliente encontrado. Preencha os dados abaixo.');
    } catch (error) {
      say(el.formStatus, error.message, 'error');
    } finally {
      el.customerSearchButton.disabled = false;
    }
  }

  async function searchCep() {
    const cep = el.cep.value.replace(/\D/g, '');
    if (cep.length !== 8) {
      say(el.formStatus, 'Digite o CEP com 8 números.', 'error');
      el.cep.focus();
      return;
    }
    el.cepButton.disabled = true;
    try {
      const result = await request('GET', `?view=cep&cep=${cep}`);
      fillAddress(result.address);
      say(el.formStatus, '');
      el.number.focus();
    } catch (error) {
      say(el.formStatus, error.message, 'error');
    } finally {
      el.cepButton.disabled = false;
    }
  }

  async function searchProducts() {
    el.productSearchButton.disabled = true;
    say(el.formStatus, 'Buscando produtos…');
    try {
      const result = await request('GET', `?view=products&q=${encodeURIComponent(el.productSearch.value.trim())}`);
      say(el.formStatus, '');
      renderResults(el.productResults, result.products,
        p => [p.description, [p.code && `Cód. ${p.code}`, p.ncm && `NCM ${p.ncm}`, p.unit, p.price ? money.format(p.price) : ''].filter(Boolean).join(' · ')],
        product => {
          el.productResults.hidden = true;
          addItem(product);
        }, 'Nenhum produto encontrado. Use “Item em branco” para digitar os dados.');
    } catch (error) {
      say(el.formStatus, error.message, 'error');
    } finally {
      el.productSearchButton.disabled = false;
    }
  }

  function openForm() {
    closeCancel();
    if (el.form.hidden) {
      internalId = newId();
      clearCustomer();
      el.items.replaceChildren();
      el.notes.value = '';
      el.freightValue.value = '';
      el.productResults.hidden = true;
      el.productSearch.value = '';
      say(el.formStatus, '');
      updateTotal();
    }
    el.form.hidden = false;
    syncModel();
    el.form.scrollIntoView({ block: 'nearest' });
    el.model.focus();
  }

  function closeForm() {
    el.form.hidden = true;
  }

  function collectInvoice() {
    const items = readItems();
    if (!items.length) return { error: 'Inclua pelo menos um produto.' };
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const label = `Item ${i + 1}`;
      const focus = field => item.row.querySelector(`[data-field="${field}"]`).focus();
      if (!item.description) { focus('description'); return { error: `${label}: informe a descrição.` }; }
      if (!/^\d{8}$/.test(item.ncm)) { focus('ncm'); return { error: `${label}: o NCM deve ter 8 números.` }; }
      if (!(item.quantity > 0)) { focus('quantity'); return { error: `${label}: quantidade inválida.` }; }
      if (!(item.unitPrice > 0)) { focus('unitPrice'); return { error: `${label}: valor unitário inválido.` }; }
      if (!item.taxCode) { focus('taxCode'); return { error: `${label}: escolha a tributação.` }; }
    }
    const freightText = el.freightValue.value.trim();
    const freightValue = freightText ? parseDecimal(freightText) : 0;
    if (!Number.isFinite(freightValue) || freightValue < 0) {
      el.freightValue.focus();
      return { error: 'Valor do frete inválido.' };
    }
    const model = Number(el.model.value);
    if (model === 55 && freightValue > 0 && el.freight.value === '9') {
      el.freight.focus();
      return { error: 'Há valor de frete: escolha no campo Frete quem faz o transporte.' };
    }
    if (model === 55 && !el.document.value.trim()) {
      el.document.focus();
      return { error: 'Na NF-e o CPF ou CNPJ do cliente é obrigatório.' };
    }
    return {
      invoice: {
        action: 'emit',
        internalId,
        model,
        presence: Number(el.presence.value),
        freight: Number(el.freight.value),
        freightValue: Math.round(freightValue * 100) / 100,
        operation: el.operation.value.trim(),
        finalConsumer: el.finalConsumer.checked,
        paymentMethod: el.payment.value,
        notes: el.notes.value.trim(),
        customer: {
          document: el.document.value,
          name: el.name.value.trim(),
          ieIndicator: Number(el.ieIndicator.value),
          ie: el.ie.value,
          email: el.email.value.trim(),
          phone: el.phone.value,
          address: {
            cep: el.cep.value,
            street: el.street.value.trim(),
            number: el.number.value.trim(),
            complement: el.complement.value.trim(),
            district: el.district.value.trim(),
            city: el.city.value.trim(),
            cityCode: el.cityCode.value.trim(),
            uf: el.uf.value.trim().toUpperCase()
          }
        },
        items: items.map(item => ({
          code: item.code,
          description: item.description,
          ncm: item.ncm,
          unit: item.unit,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          taxCode: item.taxCode
        }))
      }
    };
  }

  async function submitForm(event) {
    event.preventDefault();
    const collected = collectInvoice();
    if (collected.error) {
      say(el.formStatus, collected.error, 'error');
      return;
    }
    if (config.environment === 1 && !window.confirm(`Emitir esta nota em PRODUÇÃO, com valor fiscal, no total de ${el.total.textContent}?`)) return;
    el.submit.disabled = true;
    say(el.formStatus, 'Enviando para a SEFAZ… isso pode levar alguns segundos.');
    try {
      const { result } = await request('POST', '', collected.invoice);
      // Resposta definitiva (autorizada ou rejeitada): a próxima tentativa é outra nota.
      internalId = newId();
      if (result.ok) {
        closeForm();
        say(el.status, `${modelNames[collected.invoice.model]} ${result.number ?? ''} autorizada (${result.environment}). Protocolo ${result.protocol || '—'}.`, 'ok');
        const emittedMonth = new Date();
        el.month.value = `${emittedMonth.getFullYear()}-${String(emittedMonth.getMonth() + 1).padStart(2, '0')}`;
        await loadNotes();
        if (result.key) download(result.key, 'pdf');
      } else {
        const details = [...new Set([result.message, ...result.errors, ...result.warnings])].filter(Boolean);
        say(el.formStatus, `Nota não autorizada${result.sefazCode ? ` (${result.sefazCode})` : ''}: ${details.join(' · ')}`, 'error');
      }
    } catch (error) {
      // Sem resposta clara (ex.: tempo esgotado): mantém o mesmo identificador para a Brasil NFe reconhecer a repetição.
      say(el.formStatus, `${error.message} Confira a lista de notas antes de tentar de novo.`, 'error');
    } finally {
      el.submit.disabled = false;
    }
  }

  // ---------- Abertura da aba ----------
  async function open() {
    if (!el.month.value) {
      const today = new Date();
      el.month.value = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
    }
    try {
      await loadConfig();
    } catch (error) {
      config = null;
      el.env.className = 'fiscal-env warning';
      el.env.textContent = error.message;
      return;
    }
    if (!loadedOnce || !notes.length) {
      loadedOnce = true;
      loadNotes();
    }
  }

  document.addEventListener('gelobb:invoice-tab', event => {
    if (event.detail && event.detail.view === 'issued') open();
  });

  el.refresh.addEventListener('click', loadNotes);
  el.month.addEventListener('change', loadNotes);
  el.sefazButton.addEventListener('click', loadSefaz);
  el.newButton.addEventListener('click', openForm);
  el.formCancel.addEventListener('click', closeForm);
  el.form.addEventListener('submit', submitForm);
  el.model.addEventListener('change', syncModel);
  el.ieIndicator.addEventListener('change', () => {
    syncIe();
    if (el.ieIndicator.value !== '9' && !isNfce()) el.finalConsumer.checked = false;
  });
  el.customerSearchButton.addEventListener('click', searchCustomers);
  [el.customerSearch, el.document, el.name].forEach(bindCustomerSuggestions);
  el.customerResults.addEventListener('mousedown', event => event.preventDefault());
  el.cepButton.addEventListener('click', searchCep);
  el.cep.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); searchCep(); }
  });
  el.productSearchButton.addEventListener('click', searchProducts);
  el.productSearch.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); searchProducts(); }
  });
  el.addItem.addEventListener('click', () => addItem(null));
  el.freightValue.addEventListener('input', updateTotal);
  el.cancelForm.addEventListener('submit', submitCancel);
  el.cancelClose.addEventListener('click', closeCancel);
  el.body.addEventListener('click', event => {
    const button = event.target.closest('button[data-fiscal-action]');
    if (!button) return;
    const note = notes.find(item => item.key === button.dataset.key);
    if (!note) return;
    if (button.dataset.fiscalAction === 'cancel') openCancel(note);
    else download(note.key, button.dataset.fiscalAction, button);
  });
})();
