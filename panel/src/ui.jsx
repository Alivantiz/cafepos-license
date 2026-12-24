// Мелкие кирпичики панели. Без библиотеки компонентов: их тут два десятка,
// а библиотека тянет сотни килобайт в бандл.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { money } from './api'

// До первой отрисовки, без мигания; в тесте (без окна) React на него ругается.
export const useLayout = typeof window === 'undefined' ? useEffect : useLayoutEffect

/**
 * Копирование одним значком. Слово «копировать» рядом с кодом лицензии не
 * помещалось в строку и уносило кнопку на следующую — код визуально
 * разваливался на две части. Значок влезает всегда; что он делает, говорят
 * подсказка и aria-label.
 */
export function CopyBtn({ text, title = 'Скопировать' }) {
  const [done, setDone] = useState(false)
  return (
    <button className="btn ghost icon" title={title} aria-label={title}
      onClick={() => {
        navigator.clipboard.writeText(text)
        toast.ok('Скопировано')
        // Отметка на кнопке: тост живёт три секунды и уезжает, а «я это уже
        // копировал» полезно видеть на самом месте.
        setDone(true); setTimeout(() => setDone(false), 1600)
      }}>
      {done ? Icon.check : Icon.copy}
    </button>
  )
}

/** Код во всю ширину карточки: длинный код в ячейке справа рвался на три
 *  строки. Нажатие в любое место строки копирует. */
export function CopyRow({ label, text }) {
  const [done, setDone] = useState(false)
  return (
    <button type="button" className="copyrow" aria-label={`Скопировать: ${label}`} onClick={() => {
      navigator.clipboard?.writeText(text)
      toast.ok('Скопировано')
      setDone(true); setTimeout(() => setDone(false), 1600)
    }}>
      <span><small>{label}</small><span className="mono">{text}</span></span>
      {done ? Icon.check : Icon.copy}
    </button>
  )
}

/**
 * Поле с подсказкой из существующих значений. Своё, а не <datalist>: тот
 * рисует сам браузер — белый системный список поверх тёмной панели, неотличимый
 * от автозаполнения Chrome, и стилизовать его нечем.
 */
export function Suggest({ value, onChange, options, placeholder, autoFocus }) {
  const [open, setOpen] = useState(false)
  // Куда показывать список. На широком экране — панелью СБОКУ от окна: форма
  // не разъезжается, список виден целиком, и не надо крутить окно. Если справа
  // места нет (узкое окно, телефон) — обычным списком под полем.
  //
  // position: fixed обязателен: у окна своя прокрутка (overflow: auto), и
  // всё, что позиционировано внутри него обычным образом, ею и обрезается.
  const [side, setSide] = useState(null)
  const box = useRef(null)
  const SIDE_MIN_WIDTH = 260
  const SIDE_PAD = 16   // отступ от краёв экрана

  const show = () => {
    const modal = box.current?.closest('.modal')
    const r = modal?.getBoundingClientRect()
    // Панель во всю высоту экрана, а не в высоту окна: категорий два десятка, и
    // упирать список в короткое окно значило прокручивать его при том, что
    // справа полэкрана пустого.
    setSide(r && window.innerWidth - r.right >= SIDE_MIN_WIDTH
      ? { left: r.right + 10, top: SIDE_PAD, maxHeight: window.innerHeight - SIDE_PAD * 2 }
      : null)
    setOpen(true)
  }

  const term = String(value || '').trim().toLowerCase()
  const list = (options || []).filter(o => !term || o.toLowerCase().includes(term)).slice(0, 50)
  const items = (
    // onMouseDown с preventDefault: без него поле теряет фокус раньше, чем
    // проходит клик, и выбрать мышью ничего нельзя.
    <div className={side ? 'suggest-list suggest-side' : 'suggest-list'} style={side || undefined}
      onMouseDown={e => e.preventDefault()}>
      {list.map(o => (
        <button key={o} type="button" className="suggest-item"
          onClick={() => { onChange(o); setOpen(false) }}>{o}</button>
      ))}
    </div>
  )

  return (
    <div ref={box}>
      <input value={value} placeholder={placeholder} autoFocus={autoFocus}
        onChange={e => { onChange(e.target.value); if (!open) show() }}
        onFocus={show}
        onBlur={() => setOpen(false)}
        onKeyDown={e => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false) } }} />
      {open && list.length > 0 && items}
    </div>
  )
}

