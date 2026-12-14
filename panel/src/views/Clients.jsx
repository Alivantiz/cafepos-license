// Список клиентов. В строке — живое: выручка за неделю, тренд, когда последняя
// продажа, срок. На телефоне — строки-карточки (таблица из семи колонок
// обрезала выручку до «1,7 мл», остальное уезжало за край), на компьютере —
// таблица. Пробные — не отдельная вкладка, а фильтр «Пробные».
import { useMemo, useState } from 'react'
import { daysLeft, daysAgo, fmtDate, money, agoText, isLive, useApi, plural } from '../api'
import { Tag, Spark, calendar, Modal, Icon, SearchBox, tail, telHref } from '../ui'
import Cloud from './Cloud'
import { groupByPoint, searchText } from '../points'
import { trialState, TRIAL_ORDER, BIZ } from './Trials'

const status = (c, short) => {
  if (c.kind === 'trial') return { tone: 'warn', text: 'проба' }
  if (c.revoked) return { tone: 'bad', text: 'отозвана' }
  const d = daysLeft(c.expires_at)
  if (d === null) return { tone: 'ok', text: 'бессрочная' }
  if (d <= 0) return { tone: 'bad', text: 'истекла' }
  if (d <= 14) return { tone: 'warn', text: short ? `${d} ${plural(d, ['день', 'дня', 'дней'])}` : `${d} дн` }
  return { tone: 'ok', text: short ? 'до ' + fmtDate(c.expires_at).slice(0, 5) : fmtDate(c.expires_at) }
}

// Наборы обязаны совпадать с плитками сводки: оттуда сюда приходят кликом по
// плитке, и «Молчат 4» не должно раскрываться в семь строк.
const FILTERS = [
  { id: 'all', label: 'Все', test: () => true },
  { id: 'live', label: 'Платят', test: (c) => isLive(c) },
  { id: 'trial', label: 'Пробные', tone: 'ok', test: (c) => c.kind === 'trial' },
  { id: 'expiring', label: 'Истекают', tone: 'warn', test: (c) => { const d = daysLeft(c.expires_at); return isLive(c) && d !== null && d <= 14 } },
  { id: 'silent', label: 'Молчат', tone: 'bad', test: (c) => isLive(c) && c.telemetry && (daysAgo(c.last_sale_at) ?? 99) >= 3 },
  { id: 'hidden', label: 'Скрытые', test: (c) => !!c.hidden },
]

// Облако лицензий: строка «подпись ок» переехала в «Настройки» — пока всё в
// порядке, она не мозолит глаза. Красный баннер при поломке остаётся здесь:
// молчаливая поломка секрета подписи однажды уже остановила кассы у клиентов.
function CloudHealth() {
  const { data } = useApi('health')
  const [open, setOpen] = useState(false)
  if (!data) return null
  const bad = data.signing_key === 'missing' || data.table_licenses === 'no_table' || data.error
  if (!bad) return null
  return (
    <>
      <button className="card linkline" style={{ borderColor: 'var(--bad)', marginBottom: 10, textAlign: 'left', width: '100%' }}
        onClick={() => setOpen(true)}>
        <b style={{ color: 'var(--bad)' }}>Облако лицензий не в порядке.</b>{' '}
        {data.error ? data.error : <>
          {data.signing_key === 'missing' && <>нет ключа подписи (LICENSE_PRIVATE_KEY) — активация выдаст файл,
            который касса не примет. </>}
          {data.table_licenses === 'no_table' && <>функция не видит таблицу лицензий. </>}
        </>}
      </button>
      {open && <Modal title="Облачные функции" onClose={() => setOpen(false)}><Cloud /></Modal>}
    </>
  )
}

/**
 * filter/setFilter — в App: плитки сводки ведут сюда с фильтром.
 * openSubject — карточка открыта справа (компьютер): строка подсвечена, а
 * таблица ужимается до четырёх колонок.
 */
