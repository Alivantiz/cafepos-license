// Расход Claude API — блок на «Сводке». Деньги здесь не панели и не клиентов:
// это счёт вендора у Anthropic, на котором живёт распознавание накладных.
// Кончатся — у всех магазинов встанет приёмка по фото, поэтому блок рядом с
// остальными «моими деньгами», а не в окне модели.
//
// Цифры считает облачная функция claude-usage (админский ключ Anthropic — только
// у неё). Остатка у Anthropic в API нет: вендор вписывает, сколько стало на
// счёте после пополнения и когда, функция вычитает расход с этого дня.
// Счетов два: запасной — как описано; основной (кредиты подписки, 100 $ в месяц)
// приходит полем main: остаток и дату обновления вендор вписывает один раз.
// Мало (ниже порога или хватит меньше чем на неделю) — push на телефон раз в
// сутки, его шлёт push-notify.
import { useEffect, useState } from 'react'
import { api, useApi, plural } from '../api'
import { toast, Icon, LoadState } from '../ui'

export const usd = (n) => (n == null || !Number.isFinite(Number(n)) ? '—' : '$' + Number(n).toFixed(2))
const dm = (iso) => (iso ? iso.slice(8, 10) + '.' + iso.slice(5, 7) : '')

const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']

const dayMonth = (iso) => { const t = new Date(iso); return `${t.getDate()} ${MONTHS[t.getMonth()]}` }

/**
 * На сколько накладных хватит остатка: «≈ 140». В накладных, а не в днях:
 * средний расход за неделю при редких накладных обещал деньги до 2058 года
 * (01.01.2027), а цена одной накладной почти не меняется. Две значащие цифры —
 * точнее мы не знаем (фото блюд и вопросы о продажах сюда не входят).
 */
