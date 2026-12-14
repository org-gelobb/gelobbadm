const test = require('node:test');
const assert = require('node:assert/strict');
const { buildCashflow, seriesUpcoming, HORIZON_DAYS } = require('../api/_lib/cashflow');

const TODAY = '2026-12-14';
const base = overrides => ({ today: TODAY, balance: { amount: 1000, date: TODAY }, receivableDays: 30, ...overrides });
const day = (result, date) => result.days.find(entry => entry.date === date);

test('projeta 90 dias a partir de hoje', () => {
  const result = buildCashflow(base({}));
  assert.equal(result.days.length, HORIZON_DAYS);
  assert.equal(result.days[0].date, TODAY);
  assert.equal(result.days[89].date, '2027-03-13');
});

test('conta vencida entra em hoje e marcada como atrasada', () => {
  const result = buildCashflow(base({ bills: [{ id: 'a', title: 'Luz', amount: 200, due_date: '2026-12-01', paid_at: null }] }));
  assert.equal(day(result, TODAY).outflow, 200);
  assert.equal(day(result, TODAY).items[0].late, true);
});

test('conta paga e conta depois da janela ficam de fora', () => {
  const result = buildCashflow(base({
    bills: [
      { id: 'a', title: 'Paga', amount: 50, due_date: '2026-12-20', paid_at: '2026-12-10T00:00:00Z' },
      { id: 'b', title: 'Longe', amount: 70, due_date: '2027-06-01', paid_at: null }
    ]
  }));
  assert.equal(result.days.reduce((sum, entry) => sum + entry.outflow, 0), 0);
});

test('recebimento de nota entra no vencimento e o pago não entra', () => {
  const result = buildCashflow(base({
    noteReceivables: [
      { key: '1', number: 10, customerName: 'Bar', value: 300, dueDate: '2026-12-20', paidAt: '' },
      { key: '2', number: 11, customerName: 'Loja', value: 999, dueDate: '2026-12-21', paidAt: '2026-12-15' }
    ]
  }));
  assert.equal(day(result, '2026-12-20').inflow, 300);
  assert.equal(day(result, '2026-12-21').inflow, 0);
});

test('venda á receber usa a data da venda mais o prazo; vencida cai em hoje', () => {
  const result = buildCashflow(base({
    receivableDays: 15,
    sales: [
      { id: 's1', sale_date: '2026-12-10', total: 120, payment: 'a_receber' },
      { id: 's2', sale_date: '2026-10-01', total: 80, payment: 'a_receber' }
    ]
  }));
  assert.equal(day(result, '2026-12-25').inflow, 120);
  assert.equal(day(result, TODAY).inflow, 80);
});

test('boleto do app vencido (sem baixa possível) não entra; a vencer entra', () => {
  const result = buildCashflow(base({
    sales: [
      { id: 's1', sale_date: '2026-10-01', total: 500, payment: 'boleto' },
      { id: 's2', sale_date: '2026-12-10', total: 60, payment: 'boleto' }
    ]
  }));
  assert.equal(day(result, TODAY).inflow, 0);
  assert.equal(day(result, '2027-01-09').inflow, 60);
});

test('parcela de nota de entrada com aviso de conta não é contada duas vezes', () => {
  const incoming = {
    a: { number: 1, supplierName: 'Fornecedor A', launch: { dueDates: [{ date: '2026-12-20', value: 100 }], billIds: ['b1'], paidAt: '' } },
    b: { number: 2, supplierName: 'Fornecedor B', launch: { dueDates: [{ date: '2026-12-20', value: 40 }, { date: '2027-01-20', value: 40 }], billIds: [], paidAt: '' } },
    c: { number: 3, supplierName: 'Fornecedor C', launch: { dueDates: [{ date: '2026-12-22', value: 900 }], billIds: [], paidAt: '2026-12-01' } }
  };
  const bills = [{ id: 'b1', title: 'NF-e 1', amount: 100, due_date: '2026-12-20', paid_at: null }];
  const result = buildCashflow(base({ incoming, bills }));
  assert.equal(day(result, '2026-12-20').outflow, 140); // conta de 100 + parcela B de 40, sem a parcela A repetida
  assert.equal(day(result, '2026-12-22').outflow, 0); // nota paga
  assert.equal(day(result, '2027-01-20').outflow, 40);
});

