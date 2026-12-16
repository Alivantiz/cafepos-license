// Расход Claude API — блок на «Сводке». Деньги здесь не панели и не клиентов:
// это счёт вендора у Anthropic, на котором живёт распознавание накладных.
// Кончатся — у всех магазинов встанет приёмка по фото, поэтому блок рядом с
// остальными «моими деньгами», а не в окне модели.
//
// Цифры считает облачная функция claude-usage (админский ключ Anthropic — только
// у неё). Остатка у Anthropic в API нет: вендор вписывает, сколько стало на
// счёте после пополнения и когда, функция вычитает расход с этого дня.
// Мало (ниже порога или хватит меньше чем на неделю) — push на телефон раз в
// сутки, его шлёт push-notify.
import { useEffect, useState } from 'react'
import { api, useApi } from '../api'
import { toast } from '../ui'

export const usd = (n) => (n == null || !Number.isFinite(Number(n)) ? '—' : '$' + Number(n).toFixed(2))
const dm = (iso) => (iso ? iso.slice(8, 10) + '.' + iso.slice(5, 7) : '')

/** Подпись под остатком: на сколько хватит или почему тревога. */
export function leftText(b) {
  if (!b) return 'впишите пополнение ниже'
  if (b.remaining_usd <= 0) return 'исчерпан — распознавание встанет'
  if (b.days_left == null) return 'расхода за неделю не было'
  const d = Math.floor(b.days_left)
  return d < 1 ? 'хватит меньше чем на сутки' : `хватит примерно на ${d} дн`
}

/** Поля формы → то, что принимает функция. null — заполнено не до конца. */
export function budgetFromForm(f) {
  const topup = Number(String(f?.topup ?? '').replace(',', '.'))
  const thr = String(f?.thr ?? '').trim() === '' ? undefined : Number(String(f.thr).replace(',', '.'))
  if (!(topup > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(f?.at ?? '')) return null
  return { topup_usd: topup, topup_at: f.at, ...(thr === undefined ? {} : { threshold_usd: thr }) }
}

const formOf = (b) => ({
  topup: b ? String(b.topup_usd) : '',
  at: b?.topup_at ?? new Date().toISOString().slice(0, 10),
  thr: b ? String(b.threshold_usd) : '10',
})

/** Простая полоса по дням: высота — доля от самого дорогого дня. */
function Bars({ days }) {
  if (!days?.length) return null
  const max = Math.max(...days.map(x => x.usd), 0.01)
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: 48, marginTop: 12 }}
        role="img" aria-label={`Расход по дням, максимум ${usd(max)}`}>
        {days.map(x => (
          <div key={x.day} title={`${dm(x.day)}: ${usd(x.usd)}`}
            style={{ flex: 1, height: `${Math.max(3, (x.usd / max) * 100)}%`, background: 'var(--accent)',
              opacity: x.usd > 0 ? 0.85 : 0.2, borderRadius: 2 }} />
        ))}
      </div>
      <div className="row" style={{ justifyContent: 'space-between', marginTop: 6, flexWrap: 'nowrap' }}>
        <span className="muted2">{dm(days[0].day)}</span>
        <span className="muted2" style={{ textAlign: 'right' }}>по {dm(days[days.length - 1].day)} · макс. {usd(max)} в день</span>
      </div>
    </>
  )
}

/**
 * Остаток по дням: от даты пополнения (или 30 последних дней) по вчера, дальше
 * пунктиром — прогноз при среднем расходе до нуля, линия порога. Считается
 * назад от сегодняшнего остатка: остаток дня = остаток сейчас + всё, что
 * потрачено после этого дня. Тап — дата и сумма на тот день.
 */
export function balanceSeries(days, budget, balance, horizon = 30) {
  if (!budget || !balance || !days?.length) return null
  const since = budget.topup_at
  const tail = days.filter(x => x.day >= since).slice(-horizon)
  if (!tail.length) return null
  const pts = []
  let after = 0
  for (let i = tail.length - 1; i >= 0; i--) {
    pts.unshift({ day: tail[i].day, usd: balance.remaining_usd + after })
    after += tail[i].usd
  }
  // Начало — день пополнения: ещё ничего не потрачено
  if (tail[0].day === since) pts.unshift({ day: since, usd: balance.remaining_usd + after, start: true })
  const avg = balance.avg_daily_usd || 0
  const left = Math.max(0, balance.remaining_usd)
  const ahead = avg > 0 ? Math.min(60, Math.ceil(left / avg)) : 0
  return { pts, ahead, avg }
}

