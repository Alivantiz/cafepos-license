import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, useApi, pw, setPw, logout } from './api'
import { Toasts, Confirms, Modal, toast, Seg, Icon, useMedia, Chips, CopyRow, LoadState, useLayout, calm, confirmDialog, cap } from './ui'
import Summary, { paidCount } from './views/Summary'
import Clients from './views/Clients'
import ClientCard from './views/ClientCard'
import Requests, { pendingCount } from './views/Requests'
import Catalog from './views/Catalog'
import Aliases from './views/Aliases'
import Techcards from './views/Techcards'
import Invoices, { ModelSheet } from './views/Invoices'
import PayInfo from './views/PayInfo'
import Cloud from './views/Cloud'
import LicenseForm from './views/LicenseForm'
import { PushSettings } from './push'
import TabBar, { SettingsIcon } from './tabbar'

const LABELS = {
  summary: 'Сводка', clients: 'Клиенты', requests: 'Заявки',
  catalog: 'Новые', review: 'Проверка', aliases: 'Названия', invoices: 'Накладные', techcards: 'Техкарты',
  pay: 'Оплата лицензии',
}

// Разделов много, а МЕСТ — четыре. Восемь вкладок на телефоне не помещаются,
// и пятая «Ещё» списком — плохой ответ: что за ней спрятано, перестают
// открывать вовсе. Поэтому:
//   «Пробные» — не вкладка, а фильтр в «Клиентах»: тот же список до оплаты;
//   «Товары» — очереди со счётчиками (новые карточки, перепроверка,
//   названия, накладные, техкарты кафе): одна работа — разобрать товар.
// «Облако» вкладкой не стало: это индикатор — красный баннер в «Клиентах»,
// когда что-то сломалось, и строка в «Настройках».
const GROUPS = [
  // Счётчик «оплатили» — на «Сводке»: клиент заплатил и стоит с закрытой кассой.
  { id: 'summary', label: 'Сводка', views: ['summary'], urgent: true },
  { id: 'clients', label: 'Клиенты', views: ['clients'], urgent: true },
  { id: 'requests', label: 'Заявки', views: ['requests'], urgent: true },
  { id: 'goods', label: 'Товары', views: ['catalog', 'invoices', 'techcards', 'review', 'aliases'] },
]
const groupOf = (view) => GROUPS.find(g => g.views.includes(view)) || GROUPS[0]
// «Оплата лицензии» — настройка, которую трогают раз в полгода: открывается
// из «Настроек» (и снизу бокового меню).
const inGroup = (view) => GROUPS.some(g => g.views.includes(view))

// Значок «Товаров» — только то, что пришло и ждёт ответа: новые карточки,
// накладные, техкарты на одобрение. «Названия» и «Проверка» — остаток работы
// на недели (956 названий при нуле новых давали 99+, значок не снимался и
// стал шумом); их числа — на кнопках очередей внутри «Товаров».
export const goodsBadge = (b) => (b.catalog || 0) + (b.invoices || 0) + (b.techcards || 0)

export default function App() {
  const [authed, setAuthed] = useState(!!pw())
  if (!authed) return <><Login onOk={() => setAuthed(true)} /><Toasts /></>
  return <Panel />
}

function Login({ onOk }) {
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const go = async (e) => {
    e.preventDefault()
    setBusy(true)
    setPw(value)
    // Проверяем пароль сразу, а не на первом же экране: иначе неверный пароль
    // выглядел бы как «панель не грузится».
    //
    // noReload: обычный api() на 401 перезагружает страницу (пароль сменили —
    // выкидываем на вход). Здесь мы УЖЕ на входе, и перезагрузка съедала бы
    // сообщение об ошибке: экран моргал, поле пустело, причина не называлась.
    try { await api('clients', {}, { noReload: true }); onOk() }
    catch (err) { localStorage.removeItem('panel_pw'); toast.err(err.message) }
    finally { setBusy(false) }
  }
  return (
    <div className="login">
      <form className="card" onSubmit={go}>
        <div className="brand" style={{ padding: 0 }}>iMag — панель</div>
        <input type="password" autoFocus placeholder="Пароль" aria-label="Пароль" autoComplete="current-password"
          value={value} onChange={e => setValue(e.target.value)} />
        <button className="btn pri" disabled={busy || !value}>{busy ? 'Проверяю…' : 'Войти'}</button>
      </form>
    </div>
  )
}

