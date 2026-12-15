-- Agenda o worker do backup na planilha (veja SETUP.md, seção 9.5). NÃO é uma migração: tem dois valores
-- para você trocar antes de rodar, e o segredo não deve ir para o GitHub. Rode no SQL Editor do Supabase.
-- Antes, ative as extensões pg_cron e pg_net (Database > Extensions).
--
-- Troque:
--   https://SEU-PAINEL.vercel.app   -> o endereço de produção do painel (sem barra no final)
--   COLE_O_SEGREDO_AQUI             -> o mesmo valor de SHEET_WORKER_SECRET no Vercel (mínimo 24 caracteres)

select vault.create_secret('https://SEU-PAINEL.vercel.app', 'sheet_worker_url');
select vault.create_secret('COLE_O_SEGREDO_AQUI', 'sheet_worker_secret');

-- A cada minuto: esvazia a fila de envio.
select cron.schedule(
  'sheet-worker-outbox',
  '* * * * *',
  $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'sheet_worker_url') || '/api/sheet-worker',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-worker-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'sheet_worker_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  $$
);

-- Todo dia às 03:30 (Brasília): limpa a fila antiga e confere a planilha com o banco.
select cron.schedule(
  'sheet-worker-daily',
  '30 6 * * *',
  $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'sheet_worker_url') || '/api/sheet-worker?task=daily',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-worker-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'sheet_worker_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  $$
);

-- Para desligar: select cron.unschedule('sheet-worker-outbox'); select cron.unschedule('sheet-worker-daily');