export function invoicesLeft(left, per) {
  if (!(per > 0) || left == null) return null
  const n = Math.floor(Math.max(0, left) / per)
  const k = 10 ** Math.max(0, String(n).length - 2)
  return Math.floor(n / k) * k
}
const num = (n) => n.toLocaleString('ru-RU')
const inv = (n) => `${num(n)} ${plural(n, ['накладная', 'накладные', 'накладных'])}`
const cents = (per) => { const c = Math.max(1, Math.round(per * 100)); return `по ${c} ${plural(c, ['центу', 'цента', 'центов'])}` }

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
  // Два счёта — две стороны одной карточки (решение владельца 25.12.2026): тап
  // переворачивает. Открыта та, с которой сейчас списывают: перешли на
  // запасной — это видно сразу, а не после переворота.
  const main = d?.main
  const [side, setSide] = useState(null)
  const back = !main || (side ?? (main.active === false ? 'back' : 'front')) === 'back'
  const flip = () => { setSide(back ? 'front' : 'back'); setEdit(false); setEditMain(null) }
  // Остаток основного ещё не вписан — поля открыты сразу, как у запасного
  const [editMain, setEditMain] = useState(null)
  const [mf, setMf] = useState({})
  const mLeft = mf.left ?? (main?.left_usd == null ? '' : main.left_usd.toFixed(2))
  const mRenews = mf.renews ?? main?.renews_at ?? ''
  const mainOpen = !!main && !main.error && !back && (editMain ?? main.left_usd == null)
  const saveMain = async () => {
    const left = mLeft === '' ? NaN : Number(String(mLeft).replace(',', '.'))
    if (!(left >= 0) || !/^\d{4}-\d{2}-\d{2}$/.test(mRenews)) { toast.err('Впишите остаток и дату обновления'); return }
    setBusy(true)
    try { setFresh(await api('claude/usage', { saveMain: { left_usd: left, renews_at: mRenews } })); setMf({}); setEditMain(null); toast.ok('Сохранено') }
    catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }
  const pen = () => {
    if (back) { setEdit(e => !e); return }
    setMf({}); setEditMain(!mainOpen)
  }
  const sums = (x) => (
    <div className="foot">
      день <b>{usd(x.avg_daily_usd)}</b><span className="sep">·</span>месяц <b>{usd(x.month.usd)}</b><span className="sep">·</span>вчера <b>{usd(x.yesterday_usd)}</b>
    </div>
  )
  const per = d?.invoice?.usd
  const spareLeft = invoicesLeft(b?.remaining_usd, per), mainLeft = invoicesLeft(main?.left_usd, per)
  const spare = d?.ok && (
    <>
      <div className="cells">
        <div className="cell">
          <div className="cell-l">На счёте</div>
          <div className={'cell-n' + low}>{b ? usd(b.remaining_usd) : '—'}</div>
          <div className="cell-c">{d.budget ? `с ${dm(d.budget.topup_at)}${d.through ? ' по ' + dm(d.through) : ''}` : '—'}</div>
        </div>
        <div className="cell">
          <div className="cell-l">Хватит на</div>
          <div className={'cell-n' + low}>{b && b.remaining_usd <= 0 ? 'кончилось' : spareLeft == null ? '—' : '≈ ' + num(spareLeft)}</div>
          <div className="cell-c">{b && b.remaining_usd <= 0 ? 'распознавание встанет' : spareLeft == null ? 'нет данных' : `${plural(spareLeft, ['накладную', 'накладные', 'накладных'])} ${cents(per)}`}</div>
        </div>
      </div>
      {sums(d)}
      {b?.clamped && (
        <div className="muted2" style={{ color: 'var(--amber)', padding: '0 16px 12px' }}>
          Пополнение старше истории Anthropic (год, не раньше 2026) — расход посчитан не весь. Впишите свежее.
        </div>
      )}
    </>
  )
  const renewIn = main?.renews_at ? Math.max(0, Math.ceil((new Date(main.renews_at) - Date.now()) / 86400000)) : null
  return (
    <section className="sect">
      <h2 className="sect-h">Claude API{main && <span className="which" key={back ? 'b' : 'f'}>{back ? 'запасной' : 'основной'}</span>}
        {(back || !main.error) && <button type="button" className="ib sm gray aside" aria-label="Вписать остаток" title="Вписать остаток" onClick={pen}>{Icon.pencil}</button>}
      </h2>
      <LoadState error={q.error} loading={q.loading} has={!!d} onRetry={q.reload} />
      {d?.error && <div className="card" style={{ color: 'var(--red)' }}>{d.error}</div>}
      {d?.ok && !main && <div className="list">{spare}</div>}
      {d?.ok && main && (
        <button type="button" className={'flip' + (back ? ' turned' : '')} onClick={flip}
          aria-label={back ? 'Запасной счёт. Показать основной' : 'Основной счёт. Показать запасной'}>
          <div className="flip-in">
            <div className="list face" aria-hidden={back}>
              <div className="cells">
                <div className="cell">
                  <div className="cell-l">Осталось</div>
                  <div className={'cell-n' + (main.active === false ? ' red' : '')}>{usd(main.left_usd)}</div>
                  <div className="cell-c">{main.active === false ? 'платит запасной' : main.error ? '—' : main.left_usd == null ? 'впишите остаток' : mainLeft ? `≈ ${inv(mainLeft)}` : `из ${usd(main.of_usd).replace('.00', '')}`}</div>
                </div>
                <div className="cell">
                  <div className="cell-l">Обновится</div>
                  <div className="cell-n">{main.renews_at ? dayMonth(main.renews_at) : '—'}</div>
                  <div className="cell-c">{renewIn == null ? '—' : `через ${renewIn} дн`}</div>
                </div>
              </div>
              {main.error ? <div className="foot" style={{ color: 'var(--red)' }}>Claude не отдал расход основного счёта</div> : sums(main)}
            </div>
            <div className="list face back" aria-hidden={!back}>{spare}</div>
          </div>
          <span className="dots" aria-hidden="true"><i className={back ? '' : 'on'} /><i className={back ? 'on' : ''} /></span>
        </button>
      )}
      {mainOpen && (
        <div className="list" style={{ marginTop: 8 }}><div className="foot" style={{ color: 'inherit', paddingTop: 12 }}>
          <div className="row" style={{ gap: 8, alignItems: 'flex-end', flexWrap: 'nowrap' }}>
            <label style={{ flex: '1 1 0', minWidth: 0 }}>
              <div className="muted2" style={{ marginBottom: 4 }}>Осталось сейчас $</div>
              <input value={mLeft} onChange={e => setMf(x => ({ ...x, left: e.target.value }))} inputMode="decimal" style={{ width: '100%' }} />
            </label>
            <label style={{ flex: '1.3 1 0', minWidth: 0, overflow: 'hidden' }}>
              <div className="muted2" style={{ marginBottom: 4 }}>Обновится</div>
              <input type="date" value={mRenews} onChange={e => setMf(x => ({ ...x, renews: e.target.value }))}
                style={{ width: '100%', minWidth: 0, maxWidth: '100%', boxSizing: 'border-box' }} />
            </label>
          </div>
          <button className="pill pri" style={{ marginTop: 12 }} disabled={busy} onClick={saveMain}>Сохранить</button>
        </div></div>
      )}
      {form && editing && (!main || back) && <div className="list" style={{ marginTop: 8 }}>
          <div className="foot" style={{ color: 'inherit', paddingTop: 12 }}>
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
      </div>}
    </section>
  )
}
