// Словарь «как поставщик пишет товар в накладной» → штрихкод.
//
// Кассы шлют сюда имена, которые у них не сопоставились: имя, поставщик, его
// артикул — ни цен, ни остатков. Вендор привязывает штрихкод один раз, и все
// магазины начинают распознавать эту строку сами, включая те, где этого товара
// ещё не видели. Очередь идёт по частоте: сперва то, что реально возят.
import { useEffect, useMemo, useState } from 'react'
import { api, useApi, fmtDate, plural } from '../api'
import { toast, confirmDialog, SearchBox, ActionMenu, Icon } from '../ui'
import { nameMatch } from '../names'

export const aliasPendingCount = (rows) => (rows || []).length

const PER_PAGE = 100

export default function Aliases({ onCounts, onReload }) {
  const [tab, setTab] = useState('pending')
  const [page, setPage] = useState(0)
  const { data, error, loading, reload } = useApi('aliases/list', { status: tab })
  useEffect(() => { onReload?.(() => reload) }, [reload, onReload])
  const [q, setQ] = useState('')
  const needle = q.trim()
  // Поиск — общий по всем трём вкладкам, а не по текущей. Внутри одной вкладки
  // он врал: у ждущих кода штрихкода ещё нет, и поиск по коду там не найдёт
  // ничего никогда, а вывод «этого написания в словаре нет вовсе» приходилось
  // собирать из трёх заходов вручную. Теперь пусто — значит правда нет.
  const searching = needle.length >= 3
  const [found, setFound] = useState(null)
  const [searchErr, setSearchErr] = useState(null)
  const [searchTick, setSearchTick] = useState(0)
  useEffect(() => {
    if (!searching) { setFound(null); setSearchErr(null); return }
    let alive = true
    const t = setTimeout(() => {
      api('aliases/search', { q: needle })
        .then(d => { if (alive) { setFound(d.rows || []); setSearchErr(null) } })
        .catch(e => { if (alive) { setFound([]); setSearchErr(e.message) } })
    }, 300)
    return () => { alive = false; clearTimeout(t) }
  }, [needle, searching, searchTick])

  // «Ждут кода» — очередь работы, там порядок по частоте: сперва то, что реально
  // возят. «Привязанные» и «Отклонённые» — журнал сделанного, и там нужен
  // обратный порядок: только что разобранное написание имеет частоту 1–2 и по
  // частоте улетало в конец списка, где владелец его не находил вовсе.
  const tabRows = useMemo(() => {
    let list = data?.rows || []
    if (tab !== 'pending') {
      list = [...list].sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
    } else {
      // Сверху — строки, где магазины уже прислали код сканом: там работы на
      // одно нажатие. Без этого они тонули под тысячами старых написаний без
      // кода (очередь идёт по частоте, а у свежего скана частота 1).
      const rank = r => (r.proposed && !r.disputed ? 0 : r.disputed ? 1 : 2)
      list = [...list].sort((a, b) => rank(a) - rank(b) || b.hits - a.hits)
    }
    return list
  }, [data, tab])
  const readyCount = tab === 'pending' ? tabRows.filter(r => r.proposed).length : 0
  const rows = searching ? (found || []) : tabRows
  const afterChange = () => { reload(); if (searching) setSearchTick(t => t + 1) }
  useEffect(() => {
    // Счётчик — только от ответа своей вкладки (см. trustedCount ниже).
    const own = !(data?.rows || []).some(r => r.status && r.status !== tab)
    if (tab === 'pending' && own) onCounts?.(data?.total ?? tabRows.length)
  }, [data, tab])
  useEffect(() => { setPage(0) }, [tab, q])
  // Сервер отдаёт ВСЕ написания (после схлопывания их в разы меньше строк),
  // а карточки рисуем страницами: тысяча карточек в DOM тормозит прокрутку,
  // и разбирать такое полотно всё равно невозможно.
  const pages = Math.max(1, Math.ceil(rows.length / PER_PAGE))
  const shown = rows.slice(page * PER_PAGE, (page + 1) * PER_PAGE)

  // Бесспорные — те, где сами магазины с двух независимых точек привязали один
  // и тот же код (облако одобряет такие само; кнопка — для старых строк). Искать в них нечего, а разбирать по одной — терять вечер.
  // Только строки самой очереди. useApi держит ответ прошлой вкладки, пока
  // грузится новая: после «Привязанных» кнопка на секунду считала бесспорными
  // уже привязанные (у них код есть), и сервер, взяв настоящую очередь, честно
  // отвечал «Одобрено: 0» на обещанные 168 (22.12.2026).
  const trustedCount = tabRows.filter(r => r.trusted && r.status === 'pending').length
  const [approving, setApproving] = useState(false)
  const approveTrusted = async () => {
    if (!await confirmDialog({
      title: 'Одобрить бесспорные?',
      message: `${trustedCount} — их код независимо привязали два и больше магазинов. Спорные, одиночные, внутренние «2…» и коды коробок останутся вам.`,
      confirmText: 'Одобрить',
    })) return
    setApproving(true)
    try {
      const r = await api('aliases/approve-trusted', {})
      // «Осталось» — не ошибка, а нормальный ход: за раз одобряется пачка,
      // иначе воркер упирается в лимит подзапросов Cloudflare.
      toast.ok(r.left ? `Одобрено: ${r.approved}, осталось ${r.left} — нажмите ещё раз` : `Одобрено: ${r.approved}`)
      reload()
    }
    catch (e) { toast.err(e.message) } finally { setApproving(false) }
  }

  if (error) return <div className="card" style={{ borderColor: 'var(--bad)' }}>{error}</div>
  if (loading && !data) return <div className="empty">Загрузка…</div>

  const TABS = [['pending', 'Без кода'], ['approved', 'Привязаны'], ['rejected', 'Не товар']]
  return (
    <>
      {/* Поиск — по всем трём вкладкам сразу, на своём месте сверху. */}
      <div style={{ marginBottom: 10 }}>
        <SearchBox value={q} onChange={setQ} placeholder="Написание или штрихкод — во всех вкладках" />
      </div>
      <div className="chips" style={{ marginBottom: 10 }}>
        {TABS.map(([id, label]) => (
          <button key={id} className={'chip' + (tab === id && !searching ? ' on' : '')}
            // Пока идёт поиск, вкладки на выдачу не влияют: подсвеченная тут
            // врала бы, что находки именно из неё.
            style={searching ? { opacity: 0.5 } : undefined}
            onClick={() => { setQ(''); setTab(id) }}>
            {label}{tab === id && !searching && data?.total != null && <span className="n">{data.total}</span>}
          </button>
        ))}
      </div>
      <div className="muted2" style={{ margin: '0 2px 10px' }}>
        {searching
          ? (found == null ? 'ищу…' : `${found.length} по всем вкладкам`)
          : tab === 'pending' && readyCount ? `с кодом от магазинов — ${readyCount}, они сверху` : ''}
      </div>

      {searchErr && <div className="card" style={{ borderColor: 'var(--bad)' }}>{searchErr}</div>}

      {!rows.length && !searchErr && (
        <div className="empty">
          {searching
            ? found == null ? 'Ищу…'
              : <>
                  Этого написания в словаре нет вовсе — ни ждущих кода, ни
                  привязанных, ни отклонённых.
                  <div className="muted2" style={{ marginTop: 10 }}>
                    Значит касса его сюда не присылала: либо накладную с ним ещё
                    не разбирали, либо в накладной оно написано иначе.
                  </div>
                </>
            : needle ? 'Введите хотя бы три символа'
            : tab === 'pending'
              ? 'Пусто — всё, что кассы не смогли сопоставить, уже разобрано'
              : 'Здесь пока пусто'}
        </div>
      )}

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', alignItems: 'start' }}>
        {shown.map(r => (
          <AliasCard key={r.id} r={r} onDone={afterChange}
            tab={searching ? (r.status || 'pending') : tab}
            showStatus={searching} />
        ))}
      </div>

      {rows.length > PER_PAGE && (
        <div className="row" style={{ marginTop: 14, justifyContent: 'center' }}>
          <button className="btn sm" disabled={page <= 0} onClick={() => setPage(p => p - 1)}>← Назад</button>
          <span className="muted2">
            {page * PER_PAGE + 1}–{Math.min((page + 1) * PER_PAGE, rows.length)} из {rows.length} · стр {page + 1} / {pages}
          </span>
          <button className="btn sm" disabled={page >= pages - 1} onClick={() => setPage(p => p + 1)}>Вперёд →</button>
        </div>
      )}

      {/* «Одобрить бесспорные» — внизу, у пальца, и не похожа на вкладку:
          раньше синяя кнопка стояла в ряду вкладок и сливалась с ними. */}
      {tab === 'pending' && !searching && trustedCount > 0 && (
        <div className="actbar">
          <span className="muted2">{trustedCount} — код привязали два и больше магазина</span>
          <button className="pill pri" disabled={approving} onClick={approveTrusted}>
            {approving ? 'Одобряю…' : `Одобрить бесспорные ${trustedCount}`}
          </button>
        </div>
      )}
    </>
  )
}

