// Список «Клиенты» по точкам. Продают и продлевают магазину, а не кассе:
// у Улжан две кассы — это один клиент, один срок (продление точки сдвигает
// срок всех её касс, _worker.js /api/points/renew). Касса без точки — точка
// из одной кассы: её строка остаётся как была.
//
// Строка точки собирается так, чтобы фильтры, сортировка и статус списка
// работали с ней, как с обычной строкой кассы: те же поля (expires_at,
// revenue7, last_sale_at…), посчитанные по кассам точки.
//
// Выручку складываем: между кассами по сети ходят только заказы за столами
// (касса: electron/services/lan-orders.ts emitOrderSyncNow), розница у каждой
// кассы своя. У кафе со столами оплаченный зальный заказ сейчас попадает в
// итоги обеих касс — для таких точек сумма завышена, пока касса не начнёт
// присылать только свою выручку.
//
// Без импортов (React, api.js) — чтобы проверяться в node panel/test.js.

const dayLeft = (s) => (s ? Math.ceil((new Date(s) - Date.now()) / 86400000) : null)
const live = (c) => c.kind !== 'trial' && !c.revoked && (c.expires_at == null || dayLeft(c.expires_at) > 0)
const time = (s) => (s ? new Date(s).getTime() : 0)

/** Сумма дневных итогов касс по дням. */
function mergeDays(members) {
  const by = new Map()
  for (const m of members) {
    for (const d of m.days || []) {
      const a = by.get(d.day) || { day: d.day, revenue: 0, receipts: 0 }
      a.revenue += Number(d.revenue) || 0
      a.receipts += Number(d.receipts) || 0
      by.set(d.day, a)
    }
  }
  return [...by.values()].sort((a, b) => (a.day < b.day ? -1 : 1))
}

/** Срок точки — самый ранний среди живых касс: истекает одна — подсвечивается точка. */
function pointExpiry(members) {
  const pool = members.filter(live).length ? members.filter(live) : members
  if (pool.some(m => m.expires_at == null) && pool.every(m => m.expires_at == null)) return null
  return pool.filter(m => m.expires_at != null)
    .reduce((min, m) => (min == null || time(m.expires_at) < time(min) ? m.expires_at : min), null)
}

export function pointRow(point, members) {
  const sum = (k) => members.reduce((s, m) => s + (Number(m[k]) || 0), 0)
  const revenue30 = sum('revenue30'), receipts30 = sum('receipts30')
  const lastSale = members.reduce((t, m) => (time(m.last_sale_at) > time(t) ? m.last_sale_at : t), null)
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
    days: mergeDays(members),
    revenue7: sum('revenue7'),
    receipts7: sum('receipts7'),
    revenue30,
    receipts30,
    prevRevenue7: sum('prevRevenue7'),
    avgCheck: receipts30 ? Math.round(revenue30 / receipts30) : 0,
    last_sale_at: lastSale,
    registers: members.length,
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
  const one = (x) => `${x.customer || ''} ${x.contact || ''} ${x.machine_id || ''} ${x.subject || ''}`
  return (c.kind === 'point' ? [c.point.name, ...c.members.map(one)].join(' ') : one(c)).toLowerCase()
}
