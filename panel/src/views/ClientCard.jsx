// Карточка клиента — всё про одно заведение на одной странице. Главное
// действие («Продлить») и звонок — сразу под именем: раньше до «Продлить»
// было ~1650px прокрутки мимо журнала кассы, команд и плиток. Редкое и
// опасное — в «⋯», остальное — строками «название — значение ›», которые
// раскрываются на месте (вид — по утверждённому макету 16.12.2026).
import { useEffect, useRef, useState } from 'react'
import { api, useApi, fmtDate, daysLeft, daysAgo, calDays, money, agoText, agoFine, plural, paidClaim, hhmm, isPaySos, sosShort, knowsUpdatesSwitch } from '../api'
import { Tag, Modal, toast, confirmDialog, CopyBtn, CopyRow, ActionMenu, Icon, Seg, Switch, Tenge, MoneyInput, telHref } from '../ui'
import { trialState } from './Trials'

const MON = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']
/** «19 дек» — крупной цифрой в ячейке срока. */
const dayMon = (s) => { const d = new Date(s); return `${d.getDate()} ${MON[d.getMonth()]}` }
const TRIAL_DAYS = 14   // как в кассе и в Trials.jsx

// Касса сообщила о беде и с тех пор не выходила на связь. «Связь» ставит
// только ЗДОРОВЫЙ звонок: у сломанной нет id лицензии, и облако выходит
// раньше этой отметки. Связь новее SOS — беда позади.
export const sosActive = (c, days = 7) => !!(c?.last_sos && c.last_sos_at
  && daysAgo(c.last_sos_at) != null && daysAgo(c.last_sos_at) <= days
  && !(c.last_seen_at && new Date(c.last_seen_at) > new Date(c.last_sos_at)))

/** Раздел карточки — строка, раскрывается на месте: шеврон вниз, а не «›»
 *  (тот обещает другой экран). sub — значение под названием, когда рядом с ним
 *  на узком экране не помещается. */
function Fold({ icon, title, val, sub, open, children, foldRef }) {
  return (
    <details open={open} ref={foldRef}>
      <summary className="lr">
        <span className="tile gray">{icon}</span>
        {sub ? <div className="body"><div className="t">{title}</div><div className="m">{sub}</div></div>
          : <><div className="t">{title}</div><div className="val">{val}</div></>}
        <span className="chev">{Icon.chevDown}</span>
      </summary>
      <div className="fold-body">{children}</div>
    </details>
  )
}

// Черновик заметки в телефоне: { text, base } — base то, поверх чего писали
const draftGet = (id) => { try { return JSON.parse(localStorage.getItem('note_draft:' + id)) } catch { return null } }
const draftPut = (id, d) => {
  try { if (d) localStorage.setItem('note_draft:' + id, JSON.stringify(d)); else localStorage.removeItem('note_draft:' + id) } catch { /* приватный режим */ }
}

/**
 * side — карточка открыта справа от списка (компьютер): закрывается
 * крестиком. Иначе она занимает экран, и «‹ Клиенты» стоит в узкой шапке (App).
 */
