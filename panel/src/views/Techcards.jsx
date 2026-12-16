// Общий каталог техкарт: кассы анонимно присылают свои техкарты (название,
// выход, граммы продуктов — без цен и названия заведения), облако сводит
// блюда, которые прислали 3 и больше кафе: по каждому продукту, который есть
// хотя бы у половины из них, — медиана брутто на порцию и разброс.
// Вендор правит названия и граммы и одобряет — шаблон с новой версией уходит
// во все кассы в окно «Готовые техкарты» («по данным N кафе»). Пока не
// одобрено, кассы его не видят.
import { useEffect, useState } from 'react'
import { api, useApi, fmtDate } from '../api'
import { toast, confirmDialog, Suggest, Icon } from '../ui'

// Разделы стартовых техкарт кассы (electron/data/techcards-start.json): по
// разделу касса находит или заводит категорию меню, лучше попадать в них
export const TC_SECTIONS = ['Горячее', 'Супы', 'Выпечка/тесто', 'Салаты', 'Гриль', 'Завтраки/гарниры', 'Напитки', 'Фастфуд']

const cap = (s) => { const t = String(s || '').trim(); return t ? t[0].toUpperCase() + t.slice(1) : t }
const fmt = (n) => (n == null || n === '' ? '' : String(Math.round(Number(n) * 100) / 100).replace('.', ','))
const kafe = (n) => `${n} кафе`   // не склоняется

/** Черновик правки: от свода (новые медианы), названия и раздел — от прошлой правки вендора. */
export function draftOf(r) {
  const t = r.template
  const was = new Map((t?.lines || []).map(l => [String(l.product).toLowerCase(), l.product]))
  return {
    name: t?.name || cap(r.name),
    section: t?.section || (r.kind === 'prep' ? 'Заготовки' : ''),
    out_qty: fmt(r.out_qty),
    cook_min: r.cook_min == null ? '' : String(r.cook_min),
    lines: (r.lines || []).map(l => ({
      key: l.key, product: was.get(String(l.product).toLowerCase()) || cap(l.product),
      qty: fmt(l.median), unit: l.unit, prep: !!l.prep,
      min: l.min, max: l.max, points: l.points, on: true,
    })),
  }
}

export default function Techcards({ onReload, onCounts }) {
  const [tab, setTab] = useState('pending')
  const { data, error, loading, reload } = useApi('techcards/list', { status: tab })
  useEffect(() => { onReload?.(() => reload) }, [reload, onReload])
  useEffect(() => { if (data) onCounts?.(data.total ?? 0) }, [data, onCounts])

  if (error) return <div className="card" style={{ borderColor: 'var(--bad)' }}>{error}</div>
  if (loading && !data) return <div className="empty">Загрузка…</div>
  const rows = data?.rows || []
  const TABS = [['pending', 'На проверку'], ['approved', 'Одобрены'], ['rejected', 'Отклонены']]
  return (
    <>
      <div className="chips" style={{ marginBottom: 10 }}>
        {TABS.map(([id, label]) => (
          <button key={id} className={'chip' + (tab === id ? ' on' : '')} onClick={() => setTab(id)}>
            {label}{id === 'pending' && data?.total != null && <span className="n">{data.total}</span>}
          </button>
        ))}
      </div>
      <div className="muted2" style={{ margin: '0 2px 10px' }}>
        Средние техкарты кафе: блюдо попадает сюда, когда его прислали 3 и больше кафе. Продукт — если он есть хотя бы у половины из них, граммы — медиана.
      </div>
      {!rows.length && (
        <div className="empty">
          {tab === 'pending' ? 'Пусто — новых сводов нет' : 'Здесь пока пусто'}
        </div>
      )}
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(360px, 100%), 1fr))', alignItems: 'start' }}>
        {rows.map(r => <TechcardCard key={r.kind + '|' + r.grp + '|' + r.points} r={r} tab={tab} onDone={reload} />)}
      </div>
    </>
  )
}

