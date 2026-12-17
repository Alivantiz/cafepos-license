// Главная — ответ на вопрос «что ждёт меня прямо сейчас». Сверху блок
// «Требует действия» — только когда в нём что-то есть: клиент нажал «Я
// оплатил», пришла заявка, касса не работает. Дел нет — одна строка «Всё
// спокойно», а экран занят обычным обзором: деньги, четыре счётчика, Claude API,
// лимиты сервисов.
//
// Звонков и WhatsApp здесь нет намеренно: сводка — про решения, звонят из
// карточки клиента.
import { useState } from 'react'
import { daysLeft, daysAgo, money, isLive, plural, paidClaim, agoFine, useApi, isPaySos, sosShort } from '../api'
import { Icon, Tenge, cap } from '../ui'
import { RenewSheet, PointRenewModal, sosActive } from './ClientCard'
import { ApproveModal, isWaiting, whenShort } from './Requests'
import { BIZ } from './Trials'
import Payments from './Payments'
import ClaudeUsage from './ClaudeUsage'
import ServicesUsage from './ServicesUsage'

/** Сколько «оплатили» ждут продления — это и есть счётчик на вкладке «Сводка». */
export const paidCount = (licenses) => (licenses || []).filter(c => !c.hidden && paidClaim(c)).length

export default function Summary({ data, onOpen, onFilter, onChanged }) {
  // Скрытые не участвуют в сводке ВООБЩЕ: тестовые кассы владельца, где чеки
  // пробиваются по сто тенге, тянули вниз средний чек всего парка и искажали
  // оборот — цифрам нельзя было верить.
  const licenses = (data.licenses || []).filter(c => !c.hidden)
  const trials = data.trials || []
  const live = licenses.filter(isLive)
  const req = useApi('requests/list')
  const [renew, setRenew] = useState(null)
  const [renewOne, setRenewOne] = useState(false)
  const [approve, setApprove] = useState(null)
  const [payments, setPayments] = useState(false)

  // Молчащие: не «давно не выходил на связь», а «давно не продавал». Касса
  // может исправно звонить за лицензией и при этом не пробить ни чека.
  const silent = live.filter(c => c.telemetry && (daysAgo(c.last_sale_at) ?? 99) >= 3)
  const expiring = live.filter(c => { const d = daysLeft(c.expires_at); return d !== null && d <= 14 })
  const expired = licenses.filter(c =>
    !c.revoked && c.expires_at && daysLeft(c.expires_at) <= 0 && daysLeft(c.expires_at) > -30)
  const lost = licenses.filter(c =>
    !c.revoked && c.expires_at && daysLeft(c.expires_at) <= -30).length
  const hotTrials = trials.filter(t => (t.receipts7 || 0) > 0)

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
  const todo = paid.length + requests.length + broken.length

  // Свои деньги, а не чужие: сколько получено за месяц и сколько ждать.
  const monthAgo = new Date(Date.now() - 30 * 86400000).toISOString()
  const income30 = licenses.reduce((s, c) =>
    s + (c.renewals || []).reduce((a, r) => a + (r.created_at >= monthAgo ? (r.amount || 0) : 0), 0), 0)
  const soon = licenses.filter(c => !c.revoked && c.expires_at
    && daysLeft(c.expires_at) > 0 && daysLeft(c.expires_at) <= 30)
  const expected30 = soon.reduce((s, c) => s + (c.price || 0), 0)
  const noPrice = soon.filter(c => !c.price).length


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
                  <div className="t">{c.customer}</div>
                  <div className="m">Оплатил <b>{c.price ? money(c.price) : '— ₸'}</b></div>
                </button>
                <button className="pill pri" onClick={() => setRenew(c)}>Продлить</button>
              </div>
            ))}
            {requests.map(r => (
              <div key={r.machine_id} className="lr">
                <span className="tile accent">{Icon.inbox}</span>
                <div className="body">
                  <div className="t">{r.shop || 'Без названия'}</div>
                  <div className="m">{[cap(BIZ[r.business_type] || r.business_type), whenShort(r.created_at)].filter(Boolean).join(' · ')}</div>
                </div>
                <button className="pill tint" onClick={() => setApprove(r)}>Одобрить</button>
              </div>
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
          <h2 className="sect-h">Деньги за 30 дней</h2>
          <div className="list cells">
            {/* Свои деньги, а не чужие: по записанным продлениям */}
            <div className="cell">
              <div className="cell-l">Получено</div>
              <div className="cell-n"><Tenge n={income30} short /></div>
              <div className="cell-c" />
            </div>
            <button className="cell" onClick={() => setPayments(true)} aria-label="Платежи по датам">
              <div className="cell-l">Ожидается{Icon.chevRight}</div>
              <div className="cell-n"><Tenge n={expected30} short /></div>
              <div className="cell-c">{noPrice ? `у ${noPrice} нет цены`
                : `${soon.length} ${plural(soon.length, ['продление', 'продления', 'продлений'])}`}</div>
            </button>
          </div>
        </section>

        <section className="sect">
          <h2 className="sect-h">Клиенты</h2>
          <div className="list cells four">
            <Cell label="Платят" n={live.length} onClick={() => onFilter('live')}
              sub={licenses.length > live.length
                ? `${licenses.length - live.length} ${plural(licenses.length - live.length, ['неактивный', 'неактивных', 'неактивных'])}` : ''} />
            <Cell label="На пробе" n={trials.length} onClick={() => onFilter('trial')}
              sub={hotTrials.length ? `${hotTrials.length} ${plural(hotTrials.length, ['торгует', 'торгуют', 'торгуют'])}` : ''} />
            <Cell label="Истекают" n={expiring.length} tone="amber" onClick={() => onFilter('expiring')}
              sub={['за 14 дн', expired.length ? `${expired.length} ${plural(expired.length, ['истекла', 'истекли', 'истекли'])}`
                : lost ? `${lost} давно` : null].filter(Boolean).join(' · ')} />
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
