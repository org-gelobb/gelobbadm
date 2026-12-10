// Notas Fiscais > Lançadas: notas de entrada (fornecedores → empresa).
// Lista as notas recebidas pela SEFAZ (Brasil NFe), faz a manifestação do destinatário,
// mostra itens e duplicatas do XML, baixa DANFE/XML e lança a nota (categoria, vencimentos e avisos de contas).
(() => {
  const $ = id => document.getElementById(id);
  const page = $('invoiceLaunchedPage');
  if (!page || !window.gelobbPanel) return;

  const el = {
    month: $('incomingMonth'),
    filter: $('incomingFilter'),
    refresh: $('incomingRefresh'),
    xmlFile: $('incomingXmlFile'),
    status: $('incomingStatus'),
    summary: $('incomingSummary'),
    total: $('incomingTotal'),
    totalSub: $('incomingTotalSub'),
    pendingManifest: $('incomingPendingManifest'),
    pendingLaunch: $('incomingPendingLaunch'),
    pendingLaunchSub: $('incomingPendingLaunchSub'),
    launched: $('incomingLaunched'),
    launchedSub: $('incomingLaunchedSub'),
    body: $('incomingBody'),
    detail: $('incomingDetail'),
    detailTitle: $('incomingDetailTitle'),
    detailSub: $('incomingDetailSub'),
    detailClose: $('incomingDetailClose'),
    detailStatus: $('incomingDetailStatus'),
    detailBody: $('incomingDetailBody'),
    manifestForm: $('incomingManifestForm'),
    manifestCurrent: $('incomingManifestCurrent'),
    manifestType: $('incomingManifestType'),
    manifestReasonField: $('incomingManifestReasonField'),
    manifestReason: $('incomingManifestReason'),
    manifestStatus: $('incomingManifestStatus'),
    manifestSubmit: $('incomingManifestSubmit'),
    launchForm: $('incomingLaunchForm'),
    launchCurrent: $('incomingLaunchCurrent'),
    category: $('incomingCategory'),
    categories: $('incomingCategories'),
    paidAt: $('incomingPaidAt'),
    launchNote: $('incomingLaunchNote'),
    dueList: $('incomingDueList'),
    addDue: $('incomingAddDue'),
    createBills: $('incomingCreateBills'),
    launchStatus: $('incomingLaunchStatus'),
    unlaunch: $('incomingUnlaunch'),
    launchSubmit: $('incomingLaunchSubmit')
  };

  const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const number = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 4 });
  const DEFAULT_CATEGORIES = ['Embalagens', 'Matéria-prima', 'Mercadoria para revenda', 'Combustível', 'Manutenção', 'Energia e água', 'Equipamentos', 'Serviços', 'Material de limpeza', 'Outros'];
  const CATEGORY_KEY = 'gelobb.incomingCategories';

  let notes = [];
  let loading = false;
  let current = null; // nota aberta no detalhe
  let currentDetail = null;
  let loadedMonth = '';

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

  // ---------- Formatos ----------
  function formatDate(iso) {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
    return match ? `${match[3]}/${match[2]}/${match[1]}` : '—';
  }

  function formatDocument(value) {
    const d = String(value || '');
    if (d.length === 14) return d.replace(/^(.{2})(.{3})(.{3})(.{4})(.{2})$/, '$1.$2.$3/$4-$5');
    if (d.length === 11) return d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
    return d || '—';
  }

  function parseDecimal(value) {
    const raw = String(value || '').trim().replace(/\s/g, '');
    if (!raw) return NaN;
    return Number(raw.includes(',') ? raw.replace(/\./g, '').replace(',', '.') : raw);
  }

  function decimalText(value) {
    return (Math.round((value || 0) * 100) / 100).toFixed(2).replace('.', ',');
  }

  function cell(content, className) {
    const td = document.createElement('td');
    if (content instanceof Node) td.append(content); else td.textContent = content;
    if (className) td.className = className;
    return td;
  }

  function badge(label, tone) {
    const span = document.createElement('span');
    span.className = `contract-status ${tone || ''}`.trim();
    span.textContent = label;
    return span;
  }

  function smallButton(label, danger) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = danger ? 'contract-end-button' : 'contract-edit-button';
    button.textContent = label;
    return button;
  }

  function manifestationBadge(note) {
    if (!note.manifestation) return note.source === 'xml' ? badge('Importada por XML', 'scheduled') : badge('Pendente', 'suspended');
    const tone = note.manifestation.type === 3 || note.manifestation.type === 4 ? 'ended' : note.manifestation.type === 2 ? 'scheduled' : '';
    return badge(note.manifestation.label, tone);
  }

  function launchBadge(note) {
    if (!note.launch) return badge('Não lançada', 'suspended');
    return badge(note.launch.paidAt ? `Lançada · paga` : `Lançada · ${note.launch.category}`, '');
  }

  // ---------- Categorias (lembra as usadas neste navegador) ----------
  function savedCategories() {
    try {
      const list = JSON.parse(window.localStorage.getItem(CATEGORY_KEY) || '[]');
      return Array.isArray(list) ? list.filter(item => typeof item === 'string') : [];
    } catch {
      return [];
    }
  }

  function rememberCategory(category) {
    try {
      const list = [category, ...savedCategories().filter(item => item !== category)].slice(0, 30);
      window.localStorage.setItem(CATEGORY_KEY, JSON.stringify(list));
    } catch {
      // Sem armazenamento local: só não lembra.
    }
    fillCategories();
  }

  function fillCategories() {
    const used = notes.filter(note => note.launch).map(note => note.launch.category);
    const all = [...new Set([...savedCategories(), ...used, ...DEFAULT_CATEGORIES])];
    el.categories.replaceChildren(...all.map(item => new Option(item, item)));
  }

  // ---------- Lista ----------
  async function load() {
    if (loading || !el.month.value) return;
    loading = true;
    el.refresh.disabled = true;
    say(el.status, 'Buscando as notas de entrada na Brasil NFe…');
    try {
      const result = await request('GET', `?view=incoming&month=${encodeURIComponent(el.month.value)}`);
      notes = Array.isArray(result.notes) ? result.notes : [];
      loadedMonth = el.month.value;
      say(el.status, (result.warnings || []).join(' '));
      fillCategories();
      render();
    } catch (error) {
      notes = [];
      render(error.message);
      say(el.status, error.message, 'error');
    } finally {
      loading = false;
      el.refresh.disabled = false;
    }
  }

  function matchesFilter(note) {
    const filter = el.filter.value;
    if (filter === 'manifest') return !note.manifestation && note.source !== 'xml' && note.status !== 2;
    if (filter === 'launch') return !note.launch && note.status !== 2;
    if (filter === 'done') return Boolean(note.launch);
    return true;
  }

  function render(errorMessage) {
    const valid = notes.filter(note => note.status !== 2);
    const sum = list => list.reduce((total, note) => total + (note.value || 0), 0);
    const pendingManifest = valid.filter(note => !note.manifestation && note.source !== 'xml');
    const pendingLaunch = valid.filter(note => !note.launch);
    const launched = notes.filter(note => note.launch);
    el.summary.textContent = `${notes.length} nota(s) de entrada em ${el.month.value.split('-').reverse().join('/')}`;
    el.total.textContent = money.format(sum(valid));
    el.totalSub.textContent = `${valid.length} nota(s) válida(s)`;
    el.pendingManifest.textContent = String(pendingManifest.length);
    el.pendingLaunch.textContent = String(pendingLaunch.length);
    el.pendingLaunchSub.textContent = pendingLaunch.length ? money.format(sum(pendingLaunch)) : 'Tudo lançado';
    el.launched.textContent = String(launched.length);
    el.launchedSub.textContent = launched.length ? money.format(sum(launched)) : '—';

    const list = notes.filter(matchesFilter);
    if (!list.length) {
      const row = document.createElement('tr');
      const td = cell(errorMessage || (notes.length ? 'Nenhuma nota com este filtro.' : 'Nenhuma nota de entrada neste mês. Se um fornecedor mandou o XML por e-mail, use “Importar XML”.'), 'empty-row');
      td.colSpan = 7;
      row.append(td);
      el.body.replaceChildren(row);
      return;
    }
    el.body.replaceChildren(...list.map(note => {
      const tr = document.createElement('tr');
      const supplier = document.createElement('div');
      const strong = document.createElement('strong');
      strong.textContent = note.supplierName || 'Fornecedor';
      const small = document.createElement('small');
      small.textContent = formatDocument(note.supplierDocument);
      supplier.append(strong, document.createElement('br'), small);
      const noteLabel = `NF-e ${note.number ?? '—'}${note.series ? ` · série ${note.series}` : ''}`;
      const noteCell = cell(note.status === 2 ? `${noteLabel} (cancelada)` : noteLabel);
      noteCell.title = `Chave ${note.key}`;
      const actions = document.createElement('td');
      actions.className = 'sales-actions';
      const open = smallButton(note.launch ? 'Abrir' : 'Lançar');
      open.addEventListener('click', () => openDetail(note));
      actions.append(open);
      if (note.source !== 'xml') {
        const pdf = smallButton('DANFE');
        pdf.addEventListener('click', () => download(note, 'pdf', pdf));
        const xml = smallButton('XML');
        xml.addEventListener('click', () => download(note, 'xml', xml));
        actions.append(pdf, xml);
      }
      tr.append(cell(formatDate(note.issuedAt)), noteCell, cell(supplier), cell(money.format(note.value || 0)), cell(manifestationBadge(note)), cell(launchBadge(note)), actions);
      return tr;
    }));
  }

  async function download(note, type, button) {
    button.disabled = true;
    say(el.status, type === 'xml' ? 'Baixando o XML…' : 'Gerando o DANFE…');
    try {
      const blob = await request('GET', `?view=file&kind=in&key=${encodeURIComponent(note.key)}&type=${type}`, null, true);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${note.key}.${type}`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      say(el.status, '');
    } catch (error) {
      say(el.status, `${error.message}${note.manifestation ? '' : ' Sem manifestação, a SEFAZ só libera o resumo: dê ciência da operação primeiro.'}`, 'error');
    } finally {
      button.disabled = false;
    }
  }

  // ---------- Detalhe ----------
  function fact(label, value) {
    const wrap = document.createElement('div');
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    wrap.append(dt, dd);
    return wrap;
  }

  function renderDetailBody(detail, message) {
    const nodes = [];
    const facts = document.createElement('dl');
    facts.className = 'incoming-facts';
    const note = current;
    facts.append(
      fact('Fornecedor', `${(detail && detail.supplierName) || note.supplierName || '—'}`),
      fact('CNPJ / IE', `${formatDocument((detail && detail.supplierDocument) || note.supplierDocument)}${detail && detail.supplierIe ? ` · IE ${detail.supplierIe}` : ''}`),
      fact('Emissão', formatDate((detail && detail.issuedAt) || note.issuedAt)),
      fact('Valor da nota', money.format((detail && detail.value) || note.value || 0)),
      fact('Chave de acesso', note.key)
    );
    if (detail) {
      facts.append(
        fact('Natureza da operação', detail.operation || '—'),
        fact('Produtos / frete / desconto', `${money.format(detail.productsValue)} / ${money.format(detail.freight)} / ${money.format(detail.discount)}`),
        fact('ICMS / ICMS-ST / IPI', `${money.format(detail.icms)} / ${money.format(detail.icmsSt)} / ${money.format(detail.ipi)}`),
        fact('Pagamento', detail.payments.length ? detail.payments.map(item => `${item.label} ${money.format(item.value)}`).join(' · ') : '—')
      );
      if (detail.additionalInfo) facts.append(fact('Informações complementares', detail.additionalInfo));
    }
    nodes.push(facts);
    if (detail && detail.items.length) {
      const wrap = document.createElement('div');
      wrap.className = 'table-scroll sales-app-table';
      const table = document.createElement('table');
      const head = document.createElement('thead');
      head.innerHTML = '<tr><th scope="col">Produto</th><th scope="col">NCM</th><th scope="col">CFOP</th><th scope="col">Qtd.</th><th scope="col">Unitário</th><th scope="col">Total</th></tr>';
      const body = document.createElement('tbody');
      detail.items.forEach(item => {
        const tr = document.createElement('tr');
        tr.append(cell(`${item.description}${item.code ? ` (${item.code})` : ''}`), cell(item.ncm || '—'), cell(item.cfop || '—'), cell(`${number.format(item.quantity)} ${item.unit || ''}`.trim()), cell(money.format(item.unitPrice)), cell(money.format(item.total)));
        body.append(tr);
      });
      table.append(head, body);
      wrap.append(table);
      nodes.push(wrap);
    } else if (message) {
      const p = document.createElement('p');
      p.className = 'account-notice';
      p.textContent = message;
      nodes.push(p);
    }
    el.detailBody.replaceChildren(...nodes);
  }

  function addDueRow(date, value) {
    const row = document.createElement('div');
    row.className = 'incoming-due-row';
    const dateLabel = document.createElement('label');
    dateLabel.className = 'contract-field';
    dateLabel.textContent = 'Vencimento';
    const dateInput = document.createElement('input');
    dateInput.type = 'date';
    dateInput.value = date || '';
    dateInput.dataset.due = 'date';
    dateLabel.append(dateInput);
    const valueLabel = document.createElement('label');
    valueLabel.className = 'contract-field';
    valueLabel.textContent = 'Valor (R$)';
    const valueInput = document.createElement('input');
    valueInput.type = 'text';
    valueInput.inputMode = 'decimal';
    valueInput.autocomplete = 'off';
    valueInput.value = value === undefined || value === null ? '' : decimalText(value);
    valueInput.dataset.due = 'value';
    valueLabel.append(valueInput);
    const remove = smallButton('Remover', true);
    remove.addEventListener('click', () => row.remove());
    row.append(dateLabel, valueLabel, remove);
    el.dueList.append(row);
  }

  function addDaysIso(iso, days) {
    const date = new Date(`${String(iso || '').slice(0, 10) || new Date().toISOString().slice(0, 10)}T12:00:00`);
    date.setDate(date.getDate() + days);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function fillLaunchForm() {
    const note = current;
    const launch = note.launch;
    el.dueList.replaceChildren();
    say(el.launchStatus, '');
    if (launch) {
      el.launchCurrent.textContent = `Lançada em ${formatDate(launch.at)} por ${launch.by || '—'}${launch.billIds && launch.billIds.length ? ` · ${launch.billIds.length} aviso(s) de conta criados` : ''}. Altere e salve para atualizar.`;
      el.category.value = launch.category || '';
      el.paidAt.value = launch.paidAt || '';
      el.launchNote.value = launch.note || '';
      (launch.dueDates || []).forEach(item => addDueRow(item.date, item.value));
      el.createBills.checked = Boolean(launch.billIds && launch.billIds.length) || !(launch.dueDates || []).length;
      el.unlaunch.hidden = false;
      el.launchSubmit.textContent = 'Salvar lançamento';
    } else {
      el.launchCurrent.textContent = note.status === 2 ? 'Esta nota foi cancelada pelo fornecedor: normalmente não se lança.' : 'Confira os vencimentos (vêm das duplicatas do XML) e lance a nota.';
      el.category.value = '';
      el.paidAt.value = '';
      el.launchNote.value = '';
      const installments = currentDetail && currentDetail.installments.length ? currentDetail.installments : null;
      if (installments) installments.forEach(item => addDueRow(item.dueDate, item.value));
      else addDueRow(addDaysIso(note.issuedAt, 30), note.value);
      el.createBills.checked = true;
      el.unlaunch.hidden = true;
      el.launchSubmit.textContent = 'Lançar nota';
    }
  }

  function fillManifestForm() {
    const note = current;
    const m = note.manifestation;
    say(el.manifestStatus, '');
    el.manifestReason.value = '';
    if (m) {
      el.manifestCurrent.textContent = `Atual: ${m.label}${m.at ? ` em ${formatDate(m.at)}` : ''}${m.protocol ? ` · protocolo ${m.protocol}` : ''}.`;
      el.manifestType.value = m.type === 2 ? '1' : String(m.type);
    } else {
      el.manifestCurrent.textContent = note.source === 'xml'
        ? 'Nota importada por XML. Se ela também chegou pela SEFAZ, você pode manifestar aqui.'
        : 'Sem manifestação. A ciência da operação libera o XML completo; a confirmação diz à SEFAZ que a mercadoria foi recebida.';
      el.manifestType.value = '2';
    }
    // Depois de confirmar, desconhecer ou dizer que não foi realizada, a SEFAZ não aceita ciência.
    [...el.manifestType.options].forEach(option => { option.disabled = Boolean(m && m.type !== 2 && option.value === '2'); });
    syncReason();
  }

  function syncReason() {
    el.manifestReasonField.hidden = el.manifestType.value !== '4';
  }

  async function openDetail(note) {
    current = note;
    currentDetail = null;
    el.detail.hidden = false;
    el.detailTitle.textContent = `NF-e ${note.number ?? '—'} · ${note.supplierName || 'Fornecedor'}`;
    el.detailSub.textContent = `${formatDate(note.issuedAt)} · ${money.format(note.value || 0)}`;
    say(el.detailStatus, 'Lendo a nota completa…');
    renderDetailBody(null, '');
    fillManifestForm();
    fillLaunchForm();
    el.detail.scrollIntoView({ block: 'start' });
    try {
      const result = await request('GET', `?view=incomingDetail&key=${encodeURIComponent(note.key)}`);
      if (current !== note) return;
      currentDetail = result.detail || null;
      renderDetailBody(currentDetail, result.message || '');
      say(el.detailStatus, '');
      if (!note.launch) fillLaunchForm();
    } catch (error) {
      if (current === note) say(el.detailStatus, error.message, 'error');
    }
  }

  function closeDetail() {
    current = null;
    currentDetail = null;
    el.detail.hidden = true;
  }

  function replaceNote(key, changes) {
    notes = notes.map(note => (note.key === key ? { ...note, ...changes } : note));
    if (current && current.key === key) current = notes.find(note => note.key === key);
    render();
  }

  async function submitManifest(event) {
    event.preventDefault();
    if (!current) return;
    const type = Number(el.manifestType.value);
    const reason = el.manifestReason.value.trim();
    if (type === 4 && reason.length < 15) {
      say(el.manifestStatus, 'Escreva a justificativa com pelo menos 15 caracteres.', 'error');
      el.manifestReason.focus();
      return;
    }
    const label = el.manifestType.options[el.manifestType.selectedIndex].text.split(' (')[0];
    const warning = type === 2 ? '' : ' Depois de enviada, ela não pode ser desfeita pelo painel.';
    if (!window.confirm(`Enviar "${label}" para a NF-e ${current.number ?? ''} de ${current.supplierName || 'fornecedor'} na SEFAZ (produção)?${warning}`)) return;
    el.manifestSubmit.disabled = true;
    say(el.manifestStatus, 'Enviando à SEFAZ…');
    try {
      const note = current;
      const result = await request('POST', '', {
        action: 'manifest',
        key: note.key,
        type,
        reason,
        note: { key: note.key, number: note.number, series: note.series, supplierName: note.supplierName, supplierDocument: note.supplierDocument, value: note.value, issuedAt: note.issuedAt }
      });
      replaceNote(note.key, { manifestation: result.manifestation });
      fillManifestForm();
      say(el.manifestStatus, `${result.manifestation.label} registrada. ${result.message || ''}`.trim(), 'ok');
      if (type === 2 && !currentDetail) say(el.detailStatus, 'A SEFAZ pode levar alguns minutos para liberar o XML completo. Abra a nota de novo depois.');
    } catch (error) {
      say(el.manifestStatus, error.message, 'error');
    } finally {
      el.manifestSubmit.disabled = false;
    }
  }

  function readDueRows() {
    return [...el.dueList.querySelectorAll('.incoming-due-row')].map(row => ({
      date: row.querySelector('[data-due="date"]').value,
      value: Math.round(parseDecimal(row.querySelector('[data-due="value"]').value) * 100) / 100
    }));
  }

  async function submitLaunch(event) {
    event.preventDefault();
    if (!current) return;
    const category = el.category.value.trim();
    if (!category) {
      say(el.launchStatus, 'Informe a categoria da despesa.', 'error');
      el.category.focus();
      return;
    }
    const dueDates = readDueRows();
    if (dueDates.some(item => !item.date || !Number.isFinite(item.value) || item.value <= 0)) {
      say(el.launchStatus, 'Confira as datas e os valores dos vencimentos.', 'error');
      return;
    }
    const totalDue = dueDates.reduce((sum, item) => sum + item.value, 0);
    if (dueDates.length && Math.abs(totalDue - (current.value || 0)) > 0.05
      && !window.confirm(`Os vencimentos somam ${money.format(totalDue)}, mas a nota é de ${money.format(current.value || 0)}. Lançar assim mesmo?`)) return;
    el.launchSubmit.disabled = true;
    say(el.launchStatus, 'Salvando…');
    try {
      const note = current;
      const result = await request('POST', '', {
        action: 'launchIncoming',
        key: note.key,
        note: { key: note.key, number: note.number, series: note.series, supplierName: note.supplierName, supplierDocument: note.supplierDocument, value: note.value, issuedAt: note.issuedAt },
        launch: { category, dueDates, paidAt: el.paidAt.value || '', note: el.launchNote.value.trim(), createBills: el.createBills.checked }
      });
      rememberCategory(category);
      replaceNote(note.key, { launch: result.launch });
      fillLaunchForm();
      const bills = result.launch.billIds.length;
      say(el.launchStatus, `Nota lançada em “${category}”.${bills ? ` ${bills} aviso(s) de conta criado(s) no sino.` : ''}`, 'ok');
    } catch (error) {
      say(el.launchStatus, error.message, 'error');
    } finally {
      el.launchSubmit.disabled = false;
    }
  }

  async function undoLaunch() {
    if (!current || !current.launch) return;
    if (!window.confirm('Desfazer o lançamento desta nota? Os avisos de contas ainda não pagos também serão apagados.')) return;
    el.unlaunch.disabled = true;
    try {
      const note = current;
      await request('POST', '', { action: 'unlaunchIncoming', key: note.key });
      replaceNote(note.key, { launch: null });
      fillLaunchForm();
      say(el.launchStatus, 'Lançamento desfeito.', 'ok');
    } catch (error) {
      say(el.launchStatus, error.message, 'error');
    } finally {
      el.unlaunch.disabled = false;
    }
  }

  // ---------- Importar XML ----------
  async function importXml() {
    const files = [...el.xmlFile.files];
    el.xmlFile.value = '';
    if (!files.length) return;
    let imported = 0;
    const problems = [];
    let lastMonth = '';
    for (const file of files) {
      if (file.size > 3 * 1024 * 1024) {
        problems.push(`${file.name}: arquivo maior que 3 MB`);
        continue;
      }
      try {
        const xml = await file.text();
        const result = await request('POST', '', { action: 'importIncomingXml', xml });
        imported++;
        lastMonth = String(result.note.issuedAt || '').slice(0, 7);
      } catch (error) {
        problems.push(`${file.name}: ${error.message}`);
      }
    }
    if (imported && lastMonth && /^\d{4}-\d{2}$/.test(lastMonth)) el.month.value = lastMonth;
    if (imported) await load();
    say(el.status, [imported ? `${imported} nota(s) importada(s).` : '', ...problems].filter(Boolean).join(' · '), problems.length ? 'error' : 'ok');
  }

  // ---------- Eventos ----------
  document.addEventListener('gelobb:invoice-tab', event => {
    if (!event.detail || event.detail.view !== 'launched') return;
    if (!el.month.value) {
      const today = new Date();
      el.month.value = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
    }
    if (loadedMonth !== el.month.value) load();
  });
  el.month.addEventListener('change', () => { closeDetail(); load(); });
  el.refresh.addEventListener('click', load);
  el.filter.addEventListener('change', () => render());
  el.xmlFile.addEventListener('change', importXml);
  el.detailClose.addEventListener('click', closeDetail);
  el.manifestType.addEventListener('change', syncReason);
  el.manifestForm.addEventListener('submit', submitManifest);
  el.launchForm.addEventListener('submit', submitLaunch);
  el.addDue.addEventListener('click', () => addDueRow('', null));
  el.unlaunch.addEventListener('click', undoLaunch);
})();