/** Сумма крупной цифрой: число и знак тенге серым, как в макетах. */
export function Tenge({ n, short }) {
  const s = money(n, short)
  return <>{s.replace(/ ₸$/, '')}<span className="cur">₸</span></>
}

/** Сумма с разрядами: «12 000», а не «12000» — ноль лишний или нет, видно
 *  сразу. Наружу отдаёт голые цифры строкой. big — крупно, главное поле листа. */
export function MoneyInput({ value, onChange, big, ...rest }) {
  const el = useRef(null)
  const tailLen = useRef(null)     // сколько цифр справа от курсора — их не сдвигаем
  const text = value === '' || value == null ? '' : Number(value).toLocaleString('ru-RU')
  useLayout(() => {
    if (tailLen.current == null || !el.current) return
    let i = text.length
    for (let n = tailLen.current; i > 0 && n > 0; i--) if (/\d/.test(text[i - 1])) n--
    el.current.setSelectionRange(i, i)
    tailLen.current = null
  }, [text])
  return (
    <div className={'moneyin' + (big ? ' big' : '')}>
      <input ref={el} inputMode="numeric" value={text} {...rest} onChange={e => {
        tailLen.current = e.target.value.slice(e.target.selectionStart).replace(/\D/g, '').length
        onChange(e.target.value.replace(/\D/g, '').slice(0, 9))
      }} />
      {/* ₸ — сразу за числом: невидимая копия числа отодвигает его на место */}
      {text && <span aria-hidden="true"><i>{text}</i>₸</span>}
    </div>
  )
}

/** Первая буква заглавная: «кафе» → «Кафе» в подписи строки. */
export const cap = (s) => (s ? String(s)[0].toUpperCase() + String(s).slice(1) : s)

export function Tag({ tone, children }) {
  return <span className={'tag' + (tone ? ' ' + tone : '')}><i className="dot" />{children}</span>
}

/** Без движения: просили в системе, широкий экран или нет окна (тест). */
export const calm = () => typeof matchMedia !== 'function'
  || !matchMedia('(max-width: 860px) and (prefers-reduced-motion: no-preference)').matches

/**
 * Окно панели. На компьютере — по центру, как раньше; на телефоне — лист снизу
 * (см. styles.css): кнопки у большого пальца. Лист закрывается смахиванием
 * вниз за «ручку» или крестиком. Смахивание — только с ручки и шапки: тянуть за
 * тело формы значило бы закрывать лист каждый раз, когда прокручиваешь поля.
 */
