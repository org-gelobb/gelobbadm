-- Contas a pagar: data e valor do pagamento.
-- Execute depois de 20261203120000_bill_reminders.sql. Pode ser executado mais de uma vez.
-- paid_at continua marcando quando a conta foi dada como paga no painel;
-- paid_on é a data em que ela foi paga de fato e paid_amount o valor pago (com juros ou desconto).

alter table public.bill_reminders add column if not exists paid_on date;
alter table public.bill_reminders add column if not exists paid_amount numeric(12, 2);

-- Contas já pagas antes desta migração: usa o dia em que foram marcadas e o valor da conta.
update public.bill_reminders
set paid_on = (paid_at at time zone 'America/Sao_Paulo')::date,
    paid_amount = coalesce(paid_amount, amount)
where paid_at is not null and paid_on is null;

alter table public.bill_reminders drop constraint if exists bill_reminders_paid_on_range;
alter table public.bill_reminders add constraint bill_reminders_paid_on_range
  check (paid_on is null or paid_on between date '2000-01-01' and date '2100-12-31');

alter table public.bill_reminders drop constraint if exists bill_reminders_paid_amount_range;
alter table public.bill_reminders add constraint bill_reminders_paid_amount_range
  check (paid_amount is null or (paid_amount >= 0 and paid_amount < 10000000000));

-- Conta paga tem data de pagamento; conta pendente não tem data nem valor pago.
alter table public.bill_reminders drop constraint if exists bill_reminders_payment_consistent;
alter table public.bill_reminders add constraint bill_reminders_payment_consistent
  check (
    (paid_at is null and paid_on is null and paid_amount is null)
    or (paid_at is not null and paid_on is not null)
  );

grant insert (title, amount, due_date, paid_at, paid_on, paid_amount) on public.bill_reminders to authenticated;
grant update (title, amount, due_date, paid_at, paid_on, paid_amount) on public.bill_reminders to authenticated;
