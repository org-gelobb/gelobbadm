-- Agenda a limpeza do histórico de alterações (veja SETUP.md). NÃO é uma migração: depende da extensão pg_cron,
-- que se ativa em Database > Extensions. Rode no SQL Editor do Supabase, depois de 20261218120000_audit_finance_access.sql.

-- Todo dia às 03:00 (Brasília): apaga registros com mais de 12 meses.
select cron.schedule('audit-log-purge', '0 6 * * *', $$select public.purge_audit_log();$$);

-- Para desligar: select cron.unschedule('audit-log-purge');