export function Modal({ title, sub, onClose, children, keepOpen }) {
  useEffect(() => {
    const esc = e => { if (e.key === 'Escape' && !keepOpen) onClose() }
    addEventListener('keydown', esc)
    return () => removeEventListener('keydown', esc)
  }, [onClose, keepOpen])
  const box = useRef(null)
  const drag = useRef(null)
  // Лист уезжает вниз КОПИЕЙ: само окно закрывается сразу, как и раньше, а
  // движение доигрывает снимок. Поэтому не важно, чем закрыли — крестиком,
  // «Готово» или выбором строки, — и второй тап по уходящему ничего не делает.
  useLayout(() => {
    const el = box.current.parentNode
    return () => {
      if (calm()) return
      const g = el.cloneNode(true)
      g.classList.add('ghost'); g.inert = true
      g.firstChild.removeAttribute('role')
      el.after(g)
      g.querySelector('.modal-body').scrollTop = el.querySelector('.modal-body').scrollTop
      setTimeout(() => g.remove(), 220)
    }
  }, [])
  const onTouchStart = (e) => { drag.current = { y: e.touches[0].clientY, dy: 0 } }
  const onTouchMove = (e) => {
    const d = drag.current
    if (!d || !box.current) return
    d.dy = Math.max(0, e.touches[0].clientY - d.y)
    box.current.classList.add('dragging')
    box.current.style.transform = `translateY(${d.dy}px)`
  }
  const onTouchEnd = () => {
    const d = drag.current
    drag.current = null
    if (!box.current || !d) return
    box.current.classList.remove('dragging')
    // Смахнул заметно — закрываем; чуть дёрнул — лист возвращается на место.
    if (d.dy > 90) onClose()
    else box.current.style.transform = ''
  }
  const node = (
    // Клик по фону закрывает только там, где терять нечего. У форм промах мимо
    // окна стирал введённое без предупреждения — а у выпуска лицензии уносил
    // ещё и показанный код активации.
    <div className="backdrop" onClick={keepOpen ? undefined : onClose}>
      <div className="modal" ref={box} role="dialog" aria-label={typeof title === 'string' ? title : undefined}
        onClick={e => e.stopPropagation()}>
        {/* Шапка НЕ прокручивается вместе с содержимым: у высокого окна
            крестик уезжал за верхний край, и закрыть его на телефоне
            становилось нечем — Escape там не нажать. Крестик есть и у
            keepOpen: тот защищает от СЛУЧАЙНОГО закрытия, а не от намеренного. */}
        <div className="grab-zone modal-head" onTouchStart={onTouchStart} onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd} onTouchCancel={onTouchEnd}>
          <div className="grab" aria-hidden="true" />
          <div className="row" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}>
            <h3 style={{ flex: 1, minWidth: 0 }}>{title}{sub && <small>{sub}</small>}</h3>
            <button className="xbtn" onClick={onClose} aria-label="Закрыть" title="Закрыть">{Icon.x}</button>
          </div>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  )
  // Окно рисуется в корне страницы, а не там, где его позвали. Окна вкладок
  // лежали ВНУТРИ прокручиваемой области, и на iPhone она их запирала:
  // затемнение не накрывало шапку и панель разделов, а крестик оставался выше
  // видимой части — закрыть было нечем.
  return typeof document === 'undefined' ? node : createPortal(node, document.body)
}

/** Меню «⋯»: редкие и опасные действия. items — [{label, hint, onClick, bad, icon}]. */
export function ActionMenu({ title, items, onClose }) {
  const main = items.filter(i => i && !i.bad)
  const bad = items.filter(i => i && i.bad)
  const pick = (it) => { onClose(); it.onClick() }
  return (
    <Modal title={title} onClose={onClose}>
      {main.length > 0 && (
        <div className="menu">
          {main.map(it => (
            <button key={it.label} className="it" disabled={it.disabled} onClick={() => pick(it)}>
              {it.icon}{it.label}{it.hint && <span className="muted2">{it.hint}</span>}
            </button>
          ))}
        </div>
      )}
      {/* Опасное — отдельным блоком и красным: рядом с «Отложить» оно
          выглядело таким же безобидным. */}
      {bad.length > 0 && (
        <div className="menu">
          {bad.map(it => (
            <button key={it.label} className="it bad" disabled={it.disabled} onClick={() => pick(it)}>
              {it.icon}{it.label}
            </button>
          ))}
        </div>
      )}
    </Modal>
  )
}

/** Сегменты с выбранным состоянием: срок, тема. opts — [[value, label, className?]]. */
export function Seg({ value, onChange, opts, label }) {
  return (
    <div className="segc" role="radiogroup" aria-label={label}>
      {opts.map(([v, text, cls]) => (
        <button key={String(v)} type="button" role="radio" aria-checked={value === v}
          className={(value === v ? 'on ' : '') + (cls || '')} onClick={() => onChange(v)}>{text}</button>
      ))}
    </div>
  )
}

