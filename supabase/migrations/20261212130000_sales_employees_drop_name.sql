-- Remove a coluna "name" antiga de sales_employees: o nome agora vem da pessoa (public.people).
-- Execute SÓ depois de publicar o painel (gelobbadm) e o app de vendas (gelobb-vendas) desta mudança
-- e de rodar 20261212120000_people.sql. Pode ser executado mais de uma vez.
alter table public.sales_employees drop column if exists name;
