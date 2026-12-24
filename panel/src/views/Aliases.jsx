// Словарь «как поставщик пишет товар в накладной» → штрихкод.
//
// Кассы шлют сюда имена, которые у них не сопоставились: имя, поставщик, его
// артикул — ни цен, ни остатков. Вендор привязывает штрихкод один раз, и все
// магазины начинают распознавать эту строку сами, включая те, где этого товара
// ещё не видели. Очередь идёт по частоте: сперва то, что реально возят.
import { useEffect, useMemo, useState } from 'react'
import { api, useApi, fmtDate, plural } from '../api'
import { toast, confirmDialog, SearchBox, ActionMenu, Icon, Seg, Pager, LoadState } from '../ui'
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
  const rows = searching ? (found || []) : tabRows
  const afterChange = () => { reload(); if (searching) setSearchTick(t => t + 1) }
  useEffect(() => {
    if (data && tab === 'pending') onCounts?.(data.total ?? tabRows.length)
  }, [data, tab])
  useEffect(() => { setPage(0) }, [tab, q])
  // Сервер отдаёт ВСЕ написания (после схлопывания их в разы меньше строк),
  // а карточки рисуем страницами: тысяча карточек в DOM тормозит прокрутку,
  // и разбирать такое полотно всё равно невозможно.
  const shown = rows.slice(page * PER_PAGE, (page + 1) * PER_PAGE)

  // Бесспорные — те, где сами магазины с двух независимых точек привязали один
  // и тот же код (облако одобряет такие само; кнопка — для старых строк). Искать в них нечего, а разбирать по одной — терять вечер.
  // Только строки самой очереди: посчитанные вместе с уже привязанными
  // обещали 168, а сервер честно отвечал «Одобрено: 0» (22.12.2026).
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

  const TABS = [['pending', 'Без кода'], ['approved', 'Привязаны'], ['rejected', 'Не товар']]
  return (
    <>
      {/* Поиск — по всем трём вкладкам сразу, на своём месте сверху. */}
      <div className="tools">
        <SearchBox value={q} onChange={setQ} placeholder="Написание или штрихкод" />
      </div>
      {/* Пока идёт поиск, вкладки на выдачу не влияют: подсвеченная тут врала
          бы, что находки именно из неё. */}
      <Seg label="Состояние" value={searching ? null : tab} onChange={(id) => { setQ(''); setTab(id) }}
        opts={TABS.map(([id, label]) => [id, <>{label}{tab === id && !searching && data?.total != null && <span className="n">{data.total.toLocaleString('ru-RU')}</span>}</>])} />
      {(searchErr || error || !data) && <LoadState error={searchErr || error} loading={loading} has={!!data}
        onRetry={() => { reload(); setSearchTick(t => t + 1) }} />}
      {data && !rows.length && !searchErr && !error && (
        <div className="empty">
          {searching
            ? found == null ? 'Ищу…'
              : <>
                  Этого написания в словаре нет вовсе — ни ждущих кода, ни
                  привязанных, ни отклонённых.
                  <div style={{ marginTop: 10 }}>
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

      <div className="grid cards">
        {shown.map(r => (
          <AliasCard key={r.id} r={r} onDone={afterChange}
            tab={searching ? (r.status || 'pending') : tab}
            showStatus={searching} />
        ))}
      </div>

      <Pager page={page} setPage={setPage} total={rows.length} per={PER_PAGE} />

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

// Вывод о предложенном коде — одной строкой: похоже ли написание на название в
// справочнике. Совпадение вслепую — главная ошибка словаря.
function verdict(r, code) {
  if (r.risky) return { tone: 't-red', icon: Icon.alert, text: String(code).length === 14 ? 'код коробки, а не штуки' : 'внутренний код магазина «2…»' }
  if (r.code_names?.length > 1) return { tone: 't-red', icon: Icon.alert, text: `под этим кодом ещё ${r.code_names[1]}` }
  const m = r.code_names?.length ? nameMatch(r.raw_name, r.code_names[0]) : null
  const venues = r.proposed_venues ? ` · ${plural(r.proposed_venues, ['привязала', 'привязали', 'привязали'])} ${r.proposed_venues} ${plural(r.proposed_venues, ['точка', 'точки', 'точек'])}` : ''
  if (m === true) return { tone: 't-green', icon: Icon.check, text: 'совпадает' + venues }
  if (m === false) return { tone: 't-amber', icon: Icon.alert, text: 'названия не совпадают' + venues }
  return { tone: '', icon: Icon.info, text: 'нет в справочнике' + venues }
}

/** Что в справочнике под этим кодом: название, под ним сам код. */
const CodeLine = ({ code, r }) => (
  <div>
    {r.code_names?.length > 0 && <div className="alias-name">{r.code_names[0]}</div>}
    <div className="muted num">{code}</div>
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
  // «Согласиться» — главная, только если вывод о коде не тревожный: красное
  // предупреждение над синей кнопкой говорило «нельзя» и «жми» одновременно.
  const v = proposal ? verdict(r, r.proposed) : null
  const good = proposal && !['t-red', 't-amber'].includes(v.tone)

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
    <div className="card alias">
      {/* В общем поиске находка приходит из любой вкладки. Называем вкладку
          прямо, а не состояние словами: искать её потом всё равно там. */}
      {showStatus && (
        <div>
          <span className={'why ' + (tab === 'approved' ? 'ok' : tab === 'rejected' ? 'bad' : 'warn')}>
            во вкладке «{tab === 'approved' ? 'Привязаны' : tab === 'rejected' ? 'Не товар' : 'Без кода'}»
          </span>
        </div>
      )}
      <div className="alias-top">
        <div style={{ flex: 1, minWidth: 0 }}>
          <b>{r.raw_name}</b>
          {/* Из скольких магазинов пришло: сколько точек ждут этой привязки —
              главный довод разобрать строку сейчас, а не потом. */}
          <div className="muted2">
            {[`${hits} ${plural(hits, ['раз', 'раза', 'раз'])}`, r.venues > 1 ? `${r.venues} ${plural(r.venues, ['точка', 'точки', 'точек'])}` : null,
              r.supplier, r.supplier_code ? `арт. ${r.supplier_code}` : null, r.updated_at ? fmtDate(r.updated_at) : null].filter(Boolean).join(' · ')}
          </div>
        </div>
        {editable && <button className="ib sm gray" aria-label="Ещё действия" title="Ещё" onClick={() => setMenu(true)}>{Icon.more}</button>}
      </div>

      {bound && r.barcode && <CodeLine code={r.barcode} r={r} />}

      {/* Код, который магазины привязали сами сканером в приёмке. Это не
          заявка «привяжите нам», а готовый ответ: остаётся согласиться. */}
      {proposal && <><CodeLine code={r.proposed} r={r} /><div className={'muted st ' + v.tone}>{v.icon}{v.text}</div></>}
      {editable && !bound && r.disputed && (
        <div className="muted">
          Точки прислали разные коды — выберите верный:
          <div className="row" style={{ marginTop: 8, gap: 8 }}>
            {(r.proposals || []).map(p => (
              <button key={p.code} className="pill num" disabled={busy} onClick={() => bind(p.code)}>
                {p.code} · {p.venues} {plural(p.venues, ['точка', 'точки', 'точек'])}
              </button>
            ))}
          </div>
        </div>
      )}

      {!editable && (
        <div className="muted2">{r.barcode ? <>штрихкод <b className="mono">{r.barcode}</b></> : 'без кода'}</div>
      )}

      {(proposal || (bound && !manual)) && (
        <div className="btnrow">
          {proposal && good && <>
            <button className="pill pri big" disabled={busy} onClick={() => bind(r.proposed)}>Согласиться</button>
            {!manual && <button className="pill big" disabled={busy} onClick={() => setManual(true)}>Другой код</button>}
          </>}
          {proposal && !good && <>
            {!manual && <button className="pill pri big" disabled={busy} onClick={() => setManual(true)}>Другой код</button>}
            <button className="pill big" disabled={busy} onClick={() => bind(r.proposed)}>Всё равно</button>
          </>}
          {bound && !manual && <button className="pill big" disabled={busy} onClick={() => setManual(true)}>Изменить код</button>}
        </div>
      )}

      {editable && manual && (
        <>
          <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
            <input value={bc} onChange={e => setBc(e.target.value.replace(/\D/g, ''))}
              placeholder="Штрихкод" aria-label="Штрихкод с упаковки" inputMode="numeric"
              style={{ flex: 1, minWidth: 0 }} />
            <button className={'pill big' + (proposal && good ? '' : ' pri')} disabled={busy} onClick={bind}>{bound ? 'Изменить' : 'Привязать'}</button>
          </div>
          <button className="linkbtn" style={{ alignSelf: 'flex-start', fontSize: 15 }} disabled={busy} onClick={suggest}>
            Найти по названию</button>
          {hints && !!hints.length && (
            <div className="hints">
              {hints.map(h => (
                <button key={h.barcode} className="suggest-item" onClick={() => setBc(h.barcode)}>
                  {h.name}<div className="muted2">{h.barcode}{h.category ? ` · ${h.category}` : ''}</div>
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
