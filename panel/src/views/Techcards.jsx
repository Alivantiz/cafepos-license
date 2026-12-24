// Общий каталог техкарт: кассы анонимно присылают свои техкарты (название,
// продукты и сколько примерно — «60–100 г»; граммы — секрет кафе, решение
// владельца 16.12.2026; без цен и названия заведения), облако сводит блюда,
// которые прислали 3 и больше кафе: по каждому продукту, который есть хотя
// бы у половины из них, — самая частая корзина и у скольких кафе она такая.
// Вендор правит названия и корзины и одобряет — шаблон с новой версией уходит
// во все кассы в окно «Готовые техкарты» («по данным N кафе», граммы кассир
// впишет свои). Пока не одобрено, кассы его не видят.
import { useEffect, useState } from 'react'
import { api, useApi, fmtDate } from '../api'
import { toast, confirmDialog, Icon, Modal, Seg, TitleSlot, LoadState, cap } from '../ui'

// Разделы стартовых техкарт кассы (electron/data/techcards-start.json): по
// разделу касса находит или заводит категорию меню, лучше попадать в них
export const TC_SECTIONS = ['Горячее', 'Супы', 'Выпечка/тесто', 'Салаты', 'Гриль', 'Завтраки/гарниры', 'Напитки', 'Фастфуд']

// Корзины «сколько примерно» — как TC_BUCKETS в public/_worker.js (test.js сверяет),
// mon_tc_buckets облака и shared/techcard.ts кассы
const TC_WEIGHT = ['0-10', '10-30', '30-60', '60-100', '100-200', '200-400', '400+']
export const TC_BUCKETS = { 'г': TC_WEIGHT, 'мл': TC_WEIGHT, 'шт': ['1', '2-3', '4+'] }

/** «до 10 г», «60–100 г», «больше 400 г», «2–3 шт» — как bucketLabel кассы. */
export function bucketText(b, unit) {
  if (!b || !(TC_BUCKETS[unit] || []).includes(b)) return ''
  if (b === '0-10') return `до 10 ${unit}`
  if (b === '400+') return `больше 400 ${unit}`
  if (b === '4+') return `от 4 ${unit}`
  return `${b.replace('-', '–')} ${unit}`
}

const kafe = (n) => `${n} кафе`   // не склоняется

/** Черновик правки: от свода (свежие корзины), названия и раздел — от прошлой правки вендора. */
export function draftOf(r) {
  const t = r.template
  const was = new Map((t?.lines || []).map(l => [String(l.product).toLowerCase(), l.product]))
  return {
    name: t?.name || cap(r.name),
    section: t?.section || (r.kind === 'prep' ? 'Заготовки' : ''),
    out_b: r.out_b || '',
    cook_min: r.cook_min == null ? '' : String(r.cook_min),
    lines: (r.lines || []).map(l => ({
      key: l.key, product: was.get(String(l.product).toLowerCase()) || cap(l.product),
      b: l.b || '', b0: l.b || '', unit: l.unit, prep: !!l.prep,
      points: l.points, b_points: l.b_points, on: true,
    })),
  }
}

/** «у 3 из 5 кафе» — что под строкой продукта. Сколько кладут обычно, пишем,
 *  только если значение поменяли: иначе это то же число, что справа. */
export function lineNote(l, points) {
  const b = bucketText(l.b0, l.unit)
  return [
    l.prep ? 'заготовка' : '',
    b && l.b !== l.b0 ? `обычно ${b}` : '',
    b ? `у ${l.b_points ?? l.points} из ${kafe(points)}` : '',
    l.points < points && l.points > (l.b_points ?? l.points) ? `продукт есть у ${l.points}` : '',
  ].filter(Boolean).join(' · ')
}

export default function Techcards({ onReload, onCounts }) {
  const [tab, setTab] = useState('pending')
  const [help, setHelp] = useState(false)
  const { data, error, loading, reload } = useApi('techcards/list', { status: tab })
  useEffect(() => { onReload?.(() => reload) }, [reload, onReload])
  useEffect(() => { if (data) onCounts?.(data.total ?? 0) }, [data, onCounts])

  const rows = data?.rows || []
  const TABS = [['pending', 'На проверку'], ['approved', 'Одобрены'], ['rejected', 'Отклонены']]
  return (
    <>
      <TitleSlot><button className="ib md gray" aria-label="Что это" title="Что это" aria-expanded={help}
        onClick={() => setHelp(h => !h)}>{Icon.info}</button></TitleSlot>
      <Seg label="Состояние" value={tab} onChange={setTab} opts={TABS.map(([id, label]) =>
        [id, <>{label}{id === 'pending' && data?.total != null && <span className="n">{data.total}</span>}</>])} />
      {help && (
        <div className="plate mut">
          Блюдо попадает сюда, когда его прислали 3 и больше кафе. Продукт — если он есть хотя бы у половины из них,
          количество — сколько примерно кладут чаще всего. Граммов кафе не присылают: на кассе впишут свои.
        </div>
      )}
      {(error || !data) && <LoadState error={error} loading={loading} has={!!data} onRetry={reload} />}
      {data && !rows.length && (
        <div className="empty">
          {tab === 'pending' ? 'Пусто — новых сводов нет' : 'Здесь пока пусто'}
        </div>
      )}
      <div className="grid cards">
        {rows.map(r => <TechcardCard key={r.kind + '|' + r.grp + '|' + r.points} r={r} tab={tab} onDone={reload} />)}
      </div>
    </>
  )
}

