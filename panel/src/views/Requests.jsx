// Заявки на активацию: касса шлёт заявку, владелец одобряет, касса сама
// забирает лицензию. Раньше код компьютера приходилось выпрашивать у клиента —
// ровно то, ради чего заявки и делались.
import { useState, useEffect } from 'react'
import { api, useApi, fmtDate, hhmm, daysAgo } from '../api'
import { Modal, toast, confirmDialog, Icon, tail, telHref, cap, TopSlot } from '../ui'
import { BIZ } from './Trials'
import LicenseForm from './LicenseForm'

/** Ждут решения = заявка есть, а лицензии по ней ещё нет. Остальное — история. */
export const pendingCount = (rows) =>
  (rows || []).filter(r => r.status !== 'rejected' && !r.license_id).length
export const isWaiting = (r) => r.status !== 'rejected' && !r.license_id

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

  if (error) return <div className="card" style={{ color: 'var(--red)' }}>{error}</div>
  if (loading && !data) return <div className="empty">Загрузка…</div>

  // Ждущие решения отдельно от истории: иначе через год это стена из двух сотен
  // карточек, среди которых надо найти одну новую. История — строкой «›» внизу,
  // открывается отдельным экраном.
  const waiting = rows.filter(isWaiting)
  const history = rows.filter(r => !waiting.includes(r))

  // Полный код компьютера строку не украшает: хвоста хватает отличить,
  // полный копируется нажатием.
  const code = (r) => (
    <button className="codebtn" title="Скопировать код компьютера" onClick={() => {
      navigator.clipboard?.writeText(r.machine_id); toast.ok('Код компьютера скопирован')
    }}>{tail(r.machine_id, 6)}</button>
  )
  const meta = (r) => [cap(BIZ[r.business_type] || r.business_type), r.app_version].filter(Boolean)
    .map((x, i) => <span key={i}>{x} · </span>)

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
              <div className="lr" key={r.machine_id}>
                <span className={'tile ' + (r.status === 'rejected' ? 'gray' : 'green')}>{r.status === 'rejected' ? Icon.x : Icon.check}</span>
                <div className="body">
                  <div className="ln"><div className="t">{r.shop || 'Без названия'}</div><div className="x">{whenShort(r.created_at)}</div></div>
                  <div className="m">{meta(r)}{code(r)}</div>
                  <div className="marks">{r.status === 'rejected' ? <span className="mark red">отклонена</span>
                    : <span className="mark green">одобрена{r.license_id ? ' · ' + r.license_id : ''}</span>}</div>
                </div>
                {r.contact && <a className="ib sm" href={telHref(r.contact)} aria-label={'Позвонить ' + r.contact} title={r.contact}>{Icon.phone}</a>}
              </div>
            ))}
          </div>
        )}
      </>
    )
  }

  return (
    <>
      <section className="sect readable">
        <h2 className="sect-h">Ждут <span className="cnt">{waiting.length}</span></h2>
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
                <div className="body">
                  <div className="ln"><div className="t">{r.shop || 'Без названия'}</div><div className="x">{whenShort(r.created_at)}</div></div>
                  <div className="m">{meta(r)}{code(r)}</div>
                </div>
                <div className="acts">
                  <button className="pill pri" onClick={() => setApprove(r)}>Одобрить</button>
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
