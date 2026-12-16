// Список клиентов. В строке — живое: выручка за неделю, тренд, срок. На
// телефоне — строки с плашкой-буквой (таблица из семи колонок обрезала
// выручку до «1,7 мл», остальное уезжало за край), на компьютере — таблица.
// Пробные — не отдельная вкладка, а фильтр «Пробные». Новая лицензия — «+»
// у заголовка экрана (App).
import { useMemo, useState } from 'react'
import { daysLeft, daysAgo, fmtDate, money, agoText, isLive, useApi, plural } from '../api'
import { Tag, Spark, calendar, Modal, Icon, SearchBox, tail } from '../ui'
import Cloud from './Cloud'
import { groupByPoint, searchText } from '../points'
import { trialState, TRIAL_ORDER } from './Trials'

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
  { id: 'trial', label: 'Пробные', test: (c) => c.kind === 'trial' },
  { id: 'expiring', label: 'Истекают', test: (c) => { const d = daysLeft(c.expires_at); return isLive(c) && d !== null && d <= 14 } },
  { id: 'silent', label: 'Молчат', test: (c) => isLive(c) && c.telemetry && (daysAgo(c.last_sale_at) ?? 99) >= 3 },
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
      <div className="list" style={{ marginBottom: 14 }}>
        <button className="lr" onClick={() => setOpen(true)}>
          <span className="tile red">{Icon.alert}</span>
          <div className="body">
            <div className="t">Облако лицензий не в порядке</div>
            <div className="m wrap">
              {data.error ? data.error : <>
                {data.signing_key === 'missing' && <>нет ключа подписи (LICENSE_PRIVATE_KEY) — активация выдаст файл,
                  который касса не примет. </>}
                {data.table_licenses === 'no_table' && <>функция не видит таблицу лицензий. </>}
              </>}
            </div>
          </div>
          <span className="chev">{Icon.chevRight}</span>
        </button>
      </div>
      {open && <Modal title="Облачные функции" onClose={() => setOpen(false)}><Cloud /></Modal>}
    </>
  )
}

/**
 * filter/setFilter — в App: плитки сводки ведут сюда с фильтром.
 * openSubject — карточка открыта справа (компьютер): строка подсвечена, а
 * таблица ужимается до четырёх колонок.
 */
