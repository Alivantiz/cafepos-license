// Карточка клиента — то, чего в панели не было вообще: всё про одно заведение
// на одной странице. Раньше владелец видел строку таблицы и кнопку «Продлить»,
// а на вопрос «как у них дела» ответа не было нигде.
import { useState } from 'react'
import { api, useApi, fmtDate, daysLeft, daysAgo, money, agoText, agoFine, plural, paidClaim, hhmm } from '../api'
import { Tile, Chart, Tag, Modal, toast, confirmDialog, calendar, CopyBtn } from '../ui'

export default function ClientCard({ c, kaspiPhone, cities, onBack, onChanged, onIssueFor, missingCols, points = [], licenses = [] }) {
  const [renew, setRenew] = useState(false)
  const [edit, setEdit] = useState(false)
  const [snooze, setSnooze] = useState(false)
  const [notes, setNotes] = useState(c.notes || '')
  const [busy, setBusy] = useState(false)
  // Календарь, а не порядок точек: дни без продаж в данных отсутствуют,
  // и без раскладки провал «неделю не работали» на графике не виден.
  const days = calendar(c.days, 30)
  const trial = c.kind === 'trial'

  const save = async () => {
    setBusy(true)
    try { await api('edit', { id: c.id, notes }); toast.ok('Заметка сохранена'); onChanged() }
    catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }
  const setRevoked = async (flag) => {
    // Отзыв ломает работу клиента мгновенно, а кнопка стоит рядом с «Продлить».
    // Промах в восемь пикселей стоил бы звонка от клиента.
    if (flag && !await confirmDialog({
      title: 'Отозвать лицензию',
      message: `Касса у «${c.customer}» перестанет работать сразу после следующей проверки.`,
      confirmText: 'Отозвать',
    })) return
    setBusy(true)
    try {
      await api('revoke', { id: c.id, revoked: flag })
      toast.ok(flag ? 'Лицензия отозвана' : 'Лицензия возвращена'); onChanged()
    } catch (e) { toast.err(e.message) } finally { setBusy(false) }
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
    setBusy(true)
    try {
      await api('edit', { id: c.id, hidden: flag })
      toast.ok(flag ? 'Скрыта из списка и сводки' : 'Возвращена в список'); onChanged()
    } catch (e) { toast.err(e.message) } finally { setBusy(false) }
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
    setBusy(true)
    try {
      await api('license/unbind', { id: c.id })
      navigator.clipboard?.writeText(c.subject).catch(() => {})
      toast.ok('Отвязана. Код активации скопирован — отправьте клиенту')
      onChanged()
    } catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }

  // Уход с карточки терял набранную заметку молча. Предупреждаем.
  const dirty = notes !== (c.notes || '')
  const leave = async () => {
    if (dirty && !await confirmDialog({
      title: 'Заметка не сохранена',
      message: 'Уйти и потерять набранный текст?',
      confirmText: 'Уйти',
    })) return
    onBack()
  }

  // Отложенный клиент остаётся в списках и в цифрах — он лишь не попадает в
  // «требует внимания сегодня» до этой даты.
  const snoozedTill = c.snoozed_until && c.snoozed_until > new Date().toISOString().slice(0, 10)
    ? c.snoozed_until : null
  const unsnooze = async () => {
    setBusy(true)
    try { await api('edit', { id: c.id, snoozed_until: null }); toast.ok('Вернули во «внимание»'); onChanged() }
    catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }

  const left = daysLeft(c.expires_at)
  const paidAt = trial ? null : paidClaim(c)
  const grow = c.prevRevenue7 > 0 ? Math.round((c.revenue7 - c.prevRevenue7) / c.prevRevenue7 * 100) : null

  return (
    <>
      <div className="row" style={{ marginBottom: 16 }}>
        <button className="btn ghost" onClick={leave}>← Назад</button>
        <h1 style={{ marginLeft: 4 }}>{c.customer || c.shop || c.machine_id || c.subject}</h1>
        {trial ? <Tag tone="warn">пробная установка</Tag>
          : c.revoked ? <Tag tone="bad">отозвана</Tag>
            : left !== null && left <= 0 ? <Tag tone="bad">истекла</Tag>
              : <Tag tone="ok">{left === null ? 'бессрочная' : `до ${fmtDate(c.expires_at)}`}</Tag>}
        {c.hidden && <Tag>скрыта из сводки</Tag>}
        {snoozedTill && <Tag>отложен до {fmtDate(snoozedTill)}</Tag>}
        {/* Телефон рядом с именем: сводка говорит «эта касса молчит, позвони» —
            значит звонить надо отсюда, а не искать контакт в заметке. */}
        {c.city && <span className="tag">{c.city}</span>}
        {c.contact && <a className="tag" href={`tel:${String(c.contact).replace(/[^\d+]/g, '')}`}>{c.contact}</a>}
        {!trial && <button className="btn ghost sm spacer" onClick={() => setEdit(true)}>Изменить</button>}
      </div>

      {!c.telemetry && (
        <div className="card" style={{ marginBottom: 16, borderColor: 'var(--warn)' }}>
          <b>Данных о работе нет.</b>{' '}
          <span className="muted">Касса ещё не обновилась до версии, которая отправляет итоги дня.
            Лицензия и связь при этом видны — они приходят по старому каналу.</span>
        </div>
      )}

      {/* SOS: касса сама сообщила, что заблокирована или на отсрочке. Свежее
          недели — тревога; старое не показываем: раз связь идёт и статуса
          нового нет, проблема решена. Журнал — не автоматом, а по кнопке:
          если он не пришёл за 15–20 минут, у кассы нет интернета, и это само
          по себе диагноз. */}
      {c.last_sos && daysAgo(c.last_sos_at) != null && daysAgo(c.last_sos_at) <= 7 && (() => {
        // Вылечилась ли касса. «Связь» ставит только ЗДОРОВЫЙ звонок: у
        // сломанной нет id лицензии, и облако выходит раньше этой отметки. Если
        // связь новее SOS — беда позади, и красным кричать больше не о чем.
        // Раньше метка не гасла, и починенный клиент неделю висел красным;
        // к вечно красному быстро привыкают и перестают его читать.
        const fixed = c.last_seen_at && new Date(c.last_seen_at) > new Date(c.last_sos_at)
        const what = c.last_sos.grace
          ? `${c.last_sos.grace} (дорабатывала смену по отсрочке)` : c.last_sos.status
        if (fixed) {
          return (
            <div className="muted2" style={{ marginBottom: 16 }}>
              Касса сообщала о проблеме {agoText(c.last_sos_at)} (статус {what},
              версия {c.last_sos.app || '—'}) — с тех пор вышла на связь и работает.
            </div>
          )
        }
        return (
          <div className="card" style={{ borderColor: 'var(--bad)', marginBottom: 16 }}>
            <b style={{ color: 'var(--bad)' }}>Касса сообщала о проблеме</b>{' '}
            <span className="muted2">{agoText(c.last_sos_at)} · версия {c.last_sos.app || '—'}</span>
            <div className="muted2" style={{ marginTop: 4 }}>статус: <b>{what}</b></div>
          </div>
        )
      })()}

      {/* Клиент перевёл деньги и нажал на кассе «Я оплатил» — касса стоит и
          ждёт. Продлить — то же окно, что у кнопки ниже: своей логики
          продления здесь нет. */}
      {paidAt && (
        <div className="card" style={{ borderColor: 'var(--warn)', marginBottom: 16 }}>
          <div className="row">
            <div>
              <b>{`Оплатил(а) в ${hhmm(paidAt)} — проверьте Kaspi`}</b>
              <div className="muted2" style={{ marginTop: 4 }}>
                {daysAgo(paidAt) > 0 ? `${fmtDate(paidAt)} · ` : ''}клиент нажал на кассе «Я оплатил». Касса откроется сама: в первые 10 минут после нажатия — за полминуты, позже — до 15 минут.
              </div>
            </div>
            <button className="btn pri spacer" onClick={() => setRenew(true)}>Продлить</button>
          </div>
        </div>
      )}

      {c.kind !== 'trial' && c.id && <LogRequest c={c} onDone={onChanged} missingCols={missingCols} />}
      {c.kind !== 'trial' && c.id && <CmdPanel c={c} onDone={onChanged} missingCols={missingCols} />}

      <div className="grid tiles" style={{ marginBottom: 16 }}>
        <Tile label="Выручка за 7 дней" value={money(c.revenue7 || 0)}
          hint={grow !== null ? `${grow >= 0 ? '+' : ''}${grow}% к прошлой неделе` : 'сравнить не с чем'}
          tone={grow !== null && grow < -30 ? 'bad' : undefined} />
        <Tile label="Выручка за 30 дней" value={money(c.revenue30 || 0)}
          hint={`${c.receipts30 || 0} чеков`} />
        <Tile label="Средний чек" value={c.avgCheck ? money(c.avgCheck) : '—'} hint="за 30 дней" />
        <Tile label="Последняя продажа"
          value={agoText(c.last_sale_at, c.telemetry ? 'продаж не было' : 'связи не было')}
          tone={(daysAgo(c.last_sale_at) ?? 99) >= 3 ? 'bad' : undefined}
          hint={c.last_sale_at ? fmtDate(c.last_sale_at)
            : c.usage_at ? `итоги от кассы: ${agoText(c.usage_at)}`
              : 'касса ещё не отчитывалась'} />
        <Tile label="Касс / точек" value={`${c.registers ?? '—'} / ${c.locations ?? '—'}`}
          hint={c.app_version ? 'версия ' + c.app_version : ''} />
      </div>

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="row" style={{ marginBottom: 10 }}>
          <b>Выручка по дням</b><span className="muted2">последние 30 дней</span>
        </div>
        <Chart days={days} />
      </div>

      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))' }}>
        <div className="card">
          <b>Лицензия</b>
          <dl style={{ margin: '10px 0 0', display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '7px 14px' }}>
            <dt className="muted2">Код</dt>
            {/* Значок, а не слово «копировать»: рядом с длинным кодом оно не
                помещалось в строку и уносило кнопку на следующую. */}
            <dd style={{ margin: 0, fontFamily: 'ui-monospace, monospace', fontSize: 12, wordBreak: 'break-all' }}>
              {c.subject}{' '}
              <CopyBtn text={c.subject} title="Скопировать код" />
            </dd>
            {/* У пробы код и «компьютер» — одно и то же, а терминалы и дата
                выпуска лицензии смысла не имеют: показывать их незачем. */}
            {!trial && <>
              <dt className="muted2">Компьютер</dt>
              <dd style={{ margin: 0, fontFamily: 'ui-monospace, monospace', fontSize: 12 }}>
                {c.machine_id || 'не привязана'}
                {c.machine_id && <> <CopyBtn text={c.machine_id} title="Скопировать код компьютера" /></>}</dd>
              <dt className="muted2">Терминалов</dt><dd style={{ margin: 0 }}>{c.terminals ?? 1}</dd>
              <dt className="muted2">Телефонов и планшетов</dt><dd style={{ margin: 0 }}>{c.phones ?? 1}{c.point_id ? ' на точку' : ''}</dd>
              <dt className="muted2">Цена продления</dt>
              <dd style={{ margin: 0 }}>{c.price ? money(c.price) : <span className="muted2">не указана</span>}</dd>
              <dt className="muted2">Заведена</dt><dd style={{ margin: 0 }}>{fmtDate(c.created_at)}</dd>
            </>}
            <dt className="muted2">Связь</dt><dd style={{ margin: 0 }}>{agoFine(c.last_seen_at)}</dd>
            {trial && <><dt className="muted2">Проба с</dt><dd style={{ margin: 0 }}>{fmtDate(c.started_at)}</dd></>}
          </dl>
          {/* Горячий триал — главный повод действовать, а действия из карточки
              не было: приходилось идти в «Клиенты» и копировать код компьютера
              из другой вкладки. */}
          {trial && (
            <div className="row" style={{ marginTop: 14 }}>
              <button className="btn pri" onClick={() => onIssueFor?.(c)}>Выпустить лицензию</button>
            </div>
          )}
          {!trial && (
            <div className="row" style={{ marginTop: 14 }}>
              <button className="btn pri" onClick={() => setRenew(true)}>Продлить</button>
              <button className="btn" disabled={busy} onClick={() => setRevoked(!c.revoked)}>
                {c.revoked ? 'Вернуть доступ' : 'Отозвать'}
              </button>
              {/* «Позвонил, договорились на среду» — до среды дёргать не о чем,
                  но клиент продолжает висеть в блоке внимания каждый день. */}
              {snoozedTill
                ? <button className="btn ghost" disabled={busy} onClick={unsnooze}>Вернуть во «внимание»</button>
                : <button className="btn ghost" disabled={busy} onClick={() => setSnooze(true)}>Отложить</button>}
              <button className="btn ghost" disabled={busy} onClick={() => setHidden(!c.hidden)}>
                {c.hidden ? 'Вернуть в список' : 'Скрыть'}
              </button>
              {c.machine_id && <button className="btn ghost" disabled={busy} onClick={unbind}>Перенести на новый компьютер</button>}
            </div>
          )}
        </div>

        {!trial && <History rows={c.renewals} />}

        {!trial && <PointBlock c={c} points={points} licenses={licenses} kaspiPhone={kaspiPhone} onChanged={onChanged} />}

        {!trial && <RestoreBlock c={c} licenses={licenses} onChanged={onChanged} />}

        {!trial && (
          <div className="card">
            <b>Заметка</b>
            <textarea rows={5} value={notes} onChange={e => setNotes(e.target.value)}
              placeholder="Чем занимаются, кто контактное лицо, о чём договорились"
              style={{ marginTop: 10, resize: 'vertical' }} />
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn" disabled={busy || !dirty} onClick={save}>Сохранить</button>
            </div>
          </div>
        )}
      </div>

      {renew && <RenewModal c={c} kaspiPhone={kaspiPhone}
        onClose={() => setRenew(false)} onDone={onChanged} />}
      {edit && <EditModal c={c} cities={cities} onClose={() => setEdit(false)}
        onDone={() => { setEdit(false); onChanged() }} />}
      {snooze && <SnoozeModal c={c} onClose={() => setSnooze(false)}
        onDone={() => { setSnooze(false); onChanged() }} />}
    </>
  )
}

