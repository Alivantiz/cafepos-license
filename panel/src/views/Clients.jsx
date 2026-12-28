// Список клиентов: кто до какого числа оплачен и у кого не работает касса.
// Выручки здесь нет намеренно — владельцу она не нужна (решение 25.12.2026).
// На телефоне — строки с плашкой-буквой, на компьютере — таблица.
// Пробные — не отдельная вкладка, а фильтр «Пробные». Новая лицензия — «+»
// у заголовка экрана (App).
import { Fragment, useMemo, useState } from 'react'
import { daysLeft, daysAgo, fmtDate, agoText, isLive, useApi, plural, isPaySos, sosShort } from '../api'
import { Modal, Icon, SearchBox, tail, ActionMenu, Chips } from '../ui'
import Cloud from './Cloud'
import { groupByPoint, searchText } from '../points'
import { trialState, TRIAL_ORDER } from './Trials'
import { sosActive } from './ClientCard'

// Срок: дата и, когда уже скоро, сколько осталось. Жёлтый — только когда пора
// звонить (три дня), иначе жёлтой была половина списка и цвет ничего не значил.
const term = (c) => {
  if (c.revoked) return { tone: 't-red', text: 'отозвана' }
  const d = daysLeft(c.expires_at)
  if (d === null) return { text: 'бессрочная' }
  const date = fmtDate(c.expires_at).slice(0, 5)
  if (d <= 0) return { tone: 't-red', text: 'истекла ' + date }
  return { tone: d <= 3 ? 't-amber' : '', text: 'до ' + date, left: d <= 14 ? `${d} ${plural(d, ['день', 'дня', 'дней'])}` : null }
}

// Беда с кассой одной фразой; null — работает. Не звонит или звонит, но не
// торгует — это разные разговоры с клиентом. Работающая касса выходит на связь
// каждые 15 минут: двое суток тишины — уже не «закрыто на ночь».
const isStale = (c) => (daysAgo(c.last_sale_at) ?? 99) >= 3
/** Касса точки, у которой срок вышел, пока у остальных он идёт: по сроку точки
 *  её не видно, а она уже не продаёт. Ушедших больше месяца назад не считаем. */
const lapsed = (c) => c.kind === 'point' && isLive(c)
  && c.members.find(m => !m.revoked && !m.hidden && m.expires_at && daysLeft(m.expires_at) <= 0 && daysLeft(m.expires_at) > -30)
const trouble = (c) => {
  const sos = (c.members || [c]).find(x => sosActive(x, 1) && !isPaySos(x))
  if (sos) return 'сбой · ' + sosShort(sos)
  const over = lapsed(c)
  if (over) return `«${over.customer}» истекла`
  if (!c.telemetry || !isStale(c) || c.revoked) return null
  const seen = daysAgo(c.last_seen_at)
  if (seen != null && seen >= 2) return `нет связи ${seen} дн`
  return c.last_sale_at ? `продаж нет ${daysAgo(c.last_sale_at)} дн` : 'продаж не было'
}

// Порядок по сроку: просроченные сверху, дальше кто раньше заплатит. Отозванные
// и ушедшие больше месяца назад — в самом конце, а не вечно первыми.
const byTerm = (c) => {
  const d = daysLeft(c.expires_at)
  const rank = c.kind === 'trial' ? 2 : c.revoked || (d !== null && d <= -30) ? 3 : d === null ? 1 : 0
  return rank * 1e14 + (c.expires_at ? new Date(c.expires_at).getTime() : 0)
}

