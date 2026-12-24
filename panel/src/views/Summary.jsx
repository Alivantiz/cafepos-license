// Главная — ответ на вопрос «что ждёт меня прямо сейчас». Сверху блок
// «Требует действия» — только когда в нём что-то есть: клиент нажал «Я
// оплатил», пришла заявка, касса не работает. Дел нет — одна строка «Всё
// спокойно», а экран занят обычным обзором: деньги, четыре счётчика, Claude API,
// лимиты сервисов.
//
// Звонков и WhatsApp здесь нет намеренно: сводка — про решения, звонят из
// карточки клиента.
import { useEffect, useState } from 'react'
import { daysLeft, money, plural, paidClaim, agoFine, useApi, isPaySos, sosShort } from '../api'
import { Icon, Tenge, cap } from '../ui'
import { RenewSheet, PointRenewModal, sosActive } from './ClientCard'
import { ApproveModal, isWaiting, whenShort } from './Requests'
import { BIZ } from './Trials'
import Payments, { monthMoney } from './Payments'
import { clientRows, passes } from './Clients'
import ClaudeUsage from './ClaudeUsage'
import ServicesUsage from './ServicesUsage'

export { monthMoney }

/** Сколько «оплатили» ждут продления — это и есть счётчик на вкладке «Сводка». */
export const paidCount = (licenses) => (licenses || []).filter(c => !c.hidden && paidClaim(c)).length