/** Лента капсул. Сама прокручивается к выбранной: «Техкарты» стояли за краем,
 *  и открытая очередь на ленте не была видна вовсе. */
export function Chips({ value, children }) {
  const box = useRef(null)
  const was = useRef('')
  // Без списка зависимостей: счётчики приходят позже и раздвигают ленту. Но
  // двигаем, только если сменился выбор или ширина, — не спорим с пальцем.
  useEffect(() => {
    const b = box.current, on = b?.querySelector('.on')
    const now = value + ':' + b?.scrollWidth
    if (was.current === now) return
    was.current = now
    if (on) b.scrollLeft += on.getBoundingClientRect().left - b.getBoundingClientRect().left - (b.clientWidth - on.offsetWidth) / 2
  })
  return <div className="chips" ref={box}>{children}</div>
}

/**
 * Состояние загрузки — одно на все экраны. Ошибка — карточкой с «Повторить»
 * НАД уже загруженным: список, который человек читает, из-за одного сбоя сети
 * не прячем. has — данные уже есть.
 */
export function LoadState({ error, loading, has, onRetry }) {
  if (error) {
    return (
      <div className="list loaderr" role="alert"><div className="lr">
        <span className="tile red">{Icon.alert}</span>
        <div className="body"><div className="t wrap">Не удалось загрузить</div><div className="m wrap">{error}</div></div>
        <button className="pill" disabled={loading} onClick={onRetry}>{loading ? 'Гружу…' : 'Повторить'}</button>
      </div></div>
    )
  }
  return has ? null : <div className="empty">Загрузка…</div>
}

/** Листалка страниц. Без неё всё глубже одной страницы недостижимо. */
export function Pager({ page, setPage, total, per }) {
  if (!(total > per)) return null
  const pages = Math.max(1, Math.ceil(total / per))
  return (
    <div className="pager">
      <button className="ib md gray" disabled={page <= 0} onClick={() => setPage(p => p - 1)} aria-label="Назад">{Icon.back}</button>
      <span><b>{page + 1}</b> из {pages}</span>
      <button className="ib md gray" disabled={page >= pages - 1} onClick={() => setPage(p => p + 1)} aria-label="Вперёд">{Icon.chevRight}</button>
    </div>
  )
}

/**
 * Строка схлопывается перед тем, как уйти из списка: иначе следующая мгновенно
 * прыгала под палец на место одобренной. Просили «меньше движения» — без неё.
 */
export function collapse(el) {
  if (!el?.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return Promise.resolve()
  el.style.overflow = 'hidden'
  return el.animate([
    { height: el.offsetHeight + 'px', minHeight: 0, opacity: 1 },
    { height: 0, minHeight: 0, opacity: 0, paddingTop: 0, paddingBottom: 0 },
  ], { duration: 170, easing: 'ease-out', fill: 'forwards' }).finished.catch(() => {})
}

export function Switch({ on, onChange, disabled, label }) {
  return <button type="button" role="switch" aria-checked={!!on} aria-label={label} disabled={disabled}
    className={'switch' + (on ? ' on' : '')} onClick={() => onChange(!on)} />
}

/** Поле поиска со значком и крестиком очистки. */
export function SearchBox({ value, onChange, placeholder, autoFocus }) {
  return (
    <div className="search">
      {Icon.search}
      <input value={value} placeholder={placeholder} autoFocus={autoFocus} aria-label={placeholder}
        onChange={e => onChange(e.target.value)} enterKeyHint="search" />
      {value && <button className="clear" aria-label="Очистить" onClick={() => onChange('')}>{Icon.x}</button>}
    </div>
  )
}

/**
 * Содержимое шапки вместо заголовка: режим выбора («Выбрано 9 · Все 1 450»)
 * и вход в категорию («‹ Проверка · Напитки»). Место (#topslot) держит App;
 * пока слот не пуст, обычная шапка спрятана стилем.
 */
export function TopSlot({ children, id = 'topslot' }) {
  const [el, setEl] = useState(null)
  useEffect(() => { setEl(document.getElementById(id)) }, [id])
  return el ? createPortal(children, el) : null
}

/** Кнопка справа от крупного заголовка экрана («Выбрать» в «Товарах»). */
export const TitleSlot = ({ children }) => <TopSlot id="titleslot">{children}</TopSlot>

/**
 * Совпадает ли медиазапрос — ширина экрана решает, таблица или строки,
 * карточка сбоку или вместо списка. matchMedia может не быть: смоук-тест
 * рисует вкладки без настоящего окна — тогда считаем экран широким.
 */
export function useMedia(q) {
  const mq = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(q) : null)
  const [on, setOn] = useState(() => mq()?.matches ?? false)
  useEffect(() => {
    const m = mq()
    if (!m?.addEventListener) return
    const f = () => setOn(m.matches)
    f()
    m.addEventListener('change', f)
    return () => m.removeEventListener('change', f)
  }, [q])
  return on
}