// История продлений. Раньше от платежа не оставалось ничего, кроме сдвинутой
// даты: сколько клиент уже заплатил и как давно он с нами — узнать было негде.
function History({ rows }) {
  const list = rows || []
  const total = list.reduce((s, r) => s + (r.amount || 0), 0)
  return (
    <div className="card">
      <div className="row">
        <b>Продления</b>
        {total > 0 && <span className="muted2 spacer">всего {money(total)}</span>}
      </div>
      {!list.length && <div className="empty" style={{ padding: '18px 0' }}>
        Продлений ещё не было. Они начнут записываться с первого продления из панели.
      </div>}
      {list.slice(0, 12).map((r, i) => (
        <div key={i} className="row" style={{ padding: '8px 0', borderTop: '1px solid var(--line)' }}>
          <span className="muted2">{fmtDate(r.created_at)}</span>
          <span>+{r.days} дн</span>
          <span className="spacer" />
          {r.amount ? <span>{money(r.amount)}</span> : <span className="muted2">сумма не записана</span>}
        </div>
      ))}
    </div>
  )
}

// «Отложить до даты»: клиент никуда не девается, но до этого дня не попадает
// в блок «требует внимания сегодня».
// Команды кассе — тем же каналом, что журнал: слово ложится в строку лицензии,
// касса забирает его при следующем звонке /status, выполняет и отчитывается.
// Список закрыт с обеих сторон (панель и касса), сюда попадает только то, что
// касса умеет сама. Ехать в магазин ради «перезапустите программу» не надо.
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
    <div className="card" style={{ marginBottom: 16 }}>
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
    <div className="card" style={{ marginBottom: 16 }}>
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