function readHash() {
  const h = decodeURIComponent(location.hash.replace(/^#\/?/, ''))
  const [view, subject] = h.split('/')
  // «Пробные» были вкладкой — старые закладки и ссылки ведут в «Клиенты»
  // с фильтром.
  if (view === 'trials') return { view: 'clients', subject: null, filter: 'trial' }
  return { view: view || 'summary', subject: subject || null }
}

// Тема: тёмная, светлая или как в системе. «Как в системе» следит за
// телефоном сам — вечером он темнеет, и панель вместе с ним.
const THEMES = [['dark', 'Тёмная'], ['light', 'Светлая'], ['system', 'Как в системе']]
function useTheme() {
  const [theme, setTheme] = useState(() => {
    try { return localStorage.getItem('panel_theme') || 'dark' } catch { return 'dark' }
  })
  const sysLight = useMedia('(prefers-color-scheme: light)')
  const eff = theme === 'system' ? (sysLight ? 'light' : 'dark') : theme
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', eff)
    try { localStorage.setItem('panel_theme', theme) } catch { /* приватный режим */ }
    // Системная строка в приложении с домашнего экрана красится в theme-color.
    // Без подмены светлая тема оставалась с чёрной полосой сверху.
    document.querySelector('meta[name=theme-color]')
      ?.setAttribute('content', eff === 'dark' ? '#000000' : '#F2F2F7')
  }, [theme, eff])
  return [theme, setTheme]
}