/** Сколько символов показывать от кода компьютера: хвоста хватает, полный — по нажатию. */
export const tail = (s, n = 6) => '…' + String(s || '').slice(-n)

/** Ссылка-звонок: только tel:, переписку владелец ведёт сам. */
export const telHref = (phone) => `tel:${String(phone || '').replace(/[^\d+]/g, '')}`

// Значки — штрихом, как в нижней панели: библиотеки иконок в панели нет.
const S = (props) => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props} />
)
export const Icon = {
  check: <S><path d="M20 6 9 17l-5-5" /></S>,
  copy: <S><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" /></S>,
  x: <S><path d="M18 6 6 18M6 6l12 12" /></S>,
  more: <S><circle cx="5" cy="12" r="1.3" fill="currentColor" /><circle cx="12" cy="12" r="1.3" fill="currentColor" /><circle cx="19" cy="12" r="1.3" fill="currentColor" /></S>,
  phone: <S><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2Z" /></S>,
  chevDown: <S><path d="m6 9 6 6 6-6" /></S>,
  chevRight: <S><path d="m9 6 6 6-6 6" /></S>,
  back: <S><path d="m15 18-6-6 6-6" /></S>,
  search: <S><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></S>,
  filter: <S><path d="M4 6h16M7 12h10M10 18h4" /></S>,
  plus: <S><path d="M12 5v14M5 12h14" /></S>,
  minus: <S><path d="M5 12h14" /></S>,
  info: <S><circle cx="12" cy="12" r="9" /><path d="M12 16v-4M12 8h.01" /></S>,
  clock: <S><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></S>,
  eyeOff: <S><path d="M3 3l18 18M10.6 5.1A9.8 9.8 0 0 1 12 5c6 0 10 7 10 7a17 17 0 0 1-3.2 3.9M6.1 6.1C3.6 7.8 2 12 2 12s4 7 10 7a9.6 9.6 0 0 0 4.2-1" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></S>,
  monitor: <S><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></S>,
  pencil: <S><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></S>,
  ban: <S><circle cx="12" cy="12" r="9" /><path d="m5.6 5.6 12.8 12.8" /></S>,
  trash: <S><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" /></S>,
  // Значки-плашки строк — те же, что в утверждённых макетах
  cash: <S><rect x="2" y="6" width="20" height="12" rx="2" /><circle cx="12" cy="12" r="2.5" /><path d="M6 12h.01M18 12h.01" /></S>,
  inbox: <S><path d="M22 12h-6l-2 3h-4l-2-3H2" /><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11Z" /></S>,
  alert: <S><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" /><path d="M12 9v4M12 17h.01" /></S>,
  key: <S><circle cx="7.5" cy="15.5" r="5.5" /><path d="m21 2-9.6 9.6M15.5 7.5l3 3L22 7l-3-3" /></S>,
  receipt: <S><path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z" /><path d="M8 8h8M8 12h8M8 16h5" /></S>,
  note: <S><path d="M15.5 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8.5L15.5 3Z" /><path d="M15 3v6h6" /></S>,
  wrench: <S><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" /></S>,
  pin: <S><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" /><circle cx="12" cy="10" r="3" /></S>,
  cloud: <S><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" /></S>,
  up: <S><path d="M7 17 17 7M8 7h9v9" /></S>,
  similar: <S><path d="m12 3 9 4.5-9 4.5-9-4.5Z" /><path d="m3 12 9 4.5 9-4.5" /><path d="m3 16.5 9 4.5 9-4.5" /></S>,
  settings: <S><path d="M4 8h9M17 8h3M4 16h3M11 16h9" /><circle cx="15" cy="8" r="2.2" /><circle cx="9" cy="16" r="2.2" /></S>,
}

