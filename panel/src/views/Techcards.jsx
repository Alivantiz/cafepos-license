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
import { toast, confirmDialog, Suggest, Icon } from '../ui'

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

const cap = (s) => { const t = String(s || '').trim(); return t ? t[0].toUpperCase() + t.slice(1) : t }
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
      b: l.b || '', unit: l.unit, prep: !!l.prep,
      points: l.points, b_points: l.b_points, on: true,
    })),
  }
}

/** «обычно 60–100 г · у 3 из 5 кафе» — что под строкой продукта; продукт есть не у всех, но у большего числа — дописываем. */
export function lineNote(l, points) {
  const b = bucketText(l.b, l.unit)
  return [
    l.prep ? 'заготовка' : '',
    b ? `обычно ${b} · у ${l.b_points ?? l.points} из ${kafe(points)}` : '',
    l.points < points && l.points > (l.b_points ?? l.points) ? `продукт есть у ${l.points}` : '',
  ].filter(Boolean).join(' · ')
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
        Общие техкарты кафе: блюдо попадает сюда, когда его прислали 3 и больше кафе. Продукт — если он есть хотя бы у половины из них, количество — сколько примерно кладут чаще всего. Граммов кафе не присылают: на кассе их впишут свои.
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

export function TechcardCard({ r, tab, onDone }) {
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
      {prep ? (
        <div className="muted2">состав — на {r.out_unit === 'шт' ? '1 шт' : `1000 ${r.out_unit || 'г'}`} выхода</div>
      ) : (
        <div className="row" style={{ flexWrap: 'nowrap' }}>
          <label style={{ flex: 1 }}>Выход порции
            <select value={d.out_b} onChange={set('out_b')} aria-label="Выход порции">
              <option value="">—</option>
              {TC_BUCKETS['г'].map(b => <option key={b} value={b}>{bucketText(b, 'г')}</option>)}
            </select>
          </label>
          <label style={{ flex: 1 }}>Время, мин<input value={d.cook_min} onChange={set('cook_min')} inputMode="numeric" /></label>
        </div>
      )}

      <table className="dense">
        <thead>
          <tr><th>Продукт</th><th style={{ width: 120 }}>{prep ? 'на выход, примерно' : 'на порцию, примерно'}</th><th style={{ width: 40 }} /></tr>
        </thead>
        <tbody>
          {d.lines.map((l, i) => (
            <tr key={l.key + l.unit} style={l.on ? undefined : { opacity: 0.45 }}>
              <td>
                <input value={l.product} onChange={e => setLine(i, { product: e.target.value })} aria-label="Продукт" disabled={!l.on} />
                {/* Что прислали кафе — под строкой: на телефоне отдельной колонке нет места */}
                <div className="muted2" style={{ fontSize: 12 }}>{lineNote(l, r.points)}</div>
              </td>
              <td>
                <select value={l.b} onChange={e => setLine(i, { b: e.target.value })} aria-label={`Сколько примерно, ${l.unit}`} disabled={!l.on}>
                  {!l.b && <option value="">—</option>}
                  {(TC_BUCKETS[l.unit] || []).map(b => <option key={b} value={b}>{bucketText(b, l.unit)}</option>)}
                </select>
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
