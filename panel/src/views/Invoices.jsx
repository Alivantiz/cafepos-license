import { useEffect, useRef, useState } from 'react'
// Разбор ИИ-распознаваний накладных: фото, что распозналось, и решение —
// «разобрано» (фото удаляется) или «удалить целиком».
import { api, useApi, plural } from '../api'
import { toast, confirmDialog, Modal, PhotoView, ActionMenu, Icon } from '../ui'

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
          {err ? (
            <>
              <div className="card" style={{ borderColor: 'var(--bad)' }}>{err}</div>
              <div className="row" style={{ marginTop: 10 }}>
                <button className="btn sm" onClick={load}>Повторить</button>
              </div>
            </>
          ) : !data ? <div className="empty">Загрузка…</div> : (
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
                        {isCur ? <span className="tag ok">{data.current ? 'сейчас' : 'сейчас (по умолчанию)'}</span>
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

// Метка кода словом, а не только цветом: на телефоне подсказок title не
// видно, а «зелёный», «жёлтый с ⧉» и «красный с ?» надо было помнить.
// edit — строку можно поправить нажатием.
function codeLabel(it) {
  if (it.code) {
    if (it.code_done) {
      if (it.code_state === 'rejected') return { tone: 'mut', text: 'отклонено как «не товар»', color: 'var(--mut2)' }
      return { tone: 'mut', text: it.code_fixed ? '✎ вбит вручную' : 'уже в словаре', color: 'var(--mut)' }
    }
    // Жёлтый — код читается и сошёлся, но достался ещё какой-то строке этой
    // накладной: ИИ протянул одно значение вниз по столбцу.
    if (it.code_dup) return { tone: 'warn', text: '⧉ код у двух строк', color: 'var(--warn)', edit: true }
    return { tone: 'ok', text: '✓ привяжется', color: 'var(--ok)' }
  }
  if (it.code_bad) return { tone: 'bad', text: '? ошибка в коде', color: 'var(--bad)', edit: true }
  return { tone: 'mut', text: 'без кода — вбить', color: 'var(--mut2)', edit: true }
}

export default function Invoices({ onReload, onCounts }) {
  // «Разобранные» — журнал: фото у них уже стёрто, но распознанный текст цел,
  // и по нему можно привязать коды, если выяснилось, что привязано не то.
  const [reviewed, setReviewed] = useState(false)
  const { data, error, loading, reload } = useApi('invoices/pending', { reviewed })
  useEffect(() => { onReload?.(() => reload) }, [reload, onReload])
  const rows = data?.rows || []
  const [legend, setLegend] = useState(false)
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
  const bindCodes = (id) => once(id, async () => {
    try {
      const r = await api('invoices/bindCodes', { id: Number(id) })
      // «Новых» — те, которых в словаре не было вовсе: они пришли прямо с этой
      // накладной, а не из очереди.
      if (r.error) toast.err('Часть написаний завести не удалось. ' + r.error)
      else toast.ok(r.names
        ? `Привязано написаний: ${r.names}` + (r.added ? ` (новых: ${r.added})` : '')
          + (r.left ? ` — осталось ${r.left}, нажмите ещё раз` : '')
        : 'Ничего не изменилось — эти написания уже разобраны')
      reload()
    } catch (e) { toast.err(e.message) }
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

  if (error) return <div className="card" style={{ borderColor: 'var(--bad)' }}>{error}</div>
  if (loading && !data) return <div className="empty">Загрузка…</div>

  const mb = (b) => b >= 1048576 ? Math.round(b / 1048576) + ' МБ' : Math.round(b / 1024) + ' КБ'
  const when = (s) => s ? new Date(s).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''

  return (
    <>
      <div className="row" style={{ flexWrap: 'nowrap', marginBottom: 10, gap: 8 }}>
        <div className="chips" style={{ flex: 1 }}>
          {[[false, 'Неразобранные'], [true, 'Разобранные']].map(([id, label]) => (
            <button key={String(id)} className={'chip' + (reviewed === id ? ' on' : '')} onClick={() => setReviewed(id)}>
              {label}{reviewed === id && data?.total != null && <span className="n">{data.total}</span>}
            </button>
          ))}
        </div>
        <button className="ib sm" aria-label="Что значат метки" title="Что значат метки" aria-pressed={legend}
          onClick={() => setLegend(v => !v)}>{Icon.info}</button>
      </div>

      {legend && (
        <div className="plate mut" style={{ marginBottom: 10, display: 'grid', gap: 4 }}>
          <span><b style={{ color: 'var(--ok)' }}>✓ привяжется</b> — код сошёлся, привяжется кнопкой</span>
          <span><b style={{ color: 'var(--warn)' }}>⧉ код у двух строк</b> — тот же код у другой строки; нажмите и привяжите по одной</span>
          <span><b style={{ color: 'var(--bad)' }}>? ошибка в коде</b> — контрольная цифра не сходится; нажмите и поправьте</span>
          <span><b>✎ вбит вручную</b> · <b>уже в словаре</b> — делать нечего</span>
        </div>
      )}
      {/* Место кончается молча: база бесплатного тарифа не бесконечная, а
          весит в ней именно base64 фотографий. */}
      {data?.photos?.count > 0 && (
        <div className="muted2" style={{ margin: '0 2px 10px' }}>
          фото хранится у {data.photos.count} накладных{data.photos.approx_bytes ? ` · ≈${mb(data.photos.approx_bytes)}` : ''}
          {' '}— «Готово» удаляет фото
        </div>
      )}

      {photo && <PhotoView src={photo} alt="Фото накладной" onClose={() => setPhoto(null)} />}

      {!rows.length && (
        <div className="empty">{reviewed ? 'Разобранных накладных пока нет' : 'Неразобранных накладных нет'}</div>
      )}

      {/* Раньше писали «показано 40 из 137», а посмотреть остальное было
          нечем. Объясняем, что список сам сократится по мере разбора. */}
      {!reviewed && rows.length > 0 && data?.total != null && data.total > rows.length && (
        <div className="muted2" style={{ marginBottom: 10 }}>
          показано {rows.length} из {data.total} — остальные появятся здесь по мере разбора
        </div>
      )}
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', alignItems: 'start' }}>
      {rows.map(r => {
        const items = r.items || []
        const errors = items.filter(it => !it.code && it.code_bad).length
        const src = r.image_b64 ? `data:${r.image_mime || 'image/jpeg'};base64,${r.image_b64}` : null
        return (
        <div className="card" key={r.id} style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="row" style={{ flexWrap: 'nowrap', alignItems: 'flex-start', gap: 12 }}>
            {/* Миниатюра вместо снимка на весь экран: позиции видны сразу, а
                фото во весь экран — по нажатию (щипок, двойное касание). */}
            {src
              ? <button className="thumb" title="Открыть фото" aria-label="Открыть фото накладной" onClick={() => setPhoto(src)}>
                  <img alt="" src={src} />
                </button>
              : <div className="thumb" style={{ cursor: 'default', display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center' }}>
                  <span className="muted2" style={{ fontSize: 12 }}>фото удалено</span></div>}
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 16, fontWeight: 650, overflowWrap: 'anywhere' }}>{r.supplier || 'Без поставщика'}</div>
              <div className="muted2" style={{ marginTop: 2 }}>
                {r.item_count || items.length} {plural(r.item_count || items.length, ['позиция', 'позиции', 'позиций'])} · {when(r.created_at)}
                {r.model ? ` · ${r.model}` : ''}
              </div>
              <div className="row" style={{ gap: 6, marginTop: 8 }}>
                {r.code_count > 0 && <span className="why ok">{r.code_count} {plural(r.code_count, ['привяжется', 'привяжутся', 'привяжутся'])}</span>}
                {r.code_dup_count > 0 && <span className="why warn">{r.code_dup_count} у двух строк</span>}
                {errors > 0 && <span className="why bad">{errors} {plural(errors, ['ошибка', 'ошибки', 'ошибок'])}</span>}
              </div>
            </div>
          </div>

          <div className="list">
            {items.map((it, i) => {
              const lab = codeLabel(it)
              const code = it.code || it.code_bad
              return (
                <div key={i} className="lr col" style={{ padding: '9px 12px', minHeight: 0 }}>
                  <div className="line" style={{ alignItems: 'flex-start' }}>
                    <div className="body">
                      <div className="t wrap" style={{ fontSize: 14.5 }}>
                        {it.name || ''}
                        {/* Кратность упаковки — то, из-за чего чаще всего ошибается
                            приёмка: показываем её отдельно и заметно. */}
                        {it.pack_size > 1 && <b style={{ color: 'var(--accent)' }}> ×{it.pack_size}</b>}
                      </div>
                      <div className="m wrap" style={{ marginTop: 2 }}><Money it={it} /></div>
                      {code && <div className="mono" style={{ color: lab.color, fontSize: 14, marginTop: 2, fontWeight: lab.tone === 'mut' ? 400 : 600 }}>{code}</div>}
                    </div>
                    {lab.edit
                      ? <button className={'why ' + lab.tone} style={{ border: 0, cursor: 'pointer', font: 'inherit', fontSize: 13, fontWeight: 600 }}
                          title="Нажмите, чтобы вбить или поправить код" onClick={() => open(r.id, i, code || '')}>{lab.text}</button>
                      : <span className={'why ' + lab.tone}>{lab.text}</span>}
                  </div>
                  {/* Чем красный код МОГ быть: замена одной цифры, прошедшая
                      контрольную сумму и нашедшаяся в справочнике. */}
                  {it.code_fix?.length > 0 && edit !== `${r.id}:${i}` && (
                    <div className="muted2" style={{ paddingTop: 4 }}>
                      {it.code_fix.map(f => (
                        <div key={f.barcode} style={{ padding: '2px 0' }}>
                          похоже, <b className="mono">{f.barcode}</b> — {f.name}
                          <button className="btn sm" style={{ marginLeft: 8 }}
                            onClick={() => { open(r.id, i, f.barcode) }}>подставить</button>
                        </div>
                      ))}
                    </div>
                  )}
                  {/* Правка кода на месте. Контрольную сумму тут не требуем:
                      владелец держит накладную в руках, а панель — нет. */}
                  {edit === `${r.id}:${i}` && (
                    <div className="row" style={{ gap: 8, padding: '8px 0 2px', flexWrap: 'nowrap' }}>
                      <input value={val} onChange={e => setVal(e.target.value.replace(/\D/g, ''))}
                        inputMode="numeric" autoFocus placeholder="Штрихкод с бумаги" className="mono"
                        onKeyDown={e => { if (e.key === 'Enter') bindOne(r.id, i) }}
                        style={{ flex: 1, minWidth: 0 }} />
                      <button className="pill pri" disabled={val.length < 8} onClick={() => bindOne(r.id, i)}>Привязать</button>
                      <button className="ib sm no" aria-label="Отмена" onClick={() => setEdit(null)}>{Icon.x}</button>
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          <div className="row" style={{ flexWrap: 'nowrap' }}>
            {/* Кнопка — только когда есть что привязывать. Исчезнувшая кнопка
                молчит о том, почему её нет, — вместо неё состояние словами. */}
            {r.code_count > 0
              ? <button className="pill pri grow big" disabled={busy === r.id} onClick={() => bindCodes(r.id)}>
                  Привязать {r.code_count} {plural(r.code_count, ['код', 'кода', 'кодов'])}
                </button>
              : <span className="muted2" style={{ flex: 1 }}>
                  {r.code_dup_count > 0 && r.code_total === 0
                    ? `Кнопкой не привязать: ${r.code_dup_count} ${plural(r.code_dup_count, ['код встречается', 'кода встречаются', 'кодов встречаются'])} у нескольких строк. Проверьте по фото и привяжите по одному`
                    : r.code_total > 0 ? 'Все коды этой накладной уже в словаре' : 'Кодов для привязки нет'}
                </span>}
            <button className="ib" aria-label="Ещё действия" title="Ещё" disabled={busy === r.id}
              onClick={() => setMenu(r.id)}>{Icon.more}</button>
          </div>
          {!reviewed && (
            <button className="bigbtn sec" disabled={busy === r.id} onClick={() => review(r.id)}>
              {busy === r.id ? 'Секунду…' : 'Готово — удалить фото накладной'}
            </button>
          )}
        </div>
        )
      })}
      </div>
      {menu != null && <ActionMenu title={rows.find(r => r.id === menu)?.supplier || 'Накладная'} onClose={() => setMenu(null)}
        items={[{ label: 'Удалить распознавание', icon: Icon.trash, bad: true, onClick: () => remove(menu) }]} />}
    </>
  )
}
