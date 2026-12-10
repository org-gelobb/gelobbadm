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
    customerSelect: $('fiscalCustomerSelect'),
    customerNew: $('fiscalCustomerNewButton'),
    customerSyncIe: $('fiscalCustomerSyncIeButton'),
    customerNotice: $('fiscalCustomerNotice'),
    customerSaveRow: $('fiscalCustomerSaveRow'),
    customerSave: $('fiscalCustomerSaveButton'),
    customerCancelNew: $('fiscalCustomerCancelNew'),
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
    dueDateField: $('fiscalDueDateField'),
    dueDate: $('fiscalDueDate'),
    total: $('fiscalTotal'),
    notes: $('fiscalNotes'),
    correctionForm: $('fiscalCorrectionForm'),
    correctionInfo: $('fiscalCorrectionInfo'),
    correctionHistory: $('fiscalCorrectionHistory'),
    correctionText: $('fiscalCorrectionText'),
    correctionCount: $('fiscalCorrectionCount'),
    correctionStatus: $('fiscalCorrectionStatus'),
    correctionClose: $('fiscalCorrectionClose'),
    correctionCopy: $('fiscalCorrectionCopy'),
    correctionSubmit: $('fiscalCorrectionSubmit'),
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
  let emitterUf = '';
  let internalId = null;
  let cancelling = null;
  let correcting = null;
  let corrections = [];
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
      // Botões num grupo dentro da célula, para a célula continuar sendo célula de tabela.
      const actionsCell = document.createElement('td');
      actionsCell.className = 'sales-actions';
      const actions = document.createElement('div');
      actions.className = 'sales-actions-group';
      if (note.key) {
        actions.append(actionButton('DANFE', 'pdf', note.key), actionButton('XML', 'xml', note.key));
        // CC-e só existe para NF-e (modelo 55).
        if (note.status === 1 && Number(note.model) === 55) actions.append(actionButton('Carta de correção', 'correction', note.key));
        if (note.status === 1) actions.append(actionButton('Cancelar', 'cancel', note.key, true));
      }
      actionsCell.append(actions);
      row.append(actionsCell);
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

  // ---------- Carta de correção (CC-e) ----------
  function correctionLength() {
    return el.correctionText.value.replace(/\s+/g, ' ').trim().length;
  }

  function syncCorrectionCount() {
    const length = correctionLength();
    el.correctionCount.textContent = `${length} / 1000${length && length < 15 ? ' · mínimo 15' : ''}`;
  }

  function renderCorrections(message) {
    el.correctionHistory.replaceChildren();
    if (message) {
      const p = document.createElement('p');
      p.className = 'account-notice';
      p.textContent = message;
      el.correctionHistory.append(p);
      return;
    }
    el.correctionCopy.hidden = !corrections.some(item => item.text);
    if (!corrections.length) {
      const p = document.createElement('p');
      p.className = 'account-notice';
      p.textContent = 'Esta nota ainda não tem carta de correção.';
      el.correctionHistory.append(p);
      return;
    }
    const list = document.createElement('ul');
    list.className = 'fiscal-correction-history';
    corrections.forEach((item, index) => {
      const li = document.createElement('li');
      const meta = document.createElement('span');
      meta.className = 'meta';
      meta.textContent = `${item.sequence ? `${item.sequence}ª carta` : 'Carta'}${item.at ? ` · ${formatDateTime(item.at)}` : ''}${item.protocol ? ` · protocolo ${item.protocol}` : ''}${index === 0 ? ' · em vigor' : ' · substituída'}`;
      const text = document.createElement('span');
      text.className = 'text';
      text.textContent = item.text || '(texto não disponível)';
      li.append(meta, text);
      if (item.protocol) {
        const group = document.createElement('div');
        group.className = 'sales-actions-group';
        [['PDF', 'pdf'], ['XML', 'xml']].forEach(([label, type]) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'contract-edit-button';
          button.textContent = label;
          button.addEventListener('click', () => downloadCorrection(item, type, button));
          group.append(button);
        });
        li.append(group);
      }
      list.append(li);
    });
    el.correctionHistory.append(list);
  }

  async function loadCorrections(note) {
    corrections = [];
    renderCorrections('Buscando as cartas de correção desta nota…');
    try {
      const result = await request('GET', `?view=corrections&key=${encodeURIComponent(note.key)}`);
      if (correcting !== note) return;
      corrections = Array.isArray(result.corrections) ? result.corrections : [];
      renderCorrections();
    } catch (error) {
      if (correcting === note) renderCorrections(`Não consegui ler as cartas anteriores: ${error.message}`);
    }
  }

  function openCorrection(note) {
    closeForm();
    closeCancel();
    correcting = note;
    el.correctionInfo.textContent = `${modelNames[note.model] || 'Nota'} ${note.number ?? ''} de ${formatDateTime(note.issuedAt)} · ${note.customerName || 'sem destinatário'} · ${money.format(note.value)}.`;
    el.correctionText.value = '';
    el.correctionCopy.hidden = true;
    syncCorrectionCount();
    say(el.correctionStatus, '');
    el.correctionForm.hidden = false;
    el.correctionForm.scrollIntoView({ block: 'nearest' });
    el.correctionText.focus();
    loadCorrections(note);
  }

  function closeCorrection() {
    correcting = null;
    el.correctionForm.hidden = true;
  }

  async function downloadCorrection(item, type, button) {
    if (!correcting) return;
    button.disabled = true;
    say(el.correctionStatus, type === 'xml' ? 'Baixando o XML da carta…' : 'Gerando o PDF da carta…');
    try {
      const blob = await request('GET', `?view=correctionFile&key=${encodeURIComponent(correcting.key)}&protocol=${encodeURIComponent(item.protocol)}&type=${type}`, null, true);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `CCe-${correcting.number ?? correcting.key}-${item.sequence || item.protocol}.${type}`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      say(el.correctionStatus, '');
    } catch (error) {
      say(el.correctionStatus, error.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function submitCorrection(event) {
    event.preventDefault();
    if (!correcting) return;
    const text = el.correctionText.value.replace(/\s+/g, ' ').trim();
    if (text.length < 15) {
      say(el.correctionStatus, 'Escreva a correção com pelo menos 15 caracteres.', 'error');
      el.correctionText.focus();
      return;
    }
    const replaces = corrections.length
      ? ` Ela substitui a ${corrections[0].sequence ? `${corrections[0].sequence}ª ` : ''}carta enviada antes: confira se o texto repete todas as correções.`
      : '';
    if (!window.confirm(`Enviar a carta de correção da ${modelNames[correcting.model] || 'nota'} ${correcting.number ?? ''} à SEFAZ?${replaces}`)) return;
    el.correctionSubmit.disabled = true;
    say(el.correctionStatus, 'Enviando a carta de correção para a SEFAZ…');
    try {
      const note = correcting;
      const result = await request('POST', '', { action: 'correct', key: note.key, text });
      if (correcting !== note) return;
      corrections = [result.correction, ...corrections.filter(item => item.protocol !== result.correction.protocol)];
      el.correctionText.value = '';
      syncCorrectionCount();
      renderCorrections();
      say(el.correctionStatus, `Carta de correção registrada${result.correction.protocol ? ` (protocolo ${result.correction.protocol})` : ''}.`, 'ok');
    } catch (error) {
      say(el.correctionStatus, error.message, 'error');
    } finally {
      el.correctionSubmit.disabled = false;
    }
  }

  // ---------- Cancelamento ----------
  function openCancel(note) {
    closeForm();
    closeCorrection();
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
      emitterUf = result.emitterUf || emitterUf;
      el.taxNotice.textContent = taxes.length
        ? 'Cada produto usa uma tributação cadastrada na Brasil NFe (Cadastros > Tributação): CFOP, CST e alíquotas saem dela.'
        : `Nenhuma tributação de ${modelNames[model]} cadastrada na Brasil NFe. Cadastre em Cadastros > Tributação no painel da Brasil NFe para poder emitir.`;
    } catch (error) {
      taxesModel = null;
      el.taxNotice.textContent = `Não consegui carregar as tributações: ${error.message}`;
    }
    el.items.querySelectorAll('select[data-field="taxCode"]').forEach(fillTaxSelect);
  }

  // Tributação automática pelo destino: mesma UF da empresa → CFOP 5xxx; outra UF → 6xxx
  // (6107/6108 para não contribuinte, os demais para contribuinte). Escolha manual do item é mantida.
  function suggestedTax() {
    if (!taxes.length) return null;
    if (taxes.length === 1) return taxes[0];
    const customerUf = el.uf.value.trim().toUpperCase();
    const interstate = !isNfce() && Boolean(emitterUf) && /^[A-Z]{2}$/.test(customerUf) && customerUf !== emitterUf;
    const first = interstate ? '6' : '5';
    const sameScope = taxes.filter(tax => String(tax.cfop || '').startsWith(first));
    if (!sameScope.length) return null;
    if (!interstate) return sameScope[0];
    const nonContributor = el.ieIndicator.value !== '1';
    const isNonContributorCfop = tax => /^610[78]$/.test(String(tax.cfop));
    return sameScope.find(tax => isNonContributorCfop(tax) === nonContributor) || sameScope[0];
  }

  function applyAutoTax() {
    const tax = suggestedTax();
    el.items.querySelectorAll('select[data-field="taxCode"]').forEach(select => {
      if (select.dataset.manual === '1') return;
      select.value = tax ? tax.code : '';
    });
  }

  function fillTaxSelect(select) {
    const current = select.dataset.manual === '1' ? select.value : '';
    select.replaceChildren(new Option(taxes.length ? 'Escolha…' : 'Nenhuma cadastrada', ''));
    taxes.forEach(tax => select.append(new Option(`${tax.cfop ? `${tax.cfop} · ` : ''}${tax.description || tax.code}`, tax.code)));
    if (current && taxes.some(tax => tax.code === current)) {
      select.value = current;
      return;
    }
    select.dataset.manual = '';
    const tax = suggestedTax();
    select.value = tax ? tax.code : '';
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
    tax.addEventListener('change', () => { tax.dataset.manual = tax.value ? '1' : ''; });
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
    [el.document, el.name, el.ie, el.email, el.phone, el.cep, el.street, el.number, el.complement, el.district, el.city, el.cityCode, el.uf]
      .forEach(input => { input.value = ''; });
    el.ieIndicator.value = '9';
    syncIe();
    applyAutoTax();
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
    applyAutoTax();
  }

  function fillCustomer(customer) {
    clearCustomer();
    el.document.value = formatDocument(customer.document);
    el.name.value = customer.name;
    if (customer.ieIndicator) el.ieIndicator.value = String(customer.ieIndicator);
    else el.ieIndicator.value = customer.ie && customer.ie !== 'ISENTO' ? '1' : '9';
    syncIe();
    if (el.ieIndicator.value === '1') el.ie.value = customer.ie;
    el.email.value = customer.email;
    el.phone.value = customer.phone;
    fillAddress(customer.address);
    if (el.ieIndicator.value !== '9' && !isNfce()) el.finalConsumer.checked = false;
    applyAutoTax();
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

  // ---------- Clientes da base (Brasil NFe) ----------
  let customers = [];
  let customersLoaded = false;
  let newCustomerMode = false;
  let receitaLookup = 0;

  function customerLabel(c) {
    const name = c.name || c.tradeName || 'Sem nome';
    const details = [formatDocument(c.document), c.address.city && `${c.address.city}/${c.address.uf}`].filter(Boolean).join(' · ');
    return details ? `${name} — ${details}` : name;
  }

  function renderCustomerSelect(selectedIndex) {
    const options = [new Option(customers.length ? 'Selecione um cliente…' : 'Nenhum cliente na base', '')];
    customers.forEach((c, i) => options.push(new Option(customerLabel(c), String(i))));
    el.customerSelect.replaceChildren(...options);
    el.customerSelect.value = selectedIndex === undefined || selectedIndex < 0 ? '' : String(selectedIndex);
  }

  async function loadCustomers(force) {
    if (customersLoaded && !force) return;
    el.customerSelect.disabled = true;
    el.customerSelect.replaceChildren(new Option('Carregando clientes…', ''));
    try {
      const result = await request('GET', '?view=customers&all=1');
      customers = Array.isArray(result.customers) ? result.customers : [];
      customersLoaded = true;
      renderCustomerSelect();
    } catch (error) {
      el.customerSelect.replaceChildren(new Option('Não foi possível carregar os clientes', ''));
      say(el.formStatus, error.message, 'error');
    } finally {
      el.customerSelect.disabled = false;
    }
  }

  function customerNotice(message, tone) {
    el.customerNotice.hidden = !message;
    say(el.customerNotice, message, tone);
  }

  function setNewCustomerMode(on) {
    newCustomerMode = on;
    el.customerSaveRow.hidden = !on;
    el.customerNew.disabled = on;
    if (on) {
      el.customerSelect.value = '';
      clearCustomer();
      customerNotice('Preencha os dados do novo cliente e clique em “Salvar cliente na base”. Com o CNPJ completo, os dados da Receita são preenchidos sozinhos.');
      el.document.focus();
    } else {
      customerNotice('');
    }
  }

  // ---------- Inscrição estadual pela SEFAZ ----------
  // CNPJ da base sem IE: consulta a SEFAZ e grava a IE no cadastro da Brasil NFe.
  const ieChecked = new Set();

  function needsIe(c) {
    return c && c.document && c.document.length === 14 && Number(c.ieIndicator) !== 1 && !ieChecked.has(c.document);
  }

  function formatIe(ie) {
    return /^\d{12}$/.test(ie) ? ie.replace(/^(\d{3})(\d{3})(\d{3})(\d{3})$/, '$1.$2.$3.$4') : ie;
  }

  function replaceCustomer(document, saved) {
    const index = customers.findIndex(c => c.document === document);
    if (index < 0) return;
    // A resposta da edição pode vir sem endereço (a Brasil NFe manteve o atual): preserva o que já temos.
    const previous = customers[index];
    customers[index] = { ...previous, ...saved, address: saved.address && saved.address.street ? saved.address : previous.address };
  }

  async function lookupCustomerIe(c) {
    ieChecked.add(c.document);
    const result = await request('POST', '', { action: 'syncCustomerIe', document: c.document, uf: c.address && c.address.uf });
    if (result.customer) replaceCustomer(c.document, result.customer);
    return result;
  }

  async function syncSelectedIe(index) {
    const c = customers[index];
    if (!needsIe(c)) return;
    customerNotice('Consultando a inscrição estadual na SEFAZ…');
    try {
      const result = await lookupCustomerIe(c);
      if (el.customerSelect.value !== String(index)) return;
      const registration = result.registration || {};
      if (registration.active) {
        fillCustomer(customers[index]);
        customerNotice(`IE ${formatIe(registration.ie)} encontrada na SEFAZ${result.updated ? ' e gravada no cadastro do cliente' : ''}.`, 'ok');
      } else {
        customerNotice(registration.situation && registration.situation !== 'Habilitado'
          ? `Na SEFAZ a inscrição deste CNPJ está "${registration.situation}". A nota vai como não contribuinte.`
          : 'A SEFAZ não informou IE para este CNPJ. A nota vai como não contribuinte.');
      }
    } catch (error) {
      ieChecked.delete(c.document);
      if (el.customerSelect.value === String(index)) customerNotice(`${error.message} Se o cliente tiver IE, informe à mão.`, 'error');
    }
  }

  async function syncAllIes() {
    const pending = customers.filter(needsIe);
    if (!pending.length) {
      customerNotice('Todos os clientes com CNPJ já foram conferidos na SEFAZ.', 'ok');
      return;
    }
    el.customerSyncIe.disabled = true;
    let found = 0;
    let failed = 0;
    for (let i = 0; i < pending.length; i++) {
      customerNotice(`Consultando IEs na SEFAZ… ${i + 1} de ${pending.length}`);
      try {
        const result = await lookupCustomerIe(pending[i]);
        if (result.registration && result.registration.active) found++;
      } catch {
        ieChecked.delete(pending[i].document);
        failed++;
      }
    }
    const selected = el.customerSelect.value;
    renderCustomerSelect(selected === '' ? undefined : Number(selected));
    if (selected !== '' && customers[Number(selected)]) fillCustomer(customers[Number(selected)]);
    el.customerSyncIe.disabled = false;
    customerNotice(`${pending.length} cliente(s) conferido(s) na SEFAZ: ${found} com IE gravada no cadastro${failed ? `, ${failed} sem resposta (tente de novo depois)` : ''}.`, failed ? 'error' : 'ok');
  }

  function selectCustomer() {
    const index = el.customerSelect.value === '' ? -1 : Number(el.customerSelect.value);
    if (newCustomerMode) setNewCustomerMode(false);
    if (index < 0 || !customers[index]) {
      clearCustomer();
      return;
    }
    fillCustomer(customers[index]);
    const c = customers[index];
    const missing = [!c.email && 'e-mail', !c.address.street && 'endereço'].filter(Boolean);
    customerNotice(missing.length ? `Cadastro sem ${missing.join(' e ')}. Complete abaixo se precisar nesta nota.` : '');
    if (needsIe(c)) syncSelectedIe(index);
  }

  // No cadastro de cliente novo: CNPJ completo já cadastrado seleciona o cliente; senão busca na Receita.
  async function checkNewDocument() {
    if (!newCustomerMode) return;
    const doc = el.document.value.replace(/\D/g, '');
    if (doc.length !== 11 && doc.length !== 14) return;
    const existing = customers.findIndex(c => c.document === doc);
    if (existing >= 0) {
      setNewCustomerMode(false);
      el.customerSelect.value = String(existing);
      selectCustomer();
      customerNotice('Esse cliente já está na base e foi selecionado.', 'ok');
      return;
    }
    if (doc.length !== 14) return;
    const seq = ++receitaLookup;
    customerNotice('Consultando o CNPJ na Receita…');
    try {
      const result = await request('GET', `?view=customers&q=${doc}`);
      if (seq !== receitaLookup || !newCustomerMode) return;
      const found = (result.customers || []).find(c => c.document === doc);
      if (!found) {
        customerNotice('CNPJ não encontrado na Receita. Preencha os dados à mão.');
        return;
      }
      if (!el.name.value.trim()) el.name.value = found.name || found.tradeName;
      if (!el.email.value.trim() && found.email) el.email.value = found.email;
      if (!el.phone.value.trim() && found.phone) el.phone.value = found.phone;
      if (!el.street.value.trim()) fillAddress(found.address);
      customerNotice('Dados da Receita preenchidos. Consultando a inscrição estadual na SEFAZ…');
      let ieMessage = 'A SEFAZ não informou IE para este CNPJ.';
      try {
        const uf = el.uf.value.trim().toUpperCase();
        const lookup = await request('GET', `?view=registration&document=${doc}${uf ? `&uf=${encodeURIComponent(uf)}` : ''}`);
        if (seq !== receitaLookup || !newCustomerMode) return;
        const registration = lookup.registration || {};
        if (registration.active) {
          el.ieIndicator.value = '1';
          syncIe();
          el.ie.value = registration.ie;
          if (!isNfce()) el.finalConsumer.checked = false;
          applyAutoTax();
          ieMessage = `IE ${formatIe(registration.ie)} preenchida pela SEFAZ.`;
        }
      } catch {
        if (seq !== receitaLookup || !newCustomerMode) return;
        ieMessage = 'Não consegui consultar a IE na SEFAZ; ao salvar, tento de novo.';
      }
      customerNotice(`Dados da Receita preenchidos. ${ieMessage} Confira e salve.`, 'ok');
    } catch (error) {
      if (seq === receitaLookup) customerNotice(error.message, 'error');
    }
  }

  async function saveNewCustomer() {
    const payload = {
      document: el.document.value,
      name: el.name.value,
      ieIndicator: Number(el.ieIndicator.value),
      ie: el.ie.value,
      email: el.email.value,
      phone: el.phone.value,
      address: {
        cep: el.cep.value, street: el.street.value, number: el.number.value, complement: el.complement.value,
        district: el.district.value, city: el.city.value, cityCode: el.cityCode.value, uf: el.uf.value
      }
    };
    el.customerSave.disabled = true;
    customerNotice('Salvando cliente na Brasil NFe…');
    try {
      const result = await request('POST', '', { action: 'createCustomer', customer: payload });
      const saved = result.customer;
      customers.push(saved);
      customers.sort((a, b) => (a.name || a.tradeName).localeCompare(b.name || b.tradeName, 'pt-BR'));
      const index = customers.indexOf(saved);
      setNewCustomerMode(false);
      renderCustomerSelect(index);
      fillCustomer(saved);
      if (saved.document) ieChecked.add(saved.document);
      const registration = result.registration;
      const ieNote = registration && registration.active ? ` IE ${formatIe(registration.ie)} gravada pela SEFAZ.` : '';
      customerNotice(`${saved.name} cadastrado na base e selecionado para esta nota.${ieNote}`, 'ok');
    } catch (error) {
      customerNotice(error.message, 'error');
    } finally {
      el.customerSave.disabled = false;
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

  // Venda a prazo (crediário, duplicata, boleto): pede o vencimento, que alimenta Controle > Recebimentos.
  function syncDueDate() {
    el.dueDateField.hidden = !['05', '14', '15'].includes(el.payment.value);
  }

  function openForm() {
    closeCancel();
    closeCorrection();
    if (el.form.hidden) {
      internalId = newId();
      if (newCustomerMode) setNewCustomerMode(false);
      customerNotice('');
      clearCustomer();
      el.customerSelect.value = '';
      el.items.replaceChildren();
      el.notes.value = '';
      el.freightValue.value = '';
      const due = new Date();
      due.setDate(due.getDate() + 30);
      el.dueDate.value = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}`;
      syncDueDate();
      el.productResults.hidden = true;
      el.productSearch.value = '';
      say(el.formStatus, '');
      updateTotal();
    }
    el.form.hidden = false;
    loadCustomers();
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
        dueDate: el.dueDateField.hidden ? '' : el.dueDate.value,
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
        const controlWarning = (result.warnings || []).find(item => item.includes('Controle'));
        if (controlWarning) say(el.status, `${el.status.textContent} ${controlWarning}`, 'error');
        document.dispatchEvent(new CustomEvent('gelobb:invoice-emitted'));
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
  el.correctionForm.addEventListener('submit', submitCorrection);
  el.correctionClose.addEventListener('click', closeCorrection);
  el.correctionText.addEventListener('input', syncCorrectionCount);
  el.correctionCopy.addEventListener('click', () => {
    const last = corrections.find(item => item.text);
    if (!last) return;
    el.correctionText.value = last.text;
    syncCorrectionCount();
    el.correctionText.focus();
  });
  el.payment.addEventListener('change', syncDueDate);
  el.model.addEventListener('change', syncModel);
  el.uf.addEventListener('input', applyAutoTax);
  el.ieIndicator.addEventListener('change', () => {
    applyAutoTax();
    syncIe();
    if (el.ieIndicator.value !== '9' && !isNfce()) el.finalConsumer.checked = false;
  });
  el.customerSelect.addEventListener('change', selectCustomer);
  el.customerNew.addEventListener('click', () => setNewCustomerMode(true));
  el.customerSyncIe.addEventListener('click', syncAllIes);
  el.customerCancelNew.addEventListener('click', () => { setNewCustomerMode(false); clearCustomer(); });
  el.customerSave.addEventListener('click', saveNewCustomer);
  el.document.addEventListener('input', checkNewDocument);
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
    else if (button.dataset.fiscalAction === 'correction') openCorrection(note);
    else download(note.key, button.dataset.fiscalAction, button);
  });
})();