function BalanceChart({ days, budget, balance }) {
  const [pick, setPick] = useState(null)
  const s = balanceSeries(days, budget, balance)
  if (!s) return null
  const W = 300, H = 96, P = 4
  const n = s.pts.length + s.ahead
  const top = Math.max(budget.topup_usd, ...s.pts.map(p => p.usd), budget.threshold_usd) || 1
  const x = (i) => P + (n > 1 ? (i / (n - 1)) * (W - 2 * P) : 0)
  const y = (v) => P + (1 - Math.max(0, v) / top) * (H - 2 * P)
  const line = s.pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.usd).toFixed(1)}`).join(' ')
  const last = s.pts.length - 1
  const endV = s.pts[last].usd
  const fx = x(last + s.ahead), fy = y(Math.max(0, endV - s.avg * s.ahead))
  const zeroDay = s.avg > 0 && endV > 0
    ? new Date(Date.parse(s.pts[last].day + 'T00:00:00Z') + Math.ceil(endV / s.avg) * 86400000).toISOString().slice(0, 10) : null
  const onPick = (e) => {
    const r = e.currentTarget.getBoundingClientRect()
    const rel = ((e.clientX - r.left) / r.width) * W
    const i = Math.round(((rel - P) / (W - 2 * P)) * (n - 1))
    setPick(Math.max(0, Math.min(last, i)))
  }
  const sel = pick != null ? s.pts[pick] : null
  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 110, marginTop: 12, touchAction: 'none', cursor: 'crosshair' }}
        onPointerDown={onPick} onPointerMove={(e) => e.buttons && onPick(e)}
        role="img" aria-label={`Остаток ${usd(endV)}${zeroDay ? `, кончится около ${dm(zeroDay)}` : ''}`}>
        <line x1={P} x2={W - P} y1={y(budget.threshold_usd)} y2={y(budget.threshold_usd)}
          stroke="var(--bad)" strokeDasharray="2 3" strokeWidth="1" opacity="0.6" />
        <path d={line} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinejoin="round" />
        {s.ahead > 0 && <line x1={x(last)} y1={y(endV)} x2={fx} y2={fy} stroke="var(--accent)" strokeWidth="1.5" strokeDasharray="4 4" opacity="0.6" />}
        <circle cx={x(last)} cy={y(endV)} r="3" fill="var(--accent)" />
        {sel && <>
          <line x1={x(pick)} x2={x(pick)} y1={P} y2={H - P} stroke="var(--muted, #999)" strokeWidth="0.8" />
          <circle cx={x(pick)} cy={y(sel.usd)} r="3.5" fill="var(--accent)" stroke="#fff" strokeWidth="1" />
        </>}
      </svg>
      <div className="row" style={{ justifyContent: 'space-between', marginTop: 4, flexWrap: 'nowrap', gap: 8 }}>
        <span className="muted2">{sel ? `${dm(sel.day)}${sel.start ? ' (пополнение)' : ''}: ${usd(sel.usd)}` : `${dm(s.pts[0].day)}: ${usd(s.pts[0].usd)}`}</span>
        <span className="muted2" style={{ textAlign: 'right' }}>
          {zeroDay ? `кончится около ${dm(zeroDay)}` : 'расхода нет'} · <span style={{ color: 'var(--bad)' }}>- - порог {usd(budget.threshold_usd)}</span>
        </span>
      </div>
    </>
  )
}

function Split({ title, rows }) {
  if (!rows?.length) return null
  return (
    <div style={{ marginTop: 10 }}>
      <div className="muted2">{title}</div>
      {rows.slice(0, 5).map(r => (
        <div key={r.name} className="row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap', gap: 8 }}>
          <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name}</span>
          <b style={{ fontVariantNumeric: 'tabular-nums' }}>{usd(r.usd)}</b>
        </div>
      ))}
    </div>
  )
}

export default function ClaudeUsage() {
  const q = useApi('claude/usage')
  const [fresh, setFresh] = useState(null)   // ответ на «Сохранить» — второй раз в Anthropic не ходим
  const d = fresh ?? q.data
  const [form, setForm] = useState(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (d && !form) setForm(formOf(d.budget)) }, [d, form])

  const save = async () => {
    const b = budgetFromForm(form)
    if (!b) { toast.err('Пополнение — сумма больше нуля и дата'); return }
    setBusy(true)
    try {
      const r = await api('claude/usage', { save: b })
      setFresh(r)
      setForm(formOf(r.budget))
      toast.ok('Сохранено')
    } catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }

  const b = d?.balance
  const set = (k) => (e) => setForm(f => ({ ...f, [k]: e.target.value }))
  return (
    <div className="card" style={{ padding: '12px 14px', marginTop: 10 }}>
      <div className="row" style={{ marginBottom: 8 }}>
        <b style={{ fontSize: 15 }}>Расход Claude API</b>
        <span className="muted2 spacer">{d?.through ? `по ${dm(d.through)} включительно` : ''}</span>
      </div>

      {q.error && !d && <div style={{ color: 'var(--bad)' }}>{q.error}</div>}
      {!d && !q.error && <div className="empty">Загрузка…</div>}
      {d?.error && <div style={{ color: 'var(--bad)', marginBottom: 8 }}>{d.error}</div>}

      {d?.ok && (
        <>
          <div className="stats">
            <div>
              <div className="l">За месяц</div>
              <div className="n">{usd(d.month.usd)}</div>
              <div className="h">прошлый — {usd(d.prev_month.usd)}</div>
            </div>
            <div>
              <div className="l">Вчера</div>
              <div className="n">{usd(d.yesterday_usd)}</div>
              <div className="h">в среднем {usd(d.avg_daily_usd)} в день</div>
            </div>
            <div>
              <div className="l">Остаток</div>
              <div className="n" style={b?.low ? { color: 'var(--bad)' } : undefined}>{b ? usd(b.remaining_usd) : '—'}</div>
              <div className="h" style={b?.low ? { color: 'var(--bad)' } : undefined}>{leftText(b)}</div>
            </div>
            <div>
              <div className="l">С пополнения</div>
              <div className="n">{b ? usd(b.spent_since_usd) : '—'}</div>
              <div className="h">{d.budget ? `с ${dm(d.budget.topup_at)}, порог ${usd(d.budget.threshold_usd)}` : 'пополнение не вписано'}</div>
            </div>
          </div>
          {b?.clamped && (
            <div className="muted2" style={{ color: 'var(--warn)', marginTop: 6 }}>
              Пополнение старше истории Anthropic (год, не раньше 2026) — расход посчитан не весь. Впишите свежее.
            </div>
          )}
          {/* С пополнением — линия остатка и прогноз (столбики расхода ничего не
              говорили о главном: сколько осталось и когда кончится) */}
          {d.budget && b ? <BalanceChart days={d.days} budget={d.budget} balance={b} /> : <Bars days={d.days.slice(-30)} />}
          <Split title="По моделям, этот месяц" rows={d.month.by_model} />
          <Split title="По ключам API, этот месяц" rows={d.month.by_key} />
          <div className="muted2" style={{ marginTop: 8 }}>Anthropic отдаёт расход с задержкой до суток — «вчера» утром бывает неполным.</div>
        </>
      )}

      {form && (
        <div style={{ marginTop: 12 }}>
          <div className="muted2" style={{ marginBottom: 6 }}>
            Пополнение — сколько стало на счёте после него (страница Billing в Console). Мало — push на телефон раз в сутки.
          </div>
          {/* Подписи над полями: подсказка внутри поля пропадает, как только в нём
              число, и на телефоне было не понять, что куда (16.12.2026) */}
          <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
            <label style={{ flex: '1 1 90px', minWidth: 0 }}>
              <div className="muted2" style={{ fontSize: 12, marginBottom: 2 }}>На счёте, $</div>
              <input value={form.topup} onChange={set('topup')} inputMode="decimal" placeholder="6"
                aria-label="На счёте, $" style={{ width: '100%' }} />
            </label>
            <label style={{ flex: '1 1 130px', minWidth: 0 }}>
              <div className="muted2" style={{ fontSize: 12, marginBottom: 2 }}>Дата</div>
              <input type="date" value={form.at} onChange={set('at')} aria-label="Дата пополнения" style={{ width: '100%' }} />
            </label>
            <label style={{ flex: '1 1 90px', minWidth: 0 }}>
              <div className="muted2" style={{ fontSize: 12, marginBottom: 2 }}>Напомнить, когда меньше, $</div>
              <input value={form.thr} onChange={set('thr')} inputMode="decimal" placeholder="2"
                aria-label="Напомнить, когда меньше, $" style={{ width: '100%' }} />
            </label>
          </div>
          {Number(form.thr) >= Number(form.topup) && Number(form.topup) > 0 && (
            <div className="muted2" style={{ color: 'var(--danger, #c0392b)', marginTop: 4 }}>
              Порог не меньше суммы на счёте — напоминание будет приходить каждый день
            </div>
          )}
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn sm pri" disabled={busy} onClick={save}>Сохранить</button>
          </div>
        </div>
      )}
    </div>
  )
}