export default function Clients({ data, onOpen, onIssue, onIssueFor, cities, filter, setFilter, openSubject, narrow }) {
  const [q, setQ] = useState('')
  const [city, setCity] = useState('')
  const [sort, setSort] = useState({ col: 'revenue7', dir: 'desc' })
  // Раскрытые точки: кассы точки видны под её строкой
  const [open, setOpen] = useState(() => new Set())
  const toggle = (id) => setOpen(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })

  // Строка — точка (магазин целиком), а не касса: см. points.js
  const all = useMemo(
    () => groupByPoint(data.licenses || [], data.trials || [], data.points || []),
    [data])

  // Город есть только у лицензий и только там, где вендор его проставил;
  // пробные без города при выбранном городе не показываем — иначе фильтр
  // «Шиели» отвечал бы списком со всей страной.
  const inCity = (c) => !city || (c.kind === 'point' ? c.members : [c]).some(m => String(m.city || '') === city)
  // Скрытые видны только в своём фильтре — за этим их и скрывали.
  const pass = (c, id) => id === 'hidden' ? !!c.hidden : !c.hidden && FILTERS.find(f => f.id === id).test(c)
  const counts = useMemo(() => Object.fromEntries(FILTERS.map(f =>
    [f.id, all.filter(c => inCity(c) && pass(c, f.id)).length])), [all, city])

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const list = all.filter(c => (!needle || searchText(c).includes(needle)) && inCity(c) && pass(c, filter))
    // Пробные: сверху те, кто уже торгует, — это главный признак «готов платить».
    if (filter === 'trial') {
      const now = Date.now()
      return list.sort((a, b) => (b.receipts7 || 0) - (a.receipts7 || 0)
        || TRIAL_ORDER[trialState(a, now).key] - TRIAL_ORDER[trialState(b, now).key])
    }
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
  const compact = !!openSubject

  return (
    <>
      <CloudHealth />
      <div className="row" style={{ gap: 8, flexWrap: 'nowrap', marginBottom: 10 }}>
        <SearchBox value={q} onChange={setQ} placeholder="Имя, телефон, код компьютера" />
        {!narrow && <button className="pill pri" style={{ minHeight: 44 }} onClick={onIssue}>{Icon.plus}Лицензия</button>}
      </div>
      <div className="chips" style={{ marginBottom: 12 }}>
        {FILTERS.filter(f => f.id !== 'hidden' || counts.hidden > 0 || filter === 'hidden').map(f => (
          <button key={f.id} className={'chip ' + (f.tone || '') + (filter === f.id ? ' on' : '')}
            onClick={() => setFilter(f.id)}>{f.label} <span className="n">{counts[f.id]}</span></button>
        ))}
        {(cities || []).length > 0 && (
          <label className={'chip' + (city ? ' on' : '')}>
            <select value={city} onChange={e => setCity(e.target.value)} aria-label="Город">
              <option value="">Все города</option>
              {cities.map(x => <option key={x} value={x}>{x}</option>)}
            </select>
          </label>
        )}
      </div>

      {narrow ? (
        <div className="list">
          {rows.map(c => c.kind === 'trial' ? <TrialRow key={c.subject} c={c} onOpen={onOpen} onIssueFor={onIssueFor} />
            : c.kind === 'point' ? (
              <div key={c.subject}>
                <ClientRow c={c} onOpen={() => toggle(c.subject)}
                  sub={<>{open.has(c.subject) ? '▾' : '▸'} точка · {c.members.length} {plural(c.members.length, ['касса', 'кассы', 'касс'])}</>} />
                {open.has(c.subject) && c.members.map(m => <ClientRow key={m.subject} c={m} onOpen={onOpen} nested />)}
              </div>
            ) : <ClientRow key={c.subject} c={c} onOpen={onOpen} />)}
          {!rows.length && <div className="empty">Никого не нашлось</div>}
        </div>
      ) : (
        <div className="card" style={{ padding: '14px 4px 4px' }}>
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  {th('name', 'Клиент')}
                  <th>Статус</th>
                  {th('revenue7', 'Выручка 7 дн', true)}
                  {!compact && <th className="num">Динамика</th>}
                  {!compact && th('avgCheck', 'Средний чек', true)}
                  {th('sale', compact ? 'Продажа' : 'Последняя продажа', true)}
                  {!compact && <th className="num">Касс</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map(c => c.kind === 'point' ? (
                  <PointRows key={c.subject} c={c} open={open.has(c.subject)} onToggle={() => toggle(c.subject)}
                    onOpen={onOpen} compact={compact} openSubject={openSubject} />
                ) : <Row key={c.subject} c={c} onOpen={onOpen} compact={compact} on={c.subject === openSubject} />)}
              </tbody>
            </table>
          </div>
          {!rows.length && <div className="empty">Никого не нашлось</div>}
        </div>
      )}
      {/* «+ Лицензия» на телефоне — под пальцем, а не кнопкой в ряду фильтров. */}
      {narrow && <button className="fab" onClick={onIssue}>{Icon.plus}Лицензия</button>}
    </>
  )
}

