import { useEffect, useRef, useState } from 'react'
// Разбор ИИ-распознаваний накладных: фото, что распозналось, и решение —
// «разобрано» (фото удаляется) или «удалить целиком».
import { api, useApi, plural } from '../api'
import { toast, confirmDialog, Modal, PhotoView, ActionMenu, Icon, Seg, LoadState } from '../ui'

// Выбор модели распознавания. Сперва показываем, как модели показали себя на
// ЖИВЫХ накладных и сколько это стоит, и только потом даём переключить.
// Открывается из «Настроек»: модель — настройка, а не фильтр очереди, и
// кнопка «Модель: …» над накладными читалась как переключатель вида.
//
// Качество считается по самой накладной, без ручной разметки: количество × цена
// должно давать сумму строки, сумма строк — напечатанный итог, а у штрихкода
// есть контрольная цифра.
export function ModelSheet({ onClose }) {
  const [data, setData] = useState(null)
  const [err, setErr] = useState(null)
  const [busy, setBusy] = useState(false)

  // Ошибку показываем В ОКНЕ. Раньше она уходила в тост, а окно оставалось в
  // «Загрузка…» навсегда — и выглядело это как зависшая панель.
  const load = async () => {
    setErr(null)
    try {
      const d = await api('invoices/models', {})
      setData(d)
    } catch (e) { setErr(e.message) }
  }
  useEffect(() => { load() }, [])

  const pick = async (m) => {
    if (!await confirmDialog({
      title: 'Сменить модель распознавания',
      message: `Все накладные всех магазинов будут распознаваться моделью «${m.name}». Действует сразу, выкладка не нужна.`,
      confirmText: 'Сменить',
    })) return
    setBusy(true)
    try { await api('invoices/setModel', { model: m.id }); toast.ok('Модель сменена'); await load() }
    catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }

  const usd = (n, digits = 2) => '$' + Number(n).toFixed(digits)
  return (
        <Modal title="Модель распознавания" onClose={onClose}>
          {err || !data ? <LoadState error={err} onRetry={load} /> : (
            <>
              {/* Деньги только настоящие: расход по записанным токенам, иначе
                  прямо «нет данных». Счёт организации и остаток считает
                  функция claude-usage — они на «Сводке». */}
              <div className="muted2" style={{ marginBottom: 10 }}>
                За месяц: {data.done} распознаваний, потрачено{' '}
                {data.measuredUsd != null
                  ? <><b>{usd(data.measuredUsd)}</b> (посчитано по {data.measuredOn})</>
                  : <b>— нет данных</b>}
                <div>Счёт организации, остаток и пополнение — на «Сводке», блок «Расход Claude API».</div>
              </div>

              {/* Чего именно не хватает — списком. Иначе окно выглядит пустым
                  и непонятно, панель сломалась или SQL не выполнен. */}
              {data.notes?.length > 0 && (
                <div className="card" style={{ borderColor: 'var(--bad)', marginBottom: 10 }}>
                  {data.notes.map((n, i) => <div key={i} className="muted2">{n}</div>)}
                </div>
              )}

              {!data.models.length && (
                <div className="empty">parse-invoice не отдала список моделей</div>
              )}

              {data.models.map(m => {
                const st = m.stat
                const isCur = m.isCurrent
                return (
                  <div key={m.id} className="card" style={{ marginBottom: 10, borderColor: isCur ? 'var(--ok)' : undefined }}>
                    <div className="row">
                      <b>{m.name}</b>
                      <span className="muted2">{m.note}</span>
                      <span style={{ marginLeft: 'auto' }}>
                        {isCur ? <span className="mark green">{data.current ? 'сейчас' : 'сейчас (по умолчанию)'}</span>
                          : <button className="btn sm" disabled={busy} onClick={() => pick(m)}>Выбрать</button>}
                      </span>
                    </div>
                    <div className="muted2" style={{ marginTop: 4 }}>
                      прайс: {usd(m.in, 2)} за млн входящих, {usd(m.out, 2)} за млн исходящих
                    </div>
                    {/* Цену накладной НЕ вычисляем заранее: у моделей с
                        размышлениями выход в разы больше ожидаемого. Только по
                        фактически записанным токенам, и только если они есть. */}
                    <div className="muted2" style={{ marginTop: 4 }}>
                      {!st ? 'накладных на этой модели ещё не было'
                        : <>на {st.invoices} накладных: суммы строк {st.sumPct ?? '—'}%,
                            штрихкоды {st.codePct ?? '—'}%, итог {st.totalPct ?? '—'}%
                            {' · '}
                            {st.usdPer != null
                              ? <>факт: {usd(st.usdPer, 4)} за накладную ({st.paid} шт.)</>
                              : 'расход не записан'}</>}
                    </div>
                  </div>
                )
              })}

            </>
          )}
        </Modal>
  )
}