export default function ClientCard({ c, kaspiPhone, cities, onBack, onChanged, onIssueFor, missingCols, points = [], licenses = [], side }) {
  const [renew, setRenew] = useState(false)
  const [edit, setEdit] = useState(false)
  const [menu, setMenu] = useState(false)
  const [first] = useState(() => draftGet(c.id))      // черновик, не доехавший в прошлый раз
  const draft = useRef(first)
  const [notes, setNotes] = useState(first?.text ?? (c.notes || ''))
  const [failed, setFailed] = useState(!!first)
  const trial = c.kind === 'trial'
  const name = c.customer || c.shop || c.machine_id || c.subject

  // Заметка сохраняется сама. Кнопку под полем забывали нажать, а вопрос
  // «уйти и потерять текст?» предлагал терять. Сохраняем при уходе из поля, с
  // карточки и из приложения: на iPhone «назад» жестом поле не покидает.
  // Пока сервер не ответил «записано», текст лежит в телефоне черновиком и
  // досылается при следующем открытии карточки.
  const note = useRef(null), touched = useRef(false), flying = useRef(false), saved = useRef(c.notes || '')
  note.current = notes
  const settle = () => { touched.current = false; draft.current = null; draftPut(c.id, null); setFailed(false) }
  const save = async () => {
    if (!touched.current || flying.current) return
    const text = note.current
    if (text === saved.current) { settle(); return }
    flying.current = true
    try {
      await api('edit', { id: c.id, notes: text })
      saved.current = text
      if (note.current === text) settle()
      toast.ok('Заметка сохранена'); onChanged()
    } catch (e) { setFailed(true); toast.err('Заметка не сохранена: ' + e.message); return }
    finally { flying.current = false }
    if (touched.current) saveRef.current()      // дописали, пока сохранялось
  }
  const typeNote = (text) => {
    touched.current = true
    draft.current = { text, base: saved.current }
    draftPut(c.id, draft.current); setNotes(text)
  }
  const saveRef = useRef(save); saveRef.current = save
  useEffect(() => {
    // Черновик досылаем, только если на сервере всё ещё то, поверх чего писали:
    // заметку могли поправить с компьютера. Иначе он ждёт в поле.
    if (draft.current && draft.current.base === saved.current) { touched.current = true; saveRef.current() }
    const hide = () => { if (document.hidden) saveRef.current() }
    document.addEventListener('visibilitychange', hide)
    return () => { document.removeEventListener('visibilitychange', hide); saveRef.current() }
  }, [])
  // Пришла свежая заметка, а поле не трогали — показываем её
  useEffect(() => {
    if (touched.current || flying.current || draft.current) return
    saved.current = c.notes || ''
    setNotes(saved.current)
  }, [c.notes])
  // Текст записался, а ответ потерялся: в базе уже то же самое — не «не сохранено»
  useEffect(() => { if (draft.current?.text === (c.notes || '')) { saved.current = c.notes || ''; settle() } }, [c.notes])
  const setRevoked = async (flag) => {
    // Отзыв ломает работу клиента мгновенно. Промах стоил бы звонка от клиента.
    if (flag && !await confirmDialog({
      title: 'Отозвать лицензию',
      message: `Касса у «${c.customer}» перестанет работать сразу после следующей проверки.`,
      confirmText: 'Отозвать',
    })) return
    try {
      await api('revoke', { id: c.id, revoked: flag })
      toast.ok(flag ? 'Лицензия отозвана' : 'Лицензия возвращена'); onChanged()
    } catch (e) { toast.err(e.message) }
  }
  // Скрытая лицензия продолжает работать у клиента — она лишь уходит из списка
  // и из подсчётов сводки. Для тестовых касс это и нужно: они портили средний
  // чек и оборот парка.
  const setHidden = async (flag) => {
    if (flag && !await confirmDialog({
      title: 'Скрыть клиента',
      message: `«${c.customer}» пропадёт из списка и перестанет учитываться в сводке. Лицензия при этом продолжит работать у клиента.`,
      confirmText: 'Скрыть',
    })) return
    try {
      await api('edit', { id: c.id, hidden: flag })
      toast.ok(flag ? 'Скрыта из списка и сводки' : 'Возвращена в список'); onChanged()
    } catch (e) { toast.err(e.message) }
  }

  // Смена компьютера: лицензия отвязывается от старого железа, клиент вводит
  // тот же код на новом. Срок, цена, точка, история и ключ восстановления
  // остаются — раньше выдавали новую лицензию и всё это теряли.
  const unbind = async () => {
    if (!await confirmDialog({
      title: 'Перенести на новый компьютер',
      message: `Лицензия «${c.customer}» отвяжется от текущего компьютера. Клиент вводит тот же код активации на новом — и касса заработает там. Старый компьютер, если он жив, перестанет работать, как только новый активируется.`,
      confirmText: 'Отвязать',
    })) return
    try {
      await api('license/unbind', { id: c.id })
      navigator.clipboard?.writeText(c.subject).catch(() => {})
      toast.ok('Отвязана. Код активации скопирован — отправьте клиенту')
      onChanged()
    } catch (e) { toast.err(e.message) }
  }

  const paidAt = trial ? null : paidClaim(c)
  const sos = sosActive(c)
  const renewals = c.renewals || []
  const paidTotal = renewals.reduce((s, r) => s + (r.amount || 0), 0)
  const point = points.find(p => p.id === c.point_id) || null
  // Касса в точке с другими кассами: «Продлить» продлевает всю точку — платят
  // обычно за все кассы сразу, а по одной легко забыть вторую
  const pointMembers = point ? licenses.filter(l => l.point_id === point.id) : []
  const logPending = c.log_requested_at && (!c.last_log_at || new Date(c.last_log_at) < new Date(c.log_requested_at))
  const cmdPending = c.cmd_requested_at && (!c.cmd_done_at || new Date(c.cmd_done_at) < new Date(c.cmd_requested_at))
  // Строка сбоя ведёт в «Обслуживание»: там журнал и перезапуск
  const service = useRef(null)
  const toService = () => { const d = service.current; if (d) { d.open = true; d.scrollIntoView({ behavior: 'smooth', block: 'start' }) } }

  const menuItems = [
    { label: c.hidden ? 'Вернуть в список' : 'Скрыть из списков', icon: Icon.eyeOff, onClick: () => setHidden(!c.hidden) },
    c.machine_id && { label: 'Перенести на новый компьютер', icon: Icon.monitor, onClick: unbind },
    { label: 'Изменить имя, телефон, город', icon: Icon.pencil, onClick: () => setEdit(true) },
    c.revoked
      ? { label: 'Вернуть доступ', icon: Icon.check, onClick: () => setRevoked(false) }
      : { label: 'Отозвать лицензию', icon: Icon.ban, bad: true, onClick: () => setRevoked(true) },
  ].filter(Boolean)

  // SOS: касса сама сообщила, что заблокирована или на отсрочке. Свежее
  // недели — строка; если с тех пор вышла на связь — беда позади, и красным
  // кричать не о чем: к вечно красному привыкают. Кончившийся срок поломкой
  // не показываем: он и так виден в сроке.
  const sosShown = c.last_sos && !isPaySos(c) && daysAgo(c.last_sos_at) != null && daysAgo(c.last_sos_at) <= 7
  const sosWhat = c.last_sos ? sosShort(c) + (c.last_sos.grace ? ' · по отсрочке' : '') : ''

  // Верхние цифры: у платящего — срок и цена, у пробы — дни и торгует ли касса
  const left = daysLeft(c.expires_at)
  const ts = trial ? trialState(c) : null
  const ended = ts?.key === 'lapsed' || ts?.key === 'dead'
  const trialEnd = trial && c.started_at ? new Date(new Date(c.started_at).getTime() + TRIAL_DAYS * 86400000) : null
  const stale = (daysAgo(c.last_sale_at) ?? 99) >= 3

  return (
    <>
      {/* Справа от списка — имя в одной строке с крестиком, вровень с
          заголовком «Клиенты»: пустая полоса под крестик съедала верх
          колонки и вылезала за её край (горизонтальная прокрутка). */}
      {side ? (
        <div className="title-row side-head">
          <h1 className="ptitle">{name}</h1>
          <button className="ib sm gray" onClick={onBack} aria-label="Закрыть карточку" title="Закрыть">{Icon.x}</button>
        </div>
      ) : <h1 className="ptitle">{name}</h1>}
      {/* Город и телефон мелко под именем; звонят кнопкой ниже */}
      {(c.city || c.contact || c.hidden) && (
        <div className="sub">
          {[c.city, c.contact, c.hidden ? 'скрыта из сводки' : null].filter(Boolean)
            .map((x, i) => <span key={i}>{i > 0 && <span className="sep">·</span>}{x}</span>)}
        </div>
      )}

      {(paidAt || sosShown) && (
        <section className="sect tight">
          <div className="list">
            {/* Клиент перевёл деньги и нажал на кассе «Я оплатил» — касса стоит
                и ждёт. Пометка — повод, «Продлить» ниже — действие. */}
            {paidAt && (
              <div className="lr">
                <span className="tile green">{Icon.cash}</span>
                <div className="body">
                  <div className="t">Оплатил</div>
                  <div className="m">{`${calDays(paidAt) > 0 ? fmtDate(paidAt) : 'сегодня'} ${hhmm(paidAt)}`}</div>
                </div>
              </div>
            )}
            {sosShown && (sos ? (
              <button className="lr" onClick={toService}>
                <span className="tile red">{Icon.alert}</span>
                <div className="body">
                  <div className="t">Сбой · {sosWhat}</div>
                  <div className="m">{agoFine(c.last_sos_at)} · v{c.last_sos.app || '—'}</div>
                </div>
                <span className="chev">{Icon.chevRight}</span>
              </button>
            ) : (
              <div className="lr">
                <span className="tile gray">{Icon.alert}</span>
                <div className="body">
                  <div className="t">Был сбой · {sosWhat}</div>
                  <div className="m">{agoText(c.last_sos_at)} · v{c.last_sos.app || '—'} · с тех пор на связи</div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="actions sect tight">
        {/* Горячий триал — главный повод действовать: лицензию выпускаем
            прямо отсюда, сразу на его компьютер. */}
        {trial
          ? <button className="pill pri grow big" onClick={() => onIssueFor?.(c)}>Выпустить лицензию</button>
          : <button className="pill pri grow big" onClick={() => setRenew(true)}>Продлить</button>}
        {c.contact && <a className="ib" href={telHref(c.contact)} aria-label={'Позвонить ' + c.contact} title="Позвонить">{Icon.phone}</a>}
        {!trial && c.id && <button className="ib" aria-label="Ещё действия" title="Ещё" onClick={() => setMenu(true)}>{Icon.more}</button>}
      </div>

      {/* Главное — до какого числа оплачено, рядом цена. Выручки, чеков и роста
          здесь нет намеренно: владельцу они не нужны (решение 25.12.2026). */}
      <section className="sect tight">
        <div className="list">
          <div className="cells nums">
            <div className="cell">
              {trial ? <>
                <div className="cell-l">Проба</div>
                <div className={'cell-n' + (ended ? ' red word' : ts.left != null && ts.left <= 3 ? ' amber' : '')}>
                  {ended ? 'истекла' : ts.left != null ? `${ts.left} дн` : '—'}</div>
                <div className="cell-c">{ts.key === 'lapsed' ? 'кассу открывают' : trialEnd ? 'до ' + dayMon(trialEnd) : ''}</div>
              </> : <>
                <div className="cell-l">Срок</div>
                {c.revoked ? <div className="cell-n red word">отозвана</div>
                  : left === null ? <div className="cell-n word">бессрочная</div>
                    : <div className={'cell-n' + (left <= 0 ? ' red' : left <= 3 ? ' amber' : '')}>{dayMon(c.expires_at)}</div>}
                <div className="cell-c">{left === null ? '' : c.revoked ? 'до ' + fmtDate(c.expires_at)
                  : left > 0 ? `через ${left} ${plural(left, ['день', 'дня', 'дней'])}`
                    : left === 0 ? 'истекла сегодня' : `истекла ${-left} ${plural(-left, ['день', 'дня', 'дней'])} назад`}</div>
              </>}
            </div>
            {/* Цена одного продления, а не «в месяц»: кто-то платит за месяц,
                кто-то за год — приводить к общему периоду значит гадать. */}
            {trial ? (
              <div className="cell">
                <div className="cell-l">Касса</div>
                <div className={'cell-n word' + (c.receipts7 > 0 ? ' green' : '')}>{c.receipts7 > 0 ? 'торгует' : c.telemetry ? 'не торгует' : 'нет данных'}</div>
              </div>
            ) : (
              <div className="cell">
                <div className="cell-l">Цена</div>
                <div className="cell-n word">{c.price ? <Tenge n={c.price} /> : '—'}</div>
                <div className="cell-c">{c.price ? 'за продление' : 'не указана'}</div>
              </div>
            )}
          </div>
          {/* Работает ли касса — одной строкой */}
          <div className="foot small">
            {c.telemetry && <><span className={stale && !trial ? 't-red' : ''}>{c.last_sale_at
              ? `продажа ${calDays(c.last_sale_at) > 1 ? fmtDate(c.last_sale_at).slice(0, 5) : agoText(c.last_sale_at)} ${hhmm(c.last_sale_at)}`
              : 'продаж не было'}</span><span className="sep">·</span>{' '}</>}
            <span>{c.last_seen_at ? 'связь ' + agoFine(c.last_seen_at).replace(' назад', '') : 'связи не было'}</span><span className="sep">·</span>{' '}
            <span>{c.app_version ? 'v' + c.app_version : 'версия неизвестна'}</span>
          </div>
        </div>
      </section>

      <section className="sect">
        <div className="list kvl">
          <Fold icon={Icon.key} title="Лицензия" val={trial ? 'проба' : '…' + String(c.subject || '').slice(-4).toUpperCase()}>
            <CopyRow label="Код" text={c.subject} />
            {/* У пробы код и «компьютер» — одно и то же, а терминалы и дата
                выпуска лицензии смысла не имеют. */}
            {!trial && c.machine_id && <CopyRow label="Компьютер" text={c.machine_id} />}
            <dl className="kv">
              {!trial && <>
                {!c.machine_id && <><dt>Компьютер</dt><dd>не привязана</dd></>}
                <dt>Терминалов</dt><dd>{c.terminals ?? 1}</dd>
                <dt>Телефонов и планшетов</dt><dd>{c.phones ?? 1}{c.point_id ? ' на точку' : ''}</dd>
                <dt>Цена продления</dt>
                <dd>{c.price ? money(c.price) : <span className="muted2">не указана</span>}</dd>
                <dt>Заведена</dt><dd>{fmtDate(c.created_at)}</dd>
                <dt>Касс / точек</dt><dd>{c.registers ?? '—'} / {c.locations ?? '—'}</dd>
              </>}
              <dt>Связь</dt><dd>{agoFine(c.last_seen_at)}</dd>
              {trial && <><dt>Проба с</dt><dd>{fmtDate(c.started_at)}</dd></>}
            </dl>
          </Fold>

          {!trial && (
            <Fold icon={Icon.receipt} title="Оплаты" val={renewals.length ? `${renewals.length} · ${money(paidTotal)}` : 'нет'}>
              <History c={c} rows={renewals} many={pointMembers.length > 1} onChanged={onChanged} />
            </Fold>
          )}

          {!trial && (
            <Fold icon={Icon.note} title="Заметка" sub={failed ? <span className="t-amber">не сохранено · {notes.split('\n')[0]}</span> : notes.split('\n')[0]}>
              <textarea rows={5} value={notes} onChange={e => typeNote(e.target.value)} onBlur={save}
                aria-label="Заметка" placeholder="Чем занимаются, кто контактное лицо, о чём договорились" />
              {failed && <div className="t-amber">Не сохранено — текст останется в этом телефоне</div>}
            </Fold>
          )}

          {/* Журнал и команды кассе нужны во время аварии, а не каждый день:
              свёрнуты, но раскрыты сами, пока ответ на запрос ещё в пути. При
              SOS сюда ведёт строка сбоя наверху карточки. */}
          {!trial && c.id && (
            <Fold icon={Icon.wrench} title="Обслуживание" foldRef={service}
              val={cmdPending || logPending ? 'ждёт кассу' : ''}
              open={!!logPending || !!cmdPending}>
              <LogRequest c={c} onDone={onChanged} missingCols={missingCols} />
              <CmdPanel c={c} onDone={onChanged} missingCols={missingCols} />
              <PinResetCode c={c} />
            </Fold>
          )}

          {!trial && (
            <Fold icon={Icon.pin} title="Точка" val={point ? `${point.name} · ${pointMembers.length}` : 'нет'}>
              <PointBlock c={c} points={points} licenses={licenses} kaspiPhone={kaspiPhone} onChanged={onChanged} />
            </Fold>
          )}

          {!trial && c.id && <UpdatesRow c={c} many={pointMembers.length > 1} missing={missingCols.includes('updates_off')} onDone={onChanged} />}

          {!trial && (
            <Fold icon={Icon.cloud} title="Облачная копия" sub={<CopyAge c={c} />}>
              <RestoreBlock c={c} licenses={licenses} onChanged={onChanged} />
            </Fold>
          )}
        </div>
      </section>

      {menu && <ActionMenu title={name} items={menuItems} onClose={() => setMenu(false)} />}
      {renew && (pointMembers.length > 1 && renew !== 'one'
        ? <PointRenewModal point={point} members={pointMembers} kaspiPhone={kaspiPhone}
            onlyThis={name} onOnlyThis={() => setRenew('one')}
            onClose={() => setRenew(false)} onDone={onChanged} />
        : <RenewSheet c={c} kaspiPhone={kaspiPhone}
            onClose={() => setRenew(false)} onDone={onChanged} />)}
      {edit && <EditModal c={c} cities={cities} onClose={() => setEdit(false)}
        onDone={() => { setEdit(false); onChanged() }} />}
    </>
  )
}

// История продлений. Раньше от платежа не оставалось ничего, кроме сдвинутой
// даты: сколько клиент уже заплатил и как давно он с нами — узнать было негде.
// Последнее продление можно отменить неделю: продлили не того или на год вместо
// месяца. Старше — уже не промах, а история.
function History({ c, rows, many, onChanged }) {
  const list = rows || []
  const [busy, setBusy] = useState(false)
  const last = list[0]
  const canUndo = last?.id && last.from_expires && daysAgo(last.created_at) < 7
    && new Date(c.expires_at || 0).getTime() === new Date(last.to_expires).getTime()
  const undo = async () => {
    const back = `Срок вернётся к ${fmtDate(last.from_expires)}`
    if (busy || !await confirmDialog({
      title: 'Отменить продление',
      message: back + (last.amount ? `, ${money(last.amount)} уйдут из «Получено».` : '.')
        + (new Date(last.from_expires) < new Date() ? ' Этот срок уже вышел — касса остановится.' : '')
        + (many ? ' Если продлевали всю точку, отменится у всех её касс.' : ''),
      confirmText: 'Отменить', cancelText: 'Оставить',
    })) return
    setBusy(true)
    try { await api('renew/undo', { id: c.id, renewal_id: last.id }); toast.ok(`Отменено, срок снова до ${fmtDate(last.from_expires)}`) }
    catch (e) { toast.err(e.message) } finally { setBusy(false); onChanged() }
  }
  const total = list.reduce((s, r) => s + (r.amount || 0), 0)
  return (
    <div>
      {!list.length && <div className="muted2">
        Продлений ещё не было. Они начнут записываться с первого продления из панели.
      </div>}
      {list.slice(0, 12).map((r, i) => (
        <div key={i} className="row" style={{ padding: '8px 0', borderTop: i ? '1px solid var(--line)' : 0 }}>
          <span className="muted2">{fmtDate(r.created_at)}</span>
          <span>+{r.days} дн</span>
          <span className="spacer" />
          {r.amount ? <span>{money(r.amount)}</span> : <span className="muted2">сумма не записана</span>}
        </div>
      ))}
      {total > 0 && list.length > 1 && <div className="muted2" style={{ textAlign: 'right' }}>всего {money(total)}</div>}
      {canUndo && <button type="button" className="pill bad" style={{ margin: '8px 0' }} disabled={busy} onClick={undo}>Отменить последнее</button>}
    </div>
  )
}

// Команды кассе — тем же каналом, что журнал: слово ложится в строку лицензии,
// касса забирает его при следующем звонке /status, выполняет и отчитывается.
// Список закрыт с обеих сторон (панель и касса), сюда попадает только то, что
// касса умеет сама. Ехать в магазин ради «перезапустите программу» не надо.
// Новые версии кассы. Выключено — касса остаётся на своей, пока не включат.
// Кассы до 1.41.8 включительно про это не знают и обновятся всё равно — для
// них переключатель закрыт, чтобы не обещать того, чего не будет.
function UpdatesRow({ c, many, missing, onDone }) {
  const [busy, setBusy] = useState(false)
  const on = !c.updates_off
  const old = !knowsUpdatesSwitch(c.app_version)
  const set = async (v) => {
    if (busy || (!v && !await confirmDialog({
      title: 'Выключить обновления',
      message: `Останется на v${c.app_version || '—'}. Исправления тоже не придут.` + (many ? ' Выключится на всей точке.' : ''),
      confirmText: 'Выключить', cancelText: 'Отмена',
    }))) return
    setBusy(true)
    try { await api('updates/set', { id: c.id, on: v }); toast.ok(v ? 'Обновления включены' : 'Обновления выключены') }
    catch (e) { toast.err(e.message) } finally { setBusy(false); onDone() }
  }
  return (
    <div className="lr">
      <span className="tile gray">{Icon.up}</span>
      <div className="body">
        <div className="t">Обновления</div>
        <div className="m">{on ? `v${c.app_version || '—'} · ${old ? 'сначала обновите' : 'новые ставятся сами'}` : <span className="t-amber">выключены · стоит v{c.app_version || '—'}</span>}</div>
      </div>
      <Switch on={on} disabled={busy || missing || (on && old)} label="Обновления" onChange={set} />
    </div>
  )
}

const CMD_LABEL = { restart: 'перезапуск кассы', resync: 'обновление справочников' }

function CmdPanel({ c, onDone, missingCols = [] }) {
  const [busy, setBusy] = useState(false)
  const { data: cloud } = useApi('health')
  // Команды передаёт только функция status ≥ 2026-08-24.1: на старой кнопка
  // ставила бы метку, которую никто никогда не заберёт, — честнее сказать.
  const oldFn = cloud?.version && String(cloud.version) < '2026-08-24.1'
  const noColumn = missingCols.includes('cmd') || missingCols.includes('cmd_requested_at')
  const pending = c.cmd_requested_at && (!c.cmd_done_at || new Date(c.cmd_done_at) < new Date(c.cmd_requested_at))
  const done = c.cmd_requested_at && c.cmd_done_at && new Date(c.cmd_done_at) >= new Date(c.cmd_requested_at)

  const send = async (cmd) => {
    if (cmd === 'restart' && !await confirmDialog({
      title: 'Перезапустить кассу?',
      message: 'Касса закроется и откроется сама при следующем выходе на связь (до 15 минут). Если на ней сейчас пробивают чек — он не пропадёт, но экран моргнёт.',
      confirmText: 'Перезапустить',
    })) return
    setBusy(true)
    try {
      await api('requestCmd', { id: c.id, cmd })
      toast.ok('Отправлено — касса заберёт при следующем выходе на связь')
      onDone()
    } catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }
  const cancel = async () => {
    setBusy(true)
    try { await api('requestCmd', { id: c.id, cmd: null }); toast.ok('Отменено'); onDone() }
    catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }

  return (
    <div>
      <div className="row">
        <b>Управление кассой</b>
        {noColumn && (
          <div style={{ color: 'var(--bad)', width: '100%', marginTop: 6 }}>
            В базе нет колонок под команды ({missingCols.filter(x => x.startsWith('cmd')).join(', ')}) —
            передавать их некуда. Выполните SQL из конца license-server/supabase/schema.sql.
          </div>
        )}
        {oldFn && !noColumn && (
          <div style={{ color: 'var(--warn)', width: '100%', marginTop: 6 }}>
            В облаке функция {cloud.version} — команды кассе она не передаёт.
            Выложите status (2026-08-24.1), иначе кнопки ставят метку впустую.
          </div>
        )}
        <span className="muted2">
          {pending
            ? `отправлено: ${CMD_LABEL[c.cmd] || c.cmd} · ${agoFine(c.cmd_requested_at)} — касса заберёт при выходе на связь (до 15 минут)`
            : done
              ? `выполнено: ${CMD_LABEL[c.cmd] || c.cmd} · ${agoFine(c.cmd_done_at)}${c.cmd_result ? ` — ${c.cmd_result}` : ''}`
              : 'перезапуск и обновление справочников — без выезда, при следующем звонке кассы'}
        </span>
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        {pending
          ? <button className="btn sm" disabled={busy} onClick={cancel}>Отменить</button>
          : <>
              <button className="btn sm" disabled={busy} onClick={() => send('restart')}>Перезапустить кассу</button>
              <button className="btn sm" disabled={busy} onClick={() => send('resync')}>Обновить справочники</button>
            </>}
      </div>
    </div>
  )
}

// Журнал кассы — по запросу. Кнопка ставит метку; касса при следующем выходе
// на связь досылает хвост лога. Здоровая звонит раз в 15 минут, а вот сломанная
// — раз в час: у неё нет читаемого файла лицензии, и в облако она выходит
// только вместе с SOS (SOS_EVERY_MS в license.service.ts). Обещать 15 минут
// нельзя ровно там, где журнал и нужен. Не пришёл за час — у кассы нет
// интернета, и это тоже ответ.
function LogRequest({ c, onDone, missingCols = [] }) {
  const [busy, setBusy] = useState(false)
  // Версия функции в облаке: до 2026-08-23.3 она выбрасывала неудачу записи
  // МОЛЧА, и «запрошен» одинаково значил и «касса не прислала», и «прислала, но
  // не записалось». Пока там старая версия, честнее сказать это прямо, чем
  // делать вид, что панель знает ответ.
  const { data: cloud } = useApi('health')
  const [logText, setLogText] = useState(null)
  const loadLog = async () => {
    if (logText !== null) return
    try {
      const d = await api('client/log', { id: c.id })
      setLogText(d.text || '(журнал пуст)')
    } catch (e) { setLogText('Не удалось загрузить журнал: ' + e.message) }
  }
  const oldFn = cloud?.version && String(cloud.version) < '2026-08-23.3'
  const ask = async () => {
    setBusy(true)
    try { await api('requestLog', { id: c.id }); toast.ok('Запрошено — касса дошлёт при выходе на связь'); onDone() }
    catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }
  // Колонки под журнал могло не оказаться в базе — тогда сохранять его некуда,
  // и никакой ответ кассы делу не поможет. Это единственная причина, которую
  // облако сообщить не может (писать-то ему тоже некуда), зато панель ходит в
  // базу своим ключом и видит её сама.
  const noColumn = missingCols.includes('last_log_at') || missingCols.includes('log_requested_at')
  const pending = c.log_requested_at && (!c.last_log_at || new Date(c.last_log_at) < new Date(c.log_requested_at))
  const fresh = c.last_log_at && c.log_requested_at && new Date(c.last_log_at) >= new Date(c.log_requested_at)
  return (
    <div style={{ paddingBottom: 10, borderBottom: '1px solid var(--line)' }}>
      <div className="row">
        <b>Журнал кассы</b>
        {noColumn && (
          <div style={{ color: 'var(--bad)', width: '100%', marginTop: 6 }}>
            В базе нет колонок под журнал ({missingCols.join(', ')}) — сохранять его некуда,
            сколько ни запрашивай. Выполните SQL из конца
            license-server/supabase/schema.sql.
          </div>
        )}
        <span className="muted2">
          {fresh ? `получен ${agoFine(c.last_log_at)}`
            : pending ? `запрошен ${agoFine(c.log_requested_at)} — придёт при выходе кассы на связь: у работающей это 15 минут, у сломанной до часа`
              : 'запрашивается с кассы по кнопке, приходит при её выходе на связь'}
        </span>
        {/* Главный вопрос во время аварии — звонит ли касса вообще. Без этой
            строки «журнала нет» одинаково читается и как «кассу выключили», и
            как «журнал теряется по дороге», а это разные починки.
            Сравниваем не «сколько минут назад», а связь ПОСЛЕ запроса: если
            касса дозвонилась уже после того, как ты нажал кнопку, и журнала
            всё равно нет — виновата не касса и не интернет клиента. */}
        {pending && (
          <div className="muted2" style={{ marginTop: 6, width: '100%' }}>
            касса выходила на связь: <b>{agoFine(c.last_seen_at)}</b>
            {c.last_seen_at && new Date(c.last_seen_at) > new Date(c.log_requested_at)
              ? <> — уже ПОСЛЕ запроса. Касса и интернет ни при чём: журнал
                  теряется в облаке, звонить клиенту незачем</>
              : <> — запроса она ещё не видела. Ждём её следующего звонка</>}
            {oldFn && c.last_seen_at && new Date(c.last_seen_at) > new Date(c.log_requested_at) && (
              <div style={{ color: 'var(--warn)', marginTop: 6 }}>
                Почему именно теряется — сказать пока нечем: в облаке функция
                {' '}{cloud.version}, она выбрасывает неудачу молча. Выложите
                status (2026-08-23.3) — причина появится прямо здесь.
              </div>
            )}
          </div>
        )}
        <button className="btn sm" style={{ marginLeft: 'auto' }} disabled={busy || !!pending} onClick={ask}>
          {pending ? 'Запрошен…' : 'Запросить журнал'}
        </button>
      </div>
      {/* Текст журнала грузим по требованию: в списке клиентов его нет, иначе
          панель тащила бы до 30 КБ на каждого при каждом обновлении. */}
      {fresh && (
        <details style={{ marginTop: 8 }} onToggle={e => { if (e.target.open) loadLog() }}>
          <summary className="muted2" style={{ cursor: 'pointer' }}>показать журнал</summary>
          <pre style={{ margin: '6px 0 0', maxHeight: 320, overflow: 'auto', fontSize: 11, whiteSpace: 'pre-wrap' }}>
            {logText ?? 'Загружаю…'}
          </pre>
        </details>
      )}
    </div>
  )
}

// Имя раньше задавалось один раз при выпуске и оставалось навсегда: опечатался —
// живи с ней. Телефона не было вовсе, число терминалов тоже не менялось.
function EditModal({ c, cities, onClose, onDone }) {
  const [f, setF] = useState({
    customer: c.customer || '', contact: c.contact || '', terminals: c.terminals ?? 1,
    price: c.price ?? '', city: c.city || '', phones: c.phones ?? 1,
  })
  const [busy, setBusy] = useState(false)
  const set = (k) => (e) => setF(v => ({ ...v, [k]: e.target.value }))

  const go = async () => {
    setBusy(true)
    try {
      const r = await api('edit', {
        id: c.id, customer: f.customer, contact: f.contact, terminals: Number(f.terminals),
        price: f.price === '' ? null : Number(f.price), city: f.city,
        // Только если поменяли: пока колонки phones в базе нет, лишнее поле
        // уронило бы всё сохранение
        ...(Number(f.phones) !== (c.phones ?? 1) && { phones: Number(f.phones) }),
      })
      // Частичное сохранение обязано быть видно: молчаливое «Сохранено» после
      // того, как город не записался, — худший исход.
      if (r?.warning) toast.err(r.warning); else toast.ok('Сохранено')
      onDone()
    } catch (e) { toast.err(e.message); setBusy(false) }
  }

  return (
    <Modal title="Изменить клиента" onClose={onClose} keepOpen>
      <label>Название<input value={f.customer} onChange={set('customer')} autoFocus /></label>
      <label>Телефон<input value={f.contact} onChange={set('contact')} placeholder="+7…" inputMode="tel" /></label>
      {/* Город — с подсказкой из уже заведённых: список сам сходится к одному
          написанию, а новый город просто вписывается сюда же. */}
      <label>Город
        <input value={f.city} onChange={set('city')} list="cities-dl" placeholder="Шиели" />
        <datalist id="cities-dl">{(cities || []).map(x => <option key={x} value={x} />)}</datalist>
      </label>
      <label>Терминалов<input type="number" min="1" value={f.terminals} onChange={set('terminals')} /></label>
      {/* Лимит — на всю точку: панель ставит его всем кассам точки, касса
          получает число в лицензии при следующей проверке (до 15 минут) */}
      <label>Телефонов и планшетов{c.point_id ? ' на точку' : ''}<input type="number" min="0" max="50" value={f.phones} onChange={set('phones')} /></label>
      {/* Цена одного продления, а не «в месяц»: кто-то платит за месяц, кто-то
          за год — приводить к общему периоду значит гадать за клиента. */}
      <label>Цена продления
        <MoneyInput value={f.price} onChange={v => setF(x => ({ ...x, price: v }))} placeholder="сколько платит за раз" />
      </label>
      <button className="bigbtn" disabled={busy || !f.customer.trim()} onClick={go}>
        {busy ? 'Секунду…' : 'Сохранить'}
      </button>
    </Modal>
  )
}

/**
 * Продление — НЕ в одно нажатие: сперва лист «Проверьте, что деньги пришли в
 * Kaspi». Сумма подставляется из цены клиента — это цена ОДНОГО продления, на
 * число месяцев она не умножается (кто-то платит за месяц, кто-то сразу за
 * год), и поле остаётся редактируемым: скидку правят прямо здесь. Срок
 * считается от конца текущего (или от сегодня, если уже истекла) — так же,
 * как его посчитает воркер (/api/renew).
 */
/** Новый срок — так же, как его посчитает сервер. */
const renewTo = (from, n) => new Date(Math.max(Date.now(), new Date(from || 0).getTime()) + n * 86400000)

export function RenewSheet({ c, kaspiPhone, onClose, onDone }) {
  const [term, setTerm] = useState(30)
  const [custom, setCustom] = useState('')
  const [amount, setAmount] = useState(c.price ?? '')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(null)      // {to, amount, msg}
  // Срок на момент открытия листа. Уходит вместе с продлением: сервер по нему
  // узнаёт повтор после потерянного ответа и второй раз не продлевает.
  const [seen, setSeen] = useState(c.expires_at || null)
  const n = term === 'custom' ? Number(custom) || 0 : term
  const name = c.customer || c.shop || c.subject
  const to = n > 0 ? fmtDate(renewTo(seen, n)) : null
  const sum = amount === '' ? null : Number(amount)
  const paidAt = paidClaim(c)

  const go = async () => {
    setBusy(true)
    try {
      const r = await api('renew', { id: c.id, days: n, amount: sum, seen })
      // Текст клиенту готовим здесь же: раньше владелец писал его руками
      // каждый раз, подставляя дату из головы.
      setDone({
        to: fmtDate(r.expires_at), amount: r.already ? r.amount : sum, warning: r.warning,
        msg: `Здравствуйте! Подписка iMag продлена до ${fmtDate(r.expires_at)}.`
          + (kaspiPhone ? ` Оплата на Kaspi: ${kaspiPhone}.` : ''),
      })
      toast.ok(`Продлено до ${fmtDate(r.expires_at)}`)
      // Список обновляем, а лист оставляем: иначе готовый текст клиенту не
      // показывался вообще, и его писали руками.
      onDone()
    } catch (e) {
      toast.err(e.message)
      // Продлили с другого устройства: показываем новый срок, и если это всё же
      // ещё одна оплата — следующее нажатие её примет
      if (e.data?.code === 'moved') { setSeen(e.data.expires_at); onDone() }
    } finally { setBusy(false) }
  }

  if (done) {
    return (
      <Modal title="Продлено" sub={name} onClose={onClose}>
        {done.warning && <div className="plate bad">{Icon.alert}{done.warning}</div>}
        <div className="plate ok">{Icon.check}Продлено до {done.to}{done.amount && !done.warning ? ` · записано ${money(done.amount).replace(' ₸', '\u00a0₸')}` : ''}</div>
        <div className="muted2">Текст клиенту — уже готов:</div>
        <textarea readOnly rows={4} value={done.msg} />
        <div className="btnrow">
          <button className="bigbtn sec" onClick={() => { navigator.clipboard?.writeText(done.msg); toast.ok('Скопировано') }}>Скопировать</button>
          <button className="bigbtn sec" onClick={onClose}>Готово</button>
        </div>
      </Modal>
    )
  }

  return (
    <Modal title="Продлить" sub={name + (seen ? ' · до ' + fmtDate(seen) : '')} onClose={onClose} keepOpen>
      <div className="plate warn">
        Проверьте, что деньги пришли в Kaspi{paidAt ? ` — клиент нажал «Я оплатил» ${agoFine(paidAt)}` : ''}
      </div>
      {!seen && <div className="plate warn">Сейчас бессрочная — станет срочной{to ? ', до ' + to : ''}</div>}
      <Seg label="Срок" value={term} onChange={setTerm}
        opts={[[30, '30 дн'], [90, '90 дн'], [365, '1 год'], ['custom', 'Другое']]} />
      {term === 'custom' && (
        <label>Дней<input type="number" min="1" value={custom} onChange={e => setCustom(e.target.value)} autoFocus /></label>
      )}
      {/* Сумма нужна для истории платежей: без неё продление запишется, но на
          вопрос «сколько он всего заплатил» ответа опять не будет. */}
      <MoneyInput big value={amount} onChange={setAmount} aria-label="Сумма" placeholder="сумма" />
      <button className="bigbtn" disabled={busy || n <= 0} onClick={go}>
        {busy ? 'Секунду…' : 'Деньги пришли — продлить'}
        {!busy && to && <small>до {to}{sum ? ' · ' + money(sum) : ''}</small>}
      </button>
    </Modal>
  )
}

// Точка — несколько касс одного магазина, которые продлеваются одной кнопкой.
// У каждой кассы остаются своя лицензия и своя цена; продление точки
// выравнивает их сроки до одной даты. Кассы про точку не знают: новый срок
// каждая подтягивает обычной проверкой лицензии.
function PointBlock({ c, points, licenses, kaspiPhone, onChanged }) {
  const [busy, setBusy] = useState(false)
  const [pick, setPick] = useState('')
  const [newName, setNewName] = useState('')
  const [renew, setRenew] = useState(false)
  const point = points.find(p => p.id === c.point_id) || null
  const members = point ? licenses.filter(l => l.point_id === point.id) : []

  const assign = async (pointId) => {
    // Добавление в точку подтягивает срок кассы к сроку точки (самый поздний
    // среди её касс) — показываем это ДО нажатия, сервер делает то же самое
    if (pointId) {
      const others = licenses.filter(l => String(l.point_id) === String(pointId) && l.id !== c.id && !l.revoked && l.expires_at)
      const target = others.reduce((a, l) => (!a || new Date(l.expires_at) > new Date(a) ? l.expires_at : a), null)
      if (target && c.expires_at && new Date(c.expires_at) < new Date(target)) {
        const gift = Math.max(0, daysLeft(target) - Math.max(0, daysLeft(c.expires_at) ?? 0))
        if (!await confirmDialog({
          title: 'Добавить в точку?',
          message: `У точки один срок: касса будет работать до ${fmtDate(target)} (сейчас до ${fmtDate(c.expires_at)}) — это +${gift} дн. Доплату за них возьмите отдельно.`,
        })) return
      }
    }
    setBusy(true)
    try {
      const r = await api('points/assign', { license_id: c.id, point_id: pointId })
      toast.ok(!pointId ? 'Убрана из точки' : r?.aligned ? `Добавлена в точку, срок — до ${fmtDate(r.aligned.to)}` : 'Добавлена в точку')
      onChanged()
    } catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }
  const create = async () => {
    setBusy(true)
    try {
      const r = await api('points/save', { name: newName })
      await api('points/assign', { license_id: c.id, point_id: r.point.id })
      toast.ok(`Точка «${r.point.name}» создана`); setNewName(''); onChanged()
    } catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }

  return (
    <div>
      {point ? (
        <>
          <div style={{ margin: '10px 0 6px' }}>{point.name} · касс: {members.length}</div>
          <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: '1fr auto auto', gap: '5px 12px' }}>
            {members.map(m => (
              <div key={m.id} style={{ display: 'contents' }}>
                <dt>{m.customer}</dt>
                <dd style={{ margin: 0 }} className="muted2">{m.expires_at ? `до ${fmtDate(m.expires_at)}` : 'бессрочно'}</dd>
                <dd style={{ margin: 0 }}>{m.price ? money(m.price) : <span className="muted2">—</span>}</dd>
              </div>
            ))}
          </dl>
          <div className="row" style={{ marginTop: 14 }}>
            <button className="btn pri" disabled={busy} onClick={() => setRenew(true)}>Продлить точку</button>
            <button className="btn ghost" disabled={busy} onClick={() => assign(null)}>Убрать из точки</button>
          </div>
        </>
      ) : (
        <>
          <div className="muted2" style={{ margin: '10px 0' }}>Кассы одного магазина в точке продлеваются одной кнопкой, до одной даты.</div>
          {points.length > 0 && (
            <div className="row">
              <select value={pick} onChange={e => setPick(e.target.value)}>
                <option value="">Выберите точку…</option>
                {points.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <button className="btn" disabled={busy || !pick} onClick={() => assign(pick)}>Добавить</button>
            </div>
          )}
          <div className="row" style={{ marginTop: 8 }}>
            <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="Новая точка, напр. «Магазин Улжан»" />
            <button className="btn" disabled={busy || !newName.trim()} onClick={create}>Создать</button>
          </div>
        </>
      )}
      {renew && point && <PointRenewModal point={point} members={members} kaspiPhone={kaspiPhone}
        onClose={() => setRenew(false)} onDone={onChanged} />}
    </div>
  )
}

export function PointRenewModal({ point, members, kaspiPhone, onlyThis, onOnlyThis, onClose, onDone }) {
  const [days, setDays] = useState(30)
  // Бессрочную и отозванную кассу продление точки не трогает (сервер — так же)
  const due = members.filter(m => !m.revoked && m.expires_at)
  // Сумма — цены продлеваемых касс точки: в 9 случаях из 10 платят ровно её
  const sum = due.reduce((a, m) => a + (Number(m.price) || 0), 0)
  const [amount, setAmount] = useState(sum || '')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  // Чем закончилось продление: окно остаётся открытым (текст клиенту), а
  // кассы точки уже обновились — подсказка без этого считала СЛЕДУЮЩЕЕ
  // продление и показывала дату на n дней дальше той, что записана
  const [doneTo, setDoneTo] = useState(null)
  const n = Number(days) || 0
  const [seen, setSeen] = useState(() => due.reduce((a, m) => (!a || new Date(m.expires_at) > new Date(a) ? m.expires_at : a), null))
  const left = members.length - due.length

  const go = async () => {
    setBusy(true)
    try {
      const r = await api('points/renew', { point_id: point.id, days: n, amount: amount === '' ? null : Number(amount), seen })
      if (r.warning) toast.err(r.warning)
      setDoneTo(r.expires_at)
      setMsg(`Здравствуйте! Подписка iMag на ${r.count} ${plural(r.count, ['кассу', 'кассы', 'касс'])} продлена до ${fmtDate(r.expires_at)}.`
        + (kaspiPhone ? ` Оплата на Kaspi: ${kaspiPhone}.` : ''))
      toast.ok(`Точка продлена до ${fmtDate(r.expires_at)}`)
      onDone()
    } catch (e) {
      toast.err(e.message)
      if (e.data?.code === 'moved') { setSeen(e.data.expires_at); onDone() }
    } finally { setBusy(false) }
  }

  return (
    <Modal title={doneTo ? 'Продлено' : 'Продлить точку'} onClose={onClose} keepOpen
      sub={`${point.name}: ${members.map(m => m.customer).join(', ')}`}>
      {!doneTo && <>
      <div className="plate warn">Проверьте, что деньги пришли в Kaspi</div>
      {left > 0 && <div className="plate mut">Без изменений: {members.filter(m => !due.includes(m)).map(m => `${m.customer} — ${m.revoked ? 'отозвана' : 'бессрочная'}`).join(', ')}</div>}
      <Seg label="Срок" value={[30, 90, 365].includes(n) ? n : 'custom'}
        onChange={v => setDays(v === 'custom' ? '' : v)}
        opts={[[30, '30 дн'], [90, '90 дн'], [365, '1 год'], ['custom', 'Другое']]} />
      {![30, 90, 365].includes(n) && (
        <label>Дней<input type="number" min="1" value={days} onChange={e => setDays(e.target.value)} /></label>
      )}
      <label>За всю точку
        <MoneyInput big value={amount} onChange={setAmount} placeholder="сумма" />
      </label>
      </>}
      {doneTo && <div className="plate ok">{Icon.check}{left ? 'Кассы' : 'Все кассы'} точки — до {fmtDate(doneTo)}</div>}
      {msg && <>
        <textarea readOnly rows={3} value={msg} />
        <button className="btn" onClick={() => { navigator.clipboard.writeText(msg); toast.ok('Скопировано') }}>
          Скопировать текст клиенту
        </button>
      </>}
      {!doneTo && <button className="bigbtn" disabled={busy || n <= 0 || !due.length} onClick={go}>
        {busy ? 'Секунду…' : 'Деньги пришли — продлить точку'}
        {!busy && n > 0 && <small>до {fmtDate(renewTo(seen, n))}{amount !== '' ? ' · ' + money(amount) : ''}</small>}
      </button>}
      {!doneTo && onOnlyThis && <button className="btn ghost" onClick={onOnlyThis}>Продлить только {onlyThis}</button>}
      {doneTo && <button className="bigbtn sec" onClick={onClose}>Готово</button>}
    </Modal>
  )
}

// Код сброса PIN администратора. Клиент забыл PIN админа — на кассе «Забыли
// PIN администратора?» показывает код компьютера, здесь — одноразовый код
// для него (живёт 2 часа). Касса примет его только на своём компьютере.
function PinResetCode({ c }) {
  const [busy, setBusy] = useState(false)
  const [got, setGot] = useState(null)
  const issue = async () => {
    setBusy(true)
    try { setGot(await api('pinResetCode', { license_id: c.id })) }
    catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }
  return (
    <div className="row" style={{ marginTop: 10 }}>
      <button className="btn ghost" disabled={busy || !c.machine_id} onClick={issue}>Код сброса PIN</button>
      {got && (
        <Modal title="Код сброса PIN" onClose={() => setGot(null)}>
          <div className="muted2">Для компьютера {got.machine} · действует до {new Date(got.expires_at).toLocaleString('ru-RU')} · один раз.
            Отправьте клиенту: на кассе «Забыли PIN администратора?» → вставить код → новый PIN.</div>
          <div style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12, wordBreak: 'break-all', margin: '10px 0' }}>
            {got.code} <CopyBtn text={got.code} title="Скопировать код" />
          </div>
        </Modal>
      )}
    </div>
  )
}

// Восстановление облачной копии после поломки: ключ, которым касса шифрует
// копию, она сдаёт сама. Клиент поставил программу заново и активировал ту
// же лицензию — владелец разрешает здесь восстановление, касса забирает
// ключ и свою копию (Настройки → Бэкапы → «Восстановить через разработчика»).
const AUDIT_RU = { allow: 'разрешено восстановление', reveal: 'просмотр ключа', fetch: 'касса забрала ключ', deposit_new: 'касса сдала ключ', deposit_conflict: 'пришёл другой ключ — оставлен прежний',
  unbind: 'отвязана от компьютера', keys_copied_in: 'ключи перенесены сюда', keys_copied_out: 'ключи перенесены на другую лицензию' }
// Есть ли с чего восстановить кассу, если компьютер сгорит. Красное — касса на
// связи, а копия старая: выключенной кассе копировать нечего.
function CopyAge({ c }) {
  if (!c.key_at) return 'ключ не сдан'
  if (c.copy === undefined) return 'дата копии неизвестна'
  const online = (daysAgo(c.last_seen_at) ?? 99) <= 2
  if (!c.copy) return <span className={online ? 't-red' : ''}>копии нет</span>
  const old = online && daysAgo(c.copy.at) > 3
  const mb = c.copy.size ? ` · ${Math.max(1, Math.round(c.copy.size / 1048576))} МБ` : ''
  return <span className={old ? 't-red' : ''}>{agoText(c.copy.at)}{mb}</span>
}

function RestoreBlock({ c, licenses = [], onChanged }) {
  const [busy, setBusy] = useState(false)
  const [shown, setShown] = useState(null)
  const [from, setFrom] = useState('')
  // Откуда можно взять ключи: другие лицензии, у которых ключ сдан
  const donors = licenses.filter(l => l.id !== c.id && l.key_at)
  const copyKeys = async () => {
    const d = donors.find(l => l.id === from)
    if (!d || !await confirmDialog({
      title: 'Перенести ключи',
      message: `Ключи восстановления «${d.customer}» скопируются лицензии «${c.customer}». Делайте так, только если это одна и та же касса на новом компьютере.`,
      confirmText: 'Перенести',
    })) return
    setBusy(true)
    try { await api('keys/copy', { from_id: d.id, to_id: c.id }); toast.ok('Ключи перенесены'); setFrom(''); onChanged() }
    catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }
  const allowed = c.restore_until && new Date(c.restore_until).getTime() > Date.now()

  const allow = async () => {
    if (!await confirmDialog({
      title: 'Разрешить восстановление',
      message: `Касса с лицензией «${c.customer}» в течение суток сможет забрать ключ и восстановить свою облачную копию. Разрешайте, только если клиент сам попросил.`,
      confirmText: 'Разрешить',
    })) return
    setBusy(true)
    try { await api('keys/allow', { license_id: c.id, hours: 24 }); toast.ok('Разрешено на 24 часа'); onChanged() }
    catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }
  const reveal = async () => {
    setBusy(true)
    try { setShown(await api('keys/reveal', { license_id: c.id })) }
    catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }

  return (
    <div>
      <div style={{ marginBottom: 10 }}>
        {c.key_at
          ? <>Ключ сдан · {fmtDate(c.key_at)}</>
          : <span className="muted2">Касса ещё не сдала ключ — сдаст сама после обновления, при связи с интернетом.</span>}
      </div>
      {allowed && <div style={{ marginBottom: 10 }}><Tag tone="warn">разрешено до {new Date(c.restore_until).toLocaleString('ru-RU')}</Tag></div>}
      <div className="row">
        <button className="btn" disabled={busy || !c.key_at} onClick={allow}>Разрешить восстановление (24 ч)</button>
        <button className="btn ghost" disabled={busy || !c.key_at} onClick={reveal}>Показать ключ</button>
      </div>
      {/* Новую лицензию уже выдали по заявке с нового компьютера — ключ лежит
          у старой. Без переноса восстановление ответило бы «ключ не сдан». */}
      {donors.length > 0 && (
        <div className="row" style={{ marginTop: 10 }}>
          <select value={from} onChange={e => setFrom(e.target.value)}>
            <option value="">Ключи с другой лицензии…</option>
            {donors.map(l => <option key={l.id} value={l.id}>{l.customer}</option>)}
          </select>
          <button className="btn ghost" disabled={busy || !from} onClick={copyKeys}>Перенести ключи</button>
        </div>
      )}
      {shown && (
        <Modal title="Ключ восстановления" onClose={() => setShown(null)}>
          <div className="muted2">Просмотр записан в журнал. Ключ открывает облачную копию базы клиента — никому не пересылайте.</div>
          {shown.keys.map(k => (
            <div key={k.venue_id} style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12, wordBreak: 'break-all', margin: '8px 0' }}>
              заведение {k.venue_id}<br />ключ {k.venue_key} <CopyBtn text={k.venue_key} title="Скопировать ключ" />
              <div className="muted2">сдан {fmtDate(k.updated_at)}{k.app_version ? ` · v${k.app_version}` : ''}</div>
            </div>
          ))}
          {shown.audit.length > 0 && <>
            <b>Журнал</b>
            {shown.audit.map((a, i) => (
              <div key={i} className="muted2">{new Date(a.created_at).toLocaleString('ru-RU')} — {AUDIT_RU[a.action] ?? a.action}{a.note ? ` (${a.note})` : ''}</div>
            ))}
          </>}
        </Modal>
      )}
    </div>
  )
}
