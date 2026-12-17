// Notas Fiscais > Controle: resumo do ano, notas por cliente e recebimentos.
// Os dados vêm de api/fiscal.js (?view=control): notas da Brasil NFe e recebimentos guardados no Supabase.
(() => {
  const $ = id => document.getElementById(id);
  const page = $('invoiceControlPage');
  if (!page || !window.gelobbPanel) return;

  const el = {
    year: $('controlYear'),
    refresh: $('controlRefresh'),
    exportButton: $('controlExport'),
    status: $('controlStatus'),
    summary: $('controlSummary'),
    total: $('controlTotal'),
    totalSub: $('controlTotalSub'),
    cancelled: $('controlCancelled'),
    cancelledSub: $('controlCancelledSub'),
    open: $('controlOpen'),
    openSub: $('controlOpenSub'),
    late: $('controlLate'),
    lateSub: $('controlLateSub'),
    chart: $('controlChart'),
    monthBody: $('controlMonthBody'),
    customerSearch: $('controlCustomerSearch'),
    customerBody: $('controlCustomerBody'),
    receivableFilter: $('controlReceivableFilter'),
    receivableNew: $('controlReceivableNew'),
    receivableBody: $('controlReceivableBody'),
    form: $('controlReceivableForm'),
    formTitle: $('controlReceivableFormTitle'),
    formNote: $('controlReceivableNote'),
    formValue: $('controlReceivableValue'),
    formDue: $('controlReceivableDue'),
    formPaid: $('controlReceivablePaid'),
    formText: $('controlReceivableNoteText'),
    formStatus: $('controlReceivableStatus'),
    formCancel: $('controlReceivableCancel'),
    formSave: $('controlReceivableSave')
  };

  const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const monthNames = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
  const shortMonths = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const methodNames = { '05': 'Crediário', '14': 'Duplicata', '15': 'Boleto' };

  let data = null;
  let loading = false;
  let editingKey = null;
  const expanded = new Set();

  // ---------- Comunicação ----------
  async function request(method, query, payload) {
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

  // ---------- Datas e formatos ----------
  function todayIso() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }

  function addDays(iso, days) {
    const date = new Date(`${iso}T12:00:00`);
    date.setDate(date.getDate() + days);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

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
    const normalized = raw.includes(',') ? raw.replace(/\./g, '').replace(',', '.') : raw;
    return Number(normalized);
  }

  function cell(text, className) {
    const td = document.createElement('td');
    td.textContent = text;
    if (className) td.className = className;
    return td;
  }

  function emptyRow(body, colspan, text) {
    const row = document.createElement('tr');
    const td = cell(text, 'empty-row');
    td.colSpan = colspan;
    row.append(td);
    body.replaceChildren(row);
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

  const customerKey = note => note.customerDocument || `nome:${(note.customerName || '').trim().toUpperCase()}`;

  function receivableState(item) {
    if (item.paidAt) return { key: 'paid', label: `Pago em ${formatDate(item.paidAt)}`, tone: '' };
    if (item.cancelled) return { key: 'cancelled', label: 'Nota cancelada', tone: 'suspended' };
    if (item.dueDate < todayIso()) return { key: 'late', label: 'Atrasado', tone: 'ended' };
    return { key: 'open', label: 'Em aberto', tone: 'scheduled' };
  }

  // ---------- Carregamento ----------
  function fillYears() {
    if (el.year.options.length) return;
    const current = new Date().getFullYear();
    for (let year = current; year >= current - 4; year--) el.year.add(new Option(String(year), String(year)));
    el.year.value = String(current);
  }

  async function load() {
    if (loading) return;
    loading = true;
    el.refresh.disabled = true;
    say(el.status, `Buscando as notas de ${el.year.value} na Brasil NFe… pode levar alguns segundos.`);
    try {
      data = await request('GET', `?view=control&year=${encodeURIComponent(el.year.value)}`);
      // Recebimento de nota que foi cancelada depois.
      const cancelledKeys = new Set(data.notes.filter(note => note.status === 2).map(note => note.key));
      data.receivables.forEach(item => { item.cancelled = cancelledKeys.has(item.key); });
      say(el.status, data.failedMonths.length
        ? `A Brasil NFe não respondeu para ${data.failedMonths.map(month => monthNames[Number(month.slice(5)) - 1]).join(', ')}. Clique em Atualizar para tentar de novo.`
        : '', data.failedMonths.length ? 'error' : '');
      render();
    } catch (error) {
      say(el.status, error.message, 'error');
    } finally {
      loading = false;
      el.refresh.disabled = false;
    }
  }

  function render() {
    renderKpis();
    renderMonths();
    renderCustomers();
    renderReceivables();
  }

  // ---------- Resumo ----------
  function renderKpis() {
    const authorized = data.notes.filter(note => note.status === 1);
    const cancelled = data.notes.filter(note => note.status === 2);
    const sum = list => list.reduce((total, item) => total + (item.value || 0), 0);
    const pending = data.receivables.filter(item => !item.paidAt && !item.cancelled);
    const late = pending.filter(item => item.dueDate < todayIso());
    el.summary.textContent = `${data.notes.length} nota(s) em ${data.year} · ${data.environmentLabel}`;
    el.total.textContent = money.format(sum(authorized));
    el.totalSub.textContent = `${authorized.length} nota(s) autorizada(s)`;
    el.cancelled.textContent = String(cancelled.length);
    el.cancelledSub.textContent = cancelled.length ? `${money.format(sum(cancelled))} cancelados` : 'Nenhuma nota cancelada';
    el.open.textContent = money.format(sum(pending));
    el.openSub.textContent = `${pending.length} recebimento(s) pendente(s)`;
    el.late.textContent = money.format(sum(late));
    el.lateSub.textContent = late.length ? `${late.length} vencido(s)` : 'Nada vencido';
  }

  function monthRows() {
    const rows = monthNames.map((name, index) => ({ name, index, authorized: 0, authorizedValue: 0, cancelled: 0, cancelledValue: 0, denied: 0 }));
    data.notes.forEach(note => {
      const month = Number(String(note.month || note.issuedAt).slice(5, 7)) - 1;
      const row = rows[month];
      if (!row) return;
      if (note.status === 1) { row.authorized++; row.authorizedValue += note.value; }
      else if (note.status === 2) { row.cancelled++; row.cancelledValue += note.value; }
      else if (note.status === 3) row.denied++;
    });
    return rows;
  }

  function renderMonths() {
    const rows = monthRows();
    const lastMonth = Number(data.year) < new Date().getFullYear() ? 11 : new Date().getMonth();
    const visible = rows.filter(row => row.index <= lastMonth);
    if (!visible.length) {
      emptyRow(el.monthBody, 6, 'Nenhum mês para mostrar.');
    } else {
      el.monthBody.replaceChildren(...visible.slice().reverse().map(row => {
        const tr = document.createElement('tr');
        tr.append(cell(row.name), cell(String(row.authorized)), cell(money.format(row.authorizedValue)), cell(String(row.cancelled)), cell(money.format(row.cancelledValue)), cell(String(row.denied)));
        return tr;
      }));
    }
    drawChart(visible);
  }

  function drawChart(rows) {
    const container = el.chart;
    const existing = window.echarts && window.echarts.getInstanceByDom(container);
    if (!rows.some(row => row.authorizedValue || row.cancelledValue)) {
      if (existing) existing.dispose();
      container.replaceChildren();
      const empty = document.createElement('div');
      empty.className = 'chart-empty';
      empty.textContent = 'Nenhuma nota emitida neste ano.';
      container.append(empty);
      return;
    }
    if (!window.echarts) return;
    let chart = existing;
    if (!chart) {
      container.replaceChildren();
      chart = window.echarts.init(container, null, { renderer: 'canvas' });
      if (typeof ResizeObserver === 'function') new ResizeObserver(() => chart.resize()).observe(container);
    }
    container.setAttribute('role', 'img');
    container.setAttribute('aria-label', `Valor autorizado por mês em ${data.year}`);
    const font = 'Montserrat, system-ui, sans-serif';
    chart.setOption({
      textStyle: { fontFamily: font },
      animation: !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      grid: { left: 8, right: 12, top: 28, bottom: 8, containLabel: true },
      legend: { top: 0, right: 0, textStyle: { color: '#4a5878' }, data: ['Autorizado', 'Cancelado'] },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: '#0a1c59',
        borderWidth: 0,
        textStyle: { color: '#f8f8f8', fontFamily: font },
        formatter: params => {
          const row = rows[params[0].dataIndex];
          return `${row.name}<br>Autorizado: ${money.format(row.authorizedValue)} (${row.authorized})<br>Cancelado: ${money.format(row.cancelledValue)} (${row.cancelled})`;
        }
      },
      xAxis: { type: 'category', data: rows.map(row => shortMonths[row.index]), axisLine: { lineStyle: { color: '#c9d7e2' } }, axisTick: { show: false }, axisLabel: { color: '#4a5878' } },
      yAxis: { type: 'value', splitLine: { lineStyle: { color: '#dde8ef' } }, axisLabel: { color: '#4a5878', formatter: value => money.format(value).replace(',00', '') } },
      series: [
        { name: 'Autorizado', type: 'bar', stack: 'notas', barMaxWidth: 34, itemStyle: { color: '#2e51c5', borderRadius: [0, 0, 0, 0] }, data: rows.map(row => Math.round(row.authorizedValue * 100) / 100) },
        { name: 'Cancelado', type: 'bar', stack: 'notas', barMaxWidth: 34, itemStyle: { color: '#91a1b2', borderRadius: [6, 6, 0, 0] }, data: rows.map(row => Math.round(row.cancelledValue * 100) / 100) }
      ]
    }, true);
    chart.resize();
  }

  // ---------- Notas por cliente ----------
  function customerRows() {
    const map = new Map();
    data.notes.forEach(note => {
      const key = customerKey(note);
      if (!map.has(key)) map.set(key, { key, name: note.customerName || 'Sem destinatário', document: note.customerDocument || '', notes: [], authorized: 0, value: 0, cancelled: 0, last: '' });
      const row = map.get(key);
      row.notes.push(note);
      if (note.status === 1) { row.authorized++; row.value += note.value; }
      if (note.status === 2) row.cancelled++;
      if (String(note.issuedAt) > row.last) row.last = String(note.issuedAt);
    });
    return [...map.values()].sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, 'pt-BR'));
  }

  function renderCustomers() {
    const term = el.customerSearch.value.trim().toUpperCase();
    const termDigits = term.replace(/\D/g, '');
    const rows = customerRows().filter(row => !term
      || row.name.toUpperCase().includes(term)
      || (termDigits && row.document.includes(termDigits)));
    if (!rows.length) {
      emptyRow(el.customerBody, 6, term ? 'Nenhum cliente encontrado.' : 'Nenhuma nota emitida neste ano.');
      return;
    }
    const out = [];
    rows.forEach(row => {
      const tr = document.createElement('tr');
      tr.className = 'control-customer-row';
      tr.tabIndex = 0;
      tr.setAttribute('aria-expanded', String(expanded.has(row.key)));
      const nameCell = cell(`${expanded.has(row.key) ? '▾' : '▸'} ${row.name}`);
      tr.append(nameCell, cell(formatDocument(row.document)), cell(String(row.authorized)), cell(money.format(row.value)), cell(String(row.cancelled)), cell(formatDate(row.last)));
      const toggle = () => {
        if (expanded.has(row.key)) expanded.delete(row.key); else expanded.add(row.key);
        renderCustomers();
      };
      tr.addEventListener('click', toggle);
      tr.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(); }
      });
      out.push(tr);
      if (expanded.has(row.key)) {
        const detail = document.createElement('tr');
        detail.className = 'control-detail-row';
        const td = document.createElement('td');
        td.colSpan = 6;
        const list = document.createElement('ul');
        row.notes.slice().sort((a, b) => String(b.issuedAt).localeCompare(String(a.issuedAt))).forEach(note => {
          const li = document.createElement('li');
          const status = note.status === 1 ? 'Autorizada' : note.status === 2 ? 'Cancelada' : note.status === 3 ? 'Denegada' : 'Em processamento';
          li.textContent = `${formatDate(note.issuedAt)} · NF-e ${note.number ?? '—'} · ${money.format(note.value)} · ${status}`;
          list.append(li);
        });
        td.append(list);
        detail.append(td);
        out.push(detail);
      }
    });
    el.customerBody.replaceChildren(...out);
  }

  // ---------- Recebimentos ----------
  function renderReceivables() {
    const filter = el.receivableFilter.value;
    const list = data.receivables
      .map(item => ({ item, state: receivableState(item) }))
      .filter(({ state }) => filter === 'all'
        || (filter === 'open' && (state.key === 'open' || state.key === 'late'))
        || state.key === filter)
      .sort((a, b) => String(a.item.dueDate).localeCompare(String(b.item.dueDate)));
    if (!list.length) {
      const messages = { open: 'Nenhum recebimento em aberto.', late: 'Nenhum recebimento atrasado.', paid: 'Nenhum recebimento pago.', all: 'Nenhum recebimento lançado.' };
      emptyRow(el.receivableBody, 7, messages[filter]);
      return;
    }
    el.receivableBody.replaceChildren(...list.map(({ item, state }) => {
      const tr = document.createElement('tr');
      const noteCell = cell(`NF-e ${item.number ?? '—'}`);
      if (item.method && methodNames[item.method]) noteCell.title = methodNames[item.method];
      const statusCell = document.createElement('td');
      statusCell.append(badge(state.label, state.tone));
      if (item.note) statusCell.title = item.note;
      const actions = document.createElement('td');
      actions.className = 'sales-actions';
      if (!item.paidAt) {
        const pay = smallButton('Recebido hoje');
        pay.addEventListener('click', () => quickPay(item, pay));
        actions.append(pay);
      }
      const edit = smallButton('Editar');
      edit.addEventListener('click', () => openForm(item));
      const remove = smallButton('Remover', true);
      remove.addEventListener('click', () => removeReceivable(item, remove));
      actions.append(edit, remove);
      tr.append(noteCell, cell(item.customerName || formatDocument(item.customerDocument)), cell(formatDate(item.issuedAt)), cell(formatDate(item.dueDate)), cell(money.format(item.value || 0)), statusCell, actions);
      return tr;
    }));
  }

  function upsertLocal(saved) {
    const index = data.receivables.findIndex(item => item.key === saved.key);
    const cancelled = data.notes.some(note => note.key === saved.key && note.status === 2);
    const value = { ...saved, cancelled };
    if (index >= 0) data.receivables[index] = value; else data.receivables.push(value);
  }

  async function save(receivable) {
    const { receivable: saved } = await request('POST', '', { action: 'saveReceivable', receivable });
    upsertLocal(saved);
    renderKpis();
    renderReceivables();
    return saved;
  }

  async function quickPay(item, button) {
    button.disabled = true;
    try {
      await save({ ...item, paidAt: todayIso() });
      say(el.status, `Recebimento da NF-e ${item.number ?? ''} marcado como pago.`, 'ok');
    } catch (error) {
      say(el.status, error.message, 'error');
      button.disabled = false;
    }
  }

  async function removeReceivable(item, button) {
    if (!window.confirm(`Remover o recebimento da NF-e ${item.number ?? ''} (${money.format(item.value || 0)})? A nota não é alterada.`)) return;
    button.disabled = true;
    try {
      await request('POST', '', { action: 'removeReceivable', key: item.key });
      data.receivables = data.receivables.filter(entry => entry.key !== item.key);
      renderKpis();
      renderReceivables();
      say(el.status, 'Recebimento removido.', 'ok');
    } catch (error) {
      say(el.status, error.message, 'error');
      button.disabled = false;
    }
  }

  function openForm(item) {
    editingKey = item ? item.key : null;
    el.formTitle.textContent = item ? `Editar recebimento da NF-e ${item.number ?? ''}` : 'Lançar recebimento';
    const used = new Set(data.receivables.map(entry => entry.key));
    const candidates = data.notes.filter(note => note.status === 1 && note.key && (!used.has(note.key) || note.key === editingKey));
    if (!item && !candidates.length) {
      say(el.status, 'Todas as notas autorizadas deste ano já têm recebimento lançado.', 'ok');
      return;
    }
    const options = item
      ? [new Option(`NF-e ${item.number ?? '—'} · ${item.customerName || formatDocument(item.customerDocument)} · ${money.format(item.value || 0)}`, item.key)]
      : candidates.map(note => new Option(`NF-e ${note.number ?? '—'} · ${formatDate(note.issuedAt)} · ${note.customerName || 'Sem destinatário'} · ${money.format(note.value)}`, note.key));
    el.formNote.replaceChildren(...options);
    el.formNote.disabled = Boolean(item);
    const note = item || candidates[0];
    el.formValue.value = (note.value || 0).toFixed(2).replace('.', ',');
    el.formDue.value = item ? item.dueDate : addDays(String(note.issuedAt).slice(0, 10) || todayIso(), 30);
    el.formPaid.value = item ? item.paidAt || '' : '';
    el.formText.value = item ? item.note || '' : '';
    say(el.formStatus, '');
    el.form.hidden = false;
    el.form.scrollIntoView({ block: 'nearest' });
    (item ? el.formDue : el.formNote).focus();
  }

  function syncFormNote() {
    const note = data.notes.find(entry => entry.key === el.formNote.value);
    if (!note || editingKey) return;
    el.formValue.value = (note.value || 0).toFixed(2).replace('.', ',');
    el.formDue.value = addDays(String(note.issuedAt).slice(0, 10) || todayIso(), 30);
  }

  async function submitForm(event) {
    event.preventDefault();
    const key = editingKey || el.formNote.value;
    const note = data.notes.find(entry => entry.key === key);
    const previous = data.receivables.find(entry => entry.key === key);
    const value = parseDecimal(el.formValue.value);
    if (!key) return say(el.formStatus, 'Escolha a nota.', 'error');
    if (!Number.isFinite(value) || value < 0) return say(el.formStatus, 'Valor inválido.', 'error');
    if (!el.formDue.value) return say(el.formStatus, 'Informe o vencimento.', 'error');
    const source = previous || {};
    el.formSave.disabled = true;
    try {
      await save({
        key,
        number: note ? note.number : source.number ?? null,
        customerName: note ? note.customerName : source.customerName || '',
        customerDocument: note ? note.customerDocument : source.customerDocument || '',
        issuedAt: String(note ? note.issuedAt : source.issuedAt || '').slice(0, 10),
        value: Math.round(value * 100) / 100,
        method: source.method || '',
        dueDate: el.formDue.value,
        paidAt: el.formPaid.value || '',
        note: el.formText.value.trim()
      });
      el.form.hidden = true;
      say(el.status, 'Recebimento salvo.', 'ok');
    } catch (error) {
      say(el.formStatus, error.message, 'error');
    } finally {
      el.formSave.disabled = false;
    }
  }

  // ---------- Excel ----------
  function exportExcel() {
    if (!data) return;
    if (!window.XLSX) {
      say(el.status, 'A biblioteca do Excel ainda está carregando. Tente de novo em instantes.', 'error');
      return;
    }
    const statusName = status => (status === 1 ? 'Autorizada' : status === 2 ? 'Cancelada' : status === 3 ? 'Denegada' : 'Em processamento');
    const months = monthRows().map(row => ({
      Mês: row.name, Autorizadas: row.authorized, 'Valor autorizado': Math.round(row.authorizedValue * 100) / 100,
      Canceladas: row.cancelled, 'Valor cancelado': Math.round(row.cancelledValue * 100) / 100, Denegadas: row.denied
    }));
    const customers = customerRows().map(row => ({
      Cliente: row.name, 'CPF/CNPJ': formatDocument(row.document), 'Notas autorizadas': row.authorized,
      'Valor autorizado': Math.round(row.value * 100) / 100, Canceladas: row.cancelled, 'Última nota': formatDate(row.last)
    }));
    const notes = data.notes.map(note => ({
      Emissão: formatDate(note.issuedAt), Número: note.number, Série: note.series, Cliente: note.customerName,
      'CPF/CNPJ': formatDocument(note.customerDocument), Valor: note.value, Situação: statusName(note.status), Chave: note.key
    }));
    const receivables = data.receivables.map(item => ({
      Nota: item.number, Cliente: item.customerName, Emissão: formatDate(item.issuedAt), Vencimento: formatDate(item.dueDate),
      Valor: item.value, Situação: receivableState(item).label, Forma: methodNames[item.method] || '', Observação: item.note || ''
    }));
    const book = window.XLSX.utils.book_new();
    [['Resumo por mês', months], ['Por cliente', customers], ['Notas', notes], ['Recebimentos', receivables]].forEach(([name, rows]) => {
      window.XLSX.utils.book_append_sheet(book, window.XLSX.utils.json_to_sheet(rows.length ? rows : [{ Aviso: 'Sem dados' }]), name);
    });
    window.XLSX.writeFile(book, `Controle notas ${data.year}.xlsx`);
  }

  // ---------- Eventos ----------
  // Os anos existem desde o início, para o filtro da URL (?ano=) valer antes de a aba abrir.
  fillYears();
  document.addEventListener('gelobb:invoice-tab', event => {
    if (!event.detail || event.detail.view !== 'control') return;
    fillYears();
    if (!data || data.year !== Number(el.year.value)) load();
  });
  document.addEventListener('gelobb:invoice-emitted', () => { data = null; });
  el.year.addEventListener('change', load);
  el.refresh.addEventListener('click', load);
  el.exportButton.addEventListener('click', exportExcel);
  el.customerSearch.addEventListener('input', () => { if (data) renderCustomers(); });
  el.receivableFilter.addEventListener('change', () => { if (data) renderReceivables(); });
  el.receivableNew.addEventListener('click', () => { if (data) openForm(null); });
  el.formNote.addEventListener('change', syncFormNote);
  el.formCancel.addEventListener('click', () => { el.form.hidden = true; });
  el.form.addEventListener('submit', submitForm);
})();