const monthlySeries = overrides => ({
  id: 'ser', title: 'Aluguel', amount: 1500, active: true, starts_on: '2026-10-05', ends_on: null, max_count: null,
  occurrence_offset: 0, last_occurrence: 2, last_due_on: '2026-11-05', rule: { unit: 'month', interval: 1, mode: 'day', day: 5 }, ...overrides
});

test('recorrente prevista aparece em todo o período e não repete a já criada', () => {
  // ocorrências 1 e 2 (05/10 e 05/11) já são contas; a 3 é 05/12 (já passou, cai em hoje), a 4 é 05/01, a 5 é 05/02, a 6 é 05/03
  const result = buildCashflow(base({ series: [monthlySeries()] }));
  assert.equal(day(result, TODAY).outflow, 1500);
  assert.equal(day(result, '2027-01-05').outflow, 1500);
  assert.equal(day(result, '2027-02-05').outflow, 1500);
  assert.equal(day(result, '2027-03-05').outflow, 1500);
  assert.equal(result.days.reduce((sum, entry) => sum + entry.outflow, 0), 6000);
});

test('recorrente usa o valor da conta mais recente da série', () => {
  const result = buildCashflow(base({
    series: [monthlySeries({ last_occurrence: 3, last_due_on: '2026-12-05' })],
    seriesBills: [{ series_id: 'ser', occurrence: 3, amount: 1600 }, { series_id: 'ser', occurrence: 2, amount: 1500 }]
  }));
  assert.equal(day(result, '2027-01-05').outflow, 1600);
});

test('série parada ou encerrada não gera previsão', () => {
  assert.equal([...seriesUpcoming(monthlySeries({ active: false }))].length, 0);
  const result = buildCashflow(base({ series: [monthlySeries({ ends_on: '2027-01-31' })] }));
  assert.equal(result.days.reduce((sum, entry) => sum + entry.outflow, 0), 3000); // 05/12 (hoje) e 05/01
});

test('dia útil pula fim de semana e feriado', () => {
  const series = monthlySeries({ starts_on: '2026-12-01', last_occurrence: 0, last_due_on: null, rule: { unit: 'month', interval: 1, mode: 'business', business: 5 } });
  const dates = [];
  for (const item of seriesUpcoming(series)) {
    if (item.due > '2027-03-31') break;
    dates.push(item.due);
  }
  // dez/2026: 1,2,3,4 (qui) e 7 (seg) = 5º dia útil; jan/2027: 1/1 feriado, 4,5,6,7 e 8 = 5º dia útil
  assert.deepEqual(dates.slice(0, 2), ['2026-12-07', '2027-01-08']);
});

test('primeiro dia com saldo negativo vira alerta com o valor que falta', () => {
  const result = buildCashflow(base({
    balance: { amount: 500, date: TODAY },
    bills: [
      { id: 'a', title: 'A', amount: 300, due_date: '2026-12-16', paid_at: null },
      { id: 'b', title: 'B', amount: 400, due_date: '2026-12-18', paid_at: null }
    ],
    noteReceivables: [{ key: '1', number: 1, customerName: 'X', value: 1000, dueDate: '2026-12-30', paidAt: '' }]
  }));
  assert.deepEqual(result.alert, { date: '2026-12-18', shortfall: 200, balance: -200 });
  assert.equal(day(result, '2026-12-30').balance, 800);
});

test('sem saldo informado não há saldo previsto nem alerta', () => {
  const result = buildCashflow(base({ balance: null, bills: [{ id: 'a', title: 'A', amount: 300, due_date: '2026-12-16', paid_at: null }] }));
  assert.equal(result.alert, null);
  assert.equal(result.days[0].balance, null);
  assert.equal(day(result, '2026-12-16').outflow, 300);
});

test('saldo com mais de 7 dias esconde o alerta mas guarda a projeção', () => {
  const result = buildCashflow(base({
    balance: { amount: 100, date: '2026-12-01' },
    bills: [{ id: 'a', title: 'A', amount: 300, due_date: '2026-12-16', paid_at: null }]
  }));
  assert.equal(result.stale, true);
  assert.equal(result.alert, null);
  assert.equal(result.projectedNegative.date, '2026-12-16');
  assert.equal(result.balance.ageDays, 13);
});

test('itens sem valor não somam e vão para o aviso', () => {
  const result = buildCashflow(base({
    bills: [{ id: 'a', title: 'Sem valor', amount: null, due_date: '2026-12-16', paid_at: null }]
  }));
  assert.equal(day(result, '2026-12-16').outflow, 0);
  assert.equal(result.missing.length, 1);
  assert.equal(result.missing[0].label, 'Sem valor');
});