// Количество, цена и сумма строки. Раньше писали «15 уп · 800», и это читалось
// как «15 упаковок за 800» — хотя 800 это цена ОДНОЙ упаковки, а строка стоит
// 12 000. Показываем умножение целиком, чтобы читать было нечего.
function Money({ it }) {
  const num = (v) => Number(String(v ?? '').replace(',', '.')) || 0
  const qty = it.quantity ?? it.qty
  const price = it.price
  const sum = num(qty) * num(price)
  const printed = num(it.line_total)
  // Напечатанная сумма расходится с умножением — распознавание ошиблось в
  // цифре, и это надо видеть: на такой строке разъезжается вся приёмка.
  const off = printed > 0 && Math.abs(printed - sum) > 1
  const fmt = (n) => Math.round(n).toLocaleString('ru-RU')
  if (qty == null && price == null) return null
  return (
    <>
      {qty ?? ''}{it.unit ? ' ' + it.unit : ''}
      {price != null && <> × {fmt(num(price))}</>}
      {price != null && qty != null && <> = {fmt(sum)}</>}
      {off && (
        <b style={{ color: 'var(--bad)' }} title="В накладной напечатана другая сумма строки — проверьте цифры">
          {' '}(в накладной {fmt(printed)})
        </b>
      )}
    </>
  )
}

// Состояние кода — словами и значком, а что с ним делать — отдельной кнопкой.
// Раньше это была одна цветная плашка, и отличить «просто состояние» от
// «нажми сюда» можно было, только нажав.
function codeState(it) {
  if (it.code) {
    if (it.code_done) {
      if (it.code_state === 'rejected') return { icon: Icon.ban, text: 'не товар' }
      return { icon: Icon.check, text: it.code_fixed ? 'вбит вручную' : 'уже в словаре' }
    }
    // Код читается и сошёлся, но достался ещё какой-то строке этой накладной:
    // ИИ протянул одно значение вниз по столбцу.
    if (it.code_dup) return { tone: 't-amber', icon: Icon.alert, text: 'код у двух строк', act: 'Исправить' }
    return { tone: 't-green', icon: Icon.check, text: 'привяжется' }
  }
  if (it.code_bad) return { tone: 't-red', icon: Icon.alert, text: 'ошибка в коде', act: 'Исправить' }
  return { text: 'без кода', act: 'Вбить код' }
}