// ── Подтверждение ─────────────────────────────────────────────────────
// Своё окно вместо window.confirm: системное выглядит чужим, показывает адрес
// сайта вместо вопроса и на телефоне выезжает поверх всего.
let ask = () => Promise.resolve(false)
export const confirmDialog = (opts) =>
  ask(typeof opts === 'string' ? { message: opts } : opts)

export function Confirms() {
  const [state, setState] = useState(null)
  useEffect(() => {
    ask = (o) => new Promise(resolve => setState({ ...o, resolve }))
  }, [])
  if (!state) return null
  const done = (v) => { state.resolve(v); setState(null) }
  return (
    <Modal title={state.title || 'Подтвердите'} onClose={() => done(false)}>
      <div className="muted">{state.message}</div>
      <div className="btnrow">
        {/* Фокус на «Отмена», а не на подтверждении: случайный Enter не должен
            удалять. Подтверждение опасного действия — красное, чтобы не
            выглядело как «Сохранить». */}
        <button className="bigbtn sec" autoFocus onClick={() => done(false)}>
          {state.cancelText || 'Отмена'}
        </button>
        <button className="bigbtn" style={{ background: 'var(--bad-fill)' }} onClick={() => done(true)}>
          {state.confirmText || 'Да'}
        </button>
      </div>
    </Modal>
  )
}

// ── Тосты ─────────────────────────────────────────────────────────────
let push = () => {}
export const toast = {
  ok: (m) => push(m, false),
  err: (m) => push(m, true),
  // Действие с возвратом. Живёт дольше обычного тоста: за 3 секунды понять,
  // что одобрил не то, и попасть в кнопку — нереально.
  undo: (m, onUndo) => push(m, false, onUndo),
}
export function Toasts() {
  const [items, setItems] = useState([])
  useEffect(() => {
    push = (text, err, onUndo) => {
      const id = Date.now() + Math.random()
      // Одно и то же сообщение не дублируем: при череде отказов подряд экран
      // забивался десятком одинаковых плашек, за которыми не было видно ни
      // содержимого, ни того, что ошибка, вообще-то, одна.
      // Тосты с «Отменить» — исключение: каждый относится к своей карточке,
      // и схлопнув их, мы отняли бы возможность вернуть одну из двух.
      // Больше двух не держим: при быстром разборе стопка тостов закрывала
      // сам список. Уходит самый старый.
      setItems(v => (!onUndo && v.some(t => t.text === text)) ? v : [...v, { id, text, err, onUndo }].slice(-2))
      setTimeout(() => setItems(v => v.filter(t => t.id !== id)), onUndo ? 9000 : 3400)
    }
  }, [])
  return (
    <div className="toasts">
      {items.map(t => (
        <div key={t.id} className={'toast' + (t.err ? ' err' : '')}>
          <span className="txt">{t.text}</span>
          {t.onUndo && (
            <button className="undo" onClick={() => {
              setItems(v => v.filter(x => x.id !== t.id))
              t.onUndo()
            }}>Отменить</button>
          )}
        </div>
      ))}
    </div>
  )
}

