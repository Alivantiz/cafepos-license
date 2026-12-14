// «Платежи» — кто когда платит: календарь ожидаемых продлений. Открывается
// тапом по плитке «Ожидается за 30 дней» в Сводке. Блок «Ближайшие платежи»
// из старой Сводки ушёл вместе со списками «требует внимания», а вопрос «кто
// и когда должен заплатить» остался — отвечаем на него отдельным списком.
import { Modal } from '../ui'
import { daysLeft, money, fmtDate, paidClaim, plural } from '../api'

const DAY = 86400000

// Группы по дате срока: просроченные (последние 30 дней — дальше это уже не
// «ждём платёж», а ушедший клиент), эта неделя, следующая, позже в месяце.
export function paymentGroups(licenses, now = Date.now()) {
  const rows = (licenses || []).filter(c => !c.revoked && !c.hidden && c.expires_at)
    .map(c => ({ c, t: new Date(c.expires_at).getTime() }))
    .filter(r => r.t > now - 30 * DAY && r.t <= now + 30 * DAY)
    .sort((a, b) => a.t - b.t)
  const groups = [
    { id: 'overdue', title: 'Просрочены', test: r => r.t <= now },
    { id: 'week', title: 'Эта неделя', test: r => r.t > now && r.t <= now + 7 * DAY },
    { id: 'next', title: 'Следующая неделя', test: r => r.t > now + 7 * DAY && r.t <= now + 14 * DAY },
    { id: 'later', title: 'Через 2–4 недели', test: r => r.t > now + 14 * DAY },
  ]
  return groups.map(g => {
    const items = rows.filter(g.test).map(r => r.c)
    return { ...g, items, sum: items.reduce((s, c) => s + (c.price || 0), 0) }
  }).filter(g => g.items.length)
}

export default function Payments({ licenses, onOpen, onClose }) {
  const groups = paymentGroups(licenses)
  return (
    <Modal title="Платежи" onClose={onClose}>
      {!groups.length && <div className="muted2">В ближайшие 30 дней платежей нет.</div>}
      {groups.map(g => (
        <div key={g.id} style={{ marginBottom: 14 }}>
          <div className="grp" style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span>{g.title} <span className="c">{g.items.length}</span></span>
            {g.sum > 0 && <span>{money(g.sum)}</span>}
          </div>
          {g.items.map(c => {
            const d = daysLeft(c.expires_at)
            const late = g.id === 'overdue'
            return (
              <button key={c.subject || c.id} className="lr" onClick={() => { onClose(); onOpen(c) }}>
                <div className="body">
                  <div className="t">{c.customer || c.machine_id}</div>
                  <div className="m" style={late ? { color: 'var(--bad)' } : undefined}>
                    {fmtDate(c.expires_at).slice(0, 5)}
                    {late ? ` · ${-d} ${plural(-d, ['день', 'дня', 'дней'])} назад` : d <= 1 ? ' · сегодня-завтра' : ''}
                    {paidClaim(c) ? ' · нажал «Я оплатил»' : ''}
                  </div>
                </div>
                <span className="v">{c.price ? money(c.price) : '— ₸'}</span>
              </button>
            )
          })}
        </div>
      ))}
    </Modal>
  )
}