function Panel() {
  const [route, setRoute] = useState(readHash)
  const view = route.view
  const openClient = route.subject
  const [settings, setSettings] = useState(false)
  const [sheet, setSheet] = useState(null)      // 'cloud' | 'model' — открыто из настроек
  const [issue, setIssue] = useState(null)   // null | {} | {machine_id, customer}
  const [theme, setTheme] = useTheme()
  const [badges, setBadges] = useState({})
  // Телефон — строки и нижние листы; широкий экран — карточка клиента
  // справа от списка, а не вместо него.
  const narrow = useMedia('(max-width: 860px)')
  const wide = useMedia('(min-width: 1100px)')
  // Клиенты грузятся при любом входе, даже сразу в «Товары»: из них значок
  // «Сводки» — клиент заплатил и стоит с закрытой кассой, а панель молчала.
  // Ошибку и «Загрузка…» показываем только там, где из них состоит экран.
  const needsClients = view === 'summary' || view === 'clients' || !!openClient
  const { data, error, loading, reload } = useApi('clients')

  // Открытие карточки клиента — шаг ВГЛУБЬ: «назад» (и свайп от края) должны
  // вернуть к списку. Смена вкладки шагом не считается, иначе назад пришлось бы
  // жать столько раз, сколько вкладок пролистал.
  const prevRoute = useRef(route)
  // Карточку открыли шагом вглубь (pushState) — «‹ Клиенты» делает history.back()
  // и возвращает туда, откуда пришли (в «Сводку» — в «Сводку»). Открыли по
  // ссылке из уведомления — шага назад нет, просто закрываем карточку.
  const pushed = useRef(false)
  useEffect(() => {
    const want = '#/' + route.view + (route.subject ? '/' + encodeURIComponent(route.subject) : '')
    if (location.hash !== want) {
      const deeper = route.subject && !prevRoute.current.subject
      history[deeper ? 'pushState' : 'replaceState'](null, '', want)
      if (deeper) pushed.current = true
    }
    if (!route.subject) pushed.current = false
    prevRoute.current = route
  }, [route])

  // Свайп от левого края — «назад», как в любом приложении на телефоне. В
  // приложении с домашнего экрана системного жеста нет. Только когда есть куда
  // возвращаться — иначе свайп закрывал бы само приложение.
  useEffect(() => {
    if (!route.subject) return
    let x0 = null, y0 = 0
    const start = (e) => {
      const t = e.touches[0]
      x0 = t.clientX <= 28 ? t.clientX : null
      y0 = t.clientY
    }
    const end = (e) => {
      const t = e.changedTouches[0]
      if (x0 !== null && t.clientX - x0 > 70 && Math.abs(t.clientY - y0) < 60) history.back()
      x0 = null
    }
    addEventListener('touchstart', start, { passive: true })
    addEventListener('touchend', end, { passive: true })
    return () => { removeEventListener('touchstart', start); removeEventListener('touchend', end) }
  }, [route.subject])

  // «‹» в шапке: из карточки — туда, откуда пришли; из «Оплаты лицензии»
  // (она открывается из «Настроек») — на «Сводку».
  const goBack = () => {
    if (!route.subject) goto('summary')
    else if (pushed.current) history.back()
    else go({ view, subject: null })
  }

  // «Оплата лицензии» с несохранённым: реквизиты видят клиенты, и потерянная
  // правка вылезла бы чужим счётом на кассах.
  const dirty = useRef(false)
  const mayLeave = async () => {
    if (dirty.current && !await confirmDialog({
      title: 'Не сохранено. Уйти?', message: 'На кассах останутся прежние реквизиты.', confirmText: 'Уйти',
    })) return false
    dirty.current = false
    return true
  }

  // Узкая шапка с именем экрана — когда крупный заголовок уехал вверх. Класс
  // ставим мимо React: перерисовывать всю панель на каждый кадр прокрутки
  // телефону незачем.
  const col = useRef(null), main = useRef(null)
  const syncBar = useCallback(() => {
    const t = main.current?.querySelector('.ptitle')
    if (!t) return
    const bar = col.current.querySelector('.navbar')
    col.current.classList.toggle('stuck', t.getBoundingClientRect().bottom < bar.getBoundingClientRect().bottom)
  }, [])
  // Где остановились в списке: «назад» из карточки возвращает на то же место,
  // а не в начало. Новый экран всегда открывается сверху.
  const scrolled = useRef({})
  const place = route.view + (route.subject ? '/' + route.subject : '')
  const placeRef = useRef(place)
  // Карточка въезжает справа, «назад» — уезжает обратно. Уходящий экран — копия
  // на своём месте: React меняет содержимое сразу, движение ему не мешает.
  const entering = useRef(false)
  const go = (r) => {
    const inside = !!r.subject
    if (inside !== !!prevRoute.current.subject && !calm()) {
      const m = main.current, b = m.getBoundingClientRect()
      document.querySelector('.leaving')?.remove()
      const g = m.cloneNode(true)
      g.classList.add('leaving', inside ? 'under' : 'over'); g.inert = true
      Object.assign(g.style, { top: b.top + 'px', left: b.left + 'px', width: b.width + 'px', height: b.height + 'px' })
      m.after(g); g.scrollTop = m.scrollTop
      setTimeout(() => g.remove(), 300)
      entering.current = inside
    }
    setRoute(r)
  }
  const goRef = useRef(go); goRef.current = go
  const onScroll = () => { scrolled.current[placeRef.current] = main.current.scrollTop; syncBar() }
  useLayout(() => {
    const back = placeRef.current.includes('/') && !place.includes('/')
    placeRef.current = place
    main.current.scrollTop = back ? scrolled.current[place] || 0 : 0
    main.current.getAnimations?.().forEach(a => a.cancel())
    if (entering.current) main.current.animate([{ transform: 'translateX(100%)' }, { transform: 'none' }], { duration: 280, easing: 'cubic-bezier(.32,.72,0,1)' })
    entering.current = false
    syncBar()
  }, [place, syncBar])

  // Кнопки «назад»/«вперёд» браузера меняют адрес мимо нас — слушаем.
  useEffect(() => {
    const onHash = async () => {
      const r = readHash()
      if (r.view !== 'pay' && !await mayLeave()) { history.replaceState(null, '', '#/pay'); return }
      if (r.filter) setClientsFilter(r.filter)
      goRef.current(r)
    }
    addEventListener('hashchange', onHash)
    return () => removeEventListener('hashchange', onHash)
  }, [])

  // Обновление без вебсокета. Данные меняются примерно раз в сутки, так что
  // держать соединение незачем. Важно другое: вкладку оставляют открытой, и
  // наутро в ней вчерашние цифры, а «молчит N дней» считаются в момент
  // отрисовки — то есть врут. Перечитываем в тот момент, когда на вкладку
  // ВЕРНУЛИСЬ. Таймера нет намеренно: он тянул из Supabase полный список
  // клиентов 288 раз в сутки на каждую открытую вкладку.
  // Перечитываем всё, что на экране: клиентов, счётчики и открытую очередь.
  const again = useRef(null)
  useEffect(() => {
    let gone = 0
    const fresh = () => { if (document.hidden) gone = Date.now(); else again.current(Date.now() - gone) }
    document.addEventListener('visibilitychange', fresh)
    return () => document.removeEventListener('visibilitychange', fresh)
  }, [])

  // Счётчики: смысл бейджа в том, чтобы новая заявка и поломка в облаке
  // находили владельца сами. Обновляем по тому же расписанию, что и клиентов.
  const reloadBadges = useCallback(() => {
    api('requests/list', { countOnly: true }).then(d =>
      setBadges(b => ({ ...b, requests: d.total ?? pendingCount(d.rows) }))).catch(() => {})
    // countOnly: бейджу нужно только число. Без него открытие панели тянуло
    // сотню распознанных накладных ВМЕСТЕ С ФОТО в base64.
    api('catalog/pending', { countOnly: true }).then(d =>
      setBadges(b => ({ ...b, catalog: d.total ?? (d.rows || []).length }))).catch(() => {})
    api('invoices/pending', { countOnly: true }).then(d =>
      setBadges(b => ({ ...b, invoices: d.total ?? (d.rows || []).length }))).catch(() => {})
    api('aliases/list', { countOnly: true }).then(d =>
      setBadges(b => ({ ...b, aliases: d.total ?? (d.rows || []).length }))).catch(() => {})
    // Своды техкарт на проверку. Без SQL каталога в облаке — ошибка, бейджа нет
    api('techcards/list', { countOnly: true }).then(d =>
      setBadges(b => ({ ...b, techcards: d.total ?? 0 }))).catch(() => {})
  }, [])

  // ОБЯЗАТЕЛЬНО useCallback. Стрелка прямо в JSX — новая функция на каждую
  // отрисовку, а очереди держат её в зависимостях загрузки: загрузка →
  // счётчик → перерисовка → новая функция → снова загрузка. Получался
  // бесконечный поток запросов (ERR_INSUFFICIENT_RESOURCES).
  // Ниже нуля счётчик очереди быть не может; минус на капсуле — всегда ошибка
  // подсчёта, а не новость для владельца.
  const setCatalogCount = useCallback((n) => setBadges(b => ({ ...b, catalog: typeof n === 'number' ? Math.max(0, n) : n })), [])
  const setReviewCount = useCallback((n) => setBadges(b => ({ ...b, review: n })), [])
  const setAliasCount = useCallback((n) => setBadges(b => ({ ...b, aliases: n })), [])
  const setInvoiceCount = useCallback((n) => setBadges(b => ({ ...b, invoices: n })), [])
  const setTechcardCount = useCallback((n) => setBadges(b => ({ ...b, techcards: n })), [])

  useEffect(() => { reloadBadges() }, [reloadBadges])

  // Счётчик перепроверки — не в бейдж места (это работа на недели, а не
  // тревога), а на её очередь. Запрос не дешёвый (счёт по каждой причине) —
  // поэтому только когда открыты «Товары».
  const inGoods = groupOf(view).id === 'goods'
  useEffect(() => {
    if (!inGoods) return
    api('catalog/reviewCounts').then(d => setReviewCount(d.counts?.any ?? 0)).catch(() => {})
  }, [inGoods, setReviewCount])

  // Купивших после пробы отсекает воркер — по machine_id лицензии. Фильтр по
  // статусу оставлен вторым заслоном: клиент не должен считаться и как проба,
  // и как лицензия.
  const trials = useMemo(
    () => (data?.trials || []).filter(t => t.status !== 'licensed'), [data])
  const cleanData = useMemo(
    () => data ? { ...data, trials } : null, [data, trials])

  // Города берём из самих клиентов, отдельного справочника нет.
  const cities = useMemo(() => {
    const seen = new Set()
    for (const c of data?.licenses || []) if (c.city) seen.add(String(c.city).trim())
    return [...seen].sort((a, b) => a.localeCompare(b, 'ru'))
  }, [data])

  // Счётчик места — сумма счётчиков всего, что в нём лежит.
  const GROUP_BADGE = {
    summary: paidCount(data?.licenses),
    // У «Клиентов» бейджа нет (решение владельца 22.12.2026): сбои и сроки
    // видны на «Сводке», об оплате приходит уведомление. Бейдж там только
    // дублировал «Сводку» и горел от скрытых касс.
    requests: badges.requests || 0,
    goods: goodsBadge(badges),
  }
  const QUEUE_BADGE = { catalog: badges.catalog, review: badges.review, aliases: badges.aliases, invoices: badges.invoices, techcards: badges.techcards }

  // «Обновить» и время в шапке относились ТОЛЬКО к клиентам: остальные вкладки
  // грузятся своими хуками. Вкладка регистрирует здесь свою перезагрузку.
  const [viewReload, setViewReload] = useState(null)
  const [clientsFilter, setClientsFilter] = useState(() => readHash().filter || 'all')
  // Поиск, город, сортировка и раскрытые точки «Клиентов» живут здесь: на
  // телефоне карточка заменяет список, и после «назад» всё это терялось.
  const [clientsUi, setClientsUi] = useState({ q: '', city: '', sort: null, open: [] })

  const all = [...(data?.licenses || []), ...trials]
  // Держим subject, а не объект: после продления список перечитывается, и
  // старый объект показывал бы вчерашние цифры.
  const current = openClient ? all.find(c => c.subject === openClient) : null

  const doReload = () => { reload(); reloadBadges(); viewReload?.() }
  // «Накладные» едут с фотографиями: отошёл в Kaspi на минуту — не качаем снова
  again.current = (away) => { reload(); reloadBadges(); if (view !== 'invoices' || away > 5 * 60000) viewReload?.() }

  const goto = async (v) => {
    if (v === view && !route.subject) return
    if (!await mayLeave()) return
    setRoute({ view: v, subject: null }); setViewReload(null)
  }
  // «Товары» открываются на той очереди, где есть работа: раньше всегда
  // «Накладные», а основная очередь жила в другом месте. Сначала очереди из
  // значка вкладки — иначе значок «2» от накладных открывал бы «Проверку».
  const gotoGoods = () => {
    goto(GROUPS[3].views.find(v => (QUEUE_BADGE[v] || 0) > 0) || 'catalog')
  }
  const gotoGroup = (id) => {
    const g = GROUPS.find(x => x.id === id)
    // Тап по вкладке, на которой стоим, — вверх и обновить, как в приложениях
    if (g.views.includes(view) && !route.subject) {
      for (const el of [main.current, main.current.querySelector('.split-list')]) el?.scrollTo({ top: 0, behavior: calm() ? 'auto' : 'smooth' })
      doReload()
    } else if (id === 'goods') gotoGoods()
    else goto(g.views[0])
  }
  // Карточку открываем всегда в «Клиентах»: на широком экране она встаёт
  // справа от списка, «назад» возвращает туда, откуда пришли.
  const open = (c) => go({ view: 'clients', subject: c.subject })
  const issueFor = (t) => setIssue({ machine_id: t.machine_id, customer: t.shop || '', contact: t.contact || '' })

  const card = data && current && (
    <ClientCard key={current.subject} c={current} kaspiPhone={data.kaspiPhone} cities={cities} missingCols={data.missingCols}
      points={data.points || []} licenses={data.licenses || []}
      side={wide && view === 'clients'}
      onBack={goBack}
      onChanged={reload}
      onIssueFor={issueFor} />
  )
  // Карточка без списка: телефон и узкий экран — или пришли не из «Клиентов».
  const cardAlone = card && !(wide && view === 'clients')
  // Клиенты на компьютере: список и карточка — две колонки во всю высоту, у
  // каждой своя прокрутка. Раньше прокручивалась вся страница, а карточка
  // липла сбоку со СВОЕЙ прокруткой: две полосы рядом, горизонтальная полоса,
  // обрезанный низ. Заголовок «Клиенты» с «+» — над списком, не над карточкой.
  const splitView = wide && view === 'clients' && !!data

  // Крупный заголовок экрана, справа — его действие. Время загрузки и
  // «Обновить» здесь не нужны: панель перечитывает себя при возврате к
  // вкладке. Настройки — на «Сводке» (и в боковом меню на компьютере).
  const head = (
    <div className="pagehead">
      <div className="title-row">
        <h1 className="ptitle">{inGoods ? 'Товары' : LABELS[view] || groupOf(view).label}</h1>
        <div className="acts" id="titleslot">
          {view === 'summary' && (
            <button className="ib md gray only-narrow" onClick={() => setSettings(true)}
              aria-label="Настройки" title="Настройки"><SettingsIcon /></button>
          )}
          {view === 'clients' && (
            <button className="ib md" onClick={() => setIssue({})} aria-label="Новая лицензия"
              title="Новая лицензия">{Icon.plus}</button>
          )}
        </div>
      </div>
      {/* Очереди «Товаров» — капсулами со счётчиком работы */}
      {inGoods && (
        <Chips value={view}>
          {GROUPS[3].views.map(v => (
            <button key={v} className={'chip' + (v === view ? ' on' : '')} onClick={() => goto(v)}>
              {LABELS[v]} <span className="n">{QUEUE_BADGE[v] == null ? '·' : QUEUE_BADGE[v].toLocaleString('ru-RU')}</span>
            </button>
          ))}
        </Chips>
      )}
    </div>
  )

  // «‹» нужен там, куда нет вкладки: карточка клиента и «Оплата лицензии».
  // На компьютере у «Оплаты» есть своя строка в боковом меню — «‹» не нужен.
  const back = cardAlone ? 'Клиенты' : view === 'pay' && narrow ? 'Сводка' : null
  const barTitle = cardAlone ? current.customer || current.shop || 'Без названия' : LABELS[view] || ''

  return (
    <div className="shell">
      <aside className="side">
        <div className="brand">iMag</div>
        {GROUPS.map(g => {
          const n = GROUP_BADGE[g.id]
          return (
            <button key={g.id} className={'nav' + (g.views.includes(view) && !cardAlone ? ' active' : '')}
              onClick={() => gotoGroup(g.id)}>
              {g.label}{n > 0 && (
                <span className={'count' + (g.urgent ? ' urgent' : '')}>{n}</span>
              )}
            </button>
          )
        })}
        <div style={{ marginTop: 'auto' }}>
          <button className={'nav' + (view === 'pay' && !current ? ' active' : '')}
            onClick={() => goto('pay')}>{LABELS.pay}</button>
          <button className="nav" onClick={() => setSettings(true)}>Настройки</button>
        </div>
      </aside>

      {/* Колонка: шапка — прокручиваемое содержимое — панель разделов.
          Шапка и панель СНАРУЖИ прокрутки, иначе содержимое проезжает над ними. */}
      <div className="col" ref={col}>
        <div className={'navbar' + (back ? ' has-back' : '')}>
          {back ? <button className="topback" onClick={goBack}>{Icon.back}{back}</button> : <span />}
          <span className="navtitle" aria-hidden="true">{barTitle}</span>
        </div>
        {/* Шапка над прокруткой — только для режима выбора и входа в
            категорию: вкладки ставят туда своё (#topslot). Пустая — не видна. */}
        <div className="topbar"><div id="topslot" /></div>

      <main className={'main' + (splitView ? ' has-split' : '')} ref={main} onScroll={onScroll}>
        {!cardAlone && !splitView && head}
        {needsClients && !splitView && <LoadState error={error} loading={loading} has={!!data} onRetry={doReload} />}

        {cardAlone && card}
        {data && !cardAlone && view === 'summary' && (
          <Summary data={cleanData} onCloud={() => setSheet('cloud')} onOpen={open} onReload={setViewReload} onChanged={() => { reload(); reloadBadges() }}
            onFilter={(f) => {
              setClientsFilter(f)
              // Плитка обещает число — забытый поиск или город его бы урезал
              setClientsUi(u => ({ ...u, q: '', city: '', sort: null }))
              goto('clients')
            }} />
        )}
        {data && !cardAlone && view === 'clients' && (
          <div className={'split' + (card ? ' open' : '')}>
            <div className="split-list">
              {splitView && head}
              {splitView && <LoadState error={error} loading={loading} has onRetry={doReload} />}
              <Clients data={cleanData} onOpen={open} cities={cities} narrow={narrow}
                filter={clientsFilter} setFilter={setClientsFilter} ui={clientsUi} setUi={setClientsUi}
                openSubject={card ? current.subject : null} />
            </div>
            {/* key — следующая карточка открывается с имени, а не на прокрутке предыдущей */}
            {card && <div className="pane" key={current.subject}>{card}</div>}
          </div>
        )}
        {!cardAlone && view === 'requests' && (
          <Requests onReload={setViewReload} onOpenId={(id) => open({ subject: id })} onApproved={() => { reload(); reloadBadges() }} />
        )}
        {!cardAlone && (view === 'catalog' || view === 'review') && (
          <Catalog key={view} mode={view === 'review' ? 'review' : 'new'} narrow={narrow}
            onReload={setViewReload} onCounts={setCatalogCount} onReviewCount={setReviewCount} />
        )}
        {!cardAlone && view === 'aliases' && (
          <Aliases onReload={setViewReload} onCounts={setAliasCount} />
        )}
        {!cardAlone && view === 'invoices' && <Invoices onReload={setViewReload} onCounts={setInvoiceCount} />}
        {!cardAlone && view === 'techcards' && <Techcards onReload={setViewReload} onCounts={setTechcardCount} />}
        {!cardAlone && view === 'pay' && <PayInfo dirty={dirty} />}
      </main>

      {/* Места под большим пальцем. Ровно те же четыре, что и в боковом меню
          на большом экране — иначе это два разных приложения. */}
      <TabBar active={cardAlone && view !== 'clients' ? null : inGroup(view) ? groupOf(view).id : null}
        tabs={GROUPS.map(g => ({ id: g.id, label: g.label, badge: GROUP_BADGE[g.id], urgent: g.urgent }))}
        onPick={gotoGroup} />
      </div>

      {settings && (
        <Settings theme={theme} setTheme={setTheme} onClose={() => setSettings(false)}
          onPay={() => { setSettings(false); goto('pay') }}
          onSheet={(k) => { setSettings(false); setSheet(k) }} />
      )}
      {sheet === 'cloud' && <Modal title="Облачные функции" onClose={() => setSheet(null)}><Cloud /></Modal>}
      {sheet === 'model' && <ModelSheet onClose={() => setSheet(null)} />}

      {issue && <IssueModal pre={issue} onClose={() => setIssue(null)} onDone={reload}
        onOpenCard={(id) => { setIssue(null); setRoute({ view: 'clients', subject: id }) }} />}
      <Toasts />
      <Confirms />
    </div>
  )
}