// Строка «название — значение ›»; правка — в листе, а не в поле посреди карточки
const Prop = ({ label, value, none = 'не указано', onClick }) => (
  <button className="lr" onClick={onClick}>
    <div className="t">{label}</div><div className="val">{value || none}</div><span className="chev">{Icon.chevRight}</span>
  </button>
)
/** Выбор корзины списком: все варианты видны сразу, системный барабан не нужен. */
const Buckets = ({ value, unit, onPick, label }) => (
  <div className="menu" role="radiogroup" aria-label={label}>
    {(TC_BUCKETS[unit] || []).map(b => (
      <button key={b} className="it" role="radio" aria-checked={value === b} onClick={() => onPick(b)}>
        {bucketText(b, unit)}<span className="muted2">{value === b && Icon.check}</span></button>
    ))}
  </div>
)

/** Лист одного продукта: название, сколько примерно, убрать из техкарты. */
export function LineSheet({ l, note, onChange, onClose }) {
  return (
    <Modal title={l.product || 'Продукт'} sub={note} onClose={onClose}>
      <label>Продукт<input value={l.product} onChange={e => onChange({ product: e.target.value })} /></label>
      <Buckets value={l.b} unit={l.unit} label={`Сколько примерно, ${l.unit}`} onPick={b => { onChange({ b }); onClose() }} />
      <div className="menu">
        <button className={'it' + (l.on ? ' bad' : ' accent')} onClick={() => { onChange({ on: !l.on }); onClose() }}>
          {l.on ? Icon.trash : Icon.plus}{l.on ? 'Убрать строку' : 'Вернуть строку'}</button>
      </div>
    </Modal>
  )
}

