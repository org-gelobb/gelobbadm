// Fluxo de caixa: projeção de entradas e saídas dos próximos dias. Funções puras (sem banco nem rede),
// testadas em test/cashflow.test.js. As regras de recorrência são as mesmas de Contas a pagar (app.js:
// ruleDates, dateInMonth, seriesUpcoming), refeitas aqui com datas em UTC para o servidor.
// Se mudar a regra lá, mude aqui também.

const HORIZON_DAYS = 90;
const STALE_BALANCE_DAYS = 7;
const DEFAULT_RECEIVABLE_DAYS = 30;

// ---------- Datas (texto AAAA-MM-DD, contas em UTC) ----------
const utc = (year, monthIndex, day) => new Date(Date.UTC(year, monthIndex, day));
const isoOf = date => date.toISOString().slice(0, 10);

function parseIso(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
  if (!match) return null;
  const date = utc(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return isoOf(date) === value ? date : null;
}

function addDaysIso(value, days) {
  const date = parseIso(value);
  return date ? isoOf(utc(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days)) : '';
}

function daysBetween(from, to) {
  const a = parseIso(from);
  const b = parseIso(to);
  return a && b ? Math.round((b - a) / 86400000) : 0;
}

const addDays = (date, days) => utc(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days);
const daysInMonth = (year, monthIndex) => utc(year, monthIndex + 1, 0).getUTCDate();

// ---------- Recorrência ----------
function easterSunday(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return utc(year, month - 1, day);
}

const holidayCache = new Map();
function holidaysOf(year) {
  if (holidayCache.has(year)) return holidayCache.get(year);
  const fixed = ['01-01', '01-25', '04-21', '05-01', '07-09', '09-07', '10-12', '11-02', '11-15', '11-20', '12-25'];
  const easter = easterSunday(year);
  const mobile = [-48, -47, -2, 60].map(offset => isoOf(addDays(easter, offset)));
  const set = new Set([...fixed.map(day => `${year}-${day}`), ...mobile]);
  holidayCache.set(year, set);
  return set;
}

function isBusinessDay(date) {
  const weekday = date.getUTCDay();
  return weekday !== 0 && weekday !== 6 && !holidaysOf(date.getUTCFullYear()).has(isoOf(date));
}

function dateInMonth(rule, year, monthIndex) {
  const last = daysInMonth(year, monthIndex);
  if (rule.mode === 'last') return utc(year, monthIndex, last);
  if (rule.mode === 'weekday') {
    if (rule.nth >= 5) {
      const end = utc(year, monthIndex, last);
      return addDays(end, -((end.getUTCDay() - rule.weekday + 7) % 7));
    }
    const first = utc(year, monthIndex, 1);
    return addDays(first, ((rule.weekday - first.getUTCDay() + 7) % 7) + (rule.nth - 1) * 7);
  }
  if (rule.mode === 'business') {
    let count = 0;
    let lastBusiness = null;
    for (let day = 1; day <= last; day += 1) {
      const date = utc(year, monthIndex, day);
      if (!isBusinessDay(date)) continue;
      count += 1;
      lastBusiness = date;
      if (count === rule.business) return date;
    }
    return lastBusiness;
  }
  return utc(year, monthIndex, Math.min(rule.day || 1, last));
}

function* ruleDates(rule, startsOn) {
  const start = parseIso(startsOn);
  if (!start || !rule) return;
  const interval = Math.max(1, Math.floor(rule.interval || 1));
  if (rule.unit === 'day') {
    for (let period = 0; period < 5000; period += 1) yield addDays(start, period * interval);
    return;
  }
  const weekdays = [...new Set(rule.weekdays && rule.weekdays.length ? rule.weekdays : [start.getUTCDay()])].sort((a, b) => a - b);
  const datesOf = index => {
    if (rule.unit === 'week') {
      const weekStart = addDays(start, -start.getUTCDay() + index * 7);
      return weekdays.map(weekday => addDays(weekStart, weekday));
    }
    if (rule.unit === 'year') return [dateInMonth(rule, start.getUTCFullYear() + index, (rule.month || start.getUTCMonth() + 1) - 1)];
    return [dateInMonth(rule, start.getUTCFullYear(), start.getUTCMonth() + index)];
  };
  const shift = datesOf(0).some(date => date >= start) ? 0 : 1;
  for (let period = 0; period < 5000; period += 1) {
    for (const date of datesOf(shift + period * interval)) {
      if (date >= start) yield date;
    }
  }
}

function seriesAllows(series, occurrence, dueDate) {
  if (!series.active) return false;
  if (series.max_count && occurrence > series.max_count) return false;
  return !(series.ends_on && dueDate > series.ends_on);
}

// Próximas ocorrências da série que ainda não viraram conta (occurrence > last_occurrence).
function* seriesUpcoming(series) {
  if (!series.active) return;
  let count = 0;
  for (const date of ruleDates(series.rule, series.starts_on)) {
    count += 1;
    const occurrence = (series.occurrence_offset || 0) + count;
    if (occurrence <= series.last_occurrence) continue;
    const due = isoOf(date);
    if (!seriesAllows(series, occurrence, due)) return;
    yield { occurrence, due };
  }
}

// ---------- Projeção ----------
const roundMoney = value => Math.round(value * 100) / 100;
const isAmount = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));

