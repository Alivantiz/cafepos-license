// Общий справочник штрихкодов. Две очереди «Товаров» живут здесь:
//   «Новые» (mode='new') — карточки, присланные кассами, на модерации;
//   «Проверка» (mode='review') — одобренные карточки с пометкой «посмотри»,
//   разбор по категориям с прогрессом.
// Поиск по всему каталогу — над обеими очередями, в ноль нажатий: раньше на
// телефоне он начинался на 39 000 px, под всей очередью.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, plural, fmtDate } from '../api'
import { Modal, toast, confirmDialog, Suggest, Switch, SearchBox, Icon, TopSlot, TitleSlot, Pager, LoadState, MoneyInput, cap, collapse } from '../ui'

const PER_PAGE = 200
const PEND_PER = 200   // размер страницы очереди — тот же, что limit на сервере
const key = (r) => r.venue_id + '::' + r.barcode
const HIDDEN = '\u0000hidden'          // «категория» скрытых с касс в разборе
const isInternal = (bc) => /^2\d{12}$/.test(String(bc || ''))
const fmtPrice = (p) => (p == null || p === '' ? null : Number(p).toLocaleString('ru-RU') + ' ₸')

// «Я эту карточку открывал» — личная метка модератора, а не свойство товара:
// другому вендору она ничего не сказала бы, а писать в облако на каждое
// открытие — лишние запросы. Поэтому браузер, а не база.
const SEEN_KEY = 'catalog_seen'
const seenLoad = () => {
  try { return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) || '[]')) } catch { return new Set() }
}
const seenSave = (set) => {
  // Очередь идёт годами, localStorage не резиновый — держим последние 3000.
  try { localStorage.setItem(SEEN_KEY, JSON.stringify([...set].slice(-3000))) } catch { /* приватный режим */ }
}

// Прогресс по категориям перепроверки. Сервер знает только, сколько пометок
// ОСТАЛОСЬ; «сколько было» запоминаем сами — самое большое число, которое
// видели у категории. Полоса = разобрано с тех пор, как начали.
const baseKey = (reason) => 'review_base:' + reason
const baseLoad = (reason) => {
  try { return JSON.parse(localStorage.getItem(baseKey(reason)) || '{}') } catch { return {} }
}
const baseSave = (reason, b) => {
  try { localStorage.setItem(baseKey(reason), JSON.stringify(b)) } catch { /* приватный режим */ }
}

// Долгое нажатие — режим выбора, как в почте на телефоне. Обычное касание
// после долгого не срабатывает (иначе строка сразу бы и открылась).
function useLongPress(onLong) {
  const t = useRef(null)
  const fired = useRef(false)
  const start = useRef(null)
  const clear = () => { clearTimeout(t.current); t.current = null }
  return (arg) => ({
    onTouchStart: (e) => {
      fired.current = false
      start.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }
      t.current = setTimeout(() => { fired.current = true; navigator.vibrate?.(15); onLong(arg) }, 450)
    },
    onTouchMove: (e) => {
      const s = start.current
      if (s && Math.hypot(e.touches[0].clientX - s.x, e.touches[0].clientY - s.y) > 10) clear()
    },
    onTouchEnd: clear,
    onTouchCancel: clear,
    onContextMenu: (e) => { if (fired.current) e.preventDefault() },
    onClickCapture: (e) => { if (fired.current) { e.preventDefault(); e.stopPropagation(); fired.current = false } },
  })
}

/** Задачи по одной с ограничением параллельности — для «все по фильтру». */
async function pool(items, n, fn, onTick) {
  let i = 0, ok = 0, fail = 0
  const worker = async () => {
    while (i < items.length) {
      const it = items[i++]
      try { await fn(it); ok++ } catch { fail++ }
      onTick?.(ok + fail)
    }
  }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker))
  return { ok, fail }
}
const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n))

