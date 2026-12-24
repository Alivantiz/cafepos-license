// Заявки на активацию: касса шлёт заявку, владелец одобряет, касса сама
// забирает лицензию. Раньше код компьютера приходилось выпрашивать у клиента —
// ровно то, ради чего заявки и делались.
import { useState, useEffect } from 'react'
import { api, useApi, fmtDate, hhmm, calDays } from '../api'
import { Modal, toast, confirmDialog, Icon, telHref, cap, TopSlot, LoadState, CopyRow } from '../ui'
import { BIZ } from './Trials'
import LicenseForm from './LicenseForm'

/** Ждут решения = заявка есть, а лицензии по ней ещё нет. issued — одобрена,
 *  но касса за лицензией не пришла: решать уже нечего. Остальное — история. */
export const isWaiting = (r) => r.status !== 'rejected' && !r.license_id && !r.issued
export const pendingCount = (rows) => (rows || []).filter(isWaiting).length

/** Коротко для строки: «09:12» сегодня, «вчера», дальше — «12.12». */
export const whenShort = (s) => {
  if (!s) return ''
  const d = calDays(s)
  return d <= 0 ? hhmm(s) : d === 1 ? 'вчера' : fmtDate(s).slice(0, 5)
}

export default function Requests({ onApproved, onReload, onOpenId }) {
  const { data, error, loading, reload } = useApi('requests/list')
  useEffect(() => { onReload?.(() => reload) }, [reload, onReload])
  const [approve, setApprove] = useState(null)
  const [tab, setTab] = useState('waiting')
  const [open, setOpen] = useState(null)     // заявка с раскрытыми подробностями
  const [busy, setBusy] = useState(null)
  const rows = data?.rows || []

  const reject = async (r) => {
    if (busy) return
    if (!await confirmDialog({
      title: 'Отклонить заявку',
      message: `Заявка от «${r.shop || 'без названия'}» будет отклонена. Касса лицензию не получит.`,
      confirmText: 'Отклонить',
    })) return
    setBusy(r.machine_id)
    try { await api('requests/reject', { machine_id: r.machine_id }); toast.ok('Отклонена'); reload() }
    catch (e) { toast.err(e.message) } finally { setBusy(null) }
  }

  const state = <LoadState error={error} loading={loading} has={!!data} onRetry={reload} />
  if (!data) return state

  // Ждущие решения отдельно от истории: иначе через год это стена из двух сотен
  // карточек, среди которых надо найти одну новую. История — строкой «›» внизу,
  // открывается отдельным экраном.
  const waiting = rows.filter(isWaiting)
  const sent = rows.filter(r => r.status !== 'rejected' && !r.license_id && r.issued)
  const history = rows.filter(r => r.status === 'rejected' || r.license_id)

  const meta = (r) => [cap(BIZ[r.business_type] || r.business_type), r.contact].filter(Boolean).join(' · ')
  const toggle = (r) => setOpen(o => (o === r.machine_id ? null : r.machine_id))
  // Код компьютера и версия решению не помогают — нужны, когда что-то пошло
  // не так. Поэтому в подробностях, по нажатию на строку.
  const details = (r) => open === r.machine_id && (
    <div className="more">
      <CopyRow label="Код компьютера" text={r.machine_id} />
      {(r.license_id || r.issued) && <CopyRow label="Лицензия" text={r.license_id || r.issued} />}
      {r.app_version && <dl className="kv"><dt>Версия кассы</dt><dd>{r.app_version}</dd></dl>}
    </div>
  )

  if (tab === 'history') {
    return (
      <>
        <TopSlot>
          <button className="topback" onClick={() => setTab('waiting')}>{Icon.back}Заявки</button>
          <span className="toptitle">История · {history.length}</span>
        </TopSlot>
        {!history.length ? <div className="empty">История пуста</div> : (
          <div className="list sect readable">
            {history.map(r => (
              <div className="lr stack" key={r.machine_id}>
                <span className={'tile ' + (r.status === 'rejected' ? 'gray' : 'green')}>{r.status === 'rejected' ? Icon.x : Icon.check}</span>
                <button className="lr-tap" onClick={() => toggle(r)} aria-expanded={open === r.machine_id}>
                  <div className="ln"><div className="t">{r.shop || 'Без названия'}</div><div className="x">{whenShort(r.created_at)}</div></div>
                  <div className="m">{r.status === 'rejected' ? <span className="t-red">отклонена</span> : 'одобрена'}{r.business_type && ' · ' + (BIZ[r.business_type] || r.business_type)}</div>
                </button>
                {r.contact && <a className="ib sm" href={telHref(r.contact)} aria-label={'Позвонить ' + r.contact} title={r.contact}>{Icon.phone}</a>}
                {details(r)}
              </div>
            ))}
          </div>
        )}
      </>
    )
  }

  return (
    <>
      {error && state}
      <section className="sect readable">
        {waiting.length > 0 && <h2 className="sect-h">Ждут <span className="cnt">{waiting.length}</span></h2>}
        {!waiting.length ? (
          <div className="list"><div className="lr">
            <span className="tile green">{Icon.check}</span>
            <div className="body"><div className="t">Все заявки разобраны</div></div>
          </div></div>
        ) : (
          <div className="list">
            {waiting.map(r => (
              <div className="lr stack" key={r.machine_id}>
                <span className="tile accent">{Icon.inbox}</span>
                <button className="lr-tap" onClick={() => toggle(r)} aria-expanded={open === r.machine_id}>
                  <div className="ln"><div className="t wrap">{r.shop || 'Без названия'}</div>
                    <div className="x">{whenShort(r.created_at)} <span className={'chev fold' + (open === r.machine_id ? ' open' : '')}>{Icon.chevDown}</span></div></div>
                  <div className="m">{r.lapsed ? <span className="t-red">лицензия истекла {fmtDate(r.lapsed.expires_at).slice(0, 5)}</span> : meta(r)}</div>
                </button>
                {details(r)}
                <div className="acts">
                  {r.lapsed
                    ? <button className="pill pri" onClick={() => onOpenId(r.lapsed.id)}>К продлению</button>
                    : <button className="pill pri" onClick={() => setApprove(r)}>Одобрить</button>}
                  <button className="pill" disabled={busy === r.machine_id} onClick={() => reject(r)}>Отклонить</button>
                  {/* Перед одобрением часто хочется позвонить: телефон — кнопкой,
                      а не текстом, который надо переписывать в звонилку. */}
                  {r.contact && <a className="ib sm push" href={telHref(r.contact)} aria-label={'Позвонить ' + r.contact} title={r.contact}>{Icon.phone}</a>}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Одобрили, а касса не пришла: выключена или без интернета. Видно, пока
          не заберёт, но кнопок нет — второй раз одобрять нечего. */}
      {sent.length > 0 && (
        <section className="sect readable">
          <h2 className="sect-h">Одобрены, ждём кассу</h2>
          <div className="list">
            {sent.map(r => (
              <div className="lr stack" key={r.machine_id}>
                <span className="tile green">{Icon.check}</span>
                <button className="lr-tap" onClick={() => toggle(r)} aria-expanded={open === r.machine_id}>
                  <div className="ln"><div className="t wrap">{r.shop || 'Без названия'}</div>
                    <div className="x">{whenShort(r.created_at)} <span className={'chev fold' + (open === r.machine_id ? ' open' : '')}>{Icon.chevDown}</span></div></div>
                  <div className="m">{meta(r)}</div>
                </button>
                {details(r)}
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="sect readable">
        <div className="list">
          <button className="lr" onClick={() => setTab('history')}>
            <span className="tile gray">{Icon.clock}</span>
            <div className="t" style={{ flex: 1 }}>История</div>
            <div className="val" style={{ flex: 'none' }}>{history.length}</div>
            <span className="chev">{Icon.chevRight}</span>
          </button>
        </div>
      </section>
      {approve && <ApproveModal r={approve} onClose={() => setApprove(null)}
        onDone={() => { setApprove(null); reload(); onApproved() }} />}
    </>
  )
}

// Одобрение — та же форма, что при выпуске лицензии: имя, телефон, срок, цена.
// Раньше одобрение спрашивало два подряд prompt() — имя и срок, а цену и
// телефон потом искали в карточке, и «Ожидается за 30 дней» врало.
export function ApproveModal({ r, onClose, onDone }) {
  const [busy, setBusy] = useState(false)
  const submit = async (v) => {
    setBusy(true)
    try {
      const d = await api('requests/approve', { machine_id: r.machine_id, ...v })
      if (d.warning) toast.err(d.warning)
      else toast.ok(d.already ? 'Уже одобрено раньше — срок и цена прежние' : 'Одобрено — касса заберёт лицензию сама')
      onDone()
    } catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }
  return (
    <Modal title="Одобрить заявку" onClose={onClose} keepOpen>
      <LicenseForm verb="Одобрить" busy={busy} submit={submit}
        pre={{ customer: r.shop || '', contact: r.contact || '' }}
        note="Касса заберёт лицензию сама — код клиенту вводить не нужно." />
    </Modal>
  )
}
