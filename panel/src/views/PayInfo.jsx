// «Оплата лицензии»: цена, Kaspi QR и контакты, которые касса показывает на
// экране активации. Раньше всё это было прошито в коде кассы — смена QR или
// цены означала новый релиз и месяцы старых реквизитов у тех, кто не обновился.
// Сохраняет панель (POST) — в mon_settings монитора и в vendor_settings облака
// лицензий. Кассы новых версий получают реквизиты от облака лицензий (ответ
// status/trial), старые — без пароля здесь же (GET /api/pay-info).
import { useEffect, useRef, useState } from 'react'
import QRCode from 'qrcode'
import { api, money, fmtDate, payInfo } from '../api'
import { toast, MoneyInput, LoadState } from '../ui'

// Что подставить, пока реквизиты ни разу не сохраняли: ровно то, что сейчас
// прошито в кассе, плюс QR владельца. Сохранить остаётся одной кнопкой.
const DEFAULTS = {
  price: 8000,
  kaspi_qr_url: 'https://qr.kaspi.kz/1117901981537202655411295603746268576476',
  holder: 'Руслан И.',
  phone: '77064060303',
  whatsapp: '',
  note: '',
}

const digits = (s) => String(s ?? '').replace(/\D/g, '')
export const prettyPhone = (s) => {
  const d = digits(s)
  return d.length === 11 ? `+7 ${d.slice(1, 4)} ${d.slice(4, 7)} ${d.slice(7, 9)} ${d.slice(9)}` : String(s ?? '')
}
const KASPI_RE = /^https:\/\/(?:qr|pay)\.kaspi\.kz\/\S+$/