/** «anthropic:claude-sonnet-5» → «Sonnet 5»: полное имя в строку не влезало. */
const shortModel = (s) => cap(String(s || '').replace(/^.*:/, '').replace(/^claude[-\s]/i, '').replace(/-(\d+)-(\d)\b/, ' $1.$2').replace(/-/g, ' '))

// Настройки: уведомления, тема, служебное (оплата, облако, модель накладных),
// «Выйти» — отдельно и красным, а не рядом с темой той же кнопкой.
function Settings({ theme, setTheme, onClose, onPay, onSheet }) {
  // Тот же опрос, что в листе «Облако»: отдельная проверка одной функции писала
  // «в порядке», когда лежала соседняя
  const { data: cloud, error: cloudErr } = useApi('cloud')
  const downN = cloud ? cloud.rows.filter(r => !r.ok).length : cloudErr ? 1 : 0
  const [model, setModel] = useState(null)
  useEffect(() => {
    api('invoices/models', {}).then(d => setModel(shortModel(d.models?.find(m => m.isCurrent)?.name || d.current || d.fallback) || 'по умолчанию'))
      .catch(() => setModel('—'))
  }, [])
  return (
    <Modal title="Настройки" onClose={onClose}>
      <PushSettings />
      <label>Тема<Seg label="Тема" value={theme} onChange={setTheme} opts={THEMES} /></label>
      <div className="menu">
        <button className="it" onClick={onPay}>Оплата лицензии
          <span className="muted2">цена, Kaspi QR</span><span className="chev">{Icon.chevRight}</span></button>
        <button className="it" onClick={() => onSheet('cloud')}>Облако
          <span className="muted2" style={cloud || cloudErr ? { color: downN ? 'var(--bad)' : 'var(--ok)' } : undefined}>
            {!cloud && !cloudErr ? '…' : downN ? 'не в порядке' : 'в порядке'}</span>
          <span className="chev">{Icon.chevRight}</span></button>
        <button className="it" onClick={() => onSheet('model')}>Модель для накладных
          <span className="muted2">{model ?? '…'}</span><span className="chev">{Icon.chevRight}</span></button>
      </div>
      <div className="menu"><button className="it bad" style={{ justifyContent: 'center' }} onClick={logout}>Выйти</button></div>
    </Modal>
  )
}