function TechcardCard({ r, tab, onDone }) {
  const [d, setD] = useState(() => draftOf(r))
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
        tpl: { name: d.name, section: d.section, out_qty: d.out_qty, cook_min: d.cook_min, lines },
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

  return (
    <div className="card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="row" style={{ flexWrap: 'nowrap', alignItems: 'baseline' }}>
        <input value={d.name} onChange={set('name')} aria-label="Название" style={{ flex: 1, minWidth: 0, fontWeight: 650, fontSize: 16 }} />
        <span className="muted2" style={{ whiteSpace: 'nowrap' }}>{prep ? 'заготовка · ' : ''}{kafe(r.points)}</span>
      </div>
      {t && (
        <div className="plate mut">
          на кассах версия {t.version} от {fmtDate(t.approved_at)}, по данным {kafe(t.points)}
          {tab === 'pending' && r.points > (r.decided_points || 0) && r.decided_points ? ` — с тех пор прислали ещё ${r.points - r.decided_points}` : ''}
        </div>
      )}
      {r.status === 'rejected' && r.decided_at && <div className="plate warn">отклонено {fmtDate(r.decided_at)}</div>}

      <label>Раздел
        <Suggest value={d.section} onChange={v => setD(x => ({ ...x, section: v }))} options={TC_SECTIONS} placeholder="Горячее, Супы…" />
      </label>
      <div className="row" style={{ flexWrap: 'nowrap' }}>
        <label style={{ flex: 1 }}>{prep ? `Выход, ${r.out_unit || 'г'}` : 'Выход, г'}
          <input value={d.out_qty} onChange={set('out_qty')} inputMode="decimal" readOnly={prep} />
        </label>
        {!prep && <label style={{ flex: 1 }}>Время, мин<input value={d.cook_min} onChange={set('cook_min')} inputMode="numeric" /></label>}
      </div>

      <table className="dense">
        <thead>
          <tr><th>Продукт</th><th style={{ width: 104 }}>{prep ? 'на выход' : 'на порцию'}</th><th style={{ width: 40 }} /></tr>
        </thead>
        <tbody>
          {d.lines.map((l, i) => (
            <tr key={l.key + l.unit} style={l.on ? undefined : { opacity: 0.45 }}>
              <td>
                <input value={l.product} onChange={e => setLine(i, { product: e.target.value })} aria-label="Продукт" disabled={!l.on} />
                {/* Разброс — под строкой: на телефоне отдельной колонке нет места */}
                <div className="muted2" style={{ fontSize: 12 }}>
                  {l.prep ? 'заготовка · ' : ''}у {l.points} из {kafe(r.points)} · {fmt(l.min)}–{fmt(l.max)} {l.unit}
                </div>
              </td>
              <td>
                <div className="row" style={{ flexWrap: 'nowrap', gap: 4 }}>
                  <input value={l.qty} onChange={e => setLine(i, { qty: e.target.value })} inputMode="decimal" aria-label={`Количество, ${l.unit}`} disabled={!l.on} />
                  <span className="muted2">{l.unit}</span>
                </div>
              </td>
              <td>
                <button className="ib sm" title={l.on ? 'Убрать строку' : 'Вернуть строку'} aria-label={l.on ? 'Убрать строку' : 'Вернуть строку'}
                  onClick={() => setLine(i, { on: !l.on })}>{l.on ? Icon.x : Icon.plus}</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="row" style={{ flexWrap: 'nowrap', gap: 6 }}>
        <button className="pill pri grow big" disabled={busy} onClick={approve}>{Icon.check}{t ? 'Одобрить новую версию' : 'Одобрить'}</button>
        {tab === 'pending' && <button className="pill big bad" disabled={busy} onClick={reject}>Отклонить</button>}
        {/* У одобренной «Отклонить» не убрало бы её с касс — здесь только снятие */}
        {tab === 'approved' && <button className="pill big bad" disabled={busy} onClick={withdraw}>Снять с касс</button>}
      </div>
    </div>
  )
}
