// Одна форма на выпуск лицензии и на одобрение заявки. Раньше одобрение
// спрашивало только имя и срок: после него у клиента не было ни цены, ни
// телефона, и «Ожидается за 30 дней» в сводке врало, а звонить было некуда.
import { useEffect, useState } from 'react'
import { fmtDate, money, plural, payInfo } from '../api'
import { Seg, MoneyInput, Icon, Switch } from '../ui'

const TERM_LABEL = { 30: '30 дней', 90: '90 дней', 365: '1 год' }

/**
 * submit(values) — values: {customer, contact, days, terminals, price, notes}.
 * verb — «Выпустить» или «Одобрить»: итог пишется прямо на главной кнопке.
 */
export default function LicenseForm({ pre, verb, busy, submit, note }) {
  const [f, setF] = useState({
    customer: pre?.customer || '', contact: pre?.contact || '',
    terminals: 1, notes: '',
  })
  // Срок — сегментами, а не числом в поле. Бессрочных не выдаём (решение
  // владельца 25.12.2026): пустое «Дней» — это не ноль, кнопка не нажимается.
  const [term, setTerm] = useState(30)          // 30 | 90 | 365 | 'custom'
  const [custom, setCustom] = useState('')
  const [withNote, setWithNote] = useState(false)
  // Первая оплата раньше не записывалась нигде, и «Получено» было меньше, чем
  // пришло. Сама не включается: деньги отмечает человек, который их видел.
  const [paid, setPaid] = useState(false)
  // Цена — из «Оплаты лицензии», той же, что видит клиент на кассе: число в
  // коде разошлось с ней молча. Она за месяц, поэтому сама подставляется
  // только в месячный срок: «8 000 за 1 год» выпускали, не заметив. null —
  // руками не трогали.
  const [base, setBase] = useState(null)
  const [typed, setTyped] = useState(null)
  // Цену подставили подсказкой «12 × …» — она живёт, пока стоит тот же срок:
  // иначе 144 000 за год уезжали в месячную лицензию. Набранную руками не трогаем.
  const [hinted, setHinted] = useState(false)
  const pickTerm = (v) => { setTerm(v); if (hinted) { setTyped(null); setHinted(false) } }
  useEffect(() => { payInfo().then(d => setBase(d?.price || null)).catch(() => {}) }, [])
  const set = (k) => (e) => setF(v => ({ ...v, [k]: e.target.value }))

  const days = term === 'custom' ? Number(custom) || 0 : term
  const until = days > 0 ? fmtDate(new Date(Date.now() + days * 86400000)) : null
  const termText = TERM_LABEL[days] || `${days} ${plural(days, ['день', 'дня', 'дней'])}`
  const shown = typed ?? (term === 30 && base ? String(base) : '')
  const price = shown === '' ? null : Number(shown)
  const months = { 90: 3, 365: 12 }[term]
  const terms = Math.max(1, Number(f.terminals) || 1)

  const go = () => submit({
    customer: f.customer.trim(), contact: f.contact.trim(), days, terminals: terms,
    price, notes: f.notes.trim(), paid: paid && price > 0,
  })

  return (
    <>
      {note && <div className="muted2">{note}</div>}
      <label>Клиент<input value={f.customer} onChange={set('customer')} autoFocus={!f.customer}
        placeholder="Как назвать в списке" /></label>
      {/* Телефон спрашиваем сразу: потом, когда касса замолчит и надо будет
          звонить, искать его будет негде. */}
      <label>Телефон — для звонка<input value={f.contact} onChange={set('contact')} placeholder="+7…" inputMode="tel" /></label>
      <label>Срок
        <Seg label="Срок" value={term} onChange={pickTerm} opts={[
          [30, '30 дн'], [90, '90 дн'], [365, '1 год'], ['custom', 'Другой'],
        ]} />
      </label>
      {term === 'custom' && (
        <label>Дней<input type="number" min="1" value={custom} onChange={e => setCustom(e.target.value)} autoFocus /></label>
      )}
      <div className="row" style={{ alignItems: 'flex-end', flexWrap: 'nowrap' }}>
        {/* Цена одного продления: договариваются о ней ровно сейчас, а через
            неделю уже не вспомнить. */}
        <label style={{ flex: 1, minWidth: 0 }}>{!days ? 'Цена' : `Цена за ${termText}`}
          <MoneyInput value={shown} onChange={v => { setTyped(v); setHinted(false) }} placeholder="укажите" />
        </label>
        <label style={{ flex: '0 0 auto' }}>Терминалов
          <div className="stepper">
            <button type="button" aria-label="Меньше" onClick={() => setF(v => ({ ...v, terminals: Math.max(1, terms - 1) }))}>{Icon.minus}</button>
            <b>{terms}</b>
            <button type="button" aria-label="Больше" onClick={() => setF(v => ({ ...v, terminals: terms + 1 }))}>{Icon.plus}</button>
          </div>
        </label>
      </div>
      {months && base && price !== base * months && (
        <button type="button" className="linkbtn" style={{ alignSelf: 'flex-start', fontSize: 15 }} onClick={() => { setTyped(String(base * months)); setHinted(true) }}>
          {months} × {money(base)} = {money(base * months)}</button>
      )}
      {price > 0 && (
        <div className="paidrow"><span>Оплата получена</span><Switch on={paid} onChange={setPaid} label="Оплата получена" /></div>
      )}
      {withNote
        ? <label>Заметка<input value={f.notes} onChange={set('notes')} placeholder="необязательно" autoFocus /></label>
        : <button type="button" className="linkbtn" style={{ alignSelf: 'flex-start' }} onClick={() => setWithNote(true)}>+ Заметка</button>}
      <button className="bigbtn" disabled={busy || !f.customer.trim() || days <= 0} onClick={go}>
        {busy ? 'Секунду…' : `${verb}${until ? ' до ' + until : ''}`}
        {!busy && days > 0 && <small>
          {price ? `${money(price)} за ${termText}${paid ? ', оплачено' : ''}` : 'цена не указана'}
          {' · '}{terms} {plural(terms, ['терминал', 'терминала', 'терминалов'])}
        </small>}
      </button>
    </>
  )
}