const grow = (c) => c.prevRevenue7 > 0 ? Math.round((c.revenue7 - c.prevRevenue7) / c.prevRevenue7 * 100) : null
// Тренд — знаком и цветом: зелёный и красный без «▲▼» при дальтонизме не различить.
const Trend = ({ c }) => {
  const g = grow(c)
  return g === null ? null
    : <span style={{ color: g >= 0 ? 'var(--ok)' : 'var(--bad)' }}>{g >= 0 ? '▲' : '▼'}{Math.abs(g)}%</span>
}

// Строка клиента на телефоне: имя и выручка, ниже срок, телефон, тренд и
// последняя продажа.
function ClientRow({ c, onOpen, sub, nested }) {
  const s = status(c, true)
  const stale = (daysAgo(c.last_sale_at) ?? 99) >= 3
  return (
    <button className="lr col" onClick={() => onOpen(c)} style={nested ? { paddingLeft: 28 } : undefined}>
      <div className="line">
        <div className="body"><div className="t" style={nested ? { fontWeight: 500 } : undefined}>
          {c.customer || c.shop || c.machine_id || c.subject}</div></div>
        <div className="v">{c.telemetry ? money(c.revenue7) : '—'}</div>
      </div>
      <div className="line" style={{ marginTop: 5 }}>
        <span className={'why ' + s.tone}>{s.text}</span>
        <span className="m" style={{ margin: 0, flex: 1, minWidth: 0 }}>
          {/* Телефон прямо в строке: номер должен быть виден, не спрятан вглубь. */}
          {sub ?? (nested ? '' : c.contact || (c.machine_id ? '' : 'не активирована'))}
        </span>
        <span className="m" style={{ margin: 0, flex: '0 0 auto' }}>
          {!c.telemetry ? 'нет данных'
            : stale
              ? <span style={{ color: 'var(--bad)' }}>{c.last_sale_at ? `${daysAgo(c.last_sale_at)} дн без продаж` : 'продаж не было'}</span>
              : <><Trend c={c} />{grow(c) !== null ? ' · ' : ''}{agoText(c.last_sale_at)}</>}
        </span>
      </div>
    </button>
  )
}

