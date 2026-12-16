// Заявки на активацию: касса шлёт заявку, владелец одобряет, касса сама
// забирает лицензию. Раньше код компьютера приходилось выпрашивать у клиента —
// ровно то, ради чего заявки и делались.
import { useState, useEffect } from 'react'
import { api, useApi, fmtDate, hhmm, daysAgo } from '../api'
import { Modal, toast, confirmDialog, Icon, tail, telHref } from '../ui'
import { BIZ } from './Trials'
import LicenseForm from './LicenseForm'

/** Ждут решения = заявка есть, а лицензии по ней ещё нет. Остальное — история. */
export const pendingCount = (rows) =>
  (rows || []).filter(r => r.status !== 'rejected' && !r.license_id).length
export const isWaiting = (r) => r.status !== 'rejected' && !r.license_id

/** «сегодня 07:12» / «вчера 18:40» / «12.12.2026» — когда пришла заявка. */
export const whenText = (s) => {
  if (!s) return ''
  const d = daysAgo(s)
  return d === 0 ? `сегодня ${hhmm(s)}` : d === 1 ? `вчера ${hhmm(s)}` : fmtDate(s)
}

/** Коротко для строки: «09:12» сегодня, «вчера», дальше — «12.12». */
export const whenShort = (s) => {
  if (!s) return ''
  const d = daysAgo(s)
  return d === 0 ? hhmm(s) : d === 1 ? 'вчера' : fmtDate(s).slice(0, 5)
}

export default function Requests({ onApproved, onReload }) {
  const { data, error, loading, reload } = useApi('requests/list')
  useEffect(() => { onReload?.(() => reload) }, [reload, onReload])
  const [approve, setApprove] = useState(null)
  const [tab, setTab] = useState('waiting')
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

  if (error) return <div className="card" style={{ borderColor: 'var(--bad)' }}>{error}</div>
  if (loading && !data) return <div className="empty">Загрузка…</div>
  if (!rows.length) return <div className="empty">Заявок нет</div>

  // Ждущие решения отдельно от истории: иначе через год это стена из двух сотен
  // карточек, среди которых надо найти одну новую.
  const waiting = rows.filter(isWaiting)
  const history = rows.filter(r => !waiting.includes(r))
  const shown = tab === 'waiting' ? waiting : history

  return (
    <>
      <div className="chips" style={{ marginBottom: 12 }}>
        <button className={'chip' + (tab === 'waiting' ? ' on' : '')} onClick={() => setTab('waiting')}>
          Ждут <span className="n">{waiting.length}</span></button>
        <button className={'chip' + (tab === 'history' ? ' on' : '')} onClick={() => setTab('history')}>
          История <span className="n">{history.length}</span></button>
      </div>
      {!shown.length && <div className="empty">
        {tab === 'waiting' ? 'Все заявки разобраны' : 'История пуста'}</div>}
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))' }}>
        {shown.map(r => {
          const wait = isWaiting(r)
          return (
            <div className="card" key={r.machine_id} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="row" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 16, fontWeight: 650 }}>{r.shop || 'Без названия'}</div>
                  <div className="muted2" style={{ marginTop: 2 }}>
                    {[BIZ[r.business_type] || r.business_type, r.app_version].filter(Boolean).join(' · ')}
                    {' · код '}
                    {/* Полный код компьютера строку не украшает: хвоста хватает
                        отличить, полный копируется нажатием. */}
                    <button className="codebtn" title="Скопировать код компьютера" onClick={() => {
                      navigator.clipboard?.writeText(r.machine_id); toast.ok('Код компьютера скопирован')
                    }}>{tail(r.machine_id, 6)}</button>
                  </div>
                </div>
                <span className="muted2" style={{ whiteSpace: 'nowrap' }}>{whenText(r.created_at)}</span>
              </div>
              {!wait && (
                <div>{r.status === 'rejected' ? <span className="why bad">отклонена</span>
                  : <span className="why ok">одобрена{r.license_id ? ' · ' + r.license_id : ''}</span>}</div>
              )}
              {/* Перед одобрением часто хочется позвонить: телефон — кнопкой,
                  а не текстом, который надо переписывать в звонилку. */}
              {r.contact
                ? <a className="pill" style={{ alignSelf: 'flex-start' }} href={telHref(r.contact)}>{Icon.phone}Позвонить · {r.contact}</a>
                : <span className="muted2">телефон не указан</span>}
              {wait && (
                <div className="row" style={{ flexWrap: 'nowrap' }}>
                  <button className="pill pri grow big" onClick={() => setApprove(r)}>Одобрить</button>
                  <button className="pill big" disabled={busy === r.machine_id} onClick={() => reject(r)}>Отклонить</button>
                </div>
              )}
            </div>
          )
        })}
      </div>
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
      await api('requests/approve', { machine_id: r.machine_id, ...v })
      toast.ok('Одобрено — касса заберёт лицензию сама')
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
