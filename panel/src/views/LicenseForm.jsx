// Одна форма на выпуск лицензии и на одобрение заявки. Раньше одобрение
// спрашивало только имя и срок: после него у клиента не было ни цены, ни
// телефона, и «Ожидается за 30 дней» в сводке врало, а звонить было некуда.
import { useState } from 'react'
import { fmtDate, money, plural } from '../api'
import { Seg } from '../ui'

// Обычная подписка. Меняется руками, если у клиента своя цена.
export const DEFAULT_PRICE = 8000

const TERM_LABEL = { 30: '30 дней', 90: '90 дней', 365: '1 год' }

/**
 * submit(values) — values: {customer, contact, days, terminals, price, notes};
 * days = 0 — бессрочная (воркер ставит expires_at = null).
 * verb — «Выпустить» или «Одобрить»: итог пишется прямо на главной кнопке.
 */
export default function LicenseForm({ pre, verb, busy, submit, note }) {
  const [f, setF] = useState({
    customer: pre?.customer || '', contact: pre?.contact || '',
    terminals: 1, notes: '', price: DEFAULT_PRICE,
  })
  // Срок — сегментами, а не числом в поле. Бессрочная — ОСОЗНАННЫЙ выбор
  // отдельным сегментом: раньше Number('') давало 0, и стёртое поле молча
  // выдавало вечную лицензию.
  const [term, setTerm] = useState(30)          // 30 | 90 | 365 | 'forever' | 'custom'
  const [custom, setCustom] = useState('')
  const [withNote, setWithNote] = useState(false)
  const set = (k) => (e) => setF(v => ({ ...v, [k]: e.target.value }))

  const forever = term === 'forever'
  const days = forever ? 0 : term === 'custom' ? Number(custom) || 0 : term
  const daysOk = forever || days > 0
  const until = days > 0 ? fmtDate(new Date(Date.now() + days * 86400000)) : null
  const termText = TERM_LABEL[days] || `${days} ${plural(days, ['день', 'дня', 'дней'])}`
  const price = f.price === '' ? null : Number(f.price)
  const terms = Math.max(1, Number(f.terminals) || 1)

  const go = () => submit({
    customer: f.customer.trim(), contact: f.contact.trim(), days, terminals: terms,
    price, notes: f.notes.trim(),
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
        <Seg label="Срок" value={term} onChange={setTerm} opts={[
          [30, '30 дн'], [90, '90 дн'], [365, '1 год'], ['forever', 'Бессрочно', 'forever'],
        ]} />
      </label>
      {term === 'custom'
        ? <label>Дней<input type="number" min="1" value={custom} onChange={e => setCustom(e.target.value)} autoFocus /></label>
        : !forever && <button type="button" className="linkbtn" style={{ fontSize: 13, alignSelf: 'flex-start' }}
            onClick={() => setTerm('custom')}>другой срок…</button>}
      <div className="row" style={{ alignItems: 'flex-end', flexWrap: 'nowrap' }}>
        {/* Цена одного продления: договариваются о ней ровно сейчас, а через
            неделю уже не вспомнить. */}
        <label style={{ flex: 1, minWidth: 0 }}>{forever ? 'Цена, ₸' : `Цена за ${termText}, ₸`}
          <input type="number" min="0" value={f.price} onChange={set('price')} inputMode="numeric" />
        </label>
        <label style={{ flex: '0 0 auto' }}>Терминалов
          <div className="stepper">
            <button type="button" aria-label="Меньше" onClick={() => setF(v => ({ ...v, terminals: Math.max(1, terms - 1) }))}>−</button>
            <b>{terms}</b>
            <button type="button" aria-label="Больше" onClick={() => setF(v => ({ ...v, terminals: terms + 1 }))}>+</button>
          </div>
        </label>
      </div>
      {withNote
        ? <label>Заметка<input value={f.notes} onChange={set('notes')} placeholder="необязательно" autoFocus /></label>
        : <button type="button" className="linkbtn" style={{ alignSelf: 'flex-start' }} onClick={() => setWithNote(true)}>+ Заметка</button>}
      <button className="bigbtn" disabled={busy || !f.customer.trim() || !daysOk} onClick={go}>
        {busy ? 'Секунду…' : forever ? `${verb} бессрочную` : `${verb}${until ? ' до ' + until : ''}`}
        {!busy && daysOk && <small>
          {price ? `${money(price)}${forever ? '' : ' за ' + termText}` : 'без цены'}
          {' · '}{terms} {plural(terms, ['терминал', 'терминала', 'терминалов'])}
        </small>}
      </button>
    </>
  )
}