// Пробная установка: главный признак «готов платить» — чеки за неделю —
// крупно, а звонок и выпуск лицензии прямо в строке.
function TrialRow({ c, onOpen, onIssueFor }) {
  const s = trialState(c)
  const hot = (c.receipts7 || 0) > 0
  return (
    <div className="lr col">
      <button className="lr-tap" onClick={() => onOpen(c)}>
        <div className="line">
          <div className="body">
            {/* Название — из заявки на активацию: по хвосту кода не вспомнить, с кем говорил. */}
            <div className="t">{c.shop || `Без названия ${tail(c.machine_id)}`}</div>
            <div className="m">{[BIZ[c.business_type] || c.business_type, c.shop ? tail(c.machine_id) : null,
              c.started_at ? 'с ' + fmtDate(c.started_at).slice(0, 5) : null, s.key === 'quiet' || s.key === 'dead' ? null : 'на связи ' + agoText(c.last_seen_at)]
              .filter(Boolean).join(' · ')}</div>
          </div>
          {s.label && <span className={'why ' + (s.tone || 'mut')}>{s.label}</span>}
        </div>
        <div style={{ marginTop: 8 }}>
          {c.telemetry
            ? <><span style={{ fontSize: 20, fontWeight: 650, color: hot ? 'var(--ok)' : undefined }}>
                {c.receipts7 || 0} {plural(c.receipts7 || 0, ['чек', 'чека', 'чеков'])}</span>{' '}
                <span className="muted">за 7 дней · {money(c.revenue7 || 0)}</span></>
            : <span className="muted">данных о продажах нет</span>}
        </div>
      </button>
      <div className="acts">
        {c.contact && <a className="pill" href={telHref(c.contact)}>{Icon.phone}Позвонить</a>}
        <button className={'pill grow' + (hot ? ' pri' : '')} onClick={() => onIssueFor(c)}>Выпустить лицензию</button>
      </div>
    </div>
  )
}

// Точка: строка с итогами по кассам, нажатие раскрывает кассы. Карточку
// открывают с кассы — там срок, цена, ключи и «Продлить точку».
function PointRows({ c, open, onToggle, onOpen, compact, openSubject }) {
  const n = c.members.length
  return (
    <>
      <Row c={c} onOpen={onToggle} compact={compact} sub={
        <>{c.contact ? c.contact + ' · ' : ''}{open ? '▾' : '▸'} точка · {n} {plural(n, ['касса', 'кассы', 'касс'])}</>
      } />
      {open && c.members.map(m => <Row key={m.subject} c={m} onOpen={onOpen} nested compact={compact} on={m.subject === openSubject} />)}
    </>
  )
}

function Row({ c, onOpen, sub, nested, compact, on }) {
  const s = status(c)
  const stale = (daysAgo(c.last_sale_at) ?? 99) >= 3
  return (
    <tr onClick={() => onOpen(c)} className={on ? 'on' : undefined}>
      <td style={nested ? { paddingLeft: 32 } : undefined}>
        <div className="name" style={nested ? { fontWeight: 400 } : undefined}>
          {c.customer || c.shop || (c.kind === 'trial' ? `Без названия ${tail(c.machine_id)}` : c.machine_id || c.subject)}</div>
        {!compact && <div className="muted2">
          {sub ?? <>
            {c.contact && !nested ? c.contact + ' · ' : ''}
            {c.kind === 'trial' ? 'пробная установка' : (c.machine_id ? 'активирована' : 'не активирована')}
          </>}
        </div>}
      </td>
      <td><Tag tone={s.tone}>{s.text}</Tag></td>
      {/* Телеметрия приходит только с версий, где она есть. Пустой график —
          это «нечего показать», и так и надо писать, а не рисовать ноль. */}
      {!c.telemetry ? (
        <td colSpan={compact ? 2 : 5} className="muted2">данных нет — касса на старой версии</td>
      ) : (
        <>
          <td className="num" style={{ whiteSpace: 'nowrap' }}>
            {money(c.revenue7, !compact)}{compact && grow(c) !== null && <> <Trend c={c} /></>}</td>
          {!compact && <td className="num">
            <div className="row" style={{ justifyContent: 'flex-end', gap: 6, flexWrap: 'nowrap' }}>
              <span className="muted2"><Trend c={c} /></span>
              <Spark days={calendar(c.days, 30)} />
            </div>
          </td>}
          {!compact && <td className="num">{c.avgCheck ? money(c.avgCheck) : '—'}</td>}
          <td className="num" style={stale ? { color: 'var(--bad)' } : undefined}>{agoText(c.last_sale_at, c.telemetry ? 'продаж не было' : 'связи не было')}</td>
          {!compact && <td className="num muted">{nested ? '' : (c.registers ?? '—')}</td>}
        </>
      )}
    </tr>
  )
}