// Те же правила считают плитки «Сводки» (clientRows + passes): плитка ведёт
// сюда, и «Молчат 4» не должно раскрываться в семь строк.
const FILTERS = [
  { id: 'all', label: 'Все', test: () => true },
  { id: 'live', label: 'Платят', test: (c) => isLive(c) },
  { id: 'trial', label: 'Пробные', test: (c) => c.kind === 'trial' },
  { id: 'expiring', label: 'Истекают', test: (c) => {
    // Истёкшие — здесь же (до 30 дней): им звонят первыми, а не последними
    const d = daysLeft(c.expires_at)
    return c.kind !== 'trial' && !c.revoked && ((d !== null && d <= 14 && d > -30) || !!lapsed(c))
  } },
  { id: 'silent', label: 'Молчат', test: (c) => isLive(c) && c.telemetry && isStale(c) },
  { id: 'hidden', label: 'Скрытые', test: (c) => !!c.hidden },
]
/** Строка списка — точка (магазин целиком), а не касса: см. points.js */
export const clientRows = (data) => groupByPoint(data.licenses || [], data.trials || [], data.points || [])
/** Скрытые видны только в своём фильтре — за этим их и скрывали. */
export const passes = (c, id) => id === 'hidden' ? !!c.hidden : !c.hidden && FILTERS.find(f => f.id === id).test(c)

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
 * filter/setFilter — в App: плитки сводки ведут сюда с фильтром. ui/setUi —
 * там же: поиск, город, сортировка и раскрытые точки переживают карточку.
 * openSubject — карточка открыта справа (компьютер): строка подсвечена, а
 * таблица ужимается до четырёх колонок.
 */