// QR рисуем SVG-строкой, а не через canvas: так он одинаково работает и в
// браузере, и в тесте отрисовки.
function useQr(text) {
  const [src, setSrc] = useState(null)
  useEffect(() => {
    if (!text) { setSrc(null); return }
    let alive = true
    QRCode.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })
      .then(svg => { if (alive) setSrc('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)) })
      .catch(() => { if (alive) setSrc(null) })
    return () => { alive = false }
  }, [text])
  return src
}

export default function PayInfo({ dirty }) {
  const [f, setF] = useState(null)          // форма; null — ещё грузится
  const [saved, setSaved] = useState(null)  // что сейчас видят кассы (null — не задано)
  const [loadErr, setLoadErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  // Чем форма была при загрузке или сохранении; dirty (ref из App) — «есть что терять»
  const was = useRef(null)
  if (was.current == null && f) was.current = JSON.stringify(f)
  useEffect(() => { if (dirty) dirty.current = !!f && JSON.stringify(f) !== was.current })
  useEffect(() => () => { if (dirty) dirty.current = false }, [dirty])

  // Не прочитали сохранённое — формы нет: в ней стояли бы встроенные
  // реквизиты, и «Сохранить» затёрло бы ими настоящие.
  const load = () => {
    setLoadErr('')
    payInfo().then(d => {
      if (!d) { setF({ ...DEFAULTS }); return }
      setSaved(d)
      setF({
        price: d.price, kaspi_qr_url: d.kaspi_qr_url || '', holder: d.holder || '',
        phone: d.phone, whatsapp: d.whatsapp === d.phone ? '' : d.whatsapp, note: d.note || '',
      })
    }).catch(e => setLoadErr(e.message))
  }
  useEffect(load, [])

  const set = (k) => (e) => { setErr(''); setF(v => ({ ...v, [k]: e.target.value })) }

  const save = async () => {
    setBusy(true); setErr('')
    try {
      const r = await api('pay-info', { ...f, price: Number(f.price) })
      setSaved(r.info)
      was.current = JSON.stringify(f)
      // Старые кассы уже видят новое, а облако лицензий не приняло — новые
      // кассы останутся на прежних реквизитах, пока не пересохранить.
      if (r.warning) toast.err('Сохранено для старых касс. ' + r.warning)
      else toast.ok('Сохранено — кассы подхватят при следующей проверке лицензии')
    } catch (e) { setErr(e.message); toast.err(e.message) } finally { setBusy(false) }
  }

  if (!f) return <LoadState error={loadErr} onRetry={load} />

  const qrUrl = f.kaspi_qr_url.trim()
  const qrOk = !qrUrl || KASPI_RE.test(qrUrl)

  return (
    <div className="payinfo">
      <div className="payform">
        <h2 className="sect-h">Цена</h2>
        <MoneyInput big value={f.price} onChange={v => { setErr(''); setF(x => ({ ...x, price: v })) }} aria-label="Цена" placeholder="цена" />

        <h2 className="sect-h">Kaspi</h2>
        <div className="card">
          <label>Ссылка Kaspi QR
            <input value={f.kaspi_qr_url} onChange={set('kaspi_qr_url')} placeholder="https://qr.kaspi.kz/…"
              inputMode="url" autoCapitalize="off" spellCheck={false}
              style={qrOk ? undefined : { borderColor: 'var(--bad)' }} />
            {!qrOk && <span className="t-red">Нужна ссылка вида https://qr.kaspi.kz/… (Kaspi QR, «Поделиться»)</span>}
          </label>
          <label>Получатель
            <input value={f.holder} onChange={set('holder')} placeholder="как в Kaspi, например «Руслан И.»" />
          </label>
          <label>Телефон для перевода
            <input value={f.phone} onChange={set('phone')} placeholder="+7 706 406 03 03" inputMode="tel" />
          </label>
        </div>

        <h2 className="sect-h">Контакты</h2>
        <div className="card">
          <label>WhatsApp для чеков
            <input value={f.whatsapp} onChange={set('whatsapp')} placeholder={'как телефон: ' + prettyPhone(f.phone)} inputMode="tel" />
          </label>
          <label>Текст для клиента
            <textarea rows={2} maxLength={300} value={f.note} onChange={set('note')} placeholder="необязательно" />
          </label>
        </div>

        {err && <div className="plate bad">{err}</div>}
        <button className="bigbtn" disabled={busy || !qrOk || !Number(f.price)} onClick={save}>
          {busy ? 'Сохраняю…' : 'Сохранить'}
        </button>
        <div className="muted2" style={{ textAlign: 'center' }}>
          {saved ? `на кассах с ${fmtDate(saved.updated_at)}` : 'ещё не сохраняли — на кассах встроенные реквизиты'}
        </div>
      </div>

      <div>
        <h2 className="sect-h">На экране кассы</h2>
        <PayPreview info={{
          price: Number(f.price) || 0,
          kaspi_qr_url: qrOk ? qrUrl || null : null,
          holder: f.holder.trim() || null,
          phone: digits(f.phone),
          whatsapp: digits(f.whatsapp) || digits(f.phone),
          note: f.note.trim() || null,
        }} />
      </div>
    </div>
  )
}

/** Тот же порядок, что в кассе: 1. оплатить по Kaspi QR, 2. прислать чек. */
export function PayPreview({ info }) {
  const kaspiQr = useQr(info.kaspi_qr_url)
  // В кассе в сообщение вписан код компьютера — здесь пример.
  const waQr = useQr(info.whatsapp
    ? `https://wa.me/${info.whatsapp}?text=${encodeURIComponent('Лицензия iMag. Магазин: —\nКод компьютера: (код кассы)')}`
    : null)
  return (
    <div className="card paypreview">
      <div className="paysteps">
        <div className="paystep">
          <b>1. Оплатите {money(info.price)}</b>
          {info.kaspi_qr_url ? (
            <>
              <div className="qrtile">{kaspiQr && <img src={kaspiQr} alt="Kaspi QR" />}</div>
              <div className="muted2">Kaspi — Сканировать QR{info.holder ? ` · получатель ${info.holder}` : ''}</div>
            </>
          ) : (
            <div className="muted">Переводом на Kaspi по номеру <b>{prettyPhone(info.phone)}</b>
              {info.holder ? ` (${info.holder})` : ''}</div>
          )}
        </div>
        <div className="paystep">
          <b>2. Отправьте чек</b>
          <div className="qrtile">{waQr && <img src={waQr} alt="QR WhatsApp" />}</div>
          <div className="muted2">WhatsApp {prettyPhone(info.whatsapp)} — код компьютера уже вписан</div>
        </div>
      </div>
      {info.note && <div className="muted" style={{ marginTop: 10 }}>{info.note}</div>}
    </div>
  )
}