export default function Summary({ data, onOpen, onFilter, onChanged, onReload, onCloud }) {
  // Скрытые не участвуют в сводке ВООБЩЕ: тестовые кассы владельца, где чеки
  // пробиваются по сто тенге, тянули вниз средний чек всего парка и искажали
  // оборот — цифрам нельзя было верить.
  const licenses = (data.licenses || []).filter(c => !c.hidden)
  const trials = data.trials || []
  const req = useApi('requests/list')
  // Легла облачная функция — у всех клиентов разом встали накладные или копии,
  // а сами они позвонят не сразу
  const cloud = useApi('cloud')
  const down = (cloud.data?.rows || []).filter(r => !r.ok)
  useEffect(() => { onReload?.(() => () => { req.reload(); cloud.reload() }) }, [req.reload, cloud.reload, onReload])
  const [renew, setRenew] = useState(null)
  const [renewOne, setRenewOne] = useState(false)
  const [approve, setApprove] = useState(null)
  const [payments, setPayments] = useState(false)

  // Счётчики — тем же правилом и по тем же строкам, что фильтры «Клиентов»:
  // точка с двумя кассами — один клиент. Считали кассами, и «Платят 10» на
  // плитке открывалось списком из девяти.
  const rows = clientRows(data)
  const pick = (id) => rows.filter(c => passes(c, id))
  const live = pick('live'), onTrial = pick('trial'), expiring = pick('expiring'), silent = pick('silent')
  const idle = pick('all').length - live.length - onTrial.length
  const expired = expiring.filter(c => daysLeft(c.expires_at) <= 0)
  const soonest = Math.min(99, ...expiring.map(c => daysLeft(c.expires_at)))
  const hotTrials = onTrial.filter(t => (t.receipts7 || 0) > 0)

  // ── Дела ────────────────────────────────────────────────────────────
  // Нажали на кассе «Я оплатил»: касса стоит, клиент ждёт. Отложенных
  // («договорились») это не касается — договорённость была о звонке, а
  // теперь клиент заплатил.
  const paid = licenses.filter(c => paidClaim(c))
    .sort((a, b) => String(b.paid_claim_at).localeCompare(String(a.paid_claim_at)))
  const requests = (req.data?.rows || []).filter(isWaiting)
  // Касса сама сообщила о беде за последние сутки и с тех пор не ожила.
  // Кончившийся срок сюда не попадает: это неоплата, она в «Истекают»
  const broken = licenses.filter(c => sosActive(c, 1) && !isPaySos(c))
  const todo = paid.length + requests.length + broken.length + down.length

  // Свои деньги, а не чужие: сколько пришло в этом месяце и сколько ещё ждать
  // до его конца. Раньше считали скользящие 30 дней назад и вперёд — каждый
  // клиент платит раз в месяц и попадал в оба окна, сумма казалась больше
  // парка (20.12.2026).
  const cash = monthMoney(licenses)
  const { income, expected, soon, overdue, noPrice } = cash


  // Ноль клиентов: плитки писали «все лицензии живы» — экран выглядел
  // рабочим, хотя данных нет вовсе.
  if (!licenses.length && !trials.length && !requests.length) {
    return <div className="empty">Клиентов пока нет</div>
  }

  const ago = (s) => agoFine(s).replace(' назад', '')
  // Счётчик — ссылка на список с тем же фильтром: «Молчат 4» без перехода
  // значило идти в «Клиенты» и выбирать фильтр руками.
  const Cell = ({ label, n, tone, sub, onClick }) => (
    <button className="cell" onClick={onClick}>
      <div className="cell-l">{label}{Icon.chevRight}</div>
      <div className={'cell-n' + (n && tone ? ' ' + tone : '')}>{n}</div>
      <div className="cell-c">{sub}</div>
    </button>
  )

  return (
    <div className={'sum-grid' + (todo ? ' two' : '')}>
      {/* Дела — только когда они есть. Каждое дело — строка с действием:
          продлить оплатившего, одобрить заявку, открыть сломанную кассу. */}
      {todo > 0 ? (
        <section className="sect">
          <h2 className="sect-h">Требуют внимания <span className="cnt">{todo}</span></h2>
          <div className="list">
            {/* Нажал на кассе «Я оплатил»: касса стоит, клиент ждёт. «Продлить»
                не продлевает в одно касание — открывает лист «проверьте, что
                деньги пришли в Kaspi». */}
            {paid.map(c => (
              <div key={c.subject} className="lr">
                <span className="tile green">{Icon.cash}</span>
                <button className="lr-tap" onClick={() => onOpen(c)}>
                  {/* Имя целиком: это тот, кому сейчас продлят за деньги */}
                  <div className="t wrap">{c.customer}</div>
                  <div className="m">Оплатил <b>{c.price ? money(c.price) : '— ₸'}</b></div>
                </button>
                <button className="pill pri" onClick={() => setRenew(c)}>Продлить</button>
              </div>
            ))}
            {requests.map(r => (
              <div key={r.machine_id} className="lr">
                <span className="tile accent">{Icon.inbox}</span>
                <div className="body">
                  <div className="t wrap">{r.shop || 'Без названия'}</div>
                  <div className="m">{[cap(BIZ[r.business_type] || r.business_type), whenShort(r.created_at)].filter(Boolean).join(' · ')}</div>
                </div>
                {r.lapsed
                  ? <button className="pill tint" onClick={() => onOpen({ subject: r.lapsed.id })}>К продлению</button>
                  : <button className="pill tint" onClick={() => setApprove(r)}>Одобрить</button>}
              </div>
            ))}
            {down.map(r => (
              <button key={r.name} className="lr" onClick={onCloud}>
                <span className="tile red">{Icon.cloud}</span>
                <div className="body">
                  <div className="t wrap">{cap(r.what)}</div>
                  <div className="m">Не работает у всех · {r.verdict}</div>
                </div>
                <span className="chev">{Icon.chevRight}</span>
              </button>
            ))}
            {/* Касса сама сообщила о беде за сутки и с тех пор не ожила */}
            {broken.map(c => (
              <button key={c.subject} className="lr" onClick={() => onOpen(c)}>
                <span className="tile red">{Icon.alert}</span>
                <div className="body">
                  <div className="t">{c.customer}</div>
                  <div className="m">Сбой · {sosShort(c)}{c.last_sos?.grace ? ' · пока работает' : ''} · {ago(c.last_sos_at)}</div>
                </div>
                <span className="chev">{Icon.chevRight}</span>
              </button>
            ))}
          </div>
        </section>
      ) : (
        <section className="sect">
          <div className="list">
            <div className="lr">
              <span className="tile green">{Icon.check}</span>
              <div className="body">
                <div className="t">Всё спокойно</div>
                <div className="m">{req.data ? 'оплат, заявок и сбоев нет' : 'оплат и сбоев нет'}</div>
              </div>
            </div>
          </div>
        </section>
      )}

      <div>
        <section className="sect">
          <h2 className="sect-h">Деньги за {cash.month}</h2>
          <div className="list cells cash">
            {/* Свои деньги, а не чужие: по записанным продлениям */}
            <div className="cell">
              <div className="cell-l">Получено</div>
              <div className="cell-n"><Tenge n={income} short /></div>
              <div className="cell-c">{cash.count > 0 && `${cash.count} ${plural(cash.count, ['оплата', 'оплаты', 'оплат'])}`}</div>
            </div>
            <button className="cell" onClick={() => setPayments(true)} aria-label="Платежи по датам">
              <div className="cell-l">Ожидается{Icon.chevRight}</div>
              <div className="cell-n"><Tenge n={expected} short /></div>
              <div className="cell-c">
                {overdue > 0 && <span className="t-red">{overdue} просрочено</span>}
                {overdue > 0 && soon.length > overdue && ' · '}
                {noPrice ? `у ${noPrice} нет цены`
                  : overdue ? soon.length > overdue && `ещё\u00a0${soon.length - overdue}`
                    : soon.length ? `${soon.length} ${plural(soon.length, ['продление', 'продления', 'продлений'])}`
                      : 'до конца месяца нет'}
              </div>
            </button>
          </div>
        </section>

        <section className="sect">
          <h2 className="sect-h">Клиенты</h2>
          <div className="list cells four">
            <Cell label="Платят" n={live.length} onClick={() => onFilter('live')}
              sub={idle > 0 ? `${idle} ${plural(idle, ['неактивный', 'неактивных', 'неактивных'])}` : ''} />
            <Cell label="На пробе" n={onTrial.length} onClick={() => onFilter('trial')}
              sub={hotTrials.length ? `${hotTrials.length} ${plural(hotTrials.length, ['торгует', 'торгуют', 'торгуют'])}` : ''} />
            <Cell label="Истекают" n={expiring.length} tone={!expired.length && soonest <= 3 ? 'amber' : ''} onClick={() => onFilter('expiring')}
              sub={expired.length ? <><span className="t-red">{expired.length} {plural(expired.length, ['истёк', 'истекли', 'истекли'])}</span> · за 14 дн</> : 'за 14 дн'} />
            <Cell label="Молчат" n={silent.length} tone="red" onClick={() => onFilter('silent')} sub="3+ дня без продаж" />
          </div>
        </section>

        {/* Свои расходы: распознавание накладных у всех магазинов живёт на
            счёте вендора у Anthropic. График выручки всех заведений здесь был,
            но владельцу он ничего не давал — на его месте баланс крупными
            цифрами (16.12.2026). Встали ли кассы, видно по плитке «Молчат». */}
        <ClaudeUsage />
        {/* Лимиты бесплатных тарифов облака — под Claude (макет 17.12.2026) */}
        <ServicesUsage />
      </div>
      {payments && <Payments licenses={licenses} onOpen={onOpen} onClose={() => setPayments(false)} />}
      {renew && (() => {
        // Касса в точке с другими — продление всей точки, как в карточке
        const point = (data.points || []).find(p => p.id === renew.point_id) || null
        const members = point ? (data.licenses || []).filter(l => l.point_id === point.id) : []
        const close = () => { setRenew(null); setRenewOne(false) }
        return members.length > 1 && !renewOne
          ? <PointRenewModal point={point} members={members} kaspiPhone={data.kaspiPhone}
              onlyThis={renew.customer} onOnlyThis={() => setRenewOne(true)}
              onClose={close} onDone={() => onChanged?.()} />
          : <RenewSheet c={renew} kaspiPhone={data.kaspiPhone} onClose={close} onDone={() => onChanged?.()} />
      })()}
      {approve && <ApproveModal r={approve} onClose={() => setApprove(null)}
        onDone={() => { setApprove(null); req.reload(); onChanged?.() }} />}
    </div>
  )
}
