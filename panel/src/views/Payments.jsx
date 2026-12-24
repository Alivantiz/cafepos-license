// «Платежи» — кто когда платит. Открывается с плитки «Ожидается» на «Сводке»:
// первая группа — ровно те деньги, что на плитке, дальше следующий месяц.
import { Modal } from '../ui'
import { daysLeft, money, fmtDate, paidClaim, plural } from '../api'

const DAY = 86400000

// Месяц считаем по часам владельца и клиентов — Казахстан, UTC+5 без
// перехода на летнее время. По UTC декабрь начинался бы 1-го в 05:00 местного,
// и продление, записанное в полночь, уходило бы в ноябрь.
const TZ_MS = 5 * 3600000
const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь',
  'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь']

/** Деньги текущего календарного месяца.
 *  income — продления, записанные с 1-го числа по сейчас.
 *  expected — цены лицензий, чей срок кончается в этом месяце и ещё не продлён:
 *  и впереди (до конца месяца), и уже просроченные с 1-го числа — это тоже
 *  деньги этого месяца, которые пока не пришли. Продлённая лицензия сама
 *  уходит отсюда: её срок переезжает в следующий месяц. */
export function monthMoney(licenses, now = Date.now()) {
  const local = new Date(now + TZ_MS)
  const y = local.getUTCFullYear(), m = local.getUTCMonth()
  const start = Date.UTC(y, m, 1) - TZ_MS
  const end = Date.UTC(y, m + 1, 1) - TZ_MS
  const list = (licenses || []).filter(c => !c.hidden)
  const got = list.flatMap(c => c.renewals || []).filter(r => {
    const t = new Date(r.created_at).getTime()
    return r.amount > 0 && t >= start && t <= now
  })
  const soon = list.filter(c => {
    if (c.revoked || !c.expires_at) return false
    const t = new Date(c.expires_at).getTime()
    return t >= start && t < end
  })
  return {
    month: MONTHS[m],
    income: got.reduce((s, r) => s + r.amount, 0),
    count: got.length,
    expected: soon.reduce((s, c) => s + (c.price || 0), 0),
    soon,
    overdue: soon.filter(c => new Date(c.expires_at).getTime() <= now).length,
    noPrice: soon.filter(c => !c.price).length,
  }
}

const GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря']

/** Группы по календарю, а не «на этой неделе / через 2–4 недели»: сумма первой
 *  группы обязана совпасть с плиткой, с которой сюда пришли. */
export function paymentGroups(licenses, now = Date.now()) {
  const local = new Date(now + TZ_MS)
  const y = local.getUTCFullYear(), m = local.getUTCMonth()
  const from = (k) => Date.UTC(y, m + k, 1) - TZ_MS
  const at = (c) => new Date(c.expires_at).getTime()
  const rows = (licenses || []).filter(c => !c.revoked && !c.hidden && c.expires_at)
  return [
    // Первого числа вчерашний должник не должен пропасть: на плитке нового
    // месяца его уже нет, а платёж ещё ждём (30 дней, дальше — ушёл).
    { id: 'overdue', title: 'Просрочены с прошлого месяца', items: rows.filter(c => at(c) < from(0) && at(c) > now - 30 * DAY) },
    { id: 'month', title: `До конца ${GEN[m]}`, items: monthMoney(rows, now).soon },
    { id: 'next', title: MONTHS[(m + 1) % 12].replace(/^./, x => x.toUpperCase()), items: rows.filter(c => at(c) >= from(1) && at(c) < from(2)) },
  ].filter(g => g.items.length).map(g => ({
    ...g, items: [...g.items].sort((a, b) => at(a) - at(b)), sum: g.items.reduce((s, c) => s + (c.price || 0), 0),
  }))
}

const when = (d) => d <= 3 ? ` · ${d} ${plural(d, ['день', 'дня', 'дней'])}` : ''

export default function Payments({ licenses, onOpen, onClose }) {
  const groups = paymentGroups(licenses)
  return (
    <Modal title="Платежи" onClose={onClose}>
      {!groups.length && <div className="empty">Платежей не ждём</div>}
      {groups.map(g => (
        <div key={g.id}>
          <div className="grp">{g.title}{g.sum > 0 && <span className="spacer c">{money(g.sum)}</span>}</div>
          <div className="list">
            {g.items.map(c => {
              const d = daysLeft(c.expires_at)
              return (
                <button key={c.subject || c.id} className="lr" onClick={() => { onClose(); onOpen(c) }}>
                  <div className="body">
                    <div className="t">{c.customer || c.machine_id}</div>
                    <div className="m">
                      {paidClaim(c) && <><span className="t-green">оплатил</span> · </>}
                      {d <= 0
                        ? <span className="t-red">{fmtDate(c.expires_at).slice(0, 5)} · просрочен{-d ? ` ${-d} ${plural(-d, ['день', 'дня', 'дней'])}` : ''}</span>
                        : <>{fmtDate(c.expires_at).slice(0, 5)}{when(d)}</>}
                    </div>
                  </div>
                  <span className="v">{c.price ? money(c.price) : <span className="muted">нет цены</span>}</span>
                </button>
              )
            })}
          </div>
        </div>
      ))}
    </Modal>
  )
}