function SnoozeModal({ c, onClose, onDone }) {
  const plus = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10)
  const [date, setDate] = useState(plus(7))
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true)
    try { await api('edit', { id: c.id, snoozed_until: date }); toast.ok('Отложено'); onDone() }
    catch (e) { toast.err(e.message); setBusy(false) }
  }
  return (
    <Modal title="Отложить до даты" onClose={onClose} keepOpen>
      <div className="muted2">
        «{c.customer}» до этой даты не будет попадать в «требует внимания сегодня».
        В списке клиентов и в цифрах он остаётся.
      </div>
      <div className="row">
        {[3, 7, 30].map(d => (
          <button key={d} className={'btn sm' + (date === plus(d) ? ' on' : '')} aria-pressed={date === plus(d)}
            onClick={() => setDate(plus(d))}>
            {d === 30 ? 'месяц' : d + ' дн'}
          </button>
        ))}
      </div>
      <label>До<input type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
      <div className="row">
        <button className="btn ghost spacer" onClick={onClose}>Отмена</button>
        <button className="btn pri" disabled={busy || !date} onClick={go}>
          {busy ? 'Секунду…' : 'Отложить'}
        </button>
      </div>
    </Modal>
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
      <label>Цена продления, ₸
        <input type="number" min="0" value={f.price} onChange={set('price')} placeholder="сколько платит за раз" />
      </label>
      <div className="row">
        <button className="btn ghost spacer" onClick={onClose}>Отмена</button>
        <button className="btn pri" disabled={busy || !f.customer.trim()} onClick={go}>
          {busy ? 'Секунду…' : 'Сохранить'}
        </button>
      </div>
    </Modal>
  )
}

