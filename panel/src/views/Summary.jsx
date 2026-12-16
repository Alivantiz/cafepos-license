// Главная — ответ на вопрос «что ждёт меня прямо сейчас». Сверху блок
// «Требует действия» — только когда в нём что-то есть: клиент нажал «Я
// оплатил», пришла заявка, касса не работает. Дел нет — одна тонкая строка,
// а экран занят обычным обзором: деньги, четыре счётчика, график.
//
// Звонков и WhatsApp здесь нет намеренно: сводка — про решения, звонят из
// карточки клиента.
import { useState } from 'react'
import { daysLeft, daysAgo, money, fmtDate, isLive, plural, paidClaim, agoFine, useApi, isPaySos, sosText } from '../api'
import { Chart, Icon, calendar } from '../ui'
import { RenewSheet, PointRenewModal, sosActive } from './ClientCard'
import { ApproveModal, isWaiting, whenText } from './Requests'
import { BIZ } from './Trials'
import Payments from './Payments'
import ClaudeUsage from './ClaudeUsage'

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

  // Суммарная кривая по дням: складываем все заведения по датам.
  const byDay = new Map()
  for (const c of licenses) for (const d of c.days || []) {
    byDay.set(d.day, (byDay.get(d.day) || 0) + d.revenue)
  }
  const series = calendar(
    [...byDay.entries()].sort((a, b) => a[0] < b[0] ? -1 : 1).map(([day, revenue]) => ({ day, revenue })), 30)
  const noTelemetry = live.filter(c => !c.telemetry).length

  // Ноль клиентов: плитки писали «все лицензии живы» — экран выглядел
  // рабочим, хотя данных нет вовсе.
  if (!licenses.length && !trials.length && !requests.length) {
    return <div className="empty">
      Клиентов пока нет. Выпустите первую лицензию на вкладке «Клиенты».
    </div>
  }

  // Дата, до которой продлит кнопка в строке: от конца текущего срока.
  const renewTo = (c) => fmtDate(new Date(Math.max(Date.now(), new Date(c.expires_at || 0).getTime()) + 30 * 86400000))

  return (
    <div className={'sum-grid' + (todo ? ' two' : '')}>
      {todo > 0 && (
        <section>
          <div className="h-sec"><b>Требует действия</b><span className="muted2">{todo}</span></div>
          <div className="list">
            {paid.length > 0 && <div className="grp">Оплатили — проверьте Kaspi <span className="c">{paid.length}</span></div>}
            {paid.map(c => (
              <div key={c.subject} className="lr col">
                <div className="line">
                  <button className="lr-tap" onClick={() => onOpen(c)}>
                    <div className="t">{c.customer}</div>
                    <div className="m">нажал «Я оплатил» <b style={{ color: 'var(--fg)' }}>{agoFine(c.paid_claim_at)}</b></div>
                  </button>
                  <span className="v" style={{ fontSize: 17 }}>{c.price ? money(c.price) : '— ₸'}</span>
                </div>
                {/* Не продление в одно касание: кнопка открывает лист «проверьте,
                    что деньги пришли». */}
                <button className="bigbtn" style={{ marginTop: 10 }} onClick={() => setRenew(c)}>
                  {`Продлить до ${renewTo(c)}`}
                  <small>{`30 дней${c.price ? ' · ' + money(c.price) : ''}`}</small>
                </button>
              </div>
            ))}

            {requests.length > 0 && <div className="grp">Заявки на активацию <span className="c">{requests.length}</span></div>}
            {requests.map(r => (
              <div key={r.machine_id} className="lr">
                <div className="body">
                  <div className="t">{r.shop || 'Без названия'}</div>
                  <div className="m">{[BIZ[r.business_type] || r.business_type, whenText(r.created_at)].filter(Boolean).join(' · ')}</div>
                </div>
                <button className="pill pri big" onClick={() => setApprove(r)}>Одобрить</button>
              </div>
            ))}

            {broken.length > 0 && <div className="grp">Касса не работает <span className="c">{broken.length}</span></div>}
            {broken.map(c => (
              <button key={c.subject} className="lr" onClick={() => onOpen(c)}>
                <div className="body">
                  <div className="t">{c.customer}</div>
                  <div className="m" style={{ color: 'var(--bad)' }}>
                    {sosText(c)}{c.last_sos?.grace ? ' · пока работает' : ''} · {agoFine(c.last_sos_at)}
                  </div>
                </div>
                <span className="chev">{Icon.chevRight}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      <section>
        {!todo && (
          <div className="list calm" style={{ marginBottom: 12 }}>
            <span className="ok-ic">{Icon.check}</span>
            {req.data ? 'Всё спокойно — оплат, заявок и сбоев нет' : 'Оплат и сбоев нет'}
          </div>
        )}
        <div className="list" style={{ marginBottom: 10 }}>
          <div className="stats big">
            <div>
              <div className="l">Получено за 30 дней</div>
              <div className="n">{money(income30, true)}</div>
              <div className="h">по записанным продлениям</div>
            </div>
            <div role="button" tabIndex={0} style={{ cursor: 'pointer' }} onClick={() => setPayments(true)}
              onKeyDown={e => { if (e.key === 'Enter') setPayments(true) }} aria-label="Платежи по датам">
              <div className="l">Ожидается за 30 дней ›</div>
              <div className="n">{money(expected30, true)}</div>
              <div className="h">{noPrice ? `у ${noPrice} из ${soon.length} не указана цена`
                : `${soon.length} ${plural(soon.length, ['продление', 'продления', 'продлений'])}`}</div>
            </div>
          </div>
        </div>

        {/* Счётчик — ссылка на список с тем же фильтром: «Молчат 4» без
            перехода значило идти в «Клиенты» и выбирать фильтр руками. */}
        <div className="tiles4" style={{ marginBottom: 10 }}>
          <button className="tl" onClick={() => onFilter('live')}>
            <div className="l">Платят</div><div className="n">{live.length}</div>
            <div className="h">{licenses.length > live.length
              ? `${licenses.length - live.length} ${plural(licenses.length - live.length, ['неактивный', 'неактивных', 'неактивных'])}`
              : 'все лицензии живы'}</div>
          </button>
          <button className="tl" onClick={() => onFilter('trial')}>
            <div className="l">На пробе</div><div className="n">{trials.length}</div>
            <div className="h">{hotTrials.length ? `${hotTrials.length} уже ${plural(hotTrials.length, ['торгует', 'торгуют', 'торгуют'])}` : 'пока никто не торгует'}</div>
          </button>
          <button className="tl" onClick={() => onFilter('expiring')}>
            <div className="l">Истекают за 14 дн</div>
            <div className="n" style={expiring.length ? { color: 'var(--warn)' } : undefined}>{expiring.length}</div>
            <div className="h">{expired.length ? `${expired.length} уже ${plural(expired.length, ['истекла', 'истекли', 'истекли'])}`
              : lost ? `${lost} ${plural(lost, ['потеряна', 'потеряны', 'потеряны'])} давно` : 'просроченных нет'}</div>
          </button>
          <button className="tl" onClick={() => onFilter('silent')}>
            <div className="l">Молчат 3+ дня</div>
            <div className="n" style={silent.length ? { color: 'var(--bad)' } : undefined}>{silent.length}</div>
            <div className="h">нет продаж</div>
          </button>
        </div>

        {/* Оборот парка — не твои деньги, но по графику видно, что кассы
            работают, а не встали все разом. */}
        <div className="card" style={{ padding: '12px 14px' }}>
          <div className="row" style={{ marginBottom: 8 }}>
            <b style={{ fontSize: 15 }}>Выручка всех заведений</b>
            <span className="muted2 spacer">30 дней{noTelemetry ? ` · ${noTelemetry} без телеметрии` : ''}</span>
          </div>
          <Chart days={series} height={130} />
        </div>

        {/* Свои расходы: распознавание накладных у всех магазинов живёт на
            счёте вендора у Anthropic. */}
        <ClaudeUsage />
      </section>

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
