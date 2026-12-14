const crypto = require('crypto');

// Grava no audit_log (tabela só de inserção: ver 20261215120000_audit_log.sql) pelo servidor, com a chave
// service-role. Uma falha aqui não desfaz a alteração que já foi feita, mas fica no log do servidor.
async function recordAudit(client, actor, entries) {
  const list = (Array.isArray(entries) ? entries : [entries]).filter(Boolean);
  if (!list.length) return;
  const batchId = crypto.randomUUID();
  const rows = list.map(entry => ({
    batch_id: batchId,
    actor_id: actor && actor.id ? actor.id : null,
    actor_email: actor && actor.email ? String(actor.email).slice(0, 254) : '',
    area: entry.area || 'people',
    entity_type: entry.entityType,
    entity_id: String(entry.entityId),
    action: entry.action || 'update',
    field: entry.field === undefined ? null : entry.field,
    before: entry.before === undefined ? null : entry.before,
    after: entry.after === undefined ? null : entry.after,
    person_id: entry.personId ? String(entry.personId) : null,
    label: String(entry.label || '').slice(0, 200),
    meta: entry.meta || {}
  }));
  try {
    const { error } = await client.from('audit_log').insert(rows);
    if (error) console.error('Audit log write failed:', error.code, error.message);
  } catch (error) {
    console.error('Audit log write failed:', error && error.message);
  }
}

// Uma linha por campo que mudou entre dois objetos (só as chaves de `fields`).
function diffFields(before, after, fields) {
  return fields
    .filter(field => JSON.stringify(before[field] === undefined ? null : before[field]) !== JSON.stringify(after[field] === undefined ? null : after[field]))
    .map(field => ({ field, before: before[field] === undefined ? null : before[field], after: after[field] === undefined ? null : after[field] }));
}

module.exports = { recordAudit, diffFields };