export default function Catalog({ mode, narrow, onCounts, onReviewCount, onReload }) {
  // ── Общее: поиск, фильтры, категории ──────────────────────────────────
  const [q, setQ] = useState('')
  const searching = q.trim().length > 0
  const [internalOnly, setInternalOnly] = useState(false)
  const [since, setSince] = useState('')
  const [sort, setSort] = useState('barcode')
  const [filters, setFilters] = useState(false)
  const [edit, setEdit] = useState(null)   // {row, pending}
  const [bulkCat, setBulkCat] = useState(null)   // { barcodes } | null
  const [catsMgr, setCatsMgr] = useState(false)
  // Существующие категории — для подсказки: без неё одна и та же категория
  // заводилась то «Напитки», то «напитки».
  const [cats, setCats] = useState([])
  const loadCats = useCallback(() => {
    api('catalog/categories').then(d => setCats(d.rows || [])).catch(() => {})
  }, [])
  useEffect(() => { loadCats() }, [loadCats])

  const [seen, setSeen] = useState(seenLoad)
  const markSeen = (r) => setSeen(s => { const n = new Set(s); n.add(key(r)); seenSave(n); return n })
  // Клик по штрихкоду копирует его и считается «разобрал»: код нужен, чтобы
  // проверить товар в НКТ, и это ровно тот момент, когда карточку смотрят.
  const copyCode = (r) => {
    try { navigator.clipboard?.writeText(r.barcode) } catch { /* нет доступа к буферу */ }
    markSeen(r)
    toast.ok(`Скопировано: ${r.barcode}`)
  }
  // Открыл «править» — значит, разобрал.
  const openEdit = (r, pending) => { if (pending) markSeen(r); setEdit({ row: r, pending }) }

  // onCounts держим в ссылке, а не в зависимостях загрузки: стрелка от
  // родителя закольцевала бы загрузку через счётчик (уже было).
  const counts = useRef(onCounts); counts.current = onCounts
  const rcounts = useRef(onReviewCount); rcounts.current = onReviewCount

  // Сколько загрузок идёт: «Повторить» должна отвечать на нажатие
  const [loads, setLoads] = useState(0)
  const read = useCallback((path, body) => {
    setLoads(n => n + 1)
    return api(path, body, { read: true }).finally(() => setLoads(n => n - 1))
  }, [])

  // ── Очередь «Новые» ───────────────────────────────────────────────────
  const [pending, setPending] = useState(null)   // null — ещё не грузили
  const [pendErr, setPendErr] = useState(null)
  const [pendTotal, setPendTotal] = useState(null)
  const [pendPage, setPendPage] = useState(0)
  const [sel, setSel] = useState(() => new Set())
  const [allQ, setAllQ] = useState(false)          // выбраны все по фильтру
  const [similar, setSimilar] = useState({})
  const [open, setOpen] = useState(null)           // раскрытая строка (телефон)
  // Курсор очереди (компьютер): «стрелка вниз — A» не глядя.
  const [cur, setCur] = useState(0)
  const curRef = useRef(null)
  const [selMode, setSelMode] = useState(false)    // режим выбора на телефоне
  const [progress, setProgress] = useState(null)   // «Одобряю 120 из 1450…»

  // Разобранные — в хвост, но НЕ на лету: карточка, уезжающая вниз в момент
  // клика по штрихкоду, выдёргивается из-под глаз. Порядок — по снимку отметок
  // на момент загрузки.
  const seenRef = useRef(seen); seenRef.current = seen
  const [orderSeen, setOrderSeen] = useState(() => new Set())
  const view = useMemo(() => {
    const rows = pending || []
    return [...rows.map((r, i) => ({ r, i }))]
      .sort((a, b) => (orderSeen.has(key(a.r)) - orderSeen.has(key(b.r))) || a.i - b.i)
      .map(x => x.r)
  }, [pending, orderSeen])

  // Повторы ✓/✕ по одной карточке. Строка уходит из списка только после
  // ответа сервера, а одобрение на сервере — просто status=approved, и повтор
  // тоже «успешен». Без замка второй тап давал второй тост «Одобрено» и второй
  // минус в счётчике: 22.12.2026 капсула «Новые» показала −1 при пустой
  // очереди. inFlight — запрос по карточке идёт; decided — по ней уже решено с
  // момента последней загрузки, считать её второй раз нельзя. Обе — ref:
  // состояние React второй тап до перерисовки не видит.
  const inFlight = useRef(new Set())
  const decided = useRef(new Set())
  const bulkLock = useRef(false)

  const pendSeq = useRef(0)
  const loadPending = useCallback(async () => {
    if (mode !== 'new') return
    const my = ++pendSeq.current
    const before = new Set(decided.current)
    try {
      const d = await read('catalog/pending', { internalOnly, since, page: pendPage })
      if (my !== pendSeq.current) return
      // Одобрили, пока ответ ехал, — в нём эта карточка ещё есть. Не возвращаем.
      const late = new Set([...decided.current].filter(k => !before.has(k)))
      decided.current = late
      const rows = (d.rows || []).filter(r => !late.has(key(r))), have = new Set(rows.map(key))
      setPendErr(null)
      setPending(rows); setPendTotal(d.total == null ? null : Math.max(0, d.total - late.size))
      // Очередь перечитывается и сама, при возврате в панель: выбранное и
      // проверенное не бросаем, а сорвавшиеся проверки пробуем снова.
      setSimilar(s => Object.fromEntries(Object.entries(s).filter(([k, v]) => have.has(k) && !v.error)))
      setSel(s => new Set([...s].filter(k => have.has(k)))); setAllQ(false); setCur(c => Math.min(c, Math.max(0, rows.length - 1)))
      setOrderSeen(new Set(seenRef.current))
      counts.current?.(d.total ?? rows.length)
    } catch (e) { if (my === pendSeq.current) setPendErr(e.message) }
  }, [mode, internalOnly, since, pendPage, read])
  // Другой фильтр или страница — прежние строки под ним не держим
  useEffect(() => { setPending(null); setSel(new Set()); loadPending() }, [loadPending])
  useEffect(() => {
    if (mode === 'new' && typeof pendTotal === 'number') counts.current?.(pendTotal)
  }, [mode, pendTotal])

  const simFly = useRef(new Set())
  const loadSimilar = useCallback(async (r) => {
    const k = key(r)
    if (simFly.current.has(k)) return
    simFly.current.add(k)
    setSimilar(s => ({ ...s, [k]: { loading: true } }))
    try {
      const d = await api('catalog/similar', { q: r.name, barcode: r.barcode }, { read: true })
      setSimilar(s => ({ ...s, [k]: { rows: d.rows || [] } }))
    } catch (e) { setSimilar(s => ({ ...s, [k]: { rows: [], error: e.message } })) }
    finally { simFly.current.delete(k) }
  }, [])
  // «Похожие» — сами: дубль должен быть виден до того, как строку одобрили, а
  // не после того, как её раскрыли. Но только для строк, которые сейчас на
  // экране, и по одной за раз: двести запросов на открытие очереди облако
  // получать не должно.
  const [onScreen, setOnScreen] = useState([])
  useEffect(() => {
    if (mode !== 'new' || searching || !view.length || typeof IntersectionObserver === 'undefined') return
    const vis = new Set()
    const io = new IntersectionObserver((es) => {
      es.forEach(e => (e.isIntersecting ? vis.add(e.target.dataset.k) : vis.delete(e.target.dataset.k)))
      setOnScreen([...vis])
    })
    document.querySelectorAll('[data-k]').forEach(el => io.observe(el))
    return () => io.disconnect()
  }, [mode, searching, view, narrow])
  const nextSim = view.find(r => !similar[key(r)] && onScreen.includes(key(r)))
  const simBusy = Object.values(similar).some(x => x.loading)
  useEffect(() => {
    if (!nextSim || simBusy) return
    const t = setTimeout(() => loadSimilar(nextSim), 150)
    return () => clearTimeout(t)
  }, [nextSim, simBusy, loadSimilar])
  // Раскрытая строка (или под курсором) — вне очереди; сорвалась — ещё раз
  const focused = narrow ? view.find(r => key(r) === open) : view[cur]
  const focusKey = focused && key(focused)
  useEffect(() => {
    if (focused && !similar[focusKey]?.rows?.length && (!similar[focusKey] || similar[focusKey].error)) loadSimilar(focused)
  }, [focusKey, loadSimilar])

  // Вернуть карточку туда, откуда её только что убрали. Одобрение снимается
  // на сервере, отклонение (DELETE) восстанавливается из строки в браузере.
  const undoDecide = async (r, action) => {
    try {
      if (action === 'approve') await api('catalog/unapprove', { venue_id: r.venue_id, barcode: r.barcode })
      else await api('catalog/upsert', {
        venue_id: r.venue_id, barcode: r.barcode, name: r.name,
        category: r.category, price: r.price, unit: r.unit, status: 'pending',
      })
      toast.ok('Возвращено в очередь')
      loadPending()
    } catch (e) { toast.err(e.message) }
  }

  const decide = async (r, action) => {
    const k = key(r)
    if (inFlight.current.has(k) || decided.current.has(k)) return
    inFlight.current.add(k)
    try { await decideOnce(r, action, k) } finally { inFlight.current.delete(k) }
  }
  const decideOnce = async (r, action, k) => {
    // Спрашиваем только там, где вернуть нечем: отклонение — это DELETE.
    const undoable = !!String(r.name || '').trim()
    if (action === 'reject' && !undoable && !await confirmDialog({
      title: 'Удалить карточку',
      message: `«${r.barcode}» без названия — вернуть её будет нечем.`,
      confirmText: 'Удалить',
    })) return
    try {
      await api('catalog/' + action, { venue_id: r.venue_id, barcode: r.barcode })
      const word = action === 'approve' ? 'Одобрено' : 'Удалено'
      const what = `${word} · ${r.name || r.barcode}`
      if (action === 'approve' || undoable) toast.undo(what, () => undoDecide(r, action))
      else toast.ok(what)
      // Строку убираем на месте, а не перечитываем очередь: курсор остаётся,
      // под ним оказывается следующая.
      decided.current.add(k)
      if (narrow) await collapse(document.querySelector(`[data-k="${CSS.escape(k)}"]`))
      setPending(p => (p || []).filter(x => key(x) !== k))
      // Капсулу обновляет эффект рядом с loadPending — от этого же числа, а не от снимка
      // pendTotal в замыкании, который при быстрых тапах устаревал.
      setPendTotal(t => (typeof t === 'number' ? Math.max(0, t - 1) : t))
      setSel(s => { const n = new Set(s); n.delete(k); return n })
    } catch (e) { toast.err(e.message) }
  }

  // Все карточки очереди по текущему фильтру — постранично, как их отдаёт сервер.
  const fetchAllPending = async () => {
    const out = []
    for (let p = 0; p < 60; p++) {
      const d = await api('catalog/pending', { internalOnly, since, page: p })
      out.push(...(d.rows || []))
      if ((d.rows || []).length < PEND_PER || (d.total != null && out.length >= d.total)) break
    }
    return out
  }

  const bulk = async (action) => {
    if (bulkLock.current) return
    bulkLock.current = true
    try { await bulkOnce(action) } finally { bulkLock.current = false }
  }
  const bulkOnce = async (action) => {
    let items = allQ ? null : (pending || []).filter(r => sel.has(key(r)))
    const n = allQ ? pendTotal : items.length
    if (!n) return
    // Удаление — DELETE без возврата, а «все по фильтру» — больше, чем видно:
    // в обоих случаях вопрос называет число.
    if ((action === 'reject' || allQ) && !await confirmDialog({
      title: action === 'reject' ? 'Удалить выбранные' : 'Одобрить все по фильтру',
      message: action === 'reject'
        ? `Карточек будет удалено: ${n}. Вернуть их будет нечем.`
        : `Будет одобрено ${n} ${plural(n, ['карточка', 'карточки', 'карточек'])} — больше, чем видно на странице.`,
      confirmText: action === 'reject' ? 'Удалить' : 'Одобрить',
    })) return
    const word = action === 'approve' ? 'Одобряю' : 'Удаляю'
    try {
      setProgress(`${word}…`)
      if (!items) items = await fetchAllPending()
      const res = await pool(items, 6, r => api('catalog/' + action, { venue_id: r.venue_id, barcode: r.barcode }),
        (done) => setProgress(`${word}: ${done} из ${items.length}…`))
      const done = action === 'approve' ? 'Одобрено' : 'Удалено'
      // Частичный успех обязан быть виден: молчаливое «готово» после половины
      // ошибок — худший исход массовой операции.
      if (!res.fail) toast.ok(`${done}: ${res.ok}`)
      else toast.err(`${done}: ${res.ok}, ошибок: ${res.fail}`)
    } catch (e) { toast.err(e.message) }
    setProgress(null); clearSel()
    loadPending()
  }

  // Клавиши разбора очереди: ↑↓ — по строкам, A — одобрить, D/X/пробел —
  // выбрать. Удаление НЕ мгновенное намеренно: «удалить» — это DELETE
  // навсегда, поэтому D копит выбор, а спрашиваем один раз на всю пачку.
  useEffect(() => {
    if (mode !== 'new' || narrow || searching || !view.length || edit || bulkCat || filters) return
    const onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      const t = e.target
      if (t && /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName)) return
      if (document.querySelector('.backdrop')) return
      const last = view.length - 1
      const k = e.key.toLowerCase()
      if (e.key === 'ArrowDown') { e.preventDefault(); setCur(c => Math.min(c + 1, last)) }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setCur(c => Math.max(c - 1, 0)) }
      else if (k === 'a' || k === 'ф') {
        e.preventDefault()
        const r = view[Math.min(cur, last)]
        if (r) decide(r, 'approve')
      } else if (k === 'd' || k === 'в' || k === 'x' || k === 'ч' || e.key === ' ') {
        e.preventDefault()
        const r = view[Math.min(cur, last)]
        if (!r) return
        const kk = key(r)
        setSel(s => { const n = new Set(s); n.has(kk) ? n.delete(kk) : n.add(kk); return n })
        if (e.key !== ' ') setCur(c => Math.min(c + 1, last))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  // Строка под курсором должна быть на экране.
  useEffect(() => { curRef.current?.scrollIntoView({ block: 'nearest' }) }, [cur, pending])

  // ── Каталог: поиск и категория перепроверки ───────────────────────────
  const [rows, setRows] = useState(null)
  const [listErr, setListErr] = useState(null)
  const [total, setTotal] = useState(null)
  const [page, setPage] = useState(0)
  const [listSel, setListSel] = useState(() => new Set())
  const [allL, setAllL] = useState(false)
  const [reviewCounts, setReviewCounts] = useState(null)
  const [reviewErr, setReviewErr] = useState(null)
  const [catsErr, setCatsErr] = useState(null)     // отдельно: ответ счётчиков не должен гасить сбой списка
  // Причина пометки: 'any' — все, иначе одна; выбирается в «Фильтрах».
  const [reason, setReason] = useState('any')
  const nFilters = (internalOnly ? 1 : 0) + (since ? 1 : 0) + (sort !== 'barcode' ? 1 : 0) + (reason !== 'any' ? 1 : 0)
  const [revCats, setRevCats] = useState(null)
  const [revCat, setRevCat] = useState(null)       // null — список категорий
  const [base, setBase] = useState(() => baseLoad('any'))
  const [done, setDone] = useState(() => new Set())   // ✓ в этой категории — остаются на месте
  const [revSeen, setRevSeen] = useState(() => new Set())
  const [help, setHelp] = useState(false)
  const inCat = mode === 'review' && revCat !== null && !searching
  const hiddenCat = revCat === HIDDEN

  const loadReviewCounts = useCallback(() => {
    if (mode !== 'review') return
    read('catalog/reviewCounts')
      .then(d => { setReviewCounts(d.counts || null); setReviewErr(null); rcounts.current?.(d.counts?.any ?? 0) })
      .catch(e => setReviewErr(e.message))
  }, [mode, read])
  useEffect(() => { loadReviewCounts() }, [loadReviewCounts])
  const catSeq = useRef(0)
  const loadRevCats = useCallback(() => {
    if (mode !== 'review') return
    const my = ++catSeq.current
    read('catalog/reviewCategories', { review: reason }).then(d => {
      if (my !== catSeq.current) return
      const list = d.rows || []
      setRevCats(list); setCatsErr(null)
      // Запоминаем «сколько было» для полосы прогресса.
      setBase(() => {
        const b = baseLoad(reason)
        for (const c of list) b[c.category || ''] = Math.max(b[c.category || ''] || 0, Number(c.cnt) || 0)
        baseSave(reason, b)
        return b
      })
    }).catch(e => { if (my === catSeq.current) setCatsErr(e.message) })
  }, [mode, reason, read])
  useEffect(() => { setRevCats(null) }, [reason])      // числа другой причины не показываем
  // Вышли из категории — счётчики заново: внутри карточки уходили в другие
  // категории и снимались ✓, а список держал старые числа, и при повторном
  // входе было «Табачные изделия · 2» над пустым списком (17.12.2026)
  useEffect(() => { if (revCat === null) { loadRevCats(); loadReviewCounts() } }, [revCat, loadRevCats, loadReviewCounts])

  // Запрос на каждую букву возвращался вразнобой: задержка + счётчик
  // отсекают устаревшие ответы.
  const seq = useRef(0)
  const shownFor = useRef(null)      // чему отвечают строки на экране
  const listParams = useCallback((p) => searching
    ? { q, page: p, internalOnly, since, sort }
    : { page: p, internalOnly, since, sort, review: hiddenCat ? 'hidden' : reason, ...(hiddenCat ? {} : { category: revCat }) },
  [searching, q, internalOnly, since, sort, hiddenCat, reason, revCat])
  const loadList = useCallback(async () => {
    if (!searching && !inCat) { setRows(null); return }
    const my = ++seq.current, what = JSON.stringify(listParams(page))
    try {
      const d = await read('catalog/list', listParams(page))
      if (my !== seq.current) return
      shownFor.current = what
      setListErr(null)
      setRows(d.rows || []); setTotal(d.total ?? null)
    } catch (e) {
      if (my !== seq.current) return
      setListErr(e.message)
      if (shownFor.current !== what) setRows(null)      // находки прошлого запроса под новым — обман
    }
  }, [searching, inCat, listParams, page, read])
  useEffect(() => { const t = setTimeout(loadList, searching ? 300 : 0); return () => clearTimeout(t) }, [loadList])
  useEffect(() => { setPage(0); setListSel(new Set()); setAllL(false) }, [q, revCat, reason])
  useEffect(() => { setDone(new Set()); setRevSeen(new Set()) }, [revCat, reason])

  // «Просмотрено» — строки, которые побывали на экране, а не просто
  // загрузились: страница в 200 строк ещё не значит, что их видели.
  useEffect(() => {
    if (!inCat || !rows?.length || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((es) => {
      const fresh = es.filter(e => e.isIntersecting).map(e => e.target.dataset.bc)
      if (fresh.length) setRevSeen(s => { const n = new Set(s); fresh.forEach(b => n.add(b)); return n })
    }, { threshold: 0.6 })
    document.querySelectorAll('[data-bc]').forEach(el => io.observe(el))
    return () => io.disconnect()
  }, [inCat, rows])

  // Шапка «Обновить» перечитывает именно эту вкладку.
  useEffect(() => {
    onReload?.(() => () => { loadPending(); loadList(); loadReviewCounts(); loadRevCats() })
  }, [loadPending, loadList, loadReviewCounts, loadRevCats, onReload])

  const afterList = () => { setListSel(new Set()); setAllL(false); setSelMode(false); loadList(); loadReviewCounts(); loadRevCats() }

  // Все штрихкоды списка по текущему фильтру — для «Выбрать все N».
  const fetchAllList = async () => {
    const out = new Set()
    for (let p = 0; p < 60; p++) {
      const d = await api('catalog/list', listParams(p))
      const got = d.rows || []
      got.forEach(r => out.add(r.barcode))
      if (!got.length) break
    }
    return [...out]
  }
  const pickedList = async () => (allL ? fetchAllList() : [...listSel])

  // Массовые действия по штрихкоду идут пачками по 500 — это предел воркера.
  const runChunks = async (label, list, fn) => {
    let n = 0
    setProgress(`${label}…`)
    try {
      for (const part of chunks(list, 500)) {
        const d = await fn(part)
        n += d?.count ?? part.length
        setProgress(`${label}: ${n} из ${list.length}…`)
      }
      return n
    } finally { setProgress(null) }
  }
  const bulkDelete = async () => {
    const count = allL ? total : listSel.size
    if (!await confirmDialog({
      title: 'Удалить из общего справочника',
      message: `Карточек будет удалено: ${count}. Удаление идёт по штрихкоду — во всех заведениях сразу, как и смена категории.`,
      confirmText: 'Удалить',
    })) return
    try {
      const list = await pickedList()
      const n = await runChunks('Удаляю', list, part => api('catalog/bulkDelete', { barcodes: part }))
      toast.ok(`Удалено: ${n}`); afterList()
    } catch (e) { toast.err(e.message) }
  }
  const reviewOkSel = async () => {
    try {
      const list = await pickedList()
      const n = await runChunks('Снимаю пометку', list, part => api('catalog/reviewOk', { barcodes: part, review: reason }))
      toast.ok(`Проверено: ${n}`); afterList()
    } catch (e) { toast.err(e.message) }
  }
  const unhideSel = async () => {
    try {
      const list = await pickedList()
      const n = await runChunks('Возвращаю', list, part => api('catalog/unhide', { barcodes: part }))
      toast.ok(`Возвращено на кассы: ${n}`); afterList()
    } catch (e) { toast.err(e.message) }
  }
  const openBulkCat = async () => {
    try { setBulkCat({ barcodes: await pickedList() }) } catch (e) { toast.err(e.message) }
  }

  // ✓ на строке: пометка снимается сразу, строка остаётся на месте с
  // галочкой — список не прыгает под пальцем.
  const okOne = async (r) => {
    try {
      if (hiddenCat) await api('catalog/unhide', { barcodes: [r.barcode] })
      else await api('catalog/reviewOk', { barcodes: [r.barcode], review: reason })
      setDone(s => new Set(s).add(r.barcode))
      setRevSeen(s => new Set(s).add(r.barcode))
    } catch (e) { toast.err(e.message) }
  }
  // Сменить категорию одной карточке: это тоже разбор — пометка снимается.
  const [catFor, setCatFor] = useState(null)
  const setOneCat = async (r, category) => {
    try {
      await api('catalog/bulkCategory', { barcodes: [r.barcode], category })
      if (!hiddenCat) await api('catalog/reviewOk', { barcodes: [r.barcode], review: reason }).catch(() => {})
      setRows(rs => (rs || []).map(x => x.barcode === r.barcode ? { ...x, category } : x))
      setDone(s => new Set(s).add(r.barcode))
      toast.ok(`«${r.name}» → ${category}`)
      loadCats()
    } catch (e) { toast.err(e.message) }
  }

  // «Остальные — всё верно» можно нажать сразу, но вопрос называет, сколько
  // из них вы не видели: над списком кнопка звала одобрить сотни карточек, не
  // взглянув ни на одну.
  // Список пришёл целиком (меньше страницы) — это и есть точное число:
  // счётчик категорий мог устареть, а total — лишь оценка базы
  const exact = rows && page === 0 && rows.length < PER_PAGE ? rows.length : null
  const catCnt = Number(exact ?? (hiddenCat ? (reviewCounts?.hidden ?? total ?? 0)
    : (revCats || []).find(x => (x.category || '') === (revCat || ''))?.cnt ?? total ?? 0))
  const rest = Math.max(0, catCnt - done.size)
  const unseen = Math.max(0, rest - [...revSeen].filter(b => !done.has(b)).length)
  const reviewOkCategory = async () => {
    const label = revCat || 'Без категории'
    if (!await confirmDialog({
      title: 'Остальные — всё верно?',
      message: `«${label}»: снять пометку «${reason === 'any' ? 'на проверке' : reason}» у ${rest} ${plural(rest, ['карточки', 'карточек', 'карточек'])}.`
        + (unseen ? ` ${unseen} из них вы не видели.` : ' Все они прошли перед глазами.')
        + ' Карточки остаются на кассах как есть.',
      confirmText: unseen ? `Да, все ${rest}` : 'Всё верно',
    })) return
    try {
      const d = await api('catalog/reviewOk', { review: reason, category: revCat })
      toast.ok(`Проверено: ${d.count}`)
      setRevCat(null); afterList()
    } catch (e) { toast.err(e.message) }
  }

  // ── Режим выбора ──────────────────────────────────────────────────────
  const listMode = searching || inCat
  const selCount = listMode ? (allL ? total : listSel.size) : (allQ ? pendTotal : sel.size)
  const selecting = narrow ? (selMode || selCount > 0) : selCount > 0
  const shownRows = listMode ? (rows || []) : view
  const pageAll = shownRows.length > 0 && (listMode
    ? shownRows.every(r => listSel.has(r.barcode)) : shownRows.every(r => sel.has(key(r))))
  const fullTotal = listMode ? total : pendTotal
  const clearSel = () => { setSel(new Set()); setListSel(new Set()); setAllQ(false); setAllL(false); setSelMode(false) }
  const togglePage = () => {
    if (listMode) { setAllL(false); setListSel(pageAll ? new Set() : new Set(shownRows.map(r => r.barcode))) }
    else { setAllQ(false); setSel(pageAll ? new Set() : new Set(shownRows.map(key))) }
  }
  const toggleOne = (r) => {
    if (listMode) { setAllL(false); setListSel(s => { const n = new Set(s); n.has(r.barcode) ? n.delete(r.barcode) : n.add(r.barcode); return n }) }
    else { setAllQ(false); const k = key(r); setSel(s => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n }) }
  }
  const isSel = (r) => (listMode ? (allL || listSel.has(r.barcode)) : (allQ || sel.has(key(r))))
  const long = useLongPress((r) => { setSelMode(true); if (!isSel(r)) toggleOne(r) })

  const big = narrow ? ' grow big' : ''
  const fmtN = (n) => (n ? Number(n).toLocaleString('ru-RU') : '')
  const selectAllBar = selecting && pageAll && fullTotal > shownRows.length && (
    <div className="plate mut" style={{ marginTop: 16 }}>
      {(listMode ? allL : allQ)
        ? <>Выбраны все {fmtN(fullTotal)} по фильтру. <button className="linkbtn" onClick={clearSel}>Снять выбор</button></>
        : <>Выбрана вся страница — {shownRows.length}.{' '}
            <button className="linkbtn" style={{ fontWeight: 700 }} onClick={() => (listMode ? setAllL(true) : setAllQ(true))}>
              Выбрать все {fmtN(fullTotal)} по фильтру</button></>}
    </div>
  )

  const selTop = selecting && narrow && (
    <TopSlot>
      <div className="selbar">
        <button className="ib sm no" aria-label="Выйти из выбора" onClick={clearSel}>{Icon.x}</button>
        <b>Выбрано {selCount || 0}</b>
        <button className="linkbtn spacer" style={{ fontSize: 15 }} onClick={togglePage}>
          {pageAll ? 'Снять все' : `Все ${shownRows.length}`}</button>
      </div>
    </TopSlot>
  )

  const actbar = progress ? (
    <div className="actbar"><span className="muted2">{progress}</span></div>
  ) : selecting ? (
    <div className="actbar">
      {!narrow && <b style={{ flex: '0 0 auto' }}>Выбрано {selCount}</b>}
      {!narrow && fullTotal > shownRows.length && !(listMode ? allL : allQ) && (
        <button className="linkbtn" onClick={() => { if (!pageAll) togglePage(); listMode ? setAllL(true) : setAllQ(true) }}>
          Выбрать все {fmtN(fullTotal)} по фильтру</button>
      )}
      {!narrow && <span className="spacer" />}
      {!listMode && <>
        <button className={'pill pri' + big} disabled={!selCount} onClick={() => bulk('approve')}>{Icon.check}Одобрить {fmtN(selCount)}</button>
        <button className={'pill bad' + (narrow ? ' big' : '')} disabled={!selCount} onClick={() => bulk('reject')}>Удалить {fmtN(selCount)}</button>
      </>}
      {listMode && <>
        {inCat && hiddenCat && <button className={'pill pri' + big} disabled={!selCount} onClick={unhideSel}>Вернуть на кассы</button>}
        {inCat && !hiddenCat && <button className={'pill pri' + big} disabled={!selCount} onClick={reviewOkSel}>{Icon.check}Всё верно {fmtN(selCount)}</button>}
        <button className={'pill' + (narrow ? ' big' : '')} disabled={!selCount} onClick={openBulkCat}>{narrow ? 'Категория' : 'Сменить категорию'}</button>
        <button className={'pill bad' + (narrow ? ' big' : '')} disabled={!selCount} onClick={bulkDelete}>Удалить {fmtN(selCount)}</button>
      </>}
      {!narrow && <button className="pill" onClick={clearSel}>Снять</button>}
    </div>
  ) : null

  // ── Отрисовка ─────────────────────────────────────────────────────────
  // Поиск — по всему каталогу, над любой очередью
  const searchBar = (
    <div className="tools">
      <SearchBox value={q} onChange={setQ} placeholder="Название, штрихкод" />
      <button className="ib gray" aria-label="Фильтры" title="Фильтры" onClick={() => setFilters(true)}>
        {Icon.filter}{nFilters > 0 && <span className="badge">{nFilters}</span>}
      </button>
    </div>
  )

  // Причины пометки — в «Фильтрах»: третий ряд капсул под поиском
  // отодвигал сам список на полэкрана.
  const reasons = mode === 'review' && reviewCounts
    ? Object.entries(reviewCounts).filter(([k, n]) => k !== 'any' && k !== 'hidden' && n > 0) : []

  let body
  if (searching) {
    body = (
      <>
        <div className="lh">
          <span>{total != null ? `найдено ≈${total.toLocaleString('ru-RU')}` : ''}</span>
          <button className="linkbtn" onClick={() => setEdit({ row: null })}>+ Штрихкод</button>
        </div>
        {selectAllBar}
        {(listErr || !rows) && <LoadState error={listErr} loading={loads > 0} onRetry={loadList} />}
        <CatRows rows={rows} narrow={narrow} selecting={selecting} isSel={isSel} toggleOne={toggleOne} long={long}
          onEdit={(r) => setEdit({ row: r })} status />
        <Pager page={page} setPage={setPage} total={total} per={PER_PAGE} />
      </>
    )
  } else if (mode === 'new') {
    body = (
      <>
        {/* Сколько новых — на капсуле очереди; «Выбрать» — у заголовка экрана */}
        {narrow
          ? (!selecting && view.length > 0 && (
              <TitleSlot><button className="sel" onClick={() => setSelMode(true)}>Выбрать</button></TitleSlot>))
          : <div className="lh"><span>сначала свежие</span><span>↑↓ — по строкам · A — одобрить · D, X — выбрать</span></div>}
        {selectAllBar}
        {(pendErr || !pending) && <LoadState error={pendErr} loading={loads > 0} onRetry={loadPending} />}
        {!pending ? null
          : !pending.length ? <div className="empty">Новых карточек нет — очередь пуста</div>
          : narrow ? (
            <div className="list">
              {view.map(r => {
                const k = key(r)
                return <QueueRow key={k} r={r} sim={similar[k]} seen={seen.has(k)} open={open === k}
                  selecting={selecting} sel={isSel(r)} long={long(r)}
                  onTap={() => (selecting ? toggleOne(r) : setOpen(o => (o === k ? null : k)))}
                  onDecide={(a) => decide(r, a)} onCopy={() => copyCode(r)} onEdit={() => openEdit(r, true)} />
              })}
            </div>
          ) : (
            <div className="card" style={{ padding: '10px 4px 4px', marginTop: 8 }}>
              <div className="tablewrap">
                <table className="dense">
                  <thead>
                    <tr>
                      <th style={{ width: 34 }}>
                        <input type="checkbox" style={{ width: 'auto' }} aria-label="Выбрать страницу"
                          checked={pageAll} onChange={togglePage} />
                      </th>
                      <th>Название</th><th>Штрихкод</th><th>Категория</th><th className="num">Цена</th><th /><th />
                    </tr>
                  </thead>
                  <tbody>
                    {view.map((r, i) => {
                      const k = key(r), sim = similar[k]
                      return [
                        <tr key={k} data-k={k} ref={i === cur ? curRef : null} onClick={() => setCur(i)}
                          className={(seen.has(k) ? 'seen ' : '') + (isSel(r) ? 'on ' : '') + (i === cur ? 'cur' : '')}
                          style={i === cur ? { boxShadow: 'inset 3px 0 0 var(--accent)' } : undefined}>
                          <td><input type="checkbox" style={{ width: 'auto' }} checked={isSel(r)} aria-label="Выбрать"
                            onChange={() => toggleOne(r)} onClick={e => e.stopPropagation()} /></td>
                          <td className="name">{r.name || <span className="muted2">без названия</span>}</td>
                          <td>
                            <button className="codebtn" title="Скопировать штрихкод"
                              onClick={e => { e.stopPropagation(); copyCode(r) }}>{r.barcode}</button>
                          </td>
                          <td className="muted">{r.category || '—'}</td>
                          <td className="num" style={{ whiteSpace: 'nowrap' }}>{fmtPrice(r.price) ?? '—'}</td>
                          <td><RowPlate r={r} sim={sim} /></td>
                          <td>
                            <div className="acts">
                              {/* Редкое — только у строки под курсором: двадцать
                                  одинаковых значков в столбик мешали читать */}
                              <button className="ib sm gray rare" title="Похожие карточки в каталоге" aria-label="Похожие"
                                onClick={e => { e.stopPropagation(); setCur(i); if (sim?.error) loadSimilar(r) }}>{Icon.similar}</button>
                              <button className="ib sm gray rare" title="Править перед одобрением" aria-label="Править"
                                onClick={e => { e.stopPropagation(); openEdit(r, true) }}>{Icon.pencil}</button>
                              <button className="ib sm no" title="Удалить (D — в выбор)" aria-label="Удалить"
                                onClick={e => { e.stopPropagation(); decide(r, 'reject') }}>{Icon.x}</button>
                              <button className="ib sm yes" title="Одобрить (A)" aria-label="Одобрить"
                                onClick={e => { e.stopPropagation(); decide(r, 'approve') }}>{Icon.check}</button>
                            </div>
                          </td>
                        </tr>,
                        sim && i === cur && (
                          <tr key={k + '-sim'} className="simtr">
                            <td /><td colSpan={6} className="muted"><Similar r={r} sim={sim} /></td>
                          </tr>
                        ),
                      ]
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        {/* Страницы очереди: без них всё глубже 200 свежих было недостижимо. */}
        <Pager page={pendPage} setPage={setPendPage} total={pendTotal} per={PEND_PER} />
      </>
    )
  } else if (!inCat) {
    // Список категорий перепроверки с прогрессом.
    const list = revCats || []
    const doneCats = Object.entries(base).filter(([c, n]) => n > 0 && !list.some(x => (x.category || '') === c))
    body = (
      <>
        <TitleSlot><button className="ib md gray" aria-label="Что это" title="Что это" aria-expanded={help}
          onClick={() => setHelp(h => !h)}>{Icon.info}</button></TitleSlot>
        {help && (
          <div className="plate mut" style={{ marginTop: 16 }}>
            Эти карточки одобрены и уже на кассах — пометка «посмотри» только для вас.
            Верно — галочка на строке; не та категория — смените прямо в строке;
            не тот товар — нажмите на строку и поправьте.
          </div>
        )}
        {(reviewErr || catsErr || !revCats) && <LoadState error={catsErr || reviewErr} loading={loads > 0} onRetry={() => { loadRevCats(); loadReviewCounts() }} />}
        {revCats && (
          <div className="list readable">
            {!list.length && !reviewCounts?.hidden && <div className="empty">Помеченных карточек нет — всё проверено</div>}
            {list.map(c => {
              const cat = c.category || ''
              const b = base[cat] || c.cnt
              const pct = b ? Math.round((1 - c.cnt / b) * 100) : 0
              return (
                <button key={cat} className="lr" onClick={() => setRevCat(cat)}>
                  <div className="body">
                    <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                      <span className="t">{cap(cat) || 'Без категории'}</span>
                      <span className="v spacer">{Number(c.cnt).toLocaleString('ru-RU')}</span>
                    </div>
                    {/* Пустая полоса у нетронутых — просто серая черта */}
                    {pct > 0 && <div className="progress" style={{ marginTop: 8 }} title={`разобрано ${pct}%`}><i style={{ width: pct + '%' }} /></div>}
                  </div>
                  <span className="chev">{Icon.chevRight}</span>
                </button>
              )
            })}
            {doneCats.map(([c]) => (
              <div key={'done:' + c} className="lr">
                <div className="body">
                  <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                    <span className="t" style={{ color: 'var(--mut)' }}>{cap(c) || 'Без категории'}</span>
                    <span className="st t-green spacer">{Icon.check}готово</span>
                  </div>
                </div>
              </div>
            ))}
            {reviewCounts?.hidden > 0 && (
              <button className="lr" onClick={() => setRevCat(HIDDEN)}>
                <div className="body">
                  <div className="t">Скрытые с касс</div>
                  <div className="m">внутренние коды «2…»</div>
                </div>
                <span className="v">{reviewCounts.hidden.toLocaleString('ru-RU')}</span>
                <span className="chev">{Icon.chevRight}</span>
              </button>
            )}
          </div>
        )}
      </>
    )
  } else {
    // Внутри категории: строки с ✓ и сменой категории прямо на месте.
    const seenN = Math.min(catCnt, [...new Set([...revSeen, ...done])].length)
    body = (
      <>
        {!selecting && (
          <TopSlot>
            <button className="topback" onClick={() => setRevCat(null)}>{Icon.back}Проверка</button>
            <span className="toptitle">{hiddenCat ? 'Скрытые с касс' : (cap(revCat) || 'Без категории')} · {catCnt.toLocaleString('ru-RU')}</span>
          </TopSlot>
        )}
        {hiddenCat ? (
          <div className="plate mut" style={{ marginTop: 16 }}>
            Эти карточки кассы НЕ получают: в основном это внутренние коды «2…» одного магазина —
            у соседа под тем же номером другой товар. Настоящий заводской код верните на кассы галочкой.
          </div>
        ) : (
          <>
            <div className="muted2" style={{ marginBottom: 6 }}>Просмотрено {seenN.toLocaleString('ru-RU')} из {catCnt.toLocaleString('ru-RU')}</div>
            {seenN > 0 && <div className="progress readable"><i style={{ width: (catCnt ? seenN / catCnt * 100 : 0) + '%' }} /></div>}
          </>
        )}
        {selectAllBar}
        {(listErr || !rows) && <LoadState error={listErr} loading={loads > 0} onRetry={loadList} />}
        <CatRows rows={rows} narrow={narrow} selecting={selecting} isSel={isSel} toggleOne={toggleOne} long={long}
          onEdit={(r) => setEdit({ row: hiddenCat ? { ...r, status: 'hidden' } : r })}
          review={{ done, ok: okOne, cat: (r) => setCatFor(r), hidden: hiddenCat }} />
        <Pager page={page} setPage={setPage} total={total} per={PER_PAGE} />
      </>
    )
  }

  return (
    <>
      {searchBar}
      {selTop}
      {body}
      {actbar || (inCat && !hiddenCat && rows && (
        <div className="actbar">
          <button className="bigbtn" disabled={!rest} onClick={reviewOkCategory}>
            Остальные {rest.toLocaleString('ru-RU')} — всё верно
            {unseen > 0 && <small>{unseen.toLocaleString('ru-RU')} из них вы ещё не видели</small>}
          </button>
        </div>
      ))}

      {filters && (
        <Modal title="Фильтры" onClose={() => setFilters(false)}>
          {reasons.length > 1 && (
            <div className="menu">
              {[['any', reviewCounts.any], ...reasons].map(([k, n]) => (
                <button key={k} className="it" aria-pressed={reason === k} onClick={() => { setReason(k); setFilters(false) }}>
                  {k === 'any' ? 'Все причины' : cap(k)}<span className="muted2">{fmtN(n)}</span>
                  <span className="tickslot">{reason === k && Icon.check}</span></button>
              ))}
            </div>
          )}
          <div className="menu">
            <div className="it">Только внутренние коды «2…»
              <Switch label="Только внутренние коды" on={internalOnly} onChange={v => { setInternalOnly(v); setPage(0); setPendPage(0) }} /></div>
            <label className="it">Изменено с
              <input type="date" value={since} onChange={e => { setSince(e.target.value); setPage(0); setPendPage(0) }} /></label>
          </div>
          {internalOnly && <div className="muted2">
            Префикс «2» отдан магазинам под свои коды, но не все такие коды — свои:
            2900094315692 в НКТ значится альбомом. Смотрите на название, а не на цифры.
          </div>}
          <div className="menu" role="radiogroup" aria-label="Порядок в каталоге">
            {[['barcode', 'По штрихкоду'], ['updated', 'Сначала свежие'], ['stale', 'Сначала нетронутые']].map(([k, label]) => (
              <button key={k} className="it" role="radio" aria-checked={sort === k} onClick={() => { setSort(k); setPage(0) }}>
                {label}<span className="muted2">{sort === k && Icon.check}</span></button>
            ))}
          </div>
          <div className="menu">
            <button className="it" onClick={() => { setFilters(false); setEdit({ row: null }) }}>{Icon.plus}Добавить штрихкод</button>
            <button className="it" onClick={() => { setFilters(false); setCatsMgr(true) }}>{Icon.pencil}Категории справочника…</button>
          </div>
          <div className="btnrow">
            <button className="bigbtn sec" disabled={!nFilters}
              onClick={() => { setInternalOnly(false); setSince(''); setSort('barcode'); setReason('any'); setPage(0); setPendPage(0) }}>Сбросить</button>
            <button className="bigbtn" onClick={() => setFilters(false)}>Готово</button>
          </div>
        </Modal>
      )}

      {edit && <EditModal {...edit} cats={cats} onClose={() => setEdit(null)}
        onSaved={() => { setEdit(null); loadList(); loadPending(); loadCats(); loadReviewCounts(); loadRevCats() }} />}
      {catsMgr && <CategoriesModal onClose={() => setCatsMgr(false)}
        onDone={() => { loadCats(); loadList(); loadPending(); loadRevCats() }} />}
      {bulkCat && <BulkCategory barcodes={bulkCat.barcodes} cats={cats}
        onClose={() => setBulkCat(null)}
        onDone={() => { setBulkCat(null); afterList() }} />}
      {catFor && <OneCategory r={catFor} cats={cats} onClose={() => setCatFor(null)}
        onPick={(c) => { const r = catFor; setCatFor(null); setOneCat(r, c) }} />}
    </>
  )
}

// Насколько совпало НАЗВАНИЕ. «похожа 100%» владелец прочёл как «это тот же
// товар», хотя штрихкод другой (26.12.2026) — говорим, что сравнивали имя.
const nameMatch = (s) => s.match_kind === 'alias' ? 'имя из накладных'
  : (s.score || 0) >= 0.995 ? 'имя то же' : `имя похоже ${Math.round((s.score || 0) * 100)}%`

// Чем подозрительна карточка. Дубль — только тот же ШТРИХКОД: одинаковое имя у
// разных кодов обычное дело, и метка «похожа 100%» сбивала (решение владельца
// 28.12.2026). Похожие имена — в раскрытой строке, с их кодами.
function RowPlate({ r, sim }) {
  const dup = sim?.rows?.find(s => s.barcode === r.barcode)
  return (
    <>
      {dup && <span className="mark red" title={'штрихкод уже в каталоге: ' + dup.name}>такой код уже есть</span>}
      {isInternal(r.barcode) && <span className="mark red" title="внутренний код магазина">код «2…»</span>}
      {/* Сбой проверки не должен выглядеть как «дублей нет» */}
      {sim?.error && <span className="mark gray" title={sim.error}>не проверено</span>}
    </>
  )
}

// Строка очереди на телефоне: ~64px вместо прежних 155. Справа ✕ и ✓;
// нажатие раскрывает «похожие» и правку; долгое нажатие — выбор. Свайпов нет
// намеренно: промахнувшийся свайп удалял бы карточку.
function QueueRow({ r, sim, seen, open, selecting, sel, long, onTap, onDecide, onCopy, onEdit }) {
  const meta = [r.category || 'Без категории', fmtPrice(r.price)].filter(Boolean).join(' · ')
  return (
    <div data-k={key(r)} className={'lr col' + (sel ? ' sel' : '') + (seen && !sel ? ' seen' : '')} {...long}>
      <div className="line">
        {selecting && <span className={'cb' + (sel ? ' on' : '')} aria-hidden="true">{sel && Icon.check}</span>}
        <button className="lr-tap" onClick={onTap} aria-expanded={open}>
          <div className="t wrap">{r.name || 'без названия'}</div>
          <div className="m">{meta}</div>
          <div className="code"><span>{r.barcode}</span><RowPlate r={r} sim={sim} /></div>
        </button>
        {!selecting && <>
          <button className="ib sm gray" aria-label="Удалить" title="Удалить" onClick={() => onDecide('reject')}>{Icon.x}</button>
          <button className="ib sm yes" aria-label="Одобрить" title="Одобрить" onClick={() => onDecide('approve')}>{Icon.check}</button>
        </>}
      </div>
      {open && !selecting && (
        <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="muted">{!r.name && !sim?.rows?.length ? 'Без названия похожих не найти' : sim ? <Similar r={r} sim={sim} /> : 'Ищем похожие…'}</div>
          <div className="row">
            <button className="pill" onClick={onEdit}>{Icon.pencil}Править</button>
            <button className="pill" onClick={onCopy}>Скопировать код</button>
          </div>
        </div>
      )}
    </div>
  )
}

// Строки каталога: результаты поиска и категория перепроверки.
// status — показать состояние карточки; review — ✓ и смена категории в строке.
function CatRows({ rows, narrow, selecting, isSel, toggleOne, long, onEdit, status, review }) {
  if (rows === null) return null
  if (!rows.length) return <div className="empty">Ничего не найдено</div>
  return (
    <div className={'list' + (review ? ' readable' : '')} style={{ marginTop: 16 }}>
      {rows.map(r => {
        const sel = isSel(r)
        const done = review?.done.has(r.barcode)
        // В перепроверке категория — своей кнопкой, в мете её не повторяем.
        const meta = [review ? null : r.category || 'Без категории', fmtPrice(r.price),
          r.updated_at && !review ? 'изм. ' + fmtDate(r.updated_at) : null].filter(Boolean).join(' · ')
        return (
          <div key={r.barcode} data-bc={r.barcode} className={'lr' + (sel ? ' sel' : '') + (done ? ' done' : '')}
            {...long(r)}>
            {(selecting || !narrow) && !done && (
              narrow
                ? <span className={'cb' + (sel ? ' on' : '')} aria-hidden="true">{sel && Icon.check}</span>
                : <input type="checkbox" style={{ width: 'auto' }} checked={sel} aria-label="Выбрать" onChange={() => toggleOne(r)} />
            )}
            {done && <span className="mark-done">{Icon.check}</span>}
            {review && !selecting ? (
              <div className="body">
                <button className="lr-tap" onClick={() => onEdit(r)}><div className="t wrap">{r.name || 'без названия'}</div></button>
                {/* Категория — здесь же, на второй строке: «не та категория» —
                    самая частая находка, а капсула справа съедала название. */}
                <div className="m">{meta && meta + ' · '}{done ? r.category : (
                  <button className="catbtn" onClick={() => review.cat(r)} title="Сменить категорию">
                    {r.category || <span className="t-amber">Категория?</span>}{Icon.chevDown}</button>)}</div>
                <div className="code">{r.barcode}</div>
              </div>
            ) : <button className="lr-tap" onClick={() => (selecting ? toggleOne(r) : onEdit(r))}>
              <div className="t wrap">{r.name || 'без названия'}</div>
              {meta && <div className="m">{meta}</div>}
              <div className="code"><span>{r.barcode}</span>
                {status && (r.review?.length
                  ? <span className="mark amber">на проверке</span>
                  : r.status === 'hidden' ? <span className="mark gray">скрыта с касс</span>
                    : <span className="mark green">одобрена</span>)}
              </div>
            </button>}
            {status && !selecting && <button className="ib sm gray" aria-label="Править" title="Править" onClick={() => onEdit(r)}>{Icon.pencil}</button>}
            {review && !selecting && (done
              ? <span className="muted2">{review.hidden ? 'на кассах' : 'верно'}</span>
              : <button className="ib sm yes" aria-label={review.hidden ? 'Вернуть на кассы' : 'Всё верно'}
                    title={review.hidden ? 'Вернуть на кассы' : 'Всё верно — снять пометку'} onClick={() => review.ok(r)}>{Icon.check}</button>)}
          </div>
        )
      })}
    </div>
  )
}

// Смена категории одной карточке прямо из строки перепроверки.
function OneCategory({ r, cats, onClose, onPick }) {
  const [v, setV] = useState(r.category || '')
  return (
    <Modal title={r.name || r.barcode} onClose={onClose}>
      <div className="muted2">Категория поменяется у всех заведений с этим штрихкодом, пометка «на проверке» снимется.</div>
      <label>Категория
        <Suggest value={v} onChange={setV} options={cats} autoFocus placeholder="начните вводить или выберите" />
      </label>
      <button className="bigbtn" disabled={!v.trim() || v.trim() === (r.category || '')} onClick={() => onPick(v.trim())}>Сменить категорию</button>
    </Modal>
  )
}

function Similar({ r, sim }) {
  if (sim.loading) return <>Ищем похожие…</>
  if (sim.error) return <>Похожие не проверены: {sim.error}</>
  if (!sim.rows.length) return <>Похожих в каталоге нет</>
  return sim.rows.map(s => s.barcode === r.barcode
    ? <div key={s.barcode} className="simrow t-red">{Icon.alert}<span>Уже в каталоге: {s.name}</span></div>
    : <div key={s.barcode} className="simrow two"><span className="nm">{s.name}</span>
        <span className="num">{s.barcode} · {nameMatch(s)}</span></div>)
}

// pending — правка карточки из очереди: сохранение через upsert её же и
// одобряет, поэтому кнопка называется иначе.
function EditModal({ row, pending, cats, onClose, onSaved }) {
  const [f, setF] = useState({
    barcode: row?.barcode || '', name: row?.name || '', category: row?.category || '',
    price: row?.price ?? '', unit: row?.unit || '',
  })
  const [busy, setBusy] = useState(false)
  const set = (k) => (e) => setF(v => ({ ...v, [k]: e.target.value }))

  const save = async () => {
    setBusy(true)
    try {
      await api('catalog/upsert', { venue_id: row?.venue_id, ...f, ...(row?.status === 'hidden' ? { status: 'hidden' } : {}) })
      toast.ok('Сохранено'); onSaved()
    } catch (e) { toast.err(e.message); setBusy(false) }
  }
  const remove = async () => {
    if (!await confirmDialog({
      title: 'Удалить из каталога',
      message: `Карточка этого заведения со штрихкодом ${f.barcode} будет удалена. Карточки других заведений с тем же штрихкодом останутся.`,
      confirmText: 'Удалить',
    })) return
    try {
      await api('catalog/delete', { venue_id: row.venue_id, barcode: row.barcode })
      toast.ok('Удалено'); onSaved()
    } catch (e) { toast.err(e.message) }
  }

  return (
    <Modal title={pending ? 'Править перед одобрением' : row ? 'Правка штрихкода' : 'Новый штрихкод'} onClose={onClose}>
      <label>Штрихкод<input value={f.barcode} onChange={set('barcode')} readOnly={!!row} /></label>
      <label>Название<input value={f.name} onChange={set('name')} autoFocus /></label>
      <label>Категория
        <Suggest value={f.category} onChange={v => setF(x => ({ ...x, category: v }))}
          options={cats} placeholder="начните вводить или выберите" />
      </label>
      <div className="row" style={{ flexWrap: 'nowrap' }}>
        <label style={{ flex: 1, minWidth: 0 }}>Цена
          <MoneyInput value={f.price} onChange={v => setF(x => ({ ...x, price: v }))} /></label>
        <label style={{ flex: 1, minWidth: 0 }}>Единица<input value={f.unit} onChange={set('unit')} /></label>
      </div>
      <button className="bigbtn" disabled={busy || !f.barcode.trim() || !f.name.trim()} onClick={save}>
        {pending ? 'Сохранить и одобрить' : 'Сохранить'}
      </button>
      {row && !pending && <button className="btn ghost bad" onClick={remove}>Удалить</button>}
    </Modal>
  )
}

function BulkCategory({ barcodes, cats, onClose, onDone }) {
  const [category, setCategory] = useState('')
  const [busy, setBusy] = useState(false)
  const count = barcodes.length
  const go = async () => {
    setBusy(true)
    try {
      // Пачками по 500 — предел воркера; «все по фильтру» бывает больше.
      let n = 0
      for (let i = 0; i < barcodes.length; i += 500) {
        const d = await api('catalog/bulkCategory', { barcodes: barcodes.slice(i, i + 500), category })
        n += d.count ?? Math.min(500, barcodes.length - i)
      }
      toast.ok('Категория проставлена: ' + n); onDone()
    } catch (e) { toast.err(e.message); setBusy(false) }
  }
  return (
    <Modal title="Сменить категорию" onClose={onClose}>
      <div className="muted2">Товаров выбрано: {count}</div>
      {/* Меняется у ВСЕХ заведений с этими штрихкодами, а не только там, откуда
          пришла карточка — про это окно раньше молчало. */}
      <div className="muted2">Категория поменяется у всех заведений с этими штрихкодами. Отката нет.</div>
      <label>Категория
        <Suggest value={category} onChange={setCategory} options={cats}
          autoFocus placeholder="начните вводить или выберите" />
      </label>
      {/* Пустое поле стирало категорию у всех выбранных одним нажатием */}
      <button className="bigbtn" disabled={busy || !category.trim()} onClick={go}>Применить</button>
    </Modal>
  )
}

// Разбор категорий: переименовать, слить дубли, очистить ненужную. Отдельного
// списка категорий нет — категория это текст в карточке, поэтому «удалить»
// означает очистить поле у всех карточек, а «слить» — переименовать одну в
// имя другой. Карточки при этом не трогаются: пропадает только отнесение.
function CategoriesModal({ onClose, onDone }) {
  const [rows, setRows] = useState(null)
  const [err, setErr] = useState(null)
  const [editing, setEditing] = useState(null)   // { from, to } — переименование
  const [moving, setMoving] = useState(null)    // { from, to, cnt } — перенос
  const [busy, setBusy] = useState(false)

  const load = () => {
    setRows(null); setErr(null)
    api('catalog/categoryStats').then(d => setRows(d.rows || [])).catch(e => setErr(e.message))
  }
  useEffect(load, [])

  const apply = async (from, to) => {
    setBusy(true)
    try {
      const d = await api('catalog/renameCategory', { from, to })
      toast.ok(to ? 'Категория переименована' : 'Категория очищена')
      setEditing(null); setMoving(null); load(); onDone?.()
      return d
    } catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }

  // Числа может не быть: старая версия mon_categories счётчик не отдаёт. Тогда
  // говорим «все карточки», а не печатаем ноль — вопрос, который врёт цифрой,
  // хуже вопроса без цифры.
  const howMany = (cnt) => (cnt > 0 ? `${cnt} ${plural(cnt, ['карточка', 'карточки', 'карточек'])}` : 'все карточки с этой категорией')

  // Перенос = переименование в имя другой категории: карточки просто сходятся
  // под ним. Отдельного «удалить категорию» нет и быть не может — товары надо
  // куда-то деть, иначе они останутся без категории, а этого никто не просил.
  const move = async (from, to, cnt) => {
    const dst = String(to || '').trim()
    if (!dst) return
    if (!await confirmDialog({
      title: 'Перенести товары',
      message: `${howMany(cnt)} из «${from}» перейдут в «${dst}». Категория «${from}» исчезнет из списка.`,
      confirmText: 'Перенести',
    })) return
    apply(from, dst)
  }

  // Отдельный, намеренно неудобный путь: убрать категорию совсем. Нужен редко —
  // когда категория ошибочная, а куда девать товар, ещё не решили.
  const clear = async (name, cnt) => {
    if (!await confirmDialog({
      title: 'Оставить без категории',
      message: `${howMany(cnt)} из «${name}» останутся без категории. Сами карточки не пропадут, но искать их придётся поиском.`,
      confirmText: 'Оставить без категории',
    })) return
    apply(name, '')
  }

  const known = new Set((rows || []).map(r => r.category))

  return (
    <Modal title="Категории справочника" onClose={onClose} keepOpen>
      <LoadState error={err} has={!!rows} onRetry={load} />
      {rows && !rows.length && <div className="empty">Категорий пока нет</div>}

      {rows && rows.map(r => (
        <div key={r.category} style={{ borderTop: '1px solid var(--line)', padding: '10px 0' }}>
          {editing?.from === r.category ? (
            <div className="row" style={{ gap: 8 }}>
              <input autoFocus value={editing.to} onChange={e => setEditing({ ...editing, to: e.target.value })}
                onKeyDown={e => { if (e.key === 'Enter' && editing.to.trim()) apply(editing.from, editing.to) }} />
              <button className="btn pri sm" disabled={busy || !editing.to.trim()}
                onClick={() => apply(editing.from, editing.to)}>Сохранить</button>
              <button className="btn ghost sm" onClick={() => setEditing(null)}>Отмена</button>
              {known.has(editing.to.trim()) && editing.to.trim() !== r.category && (
                <span className="muted2" style={{ flexBasis: '100%' }}>
                  Такая категория уже есть — карточки сольются в одну
                </span>
              )}
            </div>
          ) : (
            <div className="row" style={{ gap: 8 }}>
              <b style={{ fontWeight: 600 }}>{r.category}</b>
              {/* Старая версия функции счётчик не отдаёт — ноль тут значит
                  «неизвестно», и врать числом хуже, чем промолчать. */}
              {r.cnt > 0 && <span className="muted2">{r.cnt}</span>}
              <button className="btn ghost sm spacer" disabled={busy}
                onClick={() => setEditing({ from: r.category, to: r.category })}>Переименовать</button>
              <button className="btn ghost sm" disabled={busy}
                onClick={() => setMoving({ from: r.category, to: '', cnt: r.cnt })}>Перенести…</button>
            </div>
          )}
          {moving?.from === r.category && (
            <div className="row" style={{ gap: 8, marginTop: 8 }}>
              <div style={{ flex: '1 1 220px' }}>
                <Suggest value={moving.to} onChange={v => setMoving({ ...moving, to: v })}
                  options={(rows || []).map(x => x.category).filter(x => x !== r.category)}
                  placeholder="в какую категорию перенести" autoFocus />
              </div>
              <button className="btn pri sm" disabled={busy || !moving.to.trim()}
                onClick={() => move(moving.from, moving.to, moving.cnt)}>Перенести</button>
              <button className="btn ghost sm" disabled={busy}
                onClick={() => clear(r.category, r.cnt)}>Без категории</button>
              <button className="btn ghost sm" onClick={() => setMoving(null)}>Отмена</button>
            </div>
          )}
        </div>
      ))}

      <div className="row">
        <span className="muted2 spacer">
          «Перенести» — товары уходят в выбранную категорию, а эта исчезает.
          Переименование в существующее имя сливает категории так же.
        </span>
        <button className="btn" onClick={onClose}>Закрыть</button>
      </div>
    </Modal>
  )
}