// Плашка совпадения: похоже ли написание на название в справочнике под
// предложенным кодом. Совпадение вслепую — главная ошибка словаря.
function MatchPlate({ r, code }) {
  if (r.risky) {
    return <div className="plate bad">
      {String(code).length === 14
        ? 'это 14 цифр — обычно код коробки, а не штуки: по нему касса товар на продаже не найдёт'
        : 'код «2…» — внутренний код магазина, у соседей под ним другой товар'}
    </div>
  }
  const m = r.code_names?.length ? nameMatch(r.raw_name, r.code_names[0]) : null
  const venues = r.proposed_venues ? ` · уже ${plural(r.proposed_venues, ['привязала', 'привязали', 'привязали'])} ${r.proposed_venues} ${plural(r.proposed_venues, ['точка', 'точки', 'точек'])}` : ''
  return (
    <>
      {m === true && <div className="plate ok">✓ названия совпадают{venues}</div>}
      {m === false && <div className="plate warn">⚠ названия не совпадают — проверьте код{venues}</div>}
      {m === null && r.code_names && <div className="plate mut">кода нет в справочнике — сверьте с упаковкой{venues}</div>}
      {/* Разные названия под одним кодом — сам по себе повод не соглашаться. */}
      {r.code_names?.length > 1 && (
        <div className="plate bad">под этим кодом в справочнике ещё {r.code_names.length - 1}: {r.code_names.slice(1, 3).join(', ')}</div>
      )}
    </>
  )
}

