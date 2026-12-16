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

const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']
const HERO = { flex: 1, minWidth: 0, background: 'var(--panel2)', borderRadius: 12, padding: '12px 14px' }
const BIG = { fontSize: 34, fontWeight: 700, lineHeight: 1.15, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }
const NUM = { color: 'var(--fg)', fontVariantNumeric: 'tabular-nums' }

/** До какого числа хватит при среднем расходе: «24 янв». now — для тестов. */
export function untilDate(b, now = Date.now()) {
  if (!b) return '—'
  if (b.remaining_usd <= 0) return 'кончилось'
  if (b.days_left == null) return '—'
  const t = new Date(now + Math.floor(b.days_left) * 86400000)
  return `${t.getDate()} ${MONTHS[t.getMonth()]}`
}
export function untilSub(b) {
  if (!b) return 'нет пополнения'
  if (b.remaining_usd <= 0) return 'распознавание встанет'
  if (b.days_left == null) return 'расхода за неделю не было'
  const d = Math.floor(b.days_left)
  return d < 1 ? 'меньше суток' : `≈ ${d} дн`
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

export default function ClaudeUsage() {
  const q = useApi('claude/usage')
  const [fresh, setFresh] = useState(null)   // ответ на «Сохранить» — второй раз в Anthropic не ходим
  const d = fresh ?? q.data
  const [form, setForm] = useState(null)
  const [busy, setBusy] = useState(false)
  const [edit, setEdit] = useState(false)
  useEffect(() => { if (d && !form) setForm(formOf(d.budget)) }, [d, form])

  const save = async () => {
    const b = budgetFromForm(form)
    if (!b) { toast.err('Пополнение — сумма больше нуля и дата'); return }
    setBusy(true)
    try {
      const r = await api('claude/usage', { save: b })
      setFresh(r)
      setForm(formOf(r.budget))
      setEdit(false)
      toast.ok('Сохранено')
    } catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }

  // Пополнение ещё не вписано — считать нечего, поля открыты сразу
  const editing = edit || (!!d && !d.budget)
  const b = d?.balance
  const set = (k) => (e) => setForm(f => ({ ...f, [k]: e.target.value }))
  return (
    <div className="card" style={{ padding: '12px 14px', marginTop: 10 }}>
      <div className="row" style={{ marginBottom: 8 }}>
        <b style={{ fontSize: 15 }}>Claude API</b>
        <span className="muted2 spacer">{d?.through ? `по ${dm(d.through)}` : ''}</span>
      </div>

      {q.error && !d && <div style={{ color: 'var(--bad)' }}>{q.error}</div>}
      {!d && !q.error && <div className="empty">Загрузка…</div>}
      {d?.error && <div style={{ color: 'var(--bad)', marginBottom: 8 }}>{d.error}</div>}

      {d?.ok && (
        <>
          {/* Две крупные цифры — всё, что нужно знать про счёт: сколько на нём и
              до какого числа хватит. Графики и разбивку по моделям убрали: ключ
              один, модель почти одна, а столбики ничего не добавляли к тексту
              (решение владельца 16.12.2026) */}
          <div style={{ display: 'flex', gap: 10 }}>
            {/* Правка — тапом по карточке, без пояснений: панелью пользуется
                только вендор (решение владельца 16.12.2026) */}
            <button type="button" onClick={() => setEdit(e => !e)} aria-expanded={editing}
              style={{ ...HERO, position: 'relative', textAlign: 'left', border: 0, font: 'inherit', color: 'inherit', cursor: 'pointer',
                outline: editing ? '2px solid var(--accent)' : 'none' }}>
              <span aria-hidden style={{ position: 'absolute', top: 10, right: 12, color: editing ? 'var(--accent)' : 'var(--mut2)' }}>✎</span>
              <div className="muted" style={{ fontSize: 13 }}>На счёте</div>
              <div style={{ ...BIG, ...(b?.low ? { color: 'var(--bad)' } : {}) }}>{b ? usd(b.remaining_usd) : '—'}</div>
              <div className="muted2" style={{ fontSize: 13 }}>{d.budget ? `с ${dm(d.budget.topup_at)}` : '—'}</div>
            </button>
            <div style={HERO}>
              <div className="muted" style={{ fontSize: 13 }}>Хватит до</div>
              <div style={{ ...BIG, ...(b?.low ? { color: 'var(--bad)' } : {}) }}>{untilDate(b)}</div>
              <div className="muted2" style={{ fontSize: 13 }}>{untilSub(b)}</div>
            </div>
          </div>
          <div className="row" style={{ justifyContent: 'space-between', marginTop: 12, flexWrap: 'wrap', gap: 6 }}>
            <span className="muted">день <b style={NUM}>{usd(d.avg_daily_usd)}</b></span>
            <span className="muted">месяц <b style={NUM}>{usd(d.month.usd)}</b></span>
            <span className="muted">вчера <b style={NUM}>{usd(d.yesterday_usd)}</b></span>
          </div>
          {b?.clamped && (
            <div className="muted2" style={{ color: 'var(--warn)', marginTop: 6 }}>
              Пополнение старше истории Anthropic (год, не раньше 2026) — расход посчитан не весь. Впишите свежее.
            </div>
          )}
        </>
      )}

      {form && editing && (
        <div style={{ marginTop: 12 }}>
          <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
            <label style={{ flex: '1 1 90px', minWidth: 0 }}>
              <div className="muted2" style={{ fontSize: 12, marginBottom: 2 }}>Сумма $</div>
              <input value={form.topup} onChange={set('topup')} inputMode="decimal" placeholder="6"
                aria-label="Сумма $" style={{ width: '100%' }} />
            </label>
            <label style={{ flex: '1 1 130px', minWidth: 0, overflow: 'hidden' }}>
              <div className="muted2" style={{ fontSize: 12, marginBottom: 2 }}>Дата</div>
              {/* iOS рисует поле даты шире колонки и оно налезало на соседнее */}
              <input type="date" value={form.at} onChange={set('at')} aria-label="Дата пополнения"
                style={{ width: '100%', minWidth: 0, maxWidth: '100%', boxSizing: 'border-box' }} />
            </label>
            <label style={{ flex: '1 1 90px', minWidth: 0 }}>
              <div className="muted2" style={{ fontSize: 12, marginBottom: 2 }}>Порог $</div>
              <input value={form.thr} onChange={set('thr')} inputMode="decimal" placeholder="2"
                aria-label="Порог $" style={{ width: '100%' }} />
            </label>
          </div>
          {Number(form.thr) >= Number(form.topup) && Number(form.topup) > 0 && (
            <div className="muted2" style={{ color: 'var(--danger, #c0392b)', marginTop: 4 }}>
              Порог выше суммы — push каждый день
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
