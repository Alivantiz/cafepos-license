// Список клиентов. Прежняя панель показывала имя, срок и кнопки; узнать,
// торгует ли заведение и сколько, было негде. Теперь в строке — живое:
// выручка за неделю, средний чек, когда последняя продажа.
import { useMemo, useState } from 'react'
import { daysLeft, daysAgo, fmtDate, money, agoText, isLive, useApi, plural } from '../api'
import { Tag, Spark, calendar, Modal } from '../ui'
import Cloud from './Cloud'
import { groupByPoint, searchText } from '../points'

const status = (c) => {
  if (c.kind === 'trial') return { tone: 'warn', text: 'проба' }
  if (c.revoked) return { tone: 'bad', text: 'отозвана' }
  const d = daysLeft(c.expires_at)
  if (d === null) return { tone: 'ok', text: 'бессрочная' }
  if (d <= 0) return { tone: 'bad', text: 'истекла' }
  if (d <= 14) return { tone: 'warn', text: `${d} дн` }
  return { tone: 'ok', text: fmtDate(c.expires_at) }
}

const FILTERS = [
  { id: 'all', label: 'Все' },
  { id: 'live', label: 'Платящие' },
  { id: 'trial', label: 'Проба' },
  { id: 'silent', label: 'Молчат' },
  { id: 'expiring', label: 'Истекают' },
  { id: 'hidden', label: 'Скрытые' },
]

// Подписывает ли облако лицензии. Молчаливая поломка этого секрета один раз
// уже остановила кассы у клиентов: активация выдавала файл, который касса не
// может проверить. Пока всё в порядке — строка не мозолит глаза.
// Состояние облака лицензий — не раздел, а индикатор: открывают его тогда,
// когда что-то сломалось. Отдельной вкладки он не стоил, зато строка отсюда
// разворачивается в полный опрос всех облачных функций.
function CloudHealth() {
  const { data } = useApi('health')
  const [open, setOpen] = useState(false)
  const details = open && (
    <Modal title="Облачные функции" onClose={() => setOpen(false)}><Cloud /></Modal>
  )
  if (!data) return null
  const bad = data.signing_key === 'missing' || data.table_licenses === 'no_table' || data.error
  if (!bad) {
    return (
      <>
        <button className="linkline muted2" onClick={() => setOpen(true)}>
          облако лицензий: подпись ок{data.version ? ` · ${data.version}` : ''}
        </button>
        {details}
      </>
    )
  }
  return (
    <>
      <button className="card linkline" style={{ borderColor: 'var(--bad)', marginBottom: 10, textAlign: 'left' }}
        onClick={() => setOpen(true)}>
        <b style={{ color: 'var(--bad)' }}>Облако лицензий не в порядке.</b>{' '}
        {data.error ? data.error : <>
          {data.signing_key === 'missing' && <>нет ключа подписи (LICENSE_PRIVATE_KEY) — активация выдаст файл,
            который касса не примет. </>}
          {data.table_licenses === 'no_table' && <>функция не видит таблицу лицензий. </>}
        </>}
      </button>
      {details}
    </>
  )
}