export default function Invoices({ onReload, onCounts }) {
  // «Разобранные» — журнал: фото у них уже стёрто, но распознанный текст цел,
  // и по нему можно привязать коды, если выяснилось, что привязано не то.
  const [reviewed, setReviewed] = useState(false)
  const { data, error, loading, reload } = useApi('invoices/pending', { reviewed })
  useEffect(() => { onReload?.(() => reload) }, [reload, onReload])
  const rows = data?.rows || []
  const [menu, setMenu] = useState(null)       // id накладной с открытым «⋯»
  useEffect(() => { if (!reviewed && data) onCounts?.(data.total ?? rows.length) }, [data, reviewed])

  // На медленной связи «Разобрано» нажимают дважды: второй запрос падал и
  // показывал ошибку поверх успеха. Блокируем строку на время запроса.
  //
  // busy — для вида (disabled), а сам замок — ref. Состояние React меняется
  // только после перерисовки: два быстрых тапа оба видели busy === null, и
  // «Привязать коды» уходило двумя запросами (22.12.2026: второй упал 409 на
  // уже заведённом написании). ref меняется сразу, второй тап его увидит.
  const [busy, setBusy] = useState(null)
  const lock = useRef(false)
  const once = async (id, fn) => {
    if (lock.current) return
    lock.current = true
    if (id != null) setBusy(id)
    try { await fn() } finally { lock.current = false; if (id != null) setBusy(null) }
  }
  const review = (id) => once(id, async () => {
    try { await api('invoices/review', { id: Number(id) }); toast.ok('Готово — фото накладной удалено'); reload() }
    catch (e) { toast.err(e.message) }
  })
  // Ручная привязка одной строки: «4605627000662 ?» → поправить цифру и
  // привязать, не уходя в «Названия».
  const [edit, setEdit] = useState(null)     // `${id}:${index}`
  const [val, setVal] = useState('')
  const [photo, setPhoto] = useState(null)  // снимок, открытый во весь экран
  const open = (id, i, code) => { setEdit(`${id}:${i}`); setVal(code || '') }
  // Enter в поле и кнопка «Привязать» — два пути к одному запросу: тот же замок.
  // Строку не гасим (id = null): вид кнопок здесь не меняется.
  const bindOne = (id, index) => once(null, async () => {
    try {
      const r = await api('invoices/bindOne', { id: Number(id), index, barcode: val })
      toast.ok(r.note || (r.checksum
        ? 'Привязано — уедет на кассы'
        : 'Привязано как есть — контрольная цифра у этого кода не сходится'))
      setEdit(null); reload()
    } catch (e) { toast.err(e.message) }
  })

  // Коды из накладной — сразу в словарь написаний. Иначе владелец переписывает
  // те же цифры с фотографии руками, хотя распознавание их уже прочитало.
  //
  // Ответ пришёл — меняем вид сразу. Список перечитывается вместе с фото, на
  // мобильном интернете это секунды, и всё это время кнопка «Привязать»
  // стояла живой, а строки обещали «привяжется» (27.12.2026).
  const [bound, setBound] = useState(null)   // { id, data } — пока на экране прежний список
  const [binding, setBinding] = useState(null)
  const bindCodes = (id) => once(id, async () => {
    setBinding(id)
    try {
      const r = await api('invoices/bindCodes', { id: Number(id) })
      // «Новых» — те, которых в словаре не было вовсе: они пришли прямо с этой
      // накладной, а не из очереди.
      if (!r.error && !r.left) setBound({ id, data })
      if (r.error) toast.err('Часть написаний завести не удалось. ' + r.error)
      else toast.ok(r.names
        ? `Привязано написаний: ${r.names}` + (r.added ? ` (новых: ${r.added})` : '')
          + (r.left ? ` — осталось ${r.left}, нажмите ещё раз` : '')
        : 'Ничего не изменилось — эти написания уже разобраны')
      reload()
    } catch (e) { toast.err(e.message) } finally { setBinding(null) }
  })

  const remove = async (id) => {
    if (lock.current) return
    if (!await confirmDialog({
      title: 'Удалить распознавание',
      message: 'Запись и фото накладной будут удалены без возможности вернуть.',
      confirmText: 'Удалить',
    })) return
    await once(id, async () => {
      try { await api('invoices/delete', { id: Number(id) }); toast.ok('Удалено'); reload() }
      catch (e) { toast.err(e.message) }
    })
  }

  const when = (s) => s ? new Date(s).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''
  // «Готово» стирает фото, а код без бумаги вбить уже не с чего — поэтому
  // спрашиваем, но только когда такие строки остались.
  const finish = async (r, left) => {
    if (left && !await confirmDialog({
      title: 'Удалить фото накладной?',
      message: `Без кода ${plural(left, ['осталась', 'осталось', 'осталось'])} ${left} ${plural(left, ['строка', 'строки', 'строк'])}. Вбить код потом будет не с чего.`,
      confirmText: 'Удалить фото',
    })) return
    review(r.id)
  }

  return (
    <>
      <Seg label="Накладные" value={reviewed} onChange={setReviewed} opts={[[false, 'Неразобранные'], [true, 'Разобранные']]
        .map(([id, label]) => [id, <>{label}{reviewed === id && data?.total != null && <span className="n">{data.total}</span>}</>])} />
      {(error || !data) && <LoadState error={error} loading={loading} has={!!data} onRetry={reload} />}

      {photo && <PhotoView src={photo} alt="Фото накладной" onClose={() => setPhoto(null)} />}

      {data && !rows.length && (
        <div className="empty">{reviewed ? 'Разобранных накладных пока нет' : 'Неразобранных накладных нет'}</div>
      )}

      <div className="grid cards">
      {rows.map(r => {
        const fresh = bound?.id === r.id && bound.data === data
        const items = (r.items || []).map(it => fresh && it.code && !it.code_dup ? { ...it, code_done: true } : it)
        const codes = fresh ? 0 : r.code_count
        const states = items.map(codeState)
        const left = states.filter(s => s.act).length
        const src = r.image_b64 ? `data:${r.image_mime || 'image/jpeg'};base64,${r.image_b64}` : null
        const n = r.item_count || items.length
        return (
        <div className="list" key={r.id}>
          <div className="lr inv-head">
            {/* Миниатюра вместо снимка на весь экран: позиции видны сразу, а
                фото во весь экран — по нажатию (щипок, двойное касание). */}
            {src
              ? <button className="thumb" title="Открыть фото" aria-label="Открыть фото накладной" onClick={() => setPhoto(src)}>
                  <img alt="" src={src} />
                </button>
              : <div className="thumb none"><span className="muted2">фото удалено</span></div>}
            <div className="body">
              <div className="t wrap">{r.supplier || 'Без поставщика'}</div>
              {r.shop && <div className="m">Клиент: {r.shop}</div>}
              <div className="m">{n} {plural(n, ['позиция', 'позиции', 'позиций'])} · {when(r.created_at)}</div>
              {left > 0 && <div className="m">без кода {left}</div>}
            </div>
            <button className="ib sm gray" aria-label="Ещё действия" title="Ещё" disabled={busy === r.id}
              onClick={() => setMenu(r.id)}>{Icon.more}</button>
          </div>

          {items.map((it, i) => {
            const st = states[i]
            const code = it.code || it.code_bad
            const editing = edit === `${r.id}:${i}`
            return (
              <div key={i} className="lr col">
                <div className="line">
                  <div className="body">
                    <div className="t wrap">
                      {it.name || ''}
                      {/* Кратность упаковки — то, из-за чего чаще всего ошибается
                          приёмка: показываем её отдельно и заметно. */}
                      {it.pack_size > 1 && <b style={{ color: 'var(--accent)' }}> ×{it.pack_size}</b>}
                    </div>
                    <div className="m wrap"><Money it={it} /></div>
                  </div>
                  {st.act && !editing && <button className={'pill' + (it.code_fix?.length ? '' : ' tint')} onClick={() => open(r.id, i, code || '')}>{st.act}</button>}
                </div>
                {(code || !st.act) && <div className={'m st ' + (st.tone || '')}>{st.icon}{code && <span className="num">{code} · </span>}{st.text}</div>}
                {/* Чем красный код МОГ быть: замена одной цифры, прошедшая
                    контрольную сумму и нашедшаяся в справочнике. */}
                {!editing && it.code_fix?.map(f => (
                  <div key={f.barcode} className="line fix">
                    <div className="body"><div className="m wrap">Похоже: {f.name}</div><div className="m num">{f.barcode}</div></div>
                    <button className="pill tint" onClick={() => open(r.id, i, f.barcode)}>Подставить</button>
                  </div>
                ))}
                {/* Правка кода на месте. Контрольную сумму тут не требуем:
                    владелец держит накладную в руках, а панель — нет. */}
                {editing && (
                  <div className="row" style={{ flexWrap: 'nowrap', marginTop: 10 }}>
                    <input value={val} onChange={e => setVal(e.target.value.replace(/\D/g, ''))}
                      inputMode="numeric" autoFocus placeholder="Штрихкод" aria-label="Штрихкод с бумаги"
                      onKeyDown={e => { if (e.key === 'Enter') bindOne(r.id, i) }}
                      style={{ flex: 1, minWidth: 0 }} />
                    <button className="pill pri" disabled={val.length < 8} onClick={() => bindOne(r.id, i)}>Привязать</button>
                    <button className="ib sm no" aria-label="Отмена" onClick={() => setEdit(null)}>{Icon.x}</button>
                  </div>
                )}
              </div>
            )
          })}

          {/* Пока вбивают код, нижнего ряда нет: под клавиатурой он оказывался
              вплотную к полю, и «Готово» ловило промах. */}
          {(codes > 0 || !reviewed) && !String(edit).startsWith(r.id + ':') && (
            <div className="lr btns">
              {/* Кнопка привязки — только когда есть что привязывать */}
              {codes > 0 && (
                <button className="pill pri grow big" disabled={busy === r.id} onClick={() => bindCodes(r.id)}>
                  {binding === r.id ? 'Привязываю…' : `Привязать ${codes} ${plural(codes, ['код', 'кода', 'кодов'])}`}
                </button>
              )}
              {/* Всегда справа и одного размера: «Привязать» после нажатия
                  исчезает, и «Готово», занявшее её место, ловило второй тап —
                  а оно удаляет фото. */}
              {!reviewed && <button className="pill big done-btn" disabled={busy === r.id} onClick={() => finish(r, left)}>
                {busy === r.id ? '…' : 'Готово'}</button>}
            </div>
          )}
        </div>
        )
      })}
      </div>
      {/* Список сам сократится по мере разбора, листать его нечем. */}
      {!reviewed && rows.length > 0 && data.total > rows.length && (
        <div className="muted2" style={{ marginTop: 16 }}>показано {rows.length} из {data.total}</div>
      )}
      {menu != null && <ActionMenu title={rows.find(r => r.id === menu)?.supplier || 'Накладная'} onClose={() => setMenu(null)}
        items={[{ label: 'Удалить распознавание', icon: Icon.trash, bad: true, onClick: () => remove(menu) }]} />}
    </>
  )
}