export default function Clients({ data, onOpen, cities, filter, setFilter, openSubject, narrow }) {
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
      <div className="tools">
        <SearchBox value={q} onChange={setQ} placeholder="Имя, телефон, код" />
      </div>
      <div className="chips">
        {FILTERS.filter(f => f.id !== 'hidden' || counts.hidden > 0 || filter === 'hidden').map(f => (
          <button key={f.id} className={'chip' + (filter === f.id ? ' on' : '')}
            onClick={() => setFilter(f.id)}>{f.label} <span className="n">{counts[f.id]}</span></button>
        ))}
        {(cities || []).length > 0 && (
          <label className={'chip' + (city ? ' on' : '')}>
            <select value={city} onChange={e => setCity(e.target.value)} aria-label="Город">
              <option value="">Город</option>
              {cities.map(x => <option key={x} value={x}>{x}</option>)}
            </select>
            {Icon.chevDown}
          </label>
        )}
      </div>

      {narrow ? (
        <div className="list" style={{ marginTop: 16 }}>
          {rows.map(c => c.kind === 'trial' ? <TrialRow key={c.subject} c={c} onOpen={onOpen} />
            : c.kind === 'point' ? (
              <div key={c.subject}>
                <ClientRow c={c} onOpen={() => toggle(c.subject)}
                  sub={<>{c.city ? c.city + ' · ' : ''}{c.members.length} {plural(c.members.length, ['касса', 'кассы', 'касс'])}{' '}
                    <span className="chev" style={{ display: 'inline-flex', verticalAlign: -3, transform: open.has(c.subject) ? 'rotate(180deg)' : undefined }}>{Icon.chevDown}</span></>} />
                {open.has(c.subject) && c.members.map(m => <ClientRow key={m.subject} c={m} onOpen={onOpen} nested />)}
              </div>
            ) : <ClientRow key={c.subject} c={c} onOpen={onOpen} />)}
          {!rows.length && <div className="empty">Никого не нашлось</div>}
        </div>
      ) : (
        <div className="card" style={{ padding: '14px 4px 4px', marginTop: 16 }}>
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

// Плашка-буква: первая буква названия в кавычках («Арман» → А) — по ней
// глаз находит заведение быстрее, чем по слову «Кофейня» у половины списка.
const letter = (name) => {
  const m = String(name || '').match(/«\s*([^»\s])/)
  const ch = m ? m[1] : String(name || '').trim()[0]
  return ch ? ch.toUpperCase() : '…'
}
const ArrowPct = ({ g }) => <>{g >= 0 ? Icon.up : Icon.down}{Math.abs(g)}%</>

// Строка клиента на телефоне: имя и выручка за неделю, ниже город и срок,
// справа тренд. Цвет — только там, где нужно действие: срок на исходе,
// истекла, молчит.
function ClientRow({ c, onOpen, sub, nested }) {
  const s = status(c, true)
  const stale = (daysAgo(c.last_sale_at) ?? 99) >= 3
  const g = grow(c)
  const tone = s.tone === 'bad' ? 't-red' : s.tone === 'warn' ? 't-amber' : ''
  const name = c.customer || c.shop || c.machine_id || c.subject
  return (
    <button className={'lr' + (nested ? ' nested' : '')} onClick={() => onOpen(c)}>
      {!nested && <span className="tile mono" aria-hidden="true">{letter(name)}</span>}
      <div className="body">
        <div className="ln"><div className="t">{name}</div><div className="v">{c.telemetry ? money(c.revenue7) : '—'}</div></div>
        <div className="ln">
          <div className="m">{sub ?? <>{!nested && c.city ? c.city + ' · ' : ''}<span className={tone}>{s.text}</span>
            {!c.machine_id && !nested ? ' · не активирована' : ''}</>}</div>
          <div className={'c' + (c.telemetry && stale ? ' t-red' : '')}>
            {!c.telemetry ? 'нет данных'
              : stale ? (c.last_sale_at ? `молчит ${daysAgo(c.last_sale_at)} дн` : 'продаж не было')
                : g !== null ? <ArrowPct g={g} /> : agoText(c.last_sale_at)}
          </div>
        </div>
      </div>
    </button>
  )
}

// Пробная установка: главный признак «готов платить» — чеки за неделю.
// Кнопок в строке нет: звонок и выпуск лицензии — в карточке. Справа зелёное
// «торгует», если касса уже продаёт.
function TrialRow({ c, onOpen }) {
  const s = trialState(c)
  const n = c.receipts7 || 0
  const hot = n > 0
  // Название — из заявки на активацию: по хвосту кода не вспомнить, с кем говорил.
  const name = c.shop || `Без названия ${tail(c.machine_id)}`
  const left = s.key === 'hot' || s.key === 'live'
    ? (s.left != null ? <span className={s.left <= 3 ? 't-amber' : ''}>ещё {s.left} дн</span> : null)
    : s.key === 'lapsed' ? <span className="t-red">истекла, открывают</span>
      : s.key === 'dead' ? 'истекла' : s.key === 'quiet' ? `молчит ${s.seenAgo} дн` : null
  return (
    <button className="lr" onClick={() => onOpen(c)}>
      <span className="tile mono" aria-hidden="true">{c.shop ? letter(c.shop) : '…'}</span>
      <div className="body">
        <div className="ln"><div className="t">{name}</div><div className="v">{hot && <span className="t-green">торгует</span>}</div></div>
        <div className="m">
          {!c.telemetry ? 'проба · нет данных'
            : hot ? <b>{n} {plural(n, ['чек', 'чека', 'чеков'])}</b> : `проба · ${n} ${plural(n, ['чек', 'чека', 'чеков'])}`}
          {left && <> · {left}</>}
        </div>
      </div>
    </button>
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