function IssueModal({ pre, onClose, onDone, onOpenCard }) {
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(null)     // {id, customer}
  const submit = async (v) => {
    setBusy(true)
    try {
      // Из карточки триала лицензия сразу привязывается к его компьютеру —
      // касса заберёт её сама.
      const send = (force) => api('issue', { ...v, machine_id: pre?.machine_id || '', force })
      const r = await send(false).catch(async e => {
        // Такую же выпустили минуту назад: либо потерялся ответ, либо это
        // вторая касса того же магазина. Знает только человек.
        if (e.data?.code !== 'recent') throw e
        const more = await confirmDialog({ title: 'Выпустить ещё одну?', message: e.message, confirmText: 'Выпустить ещё' })
        return more ? send(true) : { id: e.data.id, old: true }
      })
      setDone({ id: r.id, customer: v.customer, old: r.old || r.already })
      if (r.warning) toast.err(r.warning)
      else if (!r.old) toast.ok('Лицензия выпущена')
      // Список перечитываем, но окно НЕ закрываем: код активации надо
      // показать здесь же, а не отправлять за ним в карточку.
      onDone()
    } catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }
  return (
    <Modal title={done ? done.customer : 'Новая лицензия'} onClose={onClose} keepOpen>
      {done ? (
        <>
          <div className="plate ok">{Icon.check}{done.old ? 'Уже выпущена раньше — вот её код' : 'Лицензия выпущена'}</div>
          {/* Код крупно и целиком: его диктуют по телефону. */}
          <div className="list bigcode"><CopyRow label="Код активации" text={done.id} /></div>
          <div className="muted2">
            {pre?.machine_id ? 'Касса заберёт лицензию сама, код — на всякий случай' : 'Клиент вводит его в кассе'}
          </div>
          <div className="btnrow">
            <button className="bigbtn sec" onClick={() => onOpenCard(done.id)}>Открыть</button>
            <button className="bigbtn sec" onClick={onClose}>Готово</button>
          </div>
        </>
      ) : (
        <LicenseForm verb="Выпустить" busy={busy} submit={submit} pre={pre}
          note={pre?.machine_id ? `Для пробной установки …${pre.machine_id.slice(-6)} — касса заберёт лицензию сама.` : null} />
      )}
    </Modal>
  )
}