/** «5449000000996 → Coca-Cola 1 л» — код и что за ним в справочнике. */
const CodeLine = ({ code, r }) => (
  <div className="plate mut" style={{ overflowWrap: 'anywhere', fontSize: 14.5 }}>
    <span className="mono">{code}</span> → <b style={{ color: 'var(--fg)' }}>{!r.code_names ? '…' : r.code_names.length ? r.code_names[0] : 'нет в справочнике'}</b>
  </div>
)

function AliasCard({ r, onDone, tab, showStatus }) {
  // На «Привязанных» карточка тоже редактируемая: ошибиться кодом легко, а
  // исправить это раньше было нечем — только руками в базе.
  const bound = tab === 'approved'
  const editable = tab === 'pending' || bound
  const proposal = editable && !bound && r.proposed && !r.disputed
  const [bc, setBc] = useState(r.barcode || '')
  const [busy, setBusy] = useState(false)
  const [hints, setHints] = useState(null)
  const [menu, setMenu] = useState(false)
  // Ручной ввод — под «Другой код…». Где готового ответа магазинов нет, ввод
  // и есть единственное действие — там он открыт сразу.
  const [manual, setManual] = useState(tab === 'pending' && !r.proposed)
  const good = proposal && !r.risky && (!r.code_names?.length || nameMatch(r.raw_name, r.code_names[0]) !== false)

  // Подсказка из справочника: ищем по словам самого написания. Иначе штрихкод
  // пришлось бы искать в каталоге и переносить сюда руками.
  const suggest = async () => {
    setBusy(true)
    try {
      const words = String(r.raw_name || '').split(/[^\p{L}\p{N}]+/u).filter(w => w.length >= 3)
      const d = await api('aliases/suggest', { q: words[0] || r.raw_name })
      setHints(d.rows || [])
      if (!(d.rows || []).length) toast.err('В справочнике похожего не нашлось')
    } catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }

  // code — готовый ответ магазинов («Согласиться») без перепечатывания в поле.
  const bind = async (code) => {
    const val = typeof code === 'string' ? code : bc.trim()
    if (!/^\d{8,14}$/.test(val)) { toast.err('Штрихкод — 8–14 цифр'); return }
    if (bound && !await confirmDialog({
      title: 'Изменить штрихкод',
      message: `«${r.raw_name}» сейчас привязано к ${r.barcode}. Заменить на ${val}? Новый код уедет на все кассы при следующем их запуске.`,
      confirmText: 'Заменить',
    })) return
    setBusy(true)
    try {
      // force — осознанная правка уже разобранной строки (см. aliasByNorm)
      await api('aliases/bind', { id: r.id, barcode: val, force: bound })
      toast.ok(bound ? 'Код заменён — уедет на кассы' : 'Привязано — уедет на кассы'); onDone()
    }
    catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }

  const unbind = async () => {
    if (!await confirmDialog({
      title: 'Отвязать штрихкод',
      message: `«${r.raw_name}» вернётся в очередь «Без кода», а на кассах эта привязка пропадёт при следующем запуске. Продолжить?`,
      confirmText: 'Отвязать',
    })) return
    setBusy(true)
    try { await api('aliases/unbind', { id: r.id }); toast.ok('Отвязано'); onDone() }
    catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }

  const reject = async () => {
    if (!await confirmDialog({
      title: 'Это не товар?',
      message: `«${r.raw_name}» — мусор из распознавания, а не товар? Строка уйдёт в «Не товар» и больше не будет всплывать.`,
      confirmText: 'Не товар',
    })) return
    setBusy(true)
    try { await api('aliases/reject', { id: r.id }); toast.ok('Отклонено'); onDone() }
    catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }

  const hits = r.hits || 1
  return (
    <div className="card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
      {/* В общем поиске находка приходит из любой вкладки. Называем вкладку
          прямо, а не состояние словами: искать её потом всё равно там. */}
      {showStatus && (
        <div>
          <span className={'why ' + (tab === 'approved' ? 'ok' : tab === 'rejected' ? 'bad' : 'warn')}>
            во вкладке «{tab === 'approved' ? 'Привязаны' : tab === 'rejected' ? 'Не товар' : 'Без кода'}»
          </span>
        </div>
      )}
      <div className="row" style={{ flexWrap: 'nowrap', alignItems: 'baseline' }}>
        <div style={{ flex: 1, minWidth: 0, fontWeight: 650, fontSize: 16, overflowWrap: 'anywhere' }}>{r.raw_name}</div>
        {/* Из скольких магазинов пришло: сколько точек ждут этой привязки —
            главный довод разобрать строку сейчас, а не потом. */}
        <span className="muted2" style={{ whiteSpace: 'nowrap' }}>
          {hits} {plural(hits, ['раз', 'раза', 'раз'])}{r.venues > 1 ? ` · ${r.venues} ${plural(r.venues, ['точка', 'точки', 'точек'])}` : ''}
        </span>
      </div>
      {(r.supplier || r.supplier_code || r.updated_at) && (
        <div className="muted2" style={{ marginTop: -6 }}>
          {[r.supplier, r.supplier_code ? `арт. ${r.supplier_code}` : null, r.updated_at ? fmtDate(r.updated_at) : null].filter(Boolean).join(' · ')}
        </div>
      )}

      {bound && r.barcode && <CodeLine code={r.barcode} r={r} />}

      {/* Код, который магазины привязали сами сканером в приёмке. Это не
          заявка «привяжите нам», а готовый ответ: остаётся согласиться. */}
      {proposal && <><CodeLine code={r.proposed} r={r} /><MatchPlate r={r} code={r.proposed} /></>}
      {editable && !bound && r.disputed && (
        <div className="muted" style={{ fontSize: 13.5 }}>
          точки прислали <b>разные</b> коды — выберите верный:
          <div className="row" style={{ marginTop: 8, gap: 8 }}>
            {(r.proposals || []).map(p => (
              <button key={p.code} className="pill mono" disabled={busy} onClick={() => bind(p.code)}>
                {p.code} · {p.venues} {plural(p.venues, ['точка', 'точки', 'точек'])}
              </button>
            ))}
          </div>
        </div>
      )}

      {!editable && (
        <div className="muted2">{r.barcode ? <>штрихкод <b className="mono">{r.barcode}</b></> : 'без кода'}</div>
      )}

      {editable && (
        <div className="row" style={{ flexWrap: 'nowrap', gap: 6 }}>
          {/* Одна главная кнопка. Опасный или непохожий код — не главной: красное
              «внутренний код» над синим «Согласиться» говорило «нельзя» и «жми»
              одновременно. */}
          {proposal && good && <>
            <button className="pill pri grow big" disabled={busy} onClick={() => bind(r.proposed)}>{Icon.check}Согласиться</button>
            {!manual && <button className="pill big" disabled={busy} onClick={() => setManual(true)}>Другой код…</button>}
          </>}
          {proposal && !good && <>
            {!manual && <button className="pill pri grow big" disabled={busy} onClick={() => setManual(true)}>Другой код…</button>}
            <button className={'pill big' + (manual ? ' grow' : '')} disabled={busy} onClick={() => bind(r.proposed)}>
              {r.risky ? 'Всё равно привязать' : 'Всё равно'}</button>
          </>}
          {bound && !manual && <button className="pill grow big" disabled={busy} onClick={() => setManual(true)}>Изменить код…</button>}
          {!proposal && !bound && <span style={{ flex: 1 }} />}
          <button className="ib sm" aria-label="Ещё действия" title="Ещё" onClick={() => setMenu(true)}>{Icon.more}</button>
        </div>
      )}

      {editable && manual && (
        <>
          <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
            <input value={bc} onChange={e => setBc(e.target.value.replace(/\D/g, ''))}
              placeholder="Штрихкод с упаковки" inputMode="numeric" className="mono"
              style={{ flex: 1, minWidth: 0 }} />
            <button className="pill pri" disabled={busy} onClick={bind}>{bound ? 'Изменить' : 'Привязать'}</button>
          </div>
          <button className="linkbtn" style={{ alignSelf: 'flex-start', fontSize: 14 }} disabled={busy} onClick={suggest}>
            Найти в справочнике по названию</button>
          {hints && !!hints.length && (
            <div style={{ maxHeight: 180, overflow: 'auto', display: 'grid', gap: 4 }}>
              {hints.map(h => (
                <button key={h.barcode} className="btn sm" style={{ textAlign: 'left' }}
                  onClick={() => setBc(h.barcode)}>
                  {h.name} <span className="muted">· {h.barcode}{h.category ? ` · ${h.category}` : ''}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {menu && <ActionMenu title={r.raw_name} onClose={() => setMenu(false)} items={bound
        ? [{ label: 'Отвязать штрихкод', icon: Icon.x, bad: true, onClick: unbind }]
        : [{ label: 'Не товар — мусор из распознавания', icon: Icon.trash, bad: true, onClick: reject }]} />}
    </div>
  )
}