function RenewModal({ c, kaspiPhone, onClose, onDone }) {
  const [days, setDays] = useState(30)
  // Сумма подставляется из цены клиента: в 9 случаях из 10 платят ровно её,
  // а поправить разовую скидку можно прямо здесь.
  const [amount, setAmount] = useState(c.price ?? '')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const n = Number(days) || 0

  const go = async () => {
    setBusy(true)
    try {
      const r = await api('renew', { id: c.id, days: Number(days), amount: amount === '' ? null : Number(amount) })
      // Текст клиенту готовим здесь же: раньше владелец писал его руками
      // каждый раз, подставляя дату из головы.
      setMsg(`Здравствуйте! Подписка iMag продлена до ${fmtDate(r.expires_at)}.`
        + (kaspiPhone ? ` Оплата на Kaspi: ${kaspiPhone}.` : ''))
      toast.ok(`Продлено до ${fmtDate(r.expires_at)}`)
      // Карточку обновляем, но окно оставляем открытым: иначе готовый текст
      // клиенту не показывался вообще, и его писали руками.
      onDone()
    } catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }

  return (
    <Modal title="Продлить подписку" onClose={onClose} keepOpen>
      <div className="muted2">{c.customer}</div>
      {/* Подпись у поля и выбранный пресет подсвечен: голое «30» рядом с
          кнопками «30 дн / 90 дн / 1 год» не говорило, что это и что выбрано. */}
      <div className="row" style={{ alignItems: 'flex-end' }}>
        <label style={{ maxWidth: 110 }}>Дней
          <input type="number" min="1" value={days} onChange={e => setDays(e.target.value)} /></label>
        {[30, 90, 365].map(d => (
          <button key={d} className={'btn sm' + (n === d ? ' on' : '')} aria-pressed={n === d}
            onClick={() => setDays(d)}>{d === 365 ? '1 год' : d + ' дн'}</button>
        ))}
      </div>
      {/* Сумма нужна для истории платежей: без неё продление запишется, но на
          вопрос «сколько он всего заплатил» ответа опять не будет. */}
      <label>Сумма, ₸
        <input type="number" min="0" value={amount} onChange={e => setAmount(e.target.value)}
          placeholder={c.price ? '' : 'необязательно'} />
      </label>
      {/* Дату видно ДО нажатия: раньше она появлялась только в ответе сервера */}
      <div className="muted2">
        {n > 0 ? `Продлится до ${fmtDate(new Date(Math.max(Date.now(), new Date(c.expires_at || 0).getTime()) + n * 86400000))}`
          : 'Укажите число дней'}
      </div>
      {msg && <>
        <textarea readOnly rows={3} value={msg} />
        <button className="btn" onClick={() => { navigator.clipboard.writeText(msg); toast.ok('Скопировано') }}>
          Скопировать текст клиенту
        </button>
      </>}
      <div className="row">
        <button className="btn ghost spacer" onClick={onClose}>Закрыть</button>
        <button className="btn pri" disabled={busy || n <= 0} onClick={go}>{busy ? 'Секунду…' : 'Продлить'}</button>
      </div>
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
      const others = licenses.filter(l => String(l.point_id) === String(pointId) && l.id !== c.id && l.expires_at)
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
    <div className="card">
      <b>Точка</b>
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

function PointRenewModal({ point, members, kaspiPhone, onClose, onDone }) {
  const [days, setDays] = useState(30)
  // Сумма — цены всех касс точки: в 9 случаях из 10 платят ровно её
  const sum = members.reduce((a, m) => a + (Number(m.price) || 0), 0)
  const [amount, setAmount] = useState(sum || '')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  // Чем закончилось продление: окно остаётся открытым (текст клиенту), а
  // кассы точки уже обновились — подсказка без этого считала СЛЕДУЮЩЕЕ
  // продление и показывала дату на n дней дальше той, что записана
  const [doneTo, setDoneTo] = useState(null)
  const n = Number(days) || 0
  const latest = Math.max(Date.now(), ...members.map(m => m.expires_at ? new Date(m.expires_at).getTime() : 0))

  const go = async () => {
    setBusy(true)
    try {
      const r = await api('points/renew', { point_id: point.id, days: n, amount: amount === '' ? null : Number(amount) })
      setDoneTo(r.expires_at)
      setMsg(`Здравствуйте! Подписка iMag на ${r.count} ${plural(r.count, ['кассу', 'кассы', 'касс'])} продлена до ${fmtDate(r.expires_at)}.`
        + (kaspiPhone ? ` Оплата на Kaspi: ${kaspiPhone}.` : ''))
      toast.ok(`Точка продлена до ${fmtDate(r.expires_at)}`)
      onDone()
    } catch (e) { toast.err(e.message) } finally { setBusy(false) }
  }

  return (
    <Modal title="Продлить точку" onClose={onClose} keepOpen>
      <div className="muted2">{point.name}: {members.map(m => m.customer).join(', ')}</div>
      {/* Подпись у поля и выбранный пресет подсвечен: голое «30» рядом с
          кнопками «30 дн / 90 дн / 1 год» не говорило, что это и что выбрано. */}
      <div className="row" style={{ alignItems: 'flex-end' }}>
        <label style={{ maxWidth: 110 }}>Дней
          <input type="number" min="1" value={days} onChange={e => setDays(e.target.value)} /></label>
        {[30, 90, 365].map(d => (
          <button key={d} className={'btn sm' + (n === d ? ' on' : '')} aria-pressed={n === d}
            onClick={() => setDays(d)}>{d === 365 ? '1 год' : d + ' дн'}</button>
        ))}
      </div>
      <label>Сумма за всю точку, ₸
        <input type="number" min="0" value={amount} onChange={e => setAmount(e.target.value)} placeholder="необязательно" />
      </label>
      <div className="muted2">
        {doneTo ? `Продлено: все кассы точки — до ${fmtDate(doneTo)}`
          : n > 0 ? `Все кассы точки — до ${fmtDate(new Date(latest + n * 86400000))}` : 'Укажите число дней'}
      </div>
      {msg && <>
        <textarea readOnly rows={3} value={msg} />
        <button className="btn" onClick={() => { navigator.clipboard.writeText(msg); toast.ok('Скопировано') }}>
          Скопировать текст клиенту
        </button>
      </>}
      <div className="row">
        <button className="btn ghost spacer" onClick={onClose}>Закрыть</button>
        <button className="btn pri" disabled={busy || n <= 0 || !!doneTo} onClick={go}>{busy ? 'Секунду…' : doneTo ? 'Продлено' : 'Продлить'}</button>
      </div>
    </Modal>
  )
}

// Восстановление облачной копии после поломки: ключ, которым касса шифрует
// копию, она сдаёт сама. Клиент поставил программу заново и активировал ту
// же лицензию — владелец разрешает здесь восстановление, касса забирает
// ключ и свою копию (Настройки → Бэкапы → «Восстановить через разработчика»).
const AUDIT_RU = { allow: 'разрешено восстановление', reveal: 'просмотр ключа', fetch: 'касса забрала ключ', deposit_new: 'касса сдала ключ', deposit_conflict: 'пришёл другой ключ — оставлен прежний',
  unbind: 'отвязана от компьютера', keys_copied_in: 'ключи перенесены сюда', keys_copied_out: 'ключи перенесены на другую лицензию' }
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
    <div className="card">
      <b>Восстановление облачной копии</b>
      <div style={{ margin: '10px 0' }}>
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