// ── Просмотр фотографии накладной ──────────────────────────────────────
// Сверять штрихкод с бумагой приходится глазами: тринадцать цифр мелким
// шрифтом в углу снимка. В карточке фото размером с ладонь, а страница зумом
// не тянется — панель работает как приложение (user-scalable=no), иначе от
// случайного щипка разъезжалась вёрстка. Значит увеличение нужно своё.
//
// Жесты: щипок двумя пальцами, перетаскивание одним, двойное касание —
// туда-обратно между «целиком» и ×3. Колесо мыши — для настольного браузера.
export function PhotoView({ src, alt, onClose }) {
  const [t, setT] = useState({ k: 1, x: 0, y: 0 })
  const box = useRef(null)
  const g = useRef(null)                       // состояние текущего жеста
  const tapAt = useRef(0)

  // Пока смотрим фото, страница под ним не должна прокручиваться.
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const esc = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', esc)
    return () => { document.body.style.overflow = prev; window.removeEventListener('keydown', esc) }
  }, [onClose])

  const clamp = (v) => {
    const k = Math.min(8, Math.max(1, v.k))
    // Не даём утащить снимок за край: на единичном масштабе он всегда по центру,
    // дальше ходим в пределах того, что вылезло за экран.
    const r = box.current?.getBoundingClientRect()
    const mx = r ? (r.width * (k - 1)) / 2 : 0
    const my = r ? (r.height * (k - 1)) / 2 : 0
    return { k, x: Math.min(mx, Math.max(-mx, v.x)), y: Math.min(my, Math.max(-my, v.y)) }
  }

  const dist = (ts) => Math.hypot(ts[0].clientX - ts[1].clientX, ts[0].clientY - ts[1].clientY)
  const mid = (ts) => ({ x: (ts[0].clientX + ts[1].clientX) / 2, y: (ts[0].clientY + ts[1].clientY) / 2 })

  const onTouchStart = (e) => {
    const ts = e.touches
    if (ts.length === 2) g.current = { d: dist(ts), m: mid(ts), t }
    else if (ts.length === 1) {
      g.current = { p: { x: ts[0].clientX, y: ts[0].clientY }, t }
      const now = Date.now()
      if (now - tapAt.current < 300) {
        setT(v => clamp(v.k > 1 ? { k: 1, x: 0, y: 0 } : { k: 3, x: 0, y: 0 }))
        tapAt.current = 0
      } else tapAt.current = now
    }
  }
  const onTouchMove = (e) => {
    const ts = e.touches
    const s = g.current
    if (!s) return
    e.preventDefault()
    if (ts.length === 2 && s.d) {
      const k = s.t.k * (dist(ts) / s.d)
      const m = mid(ts)
      setT(clamp({ k, x: s.t.x + (m.x - s.m.x), y: s.t.y + (m.y - s.m.y) }))
    } else if (ts.length === 1 && s.p) {
      setT(clamp({ k: s.t.k, x: s.t.x + (ts[0].clientX - s.p.x), y: s.t.y + (ts[0].clientY - s.p.y) }))
    }
  }
  const onWheel = (e) => {
    e.preventDefault()
    setT(v => clamp({ ...v, k: v.k * (e.deltaY < 0 ? 1.15 : 1 / 1.15) }))
  }

  const node = (
    <div className="photoview" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="photoview-bar">
        <span className="muted2">{t.k > 1 ? `×${t.k.toFixed(1)}` : 'щипком увеличить'}</span>
        {t.k > 1 && (
          <button className="btn sm ghost" onClick={() => setT({ k: 1, x: 0, y: 0 })}>Целиком</button>
        )}
        <button className="btn sm" onClick={onClose} aria-label="Закрыть">{Icon.x}</button>
      </div>
      <div className="photoview-box" ref={box}
        onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={() => { g.current = null }}
        onWheel={onWheel}>
        <img alt={alt || ''} src={src} draggable="false"
          style={{ transform: `translate(${t.x}px, ${t.y}px) scale(${t.k})` }} />
      </div>
    </div>
  )
  return typeof document === 'undefined' ? node : createPortal(node, document.body)
}
