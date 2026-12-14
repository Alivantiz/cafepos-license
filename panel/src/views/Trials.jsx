// Воронка ДО оплаты. Разбор по состояниям, а не просто список: «истёк, но
// кассу открывают» и «истёк и не открывают» — это разные разговоры с клиентом,
// и глазами по датам их не разделить. Отдельной вкладки у пробных больше нет:
// это фильтр «Пробные» в «Клиентах» (Clients.jsx), здесь — только разбор.

const TRIAL_DAYS = 14   // как в кассе (license.service TRIAL_DAYS)
export const BIZ = { shop: 'магазин', cafe: 'кафе', sauna: 'сауна' }

export function trialState(r, now = Date.now()) {
  const DAY = 86400000
  const seenAgo = Math.floor((now - new Date(r.last_seen_at).getTime()) / DAY)
  const startedAgo = r.started_at ? Math.floor((now - new Date(r.started_at).getTime()) / DAY) : null
  const left = startedAgo == null ? null : TRIAL_DAYS - startedAgo
  if (r.status === 'licensed') return { key: 'licensed' }
  if (r.status === 'expired' && seenAgo <= 3)
    return { key: 'lapsed', label: 'истёк, но кассу открывают', tone: 'warn', seenAgo, left }
  if (left != null && left <= 3 && left > 0)
    return { key: 'hot', label: left === 1 ? 'заканчивается завтра' : `осталось ${left} дн`, tone: 'warn', seenAgo, left }
  if (r.status === 'expired')
    return { key: 'dead', label: 'истёк, кассу не открывают', tone: null, seenAgo, left }
  if (seenAgo >= 3) return { key: 'quiet', label: `молчит ${seenAgo} дн`, tone: null, seenAgo, left }
  return { key: 'live', label: left == null ? 'идёт' : `осталось ${left} дн`, tone: 'ok', seenAgo, left }
}

export const TRIAL_ORDER = { lapsed: 0, hot: 1, live: 2, quiet: 3, dead: 4 }

/** Сколько триалов зовут к действию прямо сейчас — это и есть бейдж.
 *  Тихие и мёртвые не считаются: счётчик должен звать, а не мерить базу. */
export function actionableTrials(rows) {
  const now = Date.now()
  return (rows || []).filter(r => r.status !== 'licensed')
    .filter(r => ['lapsed', 'hot'].includes(trialState(r, now).key)).length
}