// Entrada: { source, direction: 'in' | 'out', label, amount, dueDate, kind }.
// Itens com data antes de hoje (atrasados) caem em hoje; depois da janela, ficam de fora.
function placeItem(item, today, end) {
  const dueDate = parseIso(item.dueDate) ? item.dueDate : today;
  const late = dueDate < today;
  const date = late ? today : dueDate;
  if (date > end) return null;
  return { ...item, dueDate, date, late };
}

/**
 * input: {
 *   today,                                  // AAAA-MM-DD (São Paulo)
 *   balance: { amount, date, ... } | null,  // saldo informado mais recente
 *   receivableDays,                         // prazo padrão das vendas á receber
 *   bills: [{ id, title, amount, due_date, paid_at, series_id, occurrence }],        // contas não pagas
 *   seriesBills: [{ series_id, occurrence, amount }],                                // contas das séries (valor da mais recente)
 *   series: [bill_series],
 *   sales: [{ id, sale_date, seller_name, address, total, payment }],               // á receber e boleto, sem baixa
 *   noteReceivables: [{ key, number, customerName, value, dueDate, paidAt }],
 *   incoming: { [key]: { number, supplierName, launch: { dueDates, billIds, paidAt } } }
 * }
 */
function buildCashflow(input) {
  const today = input.today;
  const end = addDaysIso(today, HORIZON_DAYS - 1);
  const receivableDays = Number.isInteger(input.receivableDays) ? input.receivableDays : DEFAULT_RECEIVABLE_DAYS;
  const raw = [];

  // Entradas: recebimentos de notas em aberto.
  (input.noteReceivables || []).forEach(item => {
    if (!item || item.paidAt) return;
    raw.push({
      source: 'invoice', direction: 'in', dueDate: item.dueDate, amount: isAmount(item.value) ? Number(item.value) : null,
      label: `NF-e ${item.number ?? '—'} · ${item.customerName || 'Cliente'}`
    });
  });

  // Entradas: vendas do app sem vencimento = data da venda + prazo padrão.
  (input.sales || []).forEach(sale => {
    const dueDate = addDaysIso(sale.sale_date, receivableDays);
    // Boleto do app não tem baixa: o que já passou do prazo pode ter sido recebido, então só entra o que ainda vai vencer.
    if (sale.payment === 'boleto' && dueDate < today) return;
    raw.push({
      source: 'sale', direction: 'in', dueDate, amount: isAmount(sale.total) ? Number(sale.total) : null,
      label: `Venda ${sale.seller_name || ''}${sale.address ? ` · ${sale.address}` : ''}`.trim()
    });
  });

  // Saídas: contas a pagar não pagas.
  (input.bills || []).forEach(bill => {
    if (bill.paid_at) return;
    raw.push({
      source: 'bill', direction: 'out', dueDate: bill.due_date, amount: isAmount(bill.amount) ? Number(bill.amount) : null,
      label: bill.title || 'Conta a pagar'
    });
  });

  // Saídas: contas recorrentes que ainda não viraram conta.
  const latestAmount = new Map();
  const latestOccurrence = new Map();
  (input.seriesBills || []).forEach(bill => {
    if (!bill.series_id) return;
    if (!latestOccurrence.has(bill.series_id) || bill.occurrence > latestOccurrence.get(bill.series_id)) {
      latestOccurrence.set(bill.series_id, bill.occurrence);
      latestAmount.set(bill.series_id, bill.amount);
    }
  });
  (input.series || []).forEach(series => {
    const amount = latestOccurrence.has(series.id) ? latestAmount.get(series.id) : series.amount;
    for (const upcoming of seriesUpcoming(series)) {
      if (upcoming.due > end) break;
      raw.push({
        source: 'forecast', direction: 'out', dueDate: upcoming.due, amount: isAmount(amount) ? Number(amount) : null,
        label: `${series.title} (prevista)`
      });
    }
  });

  // Saídas: parcelas de notas de entrada sem aviso de conta. Se a nota criou avisos, eles já são contas a pagar.
  Object.values(input.incoming || {}).forEach(record => {
    const launch = record && record.launch;
    if (!launch || !Array.isArray(launch.dueDates) || launch.paidAt) return;
    if (Array.isArray(launch.billIds) && launch.billIds.length) return;
    const total = launch.dueDates.length;
    launch.dueDates.forEach((due, index) => {
      if (!due || !due.date) return;
      raw.push({
        source: 'parcel', direction: 'out', dueDate: due.date, amount: isAmount(due.value) ? Number(due.value) : null,
        label: `NF-e ${record.number ?? '—'} · ${record.supplierName || 'Fornecedor'}${total > 1 ? ` (${index + 1}/${total})` : ''}`
      });
    });
  });

  const placed = raw.map(item => placeItem(item, today, end)).filter(Boolean);
  const missing = placed.filter(item => item.amount === null)
    .map(item => ({ source: item.source, direction: item.direction, label: item.label, date: item.date, dueDate: item.dueDate }));

  const byDate = new Map();
  placed.filter(item => item.amount !== null).forEach(item => {
    if (!byDate.has(item.date)) byDate.set(item.date, []);
    byDate.get(item.date).push({
      source: item.source, direction: item.direction, label: item.label,
      amount: roundMoney(item.amount), dueDate: item.dueDate, late: item.late
    });
  });

  const balance = input.balance && isAmount(input.balance.amount) ? input.balance : null;
  let running = balance ? Number(balance.amount) : null;
  let alert = null;
  const days = [];
  for (let offset = 0; offset < HORIZON_DAYS; offset += 1) {
    const date = addDaysIso(today, offset);
    const items = (byDate.get(date) || []).sort((a, b) => (a.direction === b.direction ? a.label.localeCompare(b.label, 'pt-BR') : a.direction === 'in' ? -1 : 1));
    const inflow = roundMoney(items.filter(item => item.direction === 'in').reduce((sum, item) => sum + item.amount, 0));
    const outflow = roundMoney(items.filter(item => item.direction === 'out').reduce((sum, item) => sum + item.amount, 0));
    if (running !== null) running = roundMoney(running + inflow - outflow);
    if (running !== null && running < 0 && !alert) alert = { date, shortfall: roundMoney(-running), balance: running };
    days.push({ date, inflow, outflow, balance: running, items });
  }

  const balanceAgeDays = balance ? Math.max(0, daysBetween(balance.date, today)) : null;
  return {
    today,
    horizonDays: HORIZON_DAYS,
    receivableDays,
    balance: balance ? { ...balance, amount: Number(balance.amount), ageDays: balanceAgeDays } : null,
    stale: balance ? balanceAgeDays > STALE_BALANCE_DAYS : false,
    days,
    missing,
    alert: balance && !(balanceAgeDays > STALE_BALANCE_DAYS) ? alert : null,
    // Com o saldo velho o alerta de saldo negativo não vale: a tela e o sino pedem para atualizar o saldo.
    projectedNegative: balance ? alert : null
  };
}

module.exports = {
  HORIZON_DAYS,
  STALE_BALANCE_DAYS,
  DEFAULT_RECEIVABLE_DAYS,
  addDaysIso,
  daysBetween,
  parseIso,
  ruleDates,
  seriesUpcoming,
  buildCashflow
};
