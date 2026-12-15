# Fluxo de trabalho

Estas regras valem para qualquer pessoa ou agente (Claude Code) que mexa neste repositório.

## 1. Nunca implementar sem refinar
Funcionalidade nova ou mudança de comportamento **não começa pelo código**. Primeiro:

1. **Abrir uma issue** no GitHub (`org-gelobb/gelobbadm`), no formato: *Objetivo*, itens do que entra, *Decisões a confirmar* e *Critérios de aceite*.
2. **Refinar com o responsável pelo pedido**: perguntar o que for ambíguo (escopo, quem vê, retenção, dados pessoais, o que fica de fora) e anotar as respostas no corpo da issue.
3. O que ficar fora do escopo vira **sub-issue** própria, ligada à issue-mãe.
4. Só depois de o escopo estar confirmado, implementar.

Correção pequena e óbvia (typo, bug de uma linha) não precisa de issue.

## 2. Sempre partir da `main` atualizada
Antes de qualquer trabalho:

```bash
git checkout main
git pull
git checkout -b <tipo>/<assunto>   # feat/, fix/, chore/, docs/
```

Nunca commitar direto na `main` nem sair de uma branch antiga ou de outra feature.

## 3. Pull request
- Um PR por issue, a partir da branch criada da `main`.
- O corpo cita a issue (`Closes #N`, ou `Parte de #N` quando for só uma parte), explica o que muda, a **ordem de publicação** (migração antes do deploy, se houver) e o que foi testado.
- Rodar `npm test` antes de abrir. Mudança de banco: testar a migração num Postgres vazio.
- Quem faz o merge é o responsável pelo repositório.

## 4. Dois repositórios
O app de vendas dos funcionários é outro repositório (`org-gelobb/gelobb-vendas`). `api/_lib/sales.js` é idêntico nos dois: ao alterar um, copiar para o outro. Mudança que atravessa os dois leva um PR em cada, com a ordem de publicação descrita.

## 5. Banco (Supabase)
- Migrações novas em `supabase/migrations/`, idempotentes, com data maior que a última.
- Não aplicar migração em produção sem o responsável pedir; descrever no PR quando aplicar.
- O histórico de alterações (`audit_log`) só cresce: nunca desligar a trava de apagar fora de `purge_audit_log`.