export default function Clients({ data, onOpen, cities, filter, setFilter, ui, setUi, openSubject, narrow }) {
  const { q, city } = ui
  const sort = ui.sort || { col: 'expires', dir: 'asc' }
  // Раскрытые точки: кассы точки видны под её строкой
  const open = useMemo(() => new Set(ui.open), [ui.open])
  const toggle = (id) => setUi(u => ({ ...u, open: u.open.includes(id) ? u.open.filter(x => x !== id) : [...u.open, id] }))
  const [cityMenu, setCityMenu] = useState(false)

  const all = useMemo(() => clientRows(data), [data])

  // Город есть только у лицензий и только там, где вендор его проставил;
  // пробные без города при выбранном городе не показываем — иначе фильтр
  // «Шиели» отвечал бы списком со всей страной.
  const inCity = (c) => !city || (c.kind === 'point' ? c.members : [c]).some(m => String(m.city || '') === city)
  const counts = useMemo(() => Object.fromEntries(FILTERS.map(f =>
    [f.id, all.filter(c => inCity(c) && passes(c, f.id)).length])), [all, city])

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const list = all.filter(c => (!needle || searchText(c).includes(needle)) && inCity(c) && passes(c, filter))
    // Пробные: сверху те, кто уже торгует, — это главный признак «готов платить».
    if (filter === 'trial') {
      const now = Date.now()
      return list.sort((a, b) => (b.receipts7 || 0) - (a.receipts7 || 0)
        || TRIAL_ORDER[trialState(a, now).key] - TRIAL_ORDER[trialState(b, now).key])
    }
    const val = (c) => {
      if (sort.col === 'name') return (c.customer || c.shop || c.machine_id || '').toLowerCase()
      if (sort.col === 'sale') return c.last_sale_at ? new Date(c.last_sale_at).getTime() : 0
      return byTerm(c)
    }
    return list.sort((a, b) => {
      const x = val(a), y = val(b)
      const r = x < y ? -1 : x > y ? 1 : 0
      return sort.dir === 'asc' ? r : -r
    })
  }, [all, q, filter, city, sort.col, sort.dir])

  // Направление сортировки — значком, а не стрелкой-символом: «↓» из шрифта
  // на разных Windows рисовался по-разному.
  const th = (col, label, num) => (
    <th className={'sortable' + (num ? ' num' : '') + (sort.col === col ? ' sorted' : '')} onClick={() =>
      setUi(u => ({ ...u, sort: sort.col === col ? { col, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { col, dir: col === 'sale' ? 'desc' : 'asc' } }))}
      aria-sort={sort.col === col ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
      {label}{sort.col === col && <span className={'sortico' + (sort.dir === 'asc' ? ' up' : '')}>{Icon.chevDown}</span>}
    </th>
  )
  const compact = !!openSubject

  return (
    <>
      <CloudHealth />
      <div className="tools">
        <SearchBox value={q} onChange={v => setUi(u => ({ ...u, q: v }))} placeholder="Имя, телефон, код" />
        {/* Город нужен редко — за кнопкой, а не последней капсулой за краем */}
        {(cities || []).length > 1 && (
          <button className="ib gray" onClick={() => setCityMenu(true)}
            aria-label={city ? `Город: ${city}` : 'Город'} title={city || 'Город'}>
            {Icon.filter}{city && <span className="badge">1</span>}</button>
        )}
      </div>
      <Chips value={filter}>
        {FILTERS.filter(f => f.id !== 'hidden' || counts.hidden > 0 || filter === 'hidden').map(f => (
          <button key={f.id} className={'chip' + (filter === f.id ? ' on' : '')}
            onClick={() => { setFilter(f.id); setUi(u => ({ ...u, sort: null })) }}>{f.label} <span className="n">{counts[f.id]}</span></button>
        ))}
      </Chips>
      {cityMenu && <ActionMenu title="Город" onClose={() => setCityMenu(false)}
        items={['', ...cities].map(x => ({ label: x || 'Все города', hint: x === city ? Icon.check : null,
          onClick: () => setUi(u => ({ ...u, city: x })) }))} />}

      {narrow ? (
        <div className="list">
          {rows.map(c => c.kind === 'trial' ? <TrialRow key={c.subject} c={c} onOpen={onOpen} />
            : c.kind === 'point' ? (
              <div key={c.subject}>
                <ClientRow c={c} onOpen={() => toggle(c.subject)}
                  sub={<>{c.members.length} {plural(c.members.length, ['касса', 'кассы', 'касс'])}{' '}
                    <span className={'chev fold' + (open.has(c.subject) ? ' open' : '')}>{Icon.chevDown}</span></>} />
                {open.has(c.subject) && c.members.map(m => <ClientRow key={m.subject} c={m} onOpen={onOpen} nested />)}
              </div>
            ) : <ClientRow key={c.subject} c={c} onOpen={onOpen} />)}
          {!rows.length && <div className="empty">Никого не нашлось</div>}
        </div>
      ) : (
        <div className="card tcard">
          <div className="tablewrap">
            <table className="rows">
              <thead>
                <tr>
                  {th('name', 'Клиент')}
                  {th('expires', 'Срок')}
                  {th('sale', 'Продажа', true)}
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

// Плашка-буква: первая буква названия в кавычках («Арман» → А) — по ней
// глаз находит заведение быстрее, чем по слову «Кофейня» у половины списка.
const letter = (name) => {
  const m = String(name || '').match(/«\s*([^»\s])/)
  const ch = m ? m[1] : String(name || '').trim()[0]
  return ch ? ch.toUpperCase() : '…'
}

// Строка клиента на телефоне: имя и срок, ниже город и сколько осталось. Беда с
// кассой — на второй строке цветом и первой; у здоровых ничего лишнего.
function ClientRow({ c, onOpen, sub, nested }) {
  const s = term(c), bad = trouble(c)
  const name = c.customer || c.shop || c.machine_id || c.subject
  const parts = [bad && <span className="t-red">{bad}</span>, !c.machine_id && 'не активирована', c.updates_off && 'без обновлений', sub, !nested && !bad && c.city].filter(Boolean)
  return (
    <button className={'lr' + (nested ? ' nested' : '')} onClick={() => onOpen(c)}>
      {!nested && <span className="tile mono" aria-hidden="true">{letter(name)}</span>}
      <div className="body">
        <div className="ln"><div className="t wrap">{name}</div><div className={'due ' + (s.tone || '')}>{s.text}</div></div>
        {(parts.length > 0 || s.left) && (
          <div className="ln">
            <div className="m">{parts.map((x, i) => <Fragment key={i}>{i > 0 && ' · '}{x}</Fragment>)}</div>
            <div className={'c ' + s.tone}>{s.left}</div>
          </div>
        )}
      </div>
    </button>
  )
}

// Сколько осталось пробе — цветом, только когда пора звонить.
const trialLeft = (s) => s.key === 'hot' || s.key === 'live'
  ? (s.left != null ? <span className={s.left <= 3 ? 't-amber' : ''}>ещё {s.left} дн</span> : null)
  : s.key === 'lapsed' ? <span className="t-red">истекла, открывают</span>
    : s.key === 'dead' ? 'истекла' : s.key === 'quiet' ? `молчит ${s.seenAgo} дн` : null

// Пробная установка: главный признак «готов платить» — касса уже продаёт,
// справа зелёное «торгует». Кнопок в строке нет: звонок и выпуск лицензии — в
// карточке.
function TrialRow({ c, onOpen }) {
  const s = trialState(c)
  // Название — из заявки на активацию: по хвосту кода не вспомнить, с кем говорил.
  const name = c.shop || `Без названия ${tail(c.machine_id)}`
  const left = trialLeft(s)
  return (
    <button className="lr" onClick={() => onOpen(c)}>
      <span className="tile mono" aria-hidden="true">{c.shop ? letter(c.shop) : '…'}</span>
      <div className="body">
        <div className="ln"><div className="t wrap">{name}</div><div className="v">{c.receipts7 > 0 && <span className="t-green">торгует</span>}</div></div>
        <div className="m">проба{left && <> · {left}</>}</div>
      </div>
    </button>
  )
}

// Точка: одна строка на все кассы, нажатие раскрывает кассы. Карточку
// открывают с кассы — там срок, цена, ключи и «Продлить точку».
function PointRows({ c, open, onToggle, onOpen, compact, openSubject }) {
  const n = c.members.length
  return (
    <>
      <Row c={c} onOpen={onToggle} compact={compact} sub={
        <>{c.city ? c.city + ' · ' : ''}{n} {plural(n, ['касса', 'кассы', 'касс'])}{' '}
          <span className={'chev fold' + (open ? ' open' : '')}>{Icon.chevDown}</span></>
      } />
      {open && c.members.map(m => <Row key={m.subject} c={m} onOpen={onOpen} nested compact={compact} on={m.subject === openSubject} />)}
    </>
  )
}

// Строка таблицы на компьютере — та же система, что строка на телефоне: имя
// крупно, под ним город; цветом только то, что требует действия (срок на
// исходе, истекла, касса молчит).
function Row({ c, onOpen, sub, nested, compact, on }) {
  const s = term(c), bad = trouble(c)
  const trial = c.kind === 'trial'
  const name = c.customer || c.shop || (trial ? `Без названия ${tail(c.machine_id)}` : c.machine_id || c.subject)
  const left = trial ? trialLeft(trialState(c)) : null
  const where = nested ? 'касса точки' : [c.updates_off && 'без обновлений', c.city, compact ? null : c.contact].filter(Boolean).join(' · ')
  return (
    <tr onClick={() => onOpen(c)} className={(on ? 'on' : '') + (nested ? ' nested' : '') || undefined}
      aria-selected={on || undefined}>
      <td className="namecol">
        <div className="t" title={name}>{name}</div>
        <div className="m">{sub ?? (where || '—')}</div>
      </td>
      <td>{trial ? <>проба{left && <> · {left}</>}</>
        : <><span className={s.tone}>{s.text}{s.left && ' · ' + s.left}</span>{!c.machine_id && ' · не активирована'}</>}</td>
      <td className="num">
        {bad ? <span className="t-red">{bad}</span>
          : c.telemetry ? agoText(c.last_sale_at, 'продаж не было') : <span className="m">нет данных</span>}
      </td>
      {!compact && <td className="num"><span className="m">{nested ? '' : (c.registers ?? '—')}</span></td>}
    </tr>
  )
}