export default function Clients({ data, onOpen, onIssue, cities, initialFilter }) {
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState(initialFilter || 'all')
  const [city, setCity] = useState('')
  const [sort, setSort] = useState({ col: 'revenue7', dir: 'desc' })
  // Раскрытые точки: кассы точки видны под её строкой
  const [open, setOpen] = useState(() => new Set())
  const toggle = (id) => setOpen(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })

  // Строка — точка (магазин целиком), а не касса: см. points.js
  const all = useMemo(
    () => groupByPoint(data.licenses || [], data.trials || [], data.points || []),
    [data])

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase()
    let list = all.filter(c => {
      if (needle && !searchText(c).includes(needle)) return false
      // Город есть только у лицензий и только там, где вендор его проставил;
      // пробные без города при выбранном городе не показываем — иначе фильтр
      // «Шиели» отвечал бы списком со всей страной.
      if (city && !(c.kind === 'point' ? c.members : [c]).some(m => String(m.city || '') === city)) return false
      const d = daysLeft(c.expires_at)
      // Скрытые видны только в своём фильтре — за этим их и скрывали.
      if (filter === 'hidden') return !!c.hidden
      if (c.hidden) return false
      // Наборы обязаны совпадать с плитками сводки: оттуда сюда приходят
      // кликом по плитке, и «Молчат 4» не должно раскрываться в семь строк.
      if (filter === 'live') return isLive(c)
      if (filter === 'trial') return c.kind === 'trial'
      if (filter === 'silent') return isLive(c) && c.telemetry && (daysAgo(c.last_sale_at) ?? 99) >= 3
      if (filter === 'expiring') return isLive(c) && d !== null && d <= 14
      return true
    })
    const val = (c) => {
      if (sort.col === 'name') return (c.customer || c.shop || c.machine_id || '').toLowerCase()
      if (sort.col === 'expires') return c.expires_at ? new Date(c.expires_at).getTime() : 8.64e15
      if (sort.col === 'sale') return c.last_sale_at ? new Date(c.last_sale_at).getTime() : 0
      return c[sort.col] || 0
    }
    return list.sort((a, b) => {
      const x = val(a), y = val(b)
      const r = x < y ? -1 : x > y ? 1 : 0
      return sort.dir === 'asc' ? r : -r
    })
  }, [all, q, filter, city, sort])

  const th = (col, label, num) => (
    <th className={'sortable' + (num ? ' num' : '')} onClick={() =>
      setSort(s => s.col === col ? { col, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { col, dir: 'desc' })}>
      {label}{sort.col === col ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}
    </th>
  )

  return (
    <>
      <CloudHealth />
      <div className="row" style={{ marginBottom: 14 }}>
        <input placeholder="Имя, код компьютера…" value={q} onChange={e => setQ(e.target.value)}
          style={{ maxWidth: 260 }} />
        {(cities || []).length > 0 && (
          <select value={city} onChange={e => setCity(e.target.value)} style={{ maxWidth: 160 }}>
            <option value="">Все города</option>
            {cities.map(x => <option key={x} value={x}>{x}</option>)}
          </select>
        )}
        {FILTERS.map(f => (
          <button key={f.id} className={'btn sm' + (filter === f.id ? ' pri' : '')}
            onClick={() => setFilter(f.id)}>{f.label}</button>
        ))}
        <button className="btn pri spacer" onClick={onIssue}>Выпустить лицензию</button>
      </div>

      <div className="card" style={{ padding: '14px 4px 4px' }}>
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                {th('name', 'Клиент')}
                <th>Статус</th>
                {th('revenue7', 'Выручка 7 дн', true)}
                <th className="num">Динамика</th>
                {th('avgCheck', 'Средний чек', true)}
                {th('sale', 'Последняя продажа', true)}
                <th className="num">Касс</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(c => c.kind === 'point' ? (
                <PointRows key={c.subject} c={c} open={open.has(c.subject)} onToggle={() => toggle(c.subject)} onOpen={onOpen} />
              ) : <Row key={c.subject} c={c} onOpen={onOpen} />)}
            </tbody>
          </table>
        </div>
        {!rows.length && <div className="empty">Никого не нашлось</div>}
      </div>
    </>
  )
}

// Точка: строка с итогами по кассам, нажатие раскрывает кассы. Карточку
// открывают с кассы — там срок, цена, ключи и «Продлить точку».
function PointRows({ c, open, onToggle, onOpen }) {
  const n = c.members.length
  return (
    <>
      <Row c={c} onOpen={onToggle} sub={
        <>{c.contact ? c.contact + ' · ' : ''}{open ? '▾' : '▸'} точка · {n} {plural(n, ['касса', 'кассы', 'касс'])}</>
      } />
      {open && c.members.map(m => <Row key={m.subject} c={m} onOpen={onOpen} nested />)}
    </>
  )
}

function Row({ c, onOpen, sub, nested }) {
  const s = status(c)
  const grow = c.prevRevenue7 > 0 ? Math.round((c.revenue7 - c.prevRevenue7) / c.prevRevenue7 * 100) : null
  const stale = (daysAgo(c.last_sale_at) ?? 99) >= 3
  return (
    <tr onClick={() => onOpen(c)}>
      <td style={nested ? { paddingLeft: 32 } : undefined}>
        <div className="name" style={nested ? { fontWeight: 400 } : undefined}>{c.customer || c.shop || c.machine_id || c.subject}</div>
        <div className="muted2">
          {/* Телефон прямо в строке: сводка зовёт позвонить — значит номер
              должен быть виден, не спрятан на два клика вглубь. */}
          {sub ?? <>
            {c.contact && !nested ? c.contact + ' · ' : ''}
            {c.kind === 'trial' ? 'пробная установка' : (c.machine_id ? 'активирована' : 'не активирована')}
          </>}
        </div>
      </td>
      <td><Tag tone={s.tone}>{s.text}</Tag></td>
      {/* Телеметрия приходит только с версий, где она есть. Пустой график —
          это «нечего показать», и так и надо писать, а не рисовать ноль. */}
      {!c.telemetry ? (
        <td colSpan={5} className="muted2">данных нет — касса на старой версии</td>
      ) : (
        <>
          <td className="num">{money(c.revenue7, true)}</td>
          <td className="num">
            <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
              {grow !== null && (
                <span className="muted2" style={{ color: grow >= 0 ? 'var(--ok)' : 'var(--bad)' }}>
                  {grow >= 0 ? '+' : ''}{grow}%
                </span>
              )}
              <Spark days={calendar(c.days, 30)} />
            </div>
          </td>
          <td className="num">{c.avgCheck ? money(c.avgCheck) : '—'}</td>
          <td className="num" style={stale ? { color: 'var(--bad)' } : undefined}>{agoText(c.last_sale_at, c.telemetry ? 'продаж не было' : 'связи не было')}</td>
          <td className="num muted">{nested ? '' : (c.registers ?? '—')}</td>
        </>
      )}
    </tr>
  )
}
