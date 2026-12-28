// Список «Клиенты» по точкам. Продают и продлевают магазину, а не кассе:
// у Улжан две кассы — это один клиент, один срок (продление точки сдвигает
// срок всех её касс, _worker.js /api/points/renew). Касса без точки — точка
// из одной кассы: её строка остаётся как была.
//
// Строка точки собирается так, чтобы фильтры, сортировка и статус списка
// работали с ней, как с обычной строкой кассы: те же поля (expires_at,
// last_sale_at…), посчитанные по кассам точки. Выручку точки не считаем:
// владельцу панели она не нужна (решение 25.12.2026).
//
// Без импортов (React, api.js) — чтобы проверяться в node panel/test.js.

const dayLeft = (s) => (s ? Math.ceil((new Date(s) - Date.now()) / 86400000) : null)
const live = (c) => c.kind !== 'trial' && !c.revoked && (c.expires_at == null || dayLeft(c.expires_at) > 0)
const time = (s) => (s ? new Date(s).getTime() : 0)

/** Срок точки — самый ранний среди живых касс: истекает одна — подсвечивается точка. */
function pointExpiry(members) {
  const pool = members.filter(live).length ? members.filter(live) : members
  if (pool.some(m => m.expires_at == null) && pool.every(m => m.expires_at == null)) return null
  return pool.filter(m => m.expires_at != null)
    .reduce((min, m) => (min == null || time(m.expires_at) < time(min) ? m.expires_at : min), null)
}

export function pointRow(point, members) {
  const lastSale = members.reduce((t, m) => (time(m.last_sale_at) > time(t) ? m.last_sale_at : t), null)
  const lastSeen = members.reduce((t, m) => (time(m.last_seen_at) > time(t) ? m.last_seen_at : t), null)
  const sorted = [...members].sort((a, b) => String(a.customer || '').localeCompare(String(b.customer || ''), 'ru'))
  return {
    kind: 'point',
    subject: `point:${point.id}`,
    point,
    members: sorted,
    customer: point.name,
    contact: members.find(m => m.contact)?.contact ?? null,
    city: members.find(m => m.city)?.city ?? null,
    revoked: members.every(m => m.revoked),
    hidden: members.every(m => m.hidden),
    machine_id: members.some(m => m.machine_id) ? 'точка' : null,
    expires_at: pointExpiry(members),
    telemetry: members.some(m => m.telemetry),
    last_sale_at: lastSale,
    last_seen_at: lastSeen,
    registers: members.length,
    updates_off: members.some(m => m.updates_off),
  }
}

/**
 * Строки списка: точка с кассами (если в ней есть касса) + кассы без точки
 * и пробные как есть. Точка из одной кассы тоже сворачивается в строку точки:
 * имя у неё — имя точки, а кассу видно при раскрытии.
 */
export function groupByPoint(licenses = [], trials = [], points = []) {
  const byPoint = new Map()
  const singles = []
  const known = new Map(points.map(p => [p.id, p]))
  for (const l of licenses) {
    const p = l.point_id != null ? known.get(l.point_id) : null
    if (!p) { singles.push(l); continue }
    if (!byPoint.has(p.id)) byPoint.set(p.id, [])
    byPoint.get(p.id).push(l)
  }
  const groups = [...byPoint].map(([id, members]) => pointRow(known.get(id), members))
  return [...groups, ...singles, ...trials]
}

/** Текст для поиска: у точки — её имя и всё, что ищется у её касс. */
export function searchText(c) {
  const one = (x) => `${x.customer || ''} ${x.shop || ''} ${x.contact || ''} ${x.machine_id || ''} ${x.subject || ''}`
  return (c.kind === 'point' ? [c.point.name, ...c.members.map(one)].join(' ') : one(c)).toLowerCase()
}