export function TechcardCard({ r, tab, onDone }) {
  const [d, setD] = useState(() => draftOf(r))
  const [edit, setEdit] = useState(null)   // 'name' | 'section' | 'out' | 'cook' | номер строки продукта
  const [busy, setBusy] = useState(false)
  const set = (k) => (e) => setD(x => ({ ...x, [k]: e.target.value }))
  const setLine = (i, patch) => setD(x => ({ ...x, lines: x.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) }))
  const t = r.template
  const prep = r.kind === 'prep'

  const approve = async () => {
    const lines = d.lines.filter(l => l.on)
    if (t && !await confirmDialog({
      title: 'Обновить шаблон?',
      message: `«${d.name}» уже на кассах (версия ${t.version}, по данным ${kafe(t.points)}). Кассы получат версию ${t.version + 1} при следующем открытии «Готовых техкарт».`,
      confirmText: 'Обновить',
    })) return
    setBusy(true)
    try {
      const res = await api('techcards/approve', {
        kind: r.kind, grp: r.grp,
        tpl: { name: d.name, section: d.section, out_b: prep ? null : d.out_b, cook_min: d.cook_min,
          lines: lines.map(l => ({ product: l.product, unit: l.unit, b: l.b, prep: l.prep })) },
      })
      toast.ok(`Одобрено, версия ${res.version} — уедет на кассы`)
      onDone()
    } catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }
  const reject = async () => {
    if (!await confirmDialog({
      title: 'Отклонить свод?',
      message: `«${d.name}» не уйдёт на кассы. Свод вернётся на проверку, если его пришлют ещё кафе.`,
      confirmText: 'Отклонить',
    })) return
    setBusy(true)
    try { await api('techcards/reject', { kind: r.kind, grp: r.grp }); toast.ok('Отклонено'); onDone() }
    catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }
  // Снятая уходит в «Отклонены» — оттуда её можно одобрить снова
  const withdraw = async () => {
    if (!await confirmDialog({
      title: 'Снять с касс?',
      message: `Техкарта «${t?.name || d.name}» пропадёт из готовых техкарт на всех кассах при следующей загрузке (до суток). Снять?`,
      confirmText: 'Снять',
    })) return
    setBusy(true)
    try { await api('techcards/withdraw', { kind: r.kind, grp: r.grp }); toast.ok('Снято — уйдёт с касс при следующей загрузке'); onDone() }
    catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }

  const close = () => setEdit(null)
  const sheet = {
    name: () => <Modal title="Название" onClose={close}>
      <input value={d.name} onChange={set('name')} aria-label="Название" autoFocus />
      <button className="bigbtn" disabled={!d.name.trim()} onClick={close}>Готово</button></Modal>,
    section: () => <Modal title="Раздел" onClose={close}>
      <div className="menu">
        {[...TC_SECTIONS, ...(prep ? ['Заготовки'] : [])].map(x => (
          <button key={x} className="it" onClick={() => { setD(v => ({ ...v, section: x })); close() }}>
            {x}<span className="muted2">{x === d.section && Icon.check}</span></button>
        ))}
      </div>
      <input value={TC_SECTIONS.includes(d.section) ? '' : d.section} onChange={set('section')} placeholder="Свой раздел" aria-label="Свой раздел" />
    </Modal>,
    out: () => <Modal title="Выход порции" onClose={close}>
      <Buckets value={d.out_b} unit="г" label="Выход порции" onPick={b => { setD(x => ({ ...x, out_b: b })); close() }} /></Modal>,
    cook: () => <Modal title="Время, мин" onClose={close}>
      <input value={d.cook_min} onChange={set('cook_min')} inputMode="numeric" aria-label="Время, мин" autoFocus />
      <button className="bigbtn" onClick={close}>Готово</button></Modal>,
  }
  const line = typeof edit === 'number' ? d.lines[edit] : null

  return (
    <div className="list kvl">
      <button className="lr" onClick={() => setEdit('name')} aria-label={`Название: ${d.name}`}>
        <div className="body">
          <div className="t wrap tc-name">{d.name}</div>
          <div className="m wrap">
            {prep ? 'заготовка · ' : ''}{kafe(r.points)}
            {t && ` · на кассах версия ${t.version} от ${fmtDate(t.approved_at).slice(0, 5)}`}
            {t && tab === 'pending' && r.decided_points && r.points > r.decided_points ? `, с тех пор ещё ${r.points - r.decided_points}` : ''}
            {r.status === 'rejected' && r.decided_at ? ` · отклонено ${fmtDate(r.decided_at).slice(0, 5)}` : ''}
          </div>
        </div>
        <span className="chev pen">{Icon.pencil}</span>
      </button>
      <Prop label="Раздел" none="не указан" value={d.section} onClick={() => setEdit('section')} />
      {prep
        ? <div className="lr"><div className="t">Состав на</div><div className="val">{r.out_unit === 'шт' ? '1 шт' : `1000 ${r.out_unit || 'г'}`}</div></div>
        : <>
          <Prop label="Выход порции" none="не указан" value={bucketText(d.out_b, 'г')} onClick={() => setEdit('out')} />
          <Prop label="Время" value={d.cook_min && d.cook_min + ' мин'} onClick={() => setEdit('cook')} />
        </>}

      <div className="tc-h">{prep ? 'Продукты на выход' : 'Продукты на порцию'}</div>
      {d.lines.map((l, i) => (
        <button key={l.key + l.unit} className={'lr col' + (l.on ? '' : ' off')} onClick={() => setEdit(i)}>
          <div className="line">
            <div className="body"><div className="t">{l.product}</div></div>
            <span className="muted" style={{ fontSize: 17 }}>{l.on ? bucketText(l.b, l.unit) || 'не указано' : 'убрана'}</span>
            <span className="chev">{Icon.chevRight}</span>
          </div>
          {/* Что прислали кафе — во всю ширину: в колонке рядом с выбором
              это рвалось на три строки по два слова */}
          {lineNote(l, r.points) && <div className="m wrap">{lineNote(l, r.points)}</div>}
        </button>
      ))}

      <div className="lr btns">
        <button className="pill pri grow big" disabled={busy} onClick={approve}>{t ? 'Одобрить новую' : 'Одобрить'}</button>
        {tab === 'pending' && <button className="pill big bad" disabled={busy} onClick={reject}>Отклонить</button>}
        {/* У одобренной «Отклонить» не убрало бы её с касс — здесь только снятие */}
        {tab === 'approved' && <button className="pill big bad" disabled={busy} onClick={withdraw}>Снять с касс</button>}
      </div>

      {sheet[edit]?.()}
      {line && <LineSheet l={line} note={lineNote(line, r.points)} onChange={p => setLine(edit, p)} onClose={close} />}
    </div>
  )
}
