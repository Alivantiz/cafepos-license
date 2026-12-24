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
import { toast, Icon, LoadState } from '../ui'

export const usd = (n) => (n == null || !Number.isFinite(Number(n)) ? '—' : '$' + Number(n).toFixed(2))
const dm = (iso) => (iso ? iso.slice(8, 10) + '.' + iso.slice(5, 7) : '')

const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']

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
  const low = b?.low ? ' red' : ''
  return (
    <section className="sect">
      {/* Счетов у вендора два; здесь — запасной. По основному цифр у панели
          нет, поэтому не показываем ноль, а даём ссылку в кабинет. */}
      <h2 className="sect-h">Claude API · запасной счёт</h2>
      <LoadState error={q.error} loading={q.loading} has={!!d} onRetry={q.reload} />
      <div className="list">
        {d?.error && <div className="card" style={{ color: 'var(--red)' }}>{d.error}</div>}

        {d?.ok && (
          <>
            {/* Две крупные цифры — всё, что нужно знать про счёт: сколько на нём и
                до какого числа хватит. Графики и разбивку по моделям убрали: ключ
                один, модель почти одна, а столбики ничего не добавляли к тексту
                (решение владельца 16.12.2026) */}
            <div className="cells">
              {/* Правка — тапом по «На счёте», без пояснений: панелью пользуется
                  только вендор (решение владельца 16.12.2026) */}
              <button type="button" className="cell" onClick={() => setEdit(e => !e)} aria-expanded={editing}>
                <div className="cell-l">На счёте<span aria-hidden className="pen" style={{ display: 'inline-flex', marginLeft: 3 }}>{Icon.pencil}</span></div>
                <div className={'cell-n' + low}>{b ? usd(b.remaining_usd) : '—'}</div>
                <div className="cell-c">{d.budget ? `с ${dm(d.budget.topup_at)}${d.through ? ' по ' + dm(d.through) : ''}` : '—'}</div>
              </button>
              <div className="cell">
                <div className="cell-l">Хватит до</div>
                <div className={'cell-n' + low}>{untilDate(b)}</div>
                <div className="cell-c">{untilSub(b)}</div>
              </div>
            </div>
            <div className="foot">
              день <b>{usd(d.avg_daily_usd)}</b><span className="sep">·</span>месяц <b>{usd(d.month.usd)}</b><span className="sep">·</span>вчера <b>{usd(d.yesterday_usd)}</b>
            </div>
            {b?.clamped && (
              <div className="muted2" style={{ color: 'var(--amber)', padding: '0 16px 12px' }}>
                Пополнение старше истории Anthropic (год, не раньше 2026) — расход посчитан не весь. Впишите свежее.
              </div>
            )}
          </>
        )}

        {form && editing && (
          <div className="foot" style={{ color: 'inherit' }}>
            <div className="row" style={{ gap: 8, alignItems: 'flex-end', flexWrap: 'nowrap' }}>
              <label style={{ flex: '1 1 0', minWidth: 0 }}>
                <div className="muted2" style={{ marginBottom: 4 }}>Сумма $</div>
                <input value={form.topup} onChange={set('topup')} inputMode="decimal" placeholder="6"
                  aria-label="Сумма $" style={{ width: '100%' }} />
              </label>
              <label style={{ flex: '1.5 1 0', minWidth: 0, overflow: 'hidden' }}>
                <div className="muted2" style={{ marginBottom: 4 }}>Дата</div>
                {/* iOS рисует поле даты шире колонки и оно налезало на соседнее */}
                <input type="date" value={form.at} onChange={set('at')} aria-label="Дата пополнения"
                  style={{ width: '100%', minWidth: 0, maxWidth: '100%', boxSizing: 'border-box' }} />
              </label>
              <label style={{ flex: '1 1 0', minWidth: 0 }}>
                <div className="muted2" style={{ marginBottom: 4 }}>Порог $</div>
                <input value={form.thr} onChange={set('thr')} inputMode="decimal" placeholder="2"
                  aria-label="Порог $" style={{ width: '100%' }} />
              </label>
            </div>
            {Number(form.thr) >= Number(form.topup) && Number(form.topup) > 0 && (
              <div className="muted2" style={{ color: 'var(--red)', marginTop: 6 }}>
                Порог выше суммы — push каждый день
              </div>
            )}
            <button className="pill pri" style={{ marginTop: 12 }} disabled={busy} onClick={save}>Сохранить</button>
          </div>
        )}
        <a className="foot linkrow" href="https://platform.claude.com/usage" target="_blank" rel="noreferrer">
          основной счёт<span className="chev">{Icon.up}</span></a>
      </div>
    </section>
  )
}
