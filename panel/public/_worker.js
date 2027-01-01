// Панель подписок iMag — Cloudflare Pages, «Advanced mode»: этот _worker.js
// лежит в корне сборки и обрабатывает все запросы (отдаёт страницу и API).
// Переменные окружения Pages-проекта: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
// PANEL_PASSWORD; опционально OWNER_KASPI_PHONE (подставляется в текст клиенту).
// Сервис-role ключ живёт только здесь (server-side) — в браузер не попадает.

const sb = (env) => ({
  url: (env.SUPABASE_URL || '').trim().replace(/\/$/, ''),
  headers: {
    apikey: env.SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    'Content-Type': 'application/json'
  }
})

// Отдельный проект Supabase — тот же, что у монитора зала/мультикассы.
// Там живёт общий словарь штрихкодов (mon_barcodes), не в проекте лицензий.
const sb2 = (env) => ({
  url: (env.MONITOR_SUPABASE_URL || '').trim().replace(/\/$/, ''),
  headers: {
    apikey: env.MONITOR_SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${env.MONITOR_SUPABASE_SERVICE_ROLE_KEY}`,
    'Content-Type': 'application/json'
  }
})

// Любой запрос в Supabase — с ограничением по времени. Без него уснувший
// проект (бесплатный тариф засыпает) или тяжёлый запрос оставляли соединение
// висеть, и в браузере вкладка вечно показывала «Pending»: ни данных, ни
// ошибки, ни причины. Пятнадцать секунд — заведомо больше нормального ответа.
const SB_TIMEOUT_MS = 15_000
const sbFetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(SB_TIMEOUT_MS) })

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

// Человеческий текст вместо сырого ответа Supabase. Колонки contact/hidden
// добавляются отдельными ALTER, и пока их не выполнили, запись падала с
// «PGRST204 column ... does not exist» — владельцу такое сообщение не говорит
// ничего, а сделать надо ровно одну понятную вещь.
async function sqlHint(res, cols) {
  const text = await res.text()
  const missing = cols.find(c => text.includes(`'${c}'`) || text.includes(`"${c}"`))
  if (missing || /does not exist|PGRST204|42703/.test(text)) {
    return `В базе нет колонки${missing ? ' «' + missing + '»' : ''}. Выполните SQL из license-server/supabase/schema.sql (раздел про contact, hidden, price и snoozed_until) в Supabase → SQL Editor.`
  }
  return `Supabase: ${res.status} ${text}`
}

// ── Общий каталог техкарт ─────────────────────────────────────────────
export const TC_STATUSES = ['pending', 'approved', 'rejected']
export const TC_UNITS = ['г', 'мл', 'шт']
// Граммы — секрет кафе (решение владельца 16.12.2026): в облаке и здесь только
// «сколько примерно». Корзины — как mon_tc_buckets облака и shared/techcard.ts
// кассы (и TC_BUCKETS вкладки, test.js сверяет).
const TC_WEIGHT = ['0-10', '10-30', '30-60', '60-100', '100-200', '200-400', '400+']
export const TC_BUCKETS = { 'г': TC_WEIGHT, 'мл': TC_WEIGHT, 'шт': ['1', '2-3', '4+'] }

// Правка вендора перед одобрением → шаблон для mon_tc_approve. Облако
// проверяет то же самое, здесь — чтобы ответить по-человечески сразу.
// Раздел обязателен: по нему касса находит или заводит категорию меню.
export function techcardTpl(t) {
  const name = String(t?.name ?? '').trim()
  if (name.length < 2 || name.length > 80) return { error: 'Название — от 2 до 80 знаков' }
  const section = String(t?.section ?? '').trim()
  if (!section) return { error: 'Укажите раздел — по нему касса заводит категорию меню' }
  if (section.length > 40) return { error: 'Раздел — не длиннее 40 знаков' }
  const lines = []
  for (const l of Array.isArray(t?.lines) ? t.lines : []) {
    const product = String(l?.product ?? '').trim()
    if (!product) return { error: 'Пустое название продукта' }
    if (!TC_UNITS.includes(l?.unit)) return { error: `«${product}»: единица — г, мл или шт` }
    const b = String(l?.b ?? '')
    if (!TC_BUCKETS[l.unit].includes(b)) return { error: `«${product}»: выберите, сколько примерно` }
    lines.push({ product, unit: l.unit, b, ...(l.prep ? { prep: true } : {}) })
  }
  if (!lines.length) return { error: 'В составе нет ни одного продукта' }
  const outB = t?.out_b == null || t.out_b === '' ? null : String(t.out_b)
  if (outB != null && !TC_BUCKETS['г'].includes(outB)) return { error: 'Выход — выберите из списка' }
  const cook = t?.cook_min === '' || t?.cook_min == null ? null : Number(String(t.cook_min).replace(',', '.'))
  if (cook != null && !(cook >= 0 && cook <= 600)) return { error: 'Время — от 0 до 600 минут' }
  return { tpl: { name, section, out_b: outB, cook_min: cook == null ? null : Math.round(cook), lines } }
}

// ── Реквизиты оплаты лицензии ─────────────────────────────────────────
// Цена, Kaspi QR и контакты, которые касса показывает на экране активации.
// Живут в mon_settings, а не в коде кассы: QR самозанятого и цена меняются,
// а выпускать ради этого новую версию iMag и ждать, пока все обновятся, —
// значит месяцами показывать клиентам старые реквизиты.
export const PAY_KEY = 'license_pay'
// Только ссылки самого Kaspi: касса рисует из неё QR, по которому клиент
// переводит деньги. Чужая ссылка здесь — это деньги не туда.
export const KASPI_QR_RE = /^https:\/\/(?:qr|pay)\.kaspi\.kz\/[A-Za-z0-9._~\-/?=&%]+$/

const payPhone = (v) => String(v ?? '').replace(/\D/g, '')

/** Проверка формы «Оплата лицензии». { value } — что пишем в базу, или { error }. */
export function cleanPayInfo(b) {
  if (!b || typeof b !== 'object') return { error: 'Пустой запрос' }
  const price = typeof b.price === 'string' && b.price.trim() !== '' ? Number(b.price) : b.price
  if (!Number.isInteger(price) || price < 1 || price > 10_000_000) {
    return { error: 'Цена — целое число тенге от 1 до 10 000 000' }
  }
  const qr = String(b.kaspi_qr_url ?? '').trim()
  if (qr && !KASPI_QR_RE.test(qr)) {
    return { error: 'Ссылка Kaspi QR должна начинаться с https://qr.kaspi.kz/ или https://pay.kaspi.kz/' }
  }
  const phone = payPhone(b.phone)
  if (!/^7\d{10}$/.test(phone)) return { error: 'Телефон — 11 цифр, начиная с 7 (например 7 706 406 03 03)' }
  // WhatsApp для чеков по умолчанию тот же номер — так было всегда.
  const whatsapp = payPhone(b.whatsapp) || phone
  if (!/^7\d{10}$/.test(whatsapp)) return { error: 'WhatsApp — 11 цифр, начиная с 7' }
  const holder = String(b.holder ?? '').trim()
  if (holder.length > 60) return { error: 'Получатель — не длиннее 60 символов' }
  const note = String(b.note ?? '').trim()
  if (note.length > 300) return { error: 'Текст для клиента — не длиннее 300 символов' }
  return { value: { price, kaspi_qr_url: qr || null, phone, whatsapp, holder: holder || null, note: note || null } }
}

/**
 * То, что уходит наружу без пароля. Поля перечислены поимённо: строка в базе
 * может со временем обрасти служебным, и оно не должно утечь само собой.
 * Битая запись — null (касса тогда покажет свои встроенные реквизиты).
 */
export function publicPayInfo(row) {
  const v = row?.value
  if (!v || typeof v !== 'object') return null
  if (!Number.isInteger(v.price) || v.price < 1) return null
  if (!/^7\d{10}$/.test(String(v.phone ?? ''))) return null
  const str = (s) => (typeof s === 'string' && s.trim() ? s.trim() : null)
  const qr = str(v.kaspi_qr_url)
  return {
    price: v.price,
    kaspi_qr_url: qr && KASPI_QR_RE.test(qr) ? qr : null,
    phone: v.phone,
    whatsapp: /^7\d{10}$/.test(String(v.whatsapp ?? '')) ? v.whatsapp : v.phone,
    holder: str(v.holder),
    note: str(v.note),
    updated_at: row.updated_at ?? null,
  }
}

// ── Словарь написаний: строка на заведение, решение — одно ──────────────
// В mon_invoice_aliases ключ (venue_id, raw_name_norm): одно и то же написание
// присылает КАЖДОЕ заведение своей строкой. Для вендора это одна работа, а не
// пять: и очередь схлопываем по написанию, и решение применяем ко всем строкам
// с ним разом. Иначе «Маккофи 3в1» разбирается столько раз, сколько магазинов
// его возит, а кассы всё равно берут словарь через distinct on (raw_name_norm).
// Порог автодоверия: столько РАЗНЫХ точек должны независимо привязать один и
// тот же код к одному написанию, чтобы вендору осталось согласиться, а не
// искать код руками. Три — потому что две точки одной сети могут повторить
// одну и ту же ошибку внедренца, а три независимых магазина уже нет.
// Столько же, сколько у облачного автоодобрения (sql/mon_alias_autoapprove.sql,
// решение владельца 13.12.2026): панель и облако должны считать бесспорным
// одно и то же, иначе кнопка «Одобрить бесспорные» обещает не то, что сделает
// облако само.
export const TRUST_VENUES = 2

// Коды, которые сами не одобряем ни здесь, ни в облаке: внутренний «2…» у
// каждого магазина свой, а 14 цифр — обычно код коробки, по нему касса товар
// на продаже не найдёт.
export const riskyAliasCode = (code) => /^2/.test(String(code || '')) || String(code || '').length === 14

// Причины перепроверки одобренных карточек — те же строки, что пишет ревизия
// в mon_barcodes.review (sql/mon_barcodes_review.sql).
export const REVIEW_REASONS = [
  'внутренний код 2…',
  'категория проставлена автоматически',
  'название-заглушка',
  'слишком общее название',
  'у кода разные названия',
  'код с ошибкой',
  'цена была штрихкодом — убрана',
  // Всё остальное: одобрено задним числом при вводе модерации, никто не смотрел.
  'одобрено без проверки',
  // Проверка агентами 13.12.2026 не смогла понять товар по названию.
  'непонятно по названию',
]
// '' — без фильтра, 'any' — любая пометка, иначе — одна причина из списка.
export function reviewFilter(review) {
  if (!review) return ''
  if (review === 'any') return '&review=not.is.null'
  if (!REVIEW_REASONS.includes(review)) return ''
  return '&review=cs.' + encodeURIComponent('{"' + review + '"}')
}

export function groupAliases(rows) {
  const by = new Map()
  for (const r of rows || []) {
    const cur = by.get(r.raw_name_norm)
    if (!cur) {
      // codes: какой код прислали САМИ магазины (они привязали его сканером в
      // приёмке). Для очереди это не заявка, а готовый ответ — считаем, сколько
      // точек за каждый вариант.
      const codes = new Map()
      if (r.barcode) codes.set(String(r.barcode), 1)
      by.set(r.raw_name_norm, { ...r, hits: Number(r.hits) || 1, venues: 1, codes })
      continue
    }
    // hits складываем: очередь по частоте должна считать все точки, иначе
    // товар, который возят все понемногу, всегда уступает одному активному.
    cur.hits += Number(r.hits) || 1
    cur.venues += 1
    // Самое свежее время из всех точек: по нему «Привязанные» показывают то,
    // что вендор разобрал только что. Первая строка группы приходит по
    // частоте, а не по времени, и её updated_at может быть годовалым.
    if (r.updated_at && (!cur.updated_at || r.updated_at > cur.updated_at)) cur.updated_at = r.updated_at
    if (!cur.supplier && r.supplier) cur.supplier = r.supplier
    if (!cur.supplier_code && r.supplier_code) cur.supplier_code = r.supplier_code
    if (r.barcode) cur.codes.set(String(r.barcode), (cur.codes.get(String(r.barcode)) || 0) + 1)
  }
  return [...by.values()]
    .map(g => {
      // Лидер по числу точек. Спорное (две точки прислали РАЗНЫЕ коды) —
      // никогда не бесспорно: пусть смотрит человек.
      const sorted = [...g.codes.entries()].sort((a, b) => b[1] - a[1])
      const [barcode, venues] = sorted[0] ?? []
      const disputed = sorted.length > 1
      const { codes, ...rest } = g
      return {
        ...rest,
        proposed: barcode ?? null,
        proposed_venues: venues ?? 0,
        // Все присланные варианты — для спорной строки, чтобы выбор был из чего.
        proposals: sorted.map(([code, n]) => ({ code, venues: n })),
        disputed,
        // Бесспорная строка: один вариант кода, пришёл с двух точек и не «рискованный».
        risky: !!barcode && riskyAliasCode(barcode),
        trusted: !!barcode && !disputed && venues >= TRUST_VENUES && !riskyAliasCode(barcode),
      }
    })
    .sort((a, b) => b.hits - a.hits)
}

// Под каким НАЗВАНИЕМ этот код лежит в общем справочнике. Без этого строка
// «магазины уже привязали 4870…» — просто цифры: согласиться с ними можно,
// только убедившись, что за кодом тот же товар, а не сосед по полке. Если
// точки записали код под разными названиями, это тоже видно — и это первый
// признак, что соглашаться не надо.
//
// Спрашиваем пачками по 150 кодов и не больше шести пачек: список уходит в
// адресную строку, а подзапросов у воркера считаное число. Не вышло — вернём
// null, карточка просто не покажет названия.
async function catalogNames(db2, codes) {
  const out = new Map()
  for (let i = 0; i < codes.length && i < 900; i += 150) {
    const r = await sbFetch(
      `${db2.url}/rest/v1/mon_barcodes?select=barcode,name&status=eq.approved&barcode=in.(`
      + codes.slice(i, i + 150).join(',') + ')&limit=1000',
      { headers: db2.headers })
    if (!r.ok) return null
    for (const row of await r.json().catch(() => [])) {
      const list = out.get(row.barcode) ?? []
      const name = String(row.name ?? '').trim()
      if (name && !list.includes(name)) list.push(name)
      out.set(row.barcode, list)
    }
  }
  return out
}

// Написание берём из базы по id, а НЕ из запроса: по нему решение уедет на все
// строки с этим написанием, и подменённая норма увела бы чужой товар на этот
// штрихкод — а это уже неверный остаток во всех магазинах.
async function aliasNorm(db2, id) {
  const r = await sbFetch(
    `${db2.url}/rest/v1/mon_invoice_aliases?id=eq.${encodeURIComponent(id)}&select=raw_name_norm`,
    { headers: db2.headers })
  if (!r.ok) return { ok: false, res: json({ error: `Supabase: ${r.status} ${await r.text()}` }, 502) }
  const [row] = await r.json()
  if (!row) return { ok: false, res: json({ error: 'Строка не найдена' }, 404) }
  return { ok: true, value: row.raw_name_norm }
}

// По умолчанию — только ещё не разобранные: уже одобренное чужим кодом
// переписывать нельзя, иначе запоздалый клик по старому списку увёл бы товар.
// Исправление ошибки — отдельное осознанное действие (all: true), его шлёт
// вкладка «Привязанные» кнопками «Изменить код» и «Отвязать».
const aliasByNorm = (db2, norm, all = false) =>
  `${db2.url}/rest/v1/mon_invoice_aliases?raw_name_norm=eq.${encodeURIComponent(norm)}`
  + (all ? '' : '&status=eq.pending')

// Несколько написаний разом — одним запросом. Нужно там, где у одной строки
// накладной два возможных ключа (см. invoiceCodePairs): отдельными PATCH-ами
// они удваивают число внешних подзапросов, а их у воркера считаное количество.
const aliasByNorms = (db2, norms, anyStatus = false) =>
  `${db2.url}/rest/v1/mon_invoice_aliases?raw_name_norm=in.(`
  + norms.map(n => '"' + encodeURIComponent(n) + '"').join(',')
  + ')' + (anyStatus ? '' : '&status=eq.pending')

// ── Коды, уже приехавшие в распознанных накладных ──────────────────────────
// В mon_ai_invoices разобранный JSON лежит вечно (при «Разобрано» стирается
// только фото), и штрихкод в строке часто есть: колонкой либо напечатанный
// внутри наименования («Сметана Нежный 1,2% / ШК: 4650827100561»). Касса
// вынимает такой код сама, но лишь из НОВЫХ накладных — а в очереди написаний
// уже лежат названия, разобранные до этого. Переписывать их с фото руками —
// часы работы там, где ответ лежит в соседней таблице.
//
// Ключ обязан считаться ровно как на кассе (shared/product-name.ts `norm` плюс
// barcode-catalog.service.ts `invoiceNameKey`): по нему привязка ищет строки
// очереди, и разойдись формулы — она молча не найдёт ничего.
const KZ_FOLD = { 'ә': 'а', 'ғ': 'г', 'қ': 'к', 'ң': 'н', 'ө': 'о', 'ұ': 'у', 'ү': 'у', 'һ': 'х', 'і': 'и' }
export const invoiceNameKey = (raw) =>
  String(raw ?? '').replace(/\/\s*\d+\s*шт\.?/gi, ' ').trim().toLowerCase()
    .replace(/[әғқңөұүһі]/g, c => KZ_FOLD[c] ?? c)
    .replace(/[\s._\-]/g, '')

// Контрольная цифра — против ошибки распознавания в ОДНОЙ цифре: такой код
// почти всегда оказывается кодом чужого реального товара, и привязка развезёт
// ошибку по всем магазинам сразу.
export function validBarcode(code) {
  const s = String(code ?? '').trim()
  if (!/^\d+$/.test(s) || ![8, 12, 13, 14].includes(s.length)) return false
  const d = s.split('').map(Number)
  const check = d.pop()
  let sum = 0
  for (let i = d.length - 1, w = 3; i >= 0; i--, w = w === 3 ? 1 : 3) sum += d[i] * w
  return (10 - (sum % 10)) % 10 === check
}

// Код строки накладной и имя без него. Повторяет barcodeFromName кассы
// (invoice-ai.service.ts): сперва отдельная колонка, потом код внутри имени.
// found — цифры, которые в строке ВООБЩЕ нашлись, годные или нет. Без этого
// пропущенная строка выглядит одинаково в двух совершенно разных случаях:
// «распознавание не прочитало код» и «прочитало с ошибкой в одной цифре».
// Владельцу это разные новости: в первом случае смотреть на фото, во втором —
// поправить одну цифру руками.
export function invoiceItemCode(it) {
  const raw = String(it?.name ?? '')
  const own = String(it?.barcode ?? '').trim()
  if (validBarcode(own)) return { barcode: own, raw, clean: raw, found: own }
  const m = raw.match(/(?:шк|штрих-?код|ean)\s*[:№#]?\s*(\d{8,14})/i)
    || raw.match(/(?:^|[\s(/|,;])(\d{12,14})(?=$|[\s)/|,;])/)
  const found = /^\d{8,14}$/.test(own) ? own : (m?.[1] ?? null)
  if (!m || !validBarcode(m[1])) return { barcode: null, raw, clean: raw, found }
  const clean = raw.replace(m[0], ' ').replace(/\s{2,}/g, ' ')
    .replace(/^[\s/|,;()\[\]-]+|[\s/|,;()\[\]-]+$/g, '').trim()
  return { barcode: m[1], raw, clean: clean || raw, found }
}

// Какие из написаний ещё ЖДУТ кода. Без этой проверки кнопка обещала «14», а
// привязывала 7: касса шлёт в очередь только те строки накладной, которые не
// сопоставила со своим товаром (invoice-ai.service.ts), — остальные там просто
// не лежат. Считать надо то, что реально изменится.
//
// Спрашиваем пачками по 120 ключей: список in.(…) уходит в адресную строку, а
// она не резиновая. Не получилось — возвращаем null: пусть кнопка считает по
// старому и обещает лишнего, это лучше, чем спрятать её совсем.
async function pendingNorms(db2, keys) {
  const map = await normStatuses(db2, keys)
  if (!map) return null
  return new Set([...map].filter(([, v]) => v.status === 'pending').map(([n]) => n))
}

/**
 * В каком состоянии написание в словаре: pending / approved / rejected — или
 * его там нет вовсе.
 *
 * Раньше спрашивали только про pending, и «не ждёт очереди» панель выдавала за
 * «уже привязано». Разница существенная: привязано — работа сделана; НЕ БЫЛО В
 * СЛОВАРЕ — работы не делал никто, и вендор ищет её результат во вкладке
 * «Названия», где ничего нет. Ровно так и вышло 24.08.2026.
 */
async function normStatuses(db2, keys) {
  const out = new Map()
  for (let i = 0; i < keys.length && i < 600; i += 120) {
    const r = await sbFetch(
      aliasByNorms(db2, keys.slice(i, i + 120), true) + '&select=raw_name_norm,status,barcode',
      { headers: db2.headers })
    if (!r.ok) return null
    for (const row of await r.json().catch(() => [])) {
      // Одно написание может лежать строкой на каждое заведение. Ждущая важнее:
      // пока хоть где-то ждёт, кнопка обязана её привязать.
      const prev = out.get(row.raw_name_norm)
      if (prev?.status !== 'pending') out.set(row.raw_name_norm, { status: row.status, barcode: row.barcode })
    }
  }
  return out
}

// Состояние строки накладной в словаре. null — спросить не удалось.
//
// 'absent' здесь — не тупик, а работа: написание видит только эта накладная, и
// пара «имя + код» с неё берётся напрямую (см. vendorAlias). Раньше 'absent'
// значил «привязывать нечего», и готовая пара с фотографии выбрасывалась
// только потому, что у ЭТОГО магазина товар уже заведён.
function aliasState(st, keys) {
  if (!st) return null
  let seen = null
  for (const k of keys) {
    const v = st.get(k)
    if (!v) continue
    if (v.status === 'pending') return 'pending'
    seen = v.status
  }
  return seen ?? 'absent'
}

// Строка словаря от самого вендора. venue_id общий («panel-owner») — точно так
// же заводится карточка в «Каталоге»: это решение вендора, а не заявка точки.
//
// Пишем с ON CONFLICT DO NOTHING по ключу (venue_id, raw_name_norm). Сюда
// приходим, только когда normStatuses не нашёл написания ни у одной точки, —
// значит, строка panel-owner, появившаяся между проверкой и записью, заведена
// параллельным запросом той же кнопки (двойной тап, повтор на плохой связи,
// вторая вкладка). Падать на ней с 409 неверно: работа уже сделана. Перезаписывать
// тоже нельзя — второй запрос мог нести другой код. hits не трогаем: он считает,
// сколько раз КАССЫ встретили написание в накладных, а повтор панели — не встреча.
// Ответ: added — строка легла именно этим запросом; error — причина словами.
async function vendorAlias(db2, { keys, name, barcode, supplier }) {
  const r = await sbFetch(`${db2.url}/rest/v1/mon_invoice_aliases?on_conflict=venue_id,raw_name_norm`, {
    method: 'POST',
    headers: { ...db2.headers, Prefer: 'return=representation,resolution=ignore-duplicates' },
    body: JSON.stringify({
      venue_id: 'panel-owner',
      // Ключ берём последний: itemKeys отдаёт [с кодом внутри имени, без него],
      // и в словарь должно лечь написание без кода — так его шлют новые кассы.
      raw_name_norm: keys[keys.length - 1],
      raw_name: name,
      supplier: supplier ?? null,
      barcode,
      status: 'approved',
      updated_at: new Date().toISOString(),
    }),
  })
  // Причину возвращаем словами: если облако не примет общий venue_id, кнопка
  // обязана сказать об этом, а не молча «ничего не изменилось».
  if (!r.ok) return { added: false, error: `Supabase: ${r.status} ${await r.text()}` }
  // ignore-duplicates отдаёт только вставленные строки: пусто — уже была.
  const rows = await r.json().catch(() => null)
  return { added: !Array.isArray(rows) || rows.length > 0, error: null }
}

// Ключи одной строки накладной. Их два: старые строки очереди приехали с кодом
// ВНУТРИ имени, новые (после релиза кассы, которая его вырезает) — уже без
// него. Какой из них лежит в базе, отсюда не видно, поэтому ищем по обоим.
export function itemKeys(it) {
  const { raw, clean } = invoiceItemCode(it)
  return [...new Set([invoiceNameKey(raw), invoiceNameKey(clean)])]
    // Кавычка порвала бы список in.(…), а короткий огрызок — это не название.
    .filter(k => k.length >= 4 && !k.includes('"'))
}

// ── Модели распознавания ───────────────────────────────────────────────────
// Список НЕ хранится здесь: его отдаёт сама edge-функция, собирая из ключей,
// которые лежат у неё в секретах. Положил ключ нового провайдера — его модели
// появились в панели сами. Хранить копию списка тут значило бы, что панель
// предлагает то, чего функция вызвать не умеет.
const FN_URL = 'https://stdlphhidxzgtrzbcwhx.supabase.co/functions/v1/parse-invoice'
// Функция лицензий. Её служебный ответ на GET — единственный способ увидеть
// СНАРУЖИ, есть ли в облаке ключ подписи. Однажды его там не оказалось, и
// узналось это от клиентов: активация выдавала файл, который касса не может
// проверить, и та писала «повреждён или подделан».
const LIC_FN_URL = 'https://uvuzotcilselezjwrpmb.supabase.co/functions/v1/status'

// Денег от себя не выдумываем. Цена за миллион токенов — опубликованный
// прайс провайдера, он приходит вместе со списком моделей. А сколько стоила
// накладная, считается ТОЛЬКО по фактически потраченным токенам, записанным
// функцией. Нет записей — так и говорим: данных нет.
export const modelCost = (m, inTok, outTok) =>
  ((inTok || 0) / 1e6 * (m?.in ?? 0)) + ((outTok || 0) / 1e6 * (m?.out ?? 0))

/** Средняя цена накладной, $: по записанным токенам последних распознаваний. null — посчитать не по чему. */
export function invoiceCost(rows, models) {
  let usd = 0, n = 0
  for (const r of rows || []) {
    const m = (models || []).find(x => bareModel(x.id) === bareModel(r.model))
    if (!m || !(r.in_tokens > 0 || r.out_tokens > 0)) continue
    usd += modelCost(m, r.in_tokens, r.out_tokens); n++
  }
  return n && usd > 0 ? { usd: usd / n, n } : null
}

// Сколько стоит одна накладная — для «хватит на столько-то». Не ответило —
// карточка обойдётся без этой строки, счёт из-за неё не пропадает.
async function invoicePrice(db2) {
  if (!db2.url || !db2.headers) return null
  try {
    const [r, fn] = await Promise.all([
      sbFetch(`${db2.url}/rest/v1/mon_ai_invoices?select=model,in_tokens,out_tokens&in_tokens=not.is.null&order=created_at.desc&limit=100`, { headers: db2.headers }),
      fnModels(),
    ])
    return r.ok ? invoiceCost(await r.json(), fn?.models) : null
  } catch { return null }
}

// Функция отвечает на GET версией и списком моделей. Секретов там нет —
// только имена провайдеров, у которых нашёлся ключ.
async function fnModels() {
  try {
    const r = await sbFetch(FN_URL, { headers: { accept: 'application/json' } })
    if (!r.ok) return null
    const d = await r.json()
    return Array.isArray(d?.models) && d.models.length ? d : null
  } catch { return null }
}

// Расход Claude API — у облачной функции claude-usage проекта лицензий.
// Админский ключ Anthropic (видит весь счёт организации) живёт только в её
// секретах: панель его не знает, в Cloudflare его быть не должно. Функция
// пускает панель по ключу сервис-роли — тому же, каким панель читает лицензии.
// Баланса у Anthropic в API нет: остаток функция считает от пополнения,
// которое вендор вписывает в блоке на «Сводке».
//
// Ждём дольше обычных 15 секунд: функция сама ходит в Anthropic, по окну на
// каждый месяц с даты пополнения.
const CLAUDE_TIMEOUT_MS = 45_000
const CLAUDE_REASONS = {
  no_sql: 'Не выполнен SQL «claude-usage» (конец license-server/supabase/schema.sql) — функция никого не пускает',
  denied: 'Функция claude-usage не приняла ключ панели',
  no_admin_key: 'У функции claude-usage нет секрета ANTHROPIC_ADMIN_KEY — владелец заводит его в Supabase (Edge Functions → Secrets)',
  admin_key_rejected: 'Anthropic не принял ключ: нужен Admin API key организации (sk-ant-admin…), обычный ключ отчёт не отдаёт',
  bad_budget: 'Пополнение — сумма больше нуля и дата; порог — число не меньше нуля',
}

/**
 * Ответ функции → ответ панели. Ошибки настройки (нет ключа, ключ не тот,
 * Anthropic недоступен) — 200 с текстом и сохранёнными настройками: блок
 * показывает причину и даёт поправить пополнение. Функции нет, SQL нет,
 * ключ панели не принят — 502: показывать нечего.
 */
export function claudeUsageReply(status, d) {
  if (!d || typeof d !== 'object') {
    return { status: 502, body: { error: status === 404 ? 'Функция claude-usage не выложена' : `claude-usage: ответ ${status} не JSON` } }
  }
  if (d.ok) return { status: 200, body: d }
  const error = CLAUDE_REASONS[d.reason]
    ?? (d.reason === 'anthropic' ? `Anthropic: ${d.status ?? ''} ${String(d.detail ?? '').slice(0, 160)}`.trim()
      : `claude-usage: ${d.reason ?? status}${d.detail ? ' — ' + String(d.detail).slice(0, 160) : ''}`)
  if (d.reason === 'bad_budget') return { status: 400, body: { error } }
  if (['no_admin_key', 'admin_key_rejected', 'anthropic'].includes(d.reason)) {
    return { status: 200, body: { ok: false, error, budget: d.budget ?? null } }
  }
  return { status: 502, body: { error } }
}

// Лимиты сервисов (Supabase, Cloudflare, GitHub) — у облачной функции
// services-usage проекта лицензий: токены Cloudflare и GitHub живут только в её
// секретах, панель их не знает. Пускает панель по ключу сервис-роли, как
// claude-usage. Снимок функция отдаёт сохранённый, если ему меньше 10 минут,
// поэтому открытие «Сводки» чужие API не дёргает.
const SERVICES_TIMEOUT_MS = 45_000
const SERVICES_REASONS = {
  no_sql: 'Не выполнен SQL «services-usage» (конец license-server/supabase/schema.sql) — функция никого не пускает',
  denied: 'Функция services-usage не приняла ключ панели',
}

/** Ответ функции → ответ панели. Снимок — как есть; отказ — 502 с причиной по-русски. */
export function servicesUsageReply(status, d) {
  if (!d || typeof d !== 'object') {
    return { status: 502, body: { error: status === 404 ? 'Функция services-usage не выложена' : `services-usage: ответ ${status} не JSON` } }
  }
  if (d.ok) return { status: 200, body: d }
  return { status: 502, body: { error: SERVICES_REASONS[d.reason] ?? `services-usage: ${d.reason ?? status}${d.detail ? ' — ' + String(d.detail).slice(0, 160) : ''}` } }
}

// Качество модели считается по самой накладной, без ручной разметки: она
// проверяет себя трижды — количество × цена даёт сумму строки, сумма строк даёт
// напечатанный итог, а у штрихкода есть контрольная цифра. Три доли и есть
// ответ на вопрос «какую модель держать».
// Имя модели без провайдера. В базе лежат обе формы: старые распознавания
// записаны как «claude-sonnet-5», новые — как «anthropic:claude-sonnet-5».
// Сравнивать их как есть значит потерять всю прежнюю статистику.
export const bareModel = (v) => {
  const s = String(v ?? '')
  const i = s.indexOf(':')
  return i < 0 ? s : s.slice(i + 1)
}

export function modelStats(rows) {
  const by = new Map()
  const num = (v) => Number(String(v ?? '').replace(',', '.')) || 0
  for (const r of rows || []) {
    const id = bareModel(r.model || '—')
    const st = by.get(id) ?? { model: id, invoices: 0, lines: 0, sumOk: 0, sumAll: 0, codeOk: 0, codeAll: 0, totalOk: 0, totalAll: 0, tokIn: 0, tokOut: 0, paid: 0 }
    st.invoices++
    // paid — на скольких накладных расход записан. Старые распознавания его не
    // имеют, и делить на общее число накладных нельзя: получится цена ниже
    // настоящей, а выдуманные цены хуже отсутствующих.
    if (r.in_tokens != null || r.out_tokens != null) {
      st.paid++
      st.tokIn += Number(r.in_tokens) || 0
      st.tokOut += Number(r.out_tokens) || 0
    }
    let lineSum = 0
    for (const it of r.items || []) {
      st.lines++
      const mult = num(it.quantity ?? it.qty) * num(it.price)
      const printed = num(it.line_total)
      lineSum += printed || mult
      if (printed > 0) { st.sumAll++; if (Math.abs(printed - mult) <= 1) st.sumOk++ }
      const c = invoiceItemCode(it)
      if (c.found) { st.codeAll++; if (c.barcode) st.codeOk++ }
    }
    const declared = num(r.declared_total)
    if (declared > 0 && lineSum > 0) { st.totalAll++; if (Math.abs(declared - lineSum) <= 1) st.totalOk++ }
    by.set(id, st)
  }
  const pct = (ok, all) => (all ? Math.round(ok * 100 / all) : null)
  return [...by.values()]
    .map(s => ({ ...s, sumPct: pct(s.sumOk, s.sumAll), codePct: pct(s.codeOk, s.codeAll), totalPct: pct(s.totalOk, s.totalAll) }))
    .sort((a, b) => b.invoices - a.invoices)
}

// Коды, отличающиеся от прочитанного ОДНОЙ цифрой и проходящие контрольную
// сумму. Ошибка распознавания почти всегда такая: «6» вместо «0», «9» вместо
// «7». Из 117 замен контрольную проходит десяток, а дальше отсеет справочник —
// настоящий товар останется один. Это подсказка, а не привязка: решает человек.
export function oneDigitFixes(code) {
  const s = String(code ?? '').trim()
  if (!/^\d{8,14}$/.test(s)) return []
  const out = []
  for (let i = 0; i < s.length; i++) {
    for (let d = 0; d < 10; d++) {
      if (Number(s[i]) === d) continue
      const cand = s.slice(0, i) + d + s.slice(i + 1)
      if (validBarcode(cand)) out.push(cand)
    }
  }
  return out
}

// Пары «написание → код» из одной накладной.
export function invoiceCodePairs(items) {
  const by = new Map()
  for (const it of items || []) {
    const { barcode, raw, clean } = invoiceItemCode(it)
    if (!barcode) continue
    const keys = itemKeys(it)
    if (!keys.length) continue
    const id = keys.join('|')
    // Одно написание в накладной может идти несколькими строками (фасовки) —
    // привязываем один раз.
    if (!by.has(id)) by.set(id, { name: raw, clean, barcode, keys })
  }
  const all = [...by.values()]
  const dup = dupBarcodes(all)
  // Один код у нескольких написаний одной накладной — случай двусмысленный, и
  // РЕШАТЬ ЗА ВЕНДОРА тут нельзя.
  //
  // Иногда это ошибка распознавания: колонка штрихкодов на фото узкая, ИИ
  // протягивает первое значение вниз по столбцу — так пять разных напитков
  // получили один код. Привяжи их скопом, и общий словарь сломается у всех
  // касс сразу.
  //
  // А иногда это правда: «Сары-Агаш … 1,0 л» и «БОНУС! Сары-Аг … 1,0 л *6шт» —
  // один товар двумя строками, и одинаковый код у них законный. Отличить одно
  // от другого по названиям нельзя: «Мохито Lime & Mint 0,45» и «Мохито
  // Strawberry Lime & Mint 0,5» похожи сильнее, чем эта пара.
  //
  // Поэтому массовая кнопка их не берёт (там нельзя ошибиться молча), а
  // поштучно вендор привязывает через правку строки — глядя на фотографию.
  return all.filter(p => !dup.has(p.barcode))
}

/** Штрихкоды, которые в одной накладной достались разным написаниям. */
export function dupBarcodes(pairs) {
  const names = new Map()
  for (const p of pairs) {
    if (!names.has(p.barcode)) names.set(p.barcode, new Set())
    names.get(p.barcode).add(p.keys.join('|'))
  }
  return new Set([...names].filter(([, n]) => n.size > 1).map(([code]) => code))
}

/** День по часам Казахстана (UTC+5): касса пишет итоги своим днём, а по UTC
 *  с полуночи до пяти утра здесь ещё вчера. */
export const kzDay = (shift = 0) => new Date(Date.now() + 5 * 3600000 + shift * 86400000).toISOString().slice(0, 10)

// Срок точки — самый поздний среди её касс (как в «Продлить точку»):
// null — у касс нет срока (бессрочные) или касс нет.
export function pointExpiresAt(lics) {
  const dated = (lics || []).filter(l => l.expires_at)
  if (!dated.length) return null
  return dated.reduce((a, l) => (new Date(l.expires_at) > new Date(a) ? l.expires_at : a), dated[0].expires_at)
}

// ── Push-уведомления вендору ───────────────────────────────────────────
// Панель ставится на телефон как приложение (манифест + service worker) и
// получает push: касса сообщила о поломке, пришла заявка, кончается лицензия.
// Раньше про аварию владелец узнавал звонком клиента — данные в панели были,
// но звать они не звали.
//
// Web Push сделан руками, без библиотек: в «Advanced mode» Pages воркер —
// один файл без сборщика, npm-зависимость сюда просто не попадёт. Всё, что
// нужно (ECDSA, ECDH, HKDF, AES-GCM), есть в Web Crypto.
//
// С 14.12.2026 сами уведомления шлёт облачная функция push-notify проекта
// лицензий (копия шифрования — _shared/webpush.ts репозитория кассы) теми же
// ключами VAPID из push_state. Здесь остаются подписка телефона, тестовый
// push и ручная проверка /api/push/check.

export const b64u = {
  enc: (buf) => {
    const b = new Uint8Array(buf)
    let s = ''
    for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i])
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  },
  dec: (s) => {
    const t = String(s).replace(/-/g, '+').replace(/_/g, '/')
    const bin = atob(t + '='.repeat((4 - t.length % 4) % 4))
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  },
}

const cat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}

// Пара ключей VAPID. Генерируется при первой подписке и лежит в push_state —
// это НЕ секрет в смысле «положи в настройки Cloudflare»: заводить руками
// ещё один секрет значит ещё один шаг, на котором всё встанет. Приватная
// часть не выходит за пределы воркера и Supabase, доступного только по
// service-role ключу.
export async function vapidKeys(db) {
  const r = await sbFetch(`${db.url}/rest/v1/push_state?key=eq.vapid&select=value`, { headers: db.headers })
  if (!r.ok) throw new Error('Нет таблицы push_state — выполните SQL из license-server/supabase/schema.sql')
  const rows = await r.json()
  if (rows[0]?.value?.pub) return rows[0].value
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const keys = {
    priv: await crypto.subtle.exportKey('jwk', kp.privateKey),
    pub: b64u.enc(await crypto.subtle.exportKey('raw', kp.publicKey)),
  }
  const w = await sbFetch(`${db.url}/rest/v1/push_state`, {
    method: 'POST',
    headers: { ...db.headers, Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify({ key: 'vapid', value: keys }),
  })
  if (!w.ok) throw new Error('Не удалось сохранить ключи push: ' + await w.text())
  return keys
}

// Подпись VAPID: JWT ES256 на адрес push-службы. Живёт 12 часов — служба
// отвергает токены со сроком больше суток.
async function vapidJwt(keys, audience, subject) {
  const te = new TextEncoder()
  const part = (o) => b64u.enc(te.encode(JSON.stringify(o)))
  const head = part({ typ: 'JWT', alg: 'ES256' })
  const body = part({ aud: audience, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })
  const key = await crypto.subtle.importKey('jwk', keys.priv, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, te.encode(head + '.' + body))
  return `${head}.${body}.${b64u.enc(sig)}`
}

// Шифрование тела по RFC 8291 (aes128gcm). Push-служба содержимое не видит:
// ключ выводится из открытого ключа браузера и секрета подписки.
export async function encryptPush(text, p256dh, auth) {
  const ua = b64u.dec(p256dh)
  const authSecret = b64u.dec(auth)
  const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey))
  const uaKey = await crypto.subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, eph.privateKey, 256))

  const hkdf = async (salt, ikm, info, len) => {
    const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8))
  }
  const te = new TextEncoder()
  const ikm = await hkdf(authSecret, shared, cat(te.encode('WebPush: info\0'), ua, asPub), 32)
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12)
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt'])
  // 0x02 — признак последней записи (padding delimiter): запись всегда одна.
  const ct = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce }, aes, cat(te.encode(text), new Uint8Array([2]))))
  const head = new Uint8Array(21)
  head.set(salt, 0)
  new DataView(head.buffer).setUint32(16, 4096)   // размер записи
  head[20] = asPub.length                          // длина открытого ключа отправителя
  return cat(head, asPub, ct)
}

// Один пуш одной подписке. Возвращает HTTP-код службы: 404/410 значит, что
// подписка мертва (приложение удалили) — такую надо вычистить.
export async function pushOne(sub, payload, keys, subject) {
  const body = await encryptPush(JSON.stringify(payload), sub.p256dh, sub.auth)
  const jwt = await vapidJwt(keys, new URL(sub.endpoint).origin, subject)
  const r = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      TTL: '86400',
      Urgency: 'high',
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      Authorization: `vapid t=${jwt}, k=${keys.pub}`,
    },
    body,
    signal: AbortSignal.timeout(10_000),
  })
  return r.status
}

// Разослать всем подпискам. Мёртвые (404/410) удаляем сразу: иначе список
// растёт переустановками приложения, и каждая проверка стучится в никуда.
export async function pushAll(env, db, payload) {
  const list = Array.isArray(payload) ? payload : [payload]
  const keys = await vapidKeys(db)
  const r = await sbFetch(`${db.url}/rest/v1/push_subs?select=endpoint,p256dh,auth`, { headers: db.headers })
  if (!r.ok) throw new Error('Нет таблицы push_subs — выполните SQL из license-server/supabase/schema.sql')
  const subs = await r.json()
  const subject = env.VAPID_SUBJECT || 'https://imag-license-panel.pages.dev'
  const dead = []
  let sent = 0
  for (const s of subs) {
    for (const p of list) {
      let code = 0
      try { code = await pushOne(s, p, keys, subject) } catch { code = 0 }
      if (code === 404 || code === 410) { dead.push(s.endpoint); break }
      if (code >= 200 && code < 300) sent++
    }
  }
  for (const e of dead) {
    await sbFetch(`${db.url}/rest/v1/push_subs?endpoint=eq.${encodeURIComponent(e)}`,
      { method: 'DELETE', headers: db.headers }).catch(() => {})
  }
  return { subs: subs.length, sent, dead: dead.length }
}

// Продление снимает пометку «клиент нажал Я оплатил» (paid_claim_at): деньги
// сверены, срок сдвинут — в карточке и сводке ей больше не место. Колонка
// добавлена позже остальных: пока SQL не выполнен, PATCH с ней падает целиком,
// и продление — деньги клиента — не должно пропасть из-за пометки. Тогда
// повторяем без неё.
async function patchRenewed(db, filter, patch) {
  const send = (p) => sbFetch(`${db.url}/rest/v1/licenses?${filter}&select=id`, {
    method: 'PATCH', headers: { ...db.headers, Prefer: 'return=representation' }, body: JSON.stringify(p) })
  const r = await send({ ...patch, paid_claim_at: null })
  return r.ok ? r : send(patch)
}

/** Один и тот же момент времени (null — бессрочная), как бы его ни записали. */
const sameTime = (a, b) => (a ? new Date(a).getTime() : 0) === (b ? new Date(b).getTime() : 0)
const ruDay = (s) => (s ? new Date(new Date(s).getTime() + 5 * 3600000).toISOString().slice(0, 10).split('-').reverse().join('.') : 'бессрочно')

// Ответ на продление потерялся — нажимают второй раз, и клиент получал 60 дней
// вместо 30 и две оплаты. Панель присылает срок, который видела (seen): срок уже
// другой — значит, продление прошло, второе не делаем и называем нынешний.
const movedOn = (have) => json({ error: `Срок уже изменился: сейчас ${have ? 'до ' + ruDay(have) : 'бессрочно'}. Его продлили с другого устройства`, code: 'moved', expires_at: have }, 409)

/** PATCH с условием ничего не нашёл — кто-то успел раньше (204 — ответ без строк, старый путь). */
async function patchedNone(r) {
  if (r.status === 204) return false
  const rows = await r.json().catch(() => null)
  return Array.isArray(rows) && rows.length === 0
}

// Запись об оплате. Срок к этому моменту уже сдвинут, поэтому сбой записи
// продление не отменяет — но и молчать о нём нельзя: панель писала «записано
// 8 000 ₸», а в «Получено» денег не было.
const NOT_WRITTEN = 'Срок продлён, но оплата не записалась — в «Получено» её не будет'
async function writePayments(db, rows) {
  try {
    const r = await sbFetch(`${db.url}/rest/v1/license_renewals`, {
      method: 'POST', headers: { ...db.headers, Prefer: 'return=minimal' }, body: JSON.stringify(rows) })
    return r.ok
  } catch { return false }
}
/**
 * Тот же самый запрос второй раз: нынешний срок — ровно тот, что получился бы
 * из увиденного. Продление прошло, потерялся только ответ. Второй раз срок не
 * двигаем, а запись об оплате проверяем: связь могла оборваться между ними, и
 * тогда дописываем её сейчас. null — срок изменил кто-то другой.
 */
async function finishRenew(db, lics, payer, { seen, have, n, amount }) {
  const target = Math.max(Date.now(), seen ? new Date(seen).getTime() : 0) + n * 86400000
  if (!have || Math.abs(new Date(have).getTime() - target) > 3600000) return null
  const ids = lics.map(l => encodeURIComponent('"' + l.id + '"')).join(',')
  const r = await sbFetch(`${db.url}/rest/v1/license_renewals?license_id=in.(${ids})&to_expires=eq.${encodeURIComponent(have)}&select=amount`, { headers: db.headers })
  if (!r.ok) return null
  const old = await r.json()
  const base = { ok: true, already: true, expires_at: have, count: lics.length, customer: payer.customer, customers: lics.map(l => l.customer) }
  if (old.length) return { ...base, amount: old.find(x => x.amount)?.amount ?? null }
  const wrote = await writePayments(db, lics.map(l => ({ license_id: String(l.id), days: n,
    amount: l === payer ? paidSum(amount) : null, from_expires: seen || null, to_expires: have })))
  return { ...base, amount: paidSum(amount), ...(wrote ? {} : { warning: NOT_WRITTEN }) }
}
const paidSum = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.round(n) : null }

/** Живая лицензия этого компьютера, выпущенная только что: повтор после
 *  потерянного ответа — не ошибка, а уже сделанное дело. */
const justIssued = (l) => !!l?.created_at && Date.now() - new Date(l.created_at).getTime() < 10 * 60000

// О чём вообще стоит будить телефон. Всё остальное (каталог, накладные,
// названия) — работа в очереди, она подождёт до утра.
//
// Копия этих правил (SOS_TEXT, pushEvents) живёт в облаке лицензий —
// license-server/supabase/functions/_shared/push-events.ts репозитория кассы:
// уведомления с 14.12.2026 шлёт функция push-notify, а не панель. Правишь
// здесь — правь там один в один; test.js гоняет одни проверки на обеих копиях.
export const EXPIRE_SOON_DAYS = 3

// Что касса сообщила в SOS — по-русски. Кончившийся срок — не поломка, а
// неоплата: касса шлёт SOS и в льготные сутки (status valid, grace expired),
// и после них (expired), и раньше это приходило как «Касса не работает:
// valid / expired» — тревога там, где нужен просто платёж.
export const SOS_TEXT = {
  invalid: 'лицензия не прошла проверку', machine_mismatch: 'лицензия от другого компьютера',
  clock_tampered: 'неверная дата на компьютере', missing: 'нет лицензии', revoked: 'лицензия отозвана',
  trial_unconfirmed: 'пробный период не подтверждён — нет интернета', server_error: 'не удалось проверить лицензию',
}
const PAY_SOS = new Set(['expired', 'trial_expired'])
export const sosState = (l) => l?.last_sos?.grace || l?.last_sos?.status || null
export const isPaySos = (l) => PAY_SOS.has(sosState(l))

export function pushEvents({ licenses = [], requests = [] }, now = Date.now()) {
  const out = []
  const day = 86400000
  for (const l of licenses) {
    // Касса сама сказала «мне плохо». Ключ включает время SOS: второй сигнал
    // от той же кассы — это новая авария, а не повтор старой.
    if (l.last_sos_at && now - new Date(l.last_sos_at).getTime() < day) {
      const name = l.customer || l.machine_id || l.id
      if (isPaySos(l)) {
        // Кончился срок. Уже продлили (срок в будущем) или клиент нажал «Я
        // оплатил» (об этом своё уведомление) — молчим. Иначе одно
        // уведомление на этот срок, а не на каждый SOS раз в час.
        const renewed = l.expires_at && new Date(l.expires_at).getTime() > now
        if (!renewed && !l.paid_claim_at) {
          out.push({
            key: `lapsed:${l.id}:${l.expires_at || ''}`,
            title: 'Лицензия истекла',
            body: `${name}: ${l.last_sos?.grace ? 'касса работает последние сутки' : 'касса закрыта'} — ждёт оплаты`,
            tag: 'expire',
            url: '/#/clients/' + encodeURIComponent(l.id),
          })
        }
      } else {
        const st = sosState(l)
        out.push({
          key: `sos:${l.id}:${l.last_sos_at}`,
          title: 'Касса не работает',
          body: `${name}: ${SOS_TEXT[st] || 'не запускается'}${l.last_sos?.grace ? ' (пока работает по отсрочке)' : ''}`,
          tag: 'sos',
          url: '/#/clients/' + encodeURIComponent(l.id),
        })
      }
    }
    // Клиент нажал на кассе «Я оплатил» (функция pay-claim). Ключ включает
    // время нажатия: повтор через полчаса — новое напоминание, а повторный
    // вызов проверки с той же отметкой push_state второй раз не пропустит.
    if (l.paid_claim_at && now - new Date(l.paid_claim_at).getTime() < day) {
      out.push({
        key: `paid:${l.id}:${l.paid_claim_at}`,
        title: 'Клиент оплатил',
        body: `${l.customer || l.machine_id || l.id}: нажал «Я оплатил» — проверьте Kaspi и продлите`,
        tag: 'paid',
        url: '/#/clients/' + encodeURIComponent(l.id),
      })
    }
    if (!l.revoked && !l.hidden && l.expires_at) {
      const left = Math.ceil((new Date(l.expires_at).getTime() - now) / day)
      // Только пока срок не прошёл: после — «Лицензия истекла» (SOS выше),
      // а не «осталось меньше суток» вдобавок к нему
      if (new Date(l.expires_at).getTime() > now && left <= EXPIRE_SOON_DAYS) {
        out.push({
          key: `exp:${l.id}:${l.expires_at}`,
          title: 'Заканчивается подписка',
          body: `${l.customer || l.id}: ${left <= 1 ? 'осталось меньше суток' : 'осталось ' + left + ' дн'}`,
          tag: 'expire',
          url: '/#/clients/' + encodeURIComponent(l.id),
        })
      }
    }
  }
  for (const r of requests) {
    out.push({
      key: `req:${r.machine_id}`,
      title: 'Заявка на активацию',
      body: [r.shop, r.city_raw].filter(Boolean).join(', ') || r.machine_id || 'без имени',
      tag: 'request',
      url: '/#/requests',
    })
  }
  return out
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url)

    // Всё, что не API, — собранное приложение (Vite → dist). В «Advanced mode»
    // Pages статику сам не отдаёт: воркер перехватывает ВСЕ запросы, поэтому
    // ассеты берём явно через env.ASSETS.
    if (!pathname.startsWith('/api/')) {
      if (!env.ASSETS) return new Response('Сборка не найдена: проверьте build command и output directory', { status: 500 })
      const res = await env.ASSETS.fetch(request)
      // Одностраничное приложение: неизвестный путь — это не 404, а маршрут
      // внутри него, отдаём index.html.
      if (res.status === 404) return env.ASSETS.fetch(new Request(new URL('/', request.url)))
      return res
    }

    // Ручная проверка «оба Supabase-проекта живы»: лёгкий запрос в каждый.
    // Автопинг (imag-keepalive и GitHub Actions) с 14.12.2026 ходит в Supabase
    // напрямую, без панели — панель закрыта Cloudflare Access. Доступен без
    // пароля — наружу уходят только булевы статусы, данных в ответе нет.
    if (pathname === '/api/keepalive') {
      const ping = async (p) => {
        if (!p.url) return false
        try {
          const r = await sbFetch(`${p.url}/rest/v1/`, { headers: p.headers })
          return r.ok
        } catch { return false }
      }
      const [licenses, monitor] = await Promise.all([ping(sb(env)), ping(sb2(env))])
      return json({ ok: licenses && monitor, licenses, monitor }, licenses && monitor ? 200 : 502)
    }

    // Проверка событий — ручная. С 14.12.2026 ту же проверку делает облачная
    // функция push-notify проекта лицензий (её зовут pay-claim,
    // request-activation, status и pg_cron раз в 15 минут; логика событий —
    // копия pushEvents выше, правится в обоих местах). Снаружи сюда больше
    // никто не ходит. Пароля не просит — данных наружу не отдаёт,
    // а разослать одно и то же дважды не может: ключ события пишется в
    // push_state с resolution=ignore-duplicates, и повторный вызов получает
    // в ответ пустой список «новых».
    if (pathname === '/api/push/check') {
      const db = sb(env)
      if (!db.url || !env.SUPABASE_SERVICE_ROLE_KEY) return json({ ok: false, error: 'нет ключей Supabase' }, 500)
      try {
        // Ни одной подписки — дальше можно не ходить: некому слать.
        const head = await sbFetch(`${db.url}/rest/v1/push_subs?select=endpoint&limit=1`, { headers: db.headers })
        if (!head.ok) return json({ ok: false, error: 'нет таблицы push_subs — не выполнен SQL' })
        if ((await head.json()).length === 0) return json({ ok: true, subs: 0, events: 0 })

        const day = 86400000
        const since = new Date(Date.now() - day).toISOString()
        const soon = new Date(Date.now() + EXPIRE_SOON_DAYS * day).toISOString()
        const LIC = 'id,customer,machine_id,expires_at,revoked,hidden'
        const get = async (q) => { const r = await sbFetch(`${db.url}/rest/v1/${q}`, { headers: db.headers }); return r.ok ? r.json() : [] }
        const [expiring, sos, reqs, paid] = await Promise.all([
          get(`licenses?select=${LIC}&revoked=is.false&expires_at=lte.${soon}&limit=200`),
          // Колонок SOS может ещё не быть — тогда просто пусто, а не 502.
          get(`licenses?select=${LIC},last_sos,last_sos_at&last_sos_at=gte.${since}&limit=200`),
          get('activation_requests?select=machine_id,shop,city_raw&status=eq.pending&limit=100'),
          // «Я оплатил» с кассы; колонки может ещё не быть — так же пусто.
          get(`licenses?select=${LIC},paid_claim_at&paid_claim_at=gte.${since}&limit=200`),
        ])
        // Одна касса может попасть в несколько списков — иначе pushEvents
        // прошёл бы по ней дважды и выдал одинаковые ключи.
        const byId = new Map()
        for (const l of [...expiring, ...sos, ...paid]) byId.set(l.id, { ...byId.get(l.id), ...l })
        const events = pushEvents({ licenses: [...byId.values()], requests: reqs })
        if (!events.length) return json({ ok: true, events: 0 })

        // Заявка на «это событие моё»: строки, которые вернулись, до нас никто
        // не вставлял — про них и уведомляем. Уже существующие PostgREST
        // молча пропускает.
        const claim = await sbFetch(`${db.url}/rest/v1/push_state`, {
          method: 'POST',
          headers: { ...db.headers, Prefer: 'resolution=ignore-duplicates,return=representation' },
          body: JSON.stringify(events.map(e => ({ key: e.key, value: {} }))),
        })
        const freshKeys = new Set((claim.ok ? await claim.json() : []).map(r => r.key))
        const fresh = events.filter(e => freshKeys.has(e.key))
        if (!fresh.length) return json({ ok: true, events: events.length, fresh: 0, sent: 0 })

        // Первая проверка после установки поднимет разом всю накопившуюся
        // очередь. Пять уведомлений подряд человек смахнёт не читая — сводим
        // в одно, а разбираться он пойдёт в панель.
        const payloads = fresh.length > 3
          ? [{ title: 'iMag: ' + fresh.length + ' событий', body: fresh.slice(0, 3).map(e => e.body).join('; ') + '…', tag: 'digest', url: '/' }]
          : fresh.map(e => ({ title: e.title, body: e.body, tag: e.tag, url: e.url }))
        const res = await pushAll(env, db, payloads)
        return json({ ok: true, events: events.length, fresh: fresh.length, ...res })
      } catch (e) {
        return json({ ok: false, error: String(e).slice(0, 200) }, 200)
      }
    }

    // Реквизиты оплаты для экрана активации кассы. Без пароля: касса без
    // лицензии пароля панели не знает и знать не должна. Отдаёт ровно одну
    // строку mon_settings и только перечисленные поля (publicPayInfo) — те же,
    // что клиент и так видит на экране. Сохранение (POST) — под паролем, ниже.
    if (pathname === '/api/pay-info' && request.method === 'GET') {
      const db2 = sb2(env)
      if (!db2.url || !env.MONITOR_SUPABASE_SERVICE_ROLE_KEY) {
        return json({ error: 'Не заданы секреты MONITOR_SUPABASE_URL / MONITOR_SUPABASE_SERVICE_ROLE_KEY' }, 500)
      }
      try {
        const r = await sbFetch(
          `${db2.url}/rest/v1/mon_settings?select=value,updated_at&key=eq.${PAY_KEY}&limit=1`, { headers: db2.headers })
        if (!r.ok) return json({ error: `Supabase: ${r.status}` }, 502)
        const rows = await r.json().catch(() => [])
        const info = publicPayInfo(rows?.[0])
        if (!info) return json({ error: 'Реквизиты оплаты не заданы' }, 404)
        // Пять минут кэша: экран активации открывают редко, а правка в панели
        // должна доехать до касс быстро.
        return new Response(JSON.stringify(info), {
          status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' },
        })
      } catch {
        return json({ error: 'Supabase не ответил' }, 504)
      }
    }

    // ponytail: простое сравнение пароля; при реальном риске перебора — Cloudflare Access
    if (!env.PANEL_PASSWORD || request.headers.get('x-panel-key') !== env.PANEL_PASSWORD) {
      return json({ error: 'Неверный пароль' }, 401)
    }
    if (request.method !== 'POST') return json({ error: 'POST only' }, 405)

    const db = sb(env)
    if (!db.url || !env.SUPABASE_SERVICE_ROLE_KEY) {
      return json({ error: 'Не заданы секреты SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY' }, 500)
    }

    try {
      // Сохранение реквизитов оплаты (чтение — без пароля, выше).
      if (pathname === '/api/pay-info') {
        const db2 = sb2(env)
        if (!db2.url || !env.MONITOR_SUPABASE_SERVICE_ROLE_KEY) {
          return json({ error: 'Не заданы секреты MONITOR_SUPABASE_URL / MONITOR_SUPABASE_SERVICE_ROLE_KEY' }, 500)
        }
        const c = cleanPayInfo(await request.json().catch(() => null))
        if (c.error) return json({ error: c.error }, 400)
        const updated_at = new Date().toISOString()
        const up = await sbFetch(`${db2.url}/rest/v1/mon_settings?on_conflict=key`, {
          method: 'POST',
          headers: { ...db2.headers, Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify([{ key: PAY_KEY, value: c.value, updated_at }]),
        })
        if (!up.ok) {
          const text = await up.text()
          if (/does not exist|PGRST205|42P01/.test(text)) {
            return json({ error: 'Нет таблицы mon_settings (SQL из monitor-schema.sql не выполнен)' }, 502)
          }
          return json({ error: `Supabase: ${up.status} ${text}` }, 502)
        }
        // Та же запись — в облако лицензий (vendor_settings): оттуда функции
        // status и trial отдают реквизиты кассам, и кассам новых версий
        // панель не нужна — её можно закрыть Cloudflare Access. mon_settings
        // выше остаётся для /api/pay-info старых касс. Не записалось (SQL
        // не выполнен) — сохранение не отменяем, но говорим прямо: новые
        // кассы увидят прежние реквизиты, пока не пересохранить.
        let warning
        try {
          const lic = await sbFetch(`${db.url}/rest/v1/vendor_settings?on_conflict=key`, {
            method: 'POST',
            headers: { ...db.headers, Prefer: 'resolution=merge-duplicates,return=minimal' },
            body: JSON.stringify([{ key: PAY_KEY, value: c.value, updated_at }]),
          })
          if (!lic.ok) {
            const text = await lic.text()
            warning = /does not exist|PGRST205|42P01/.test(text)
              ? 'В облаке лицензий нет таблицы vendor_settings (SQL из license-server/supabase/schema.sql не выполнен) — новые кассы пока берут реквизиты у панели'
              : `Облако лицензий не приняло реквизиты: ${lic.status} ${text.slice(0, 200)}`
          }
        } catch {
          warning = 'Облако лицензий не ответило — пересохраните позже'
        }
        return json({ ok: true, info: publicPayInfo({ value: c.value, updated_at }), ...(warning ? { warning } : {}) })
      }

      // --- Клиенты: лицензии/триалы, склеенные с дневными итогами ------------
      // Раньше панель показывала строки licenses и всё: ни выручки, ни среднего
      // чека, ни внятного «когда последний раз работал» (last_seen_at пишется
      // раз в сутки проверкой лицензии). Итоги приходят по тому же каналу
      // лицензии в usage_daily/usage_state — здесь они склеиваются с клиентом.
      //
      // Склейка в воркере, а не в SQL: таблицы в РАЗНЫХ ключах (лицензия — по
      // id, триал — по machine_id), клиентов десятки, дней сотни. Джойн на
      // такой объём в памяти дешевле, чем вьюха, которую потом надо помнить.
      if (pathname === '/api/clients') {
        // Неделя с сегодняшним днём и только число чеков: по нему видно, что
        // пробная касса торгует. Выручку панель не показывает (решение владельца
        // 25.12.2026) — и не скачивает.
        const since = kzDay(-6)
        const LIC_BASE = 'id,customer,machine_id,expires_at,terminals,revoked,activated_at,last_seen_at,notes,created_at'
        // Колонки, добавленные ALTER-ами позже базовой схемы: на проекте, где
        // SQL ещё не выполнили, запрос с ними падает целиком.
        // last_log здесь НЕТ намеренно: это до 30 КБ текста на клиента, и список
        // тащил бы их все при каждом обновлении панели ради строчки «получен
        // тогда-то». Сам журнал забирается по одному, когда его раскрывают
        // (/api/client/log). last_log_at остаётся — по нему считается, пришёл
        // ли ответ на запрос.
        const LIC_OPT = ['contact', 'hidden', 'price', 'snoozed_until', 'city',
          'last_sos', 'last_sos_at', 'log_requested_at', 'last_log_at',
          'cmd', 'cmd_requested_at', 'cmd_done_at', 'cmd_result',
          // Точки и восстановление облачной копии (24.11.2026) — в конце
          // списка: если SQL ещё не выполнен, отступ выбросит только их
          'point_id', 'restore_until',
          // Лимит мобильных устройств точки (24.11.2026)
          'phones',
          // «Я оплатил» с кассы (14.12.2026) — самая новая, поэтому последняя
          'paid_claim_at',
          // «Обновления» (25.12.2026)
          'updates_off']
        const licenses_ = (cols) => sbFetch(
          `${db.url}/rest/v1/licenses?select=${cols}&order=created_at.desc`, { headers: db.headers })
        let [licR, trialR, dailyR, stateR, renewR] = await Promise.all([
          licenses_(LIC_BASE + ',' + LIC_OPT.join(',')),
          sbFetch(`${db.url}/rest/v1/trials?select=machine_id,started_at,status,business_type,app_version,last_seen_at,created_at&order=last_seen_at.desc`, { headers: db.headers }),
          sbFetch(`${db.url}/rest/v1/usage_daily?select=subject,day,receipts&day=gte.${since}&order=day.desc&limit=20000`, { headers: db.headers }),
          sbFetch(`${db.url}/rest/v1/usage_state?select=subject,registers,locations,last_sale_at,updated_at,app_version&limit=5000`, { headers: db.headers }),
          // История продлений здесь же, а не отдельным запросом с карточки:
          // строк мало (одно продление на клиента в месяц), зато сводка может
          // сложить из них «получено за 30 дней» — свои деньги, а не чужие.
          sbFetch(`${db.url}/rest/v1/license_renewals?select=id,license_id,days,amount,from_expires,to_expires,created_at&order=created_at.desc&limit=500`, { headers: db.headers }),
        ])
        // Точки и отметка «ключ восстановления сдан» — без самих ключей: их
        // панель достаёт по одному кнопкой «Показать ключ», с записью в журнал.
        // Таблиц может не быть (SQL не выполнен) — тогда просто пусто.
        // Название магазина у пробной — из заявки на активацию: в самой таблице
        // trials его нет, и в сводке пробная висела кодом TRIAL-…, хотя имя
        // человек уже вписал. Не удалось прочитать — просто без названия.
        const mon = sb2(env)
        const [pointsR, keysR, shopsR, filesR, oldR] = await Promise.all([
          sbFetch(`${db.url}/rest/v1/points?select=id,name,created_at&order=name.asc`, { headers: db.headers }),
          sbFetch(`${db.url}/rest/v1/venue_keys?select=license_id,venue_id,updated_at&limit=5000`, { headers: db.headers }),
          sbFetch(`${db.url}/rest/v1/activation_requests?select=machine_id,shop&shop=not.is.null&limit=5000`, { headers: db.headers }),
          // Когда касса последний раз сдала облачную копию. Кассы старых версий
          // пишут в mon_backups — оттуда берём только дату, без самой копии.
          // Облако монитора не ответило — список клиентов от этого не страдает.
          ...['mon_backup_files', 'mon_backups'].map(t => mon.url
            ? sbFetch(`${mon.url}/rest/v1/${t}?select=venue_id,created_at,size_bytes&limit=5000`, { headers: mon.headers }).catch(() => null)
            : null),
        ])
        const points = pointsR.ok ? await pointsR.json() : []
        const shopOf = new Map()
        for (const a of (shopsR.ok ? await shopsR.json() : [])) {
          const name = String(a.shop || '').trim()
          if (name) shopOf.set(String(a.machine_id || '').trim().toUpperCase(), name)
        }
        // null — узнать не удалось: «копии нет» и «не знаем» — разные вещи
        let copies = null
        if (filesR?.ok && oldR?.ok) {
          copies = new Map()
          for (const f of [...await filesR.json(), ...await oldR.json()]) {
            const was = copies.get(f.venue_id)
            if (!was || new Date(was.at) < new Date(f.created_at)) copies.set(f.venue_id, { at: f.created_at, size: Number(f.size_bytes) || null })
          }
        }
        const keyAt = new Map(), copyOf = new Map()
        for (const k of (keysR.ok ? await keysR.json() : [])) {
          const f = copies?.get(k.venue_id)
          if (f && (!copyOf.has(k.license_id) || new Date(copyOf.get(k.license_id).at) < new Date(f.at))) copyOf.set(k.license_id, f)
          if (!keyAt.has(k.license_id) || keyAt.get(k.license_id) < k.updated_at) keyAt.set(k.license_id, k.updated_at)
        }
        // Пока ALTER-ы не выполнили, запрос с этими колонками падает целиком — и
        // панель осталась бы вообще без клиентов. Отступаем по одной колонке с
        // конца, а не сразу к базе: иначе непринятая price уносила бы и телефон,
        // который на этом проекте давно работает.
        // Какие колонки пришлось выбросить — НЕ молча. Панель отступала тихо, и
        // отсутствующая колонка выглядела как «данных нет»: журнал кассы вечно
        // «запрошен», хотя сохранять его просто некуда. Вендор в этом случае
        // должен видеть причину у себя, а не искать её в Supabase.
        // app_version в usage_state добавлена позже: без выполненного SQL запрос
        // с ней падает — а падение здесь стоит ВСЕЙ телеметрии (registers,
        // последняя продажа). Отступаем на старый список колонок.
        if (!stateR.ok) {
          stateR = await sbFetch(`${db.url}/rest/v1/usage_state?select=subject,registers,locations,last_sale_at,updated_at&limit=5000`, { headers: db.headers })
        }
        // Нет колонки — это 400. Всё остальное — секундный сбой: на нём отступали
        // так же, и клиент, нажавший «Я оплатил», пропадал из «Сводки».
        if (!licR.ok && licR.status !== 400) licR = await licenses_(LIC_BASE + ',' + LIC_OPT.join(','))
        let missingCols = []
        for (let n = LIC_OPT.length - 1; n >= 0 && licR.status === 400; n--) {
          missingCols = LIC_OPT.slice(n)
          licR = await licenses_(n ? LIC_BASE + ',' + LIC_OPT.slice(0, n).join(',') : LIC_BASE)
        }
        for (const [name, r] of [['licenses', licR], ['trials', trialR], ['usage_daily', dailyR], ['usage_state', stateR]]) {
          // usage_* появились позже остальных: если SQL ещё не выполнен, таблицы
          // нет — это не повод отдать 502 и оставить владельца без панели вообще.
          if (!r.ok && (name === 'usage_daily' || name === 'usage_state')) continue
          if (!r.ok) return json({ error: `Supabase (${name}): ${r.status} ${await r.text()}` }, 502)
        }
        const daily = dailyR.ok ? await dailyR.json() : []
        const state = stateR.ok ? await stateR.json() : []
        // Таблицы может не быть (SQL не выполнен) — это пустая история, а не
        // повод оставить владельца без списка клиентов.
        const renewals = renewR.ok ? await renewR.json() : []
        const byRenewal = new Map()
        for (const r of renewals) {
          if (!byRenewal.has(r.license_id)) byRenewal.set(r.license_id, [])
          byRenewal.get(r.license_id).push(r)
        }
        const byDay = new Map(), byState = new Map()
        for (const d of daily) {
          if (!byDay.has(d.subject)) byDay.set(d.subject, [])
          byDay.get(d.subject).push({ day: d.day, receipts: Number(d.receipts) || 0 })
        }
        for (const s of state) byState.set(s.subject, s)

        const decorate = (row, subject, kind) => {
          const days = byDay.get(subject) || []
          const st = byState.get(subject) || null
          return {
            ...row, subject, kind, telemetry: days.length > 0 || !!st,
            registers: st?.registers ?? null,
            locations: st?.locations ?? null,
            last_sale_at: st?.last_sale_at ?? null,
            // Живая версия из телеметрии важнее застывшей в заявке триала:
            // телеметрию касса шлёт каждые 15 минут, заявку — один раз.
            app_version: st?.app_version ?? row.app_version ?? null,
            // Когда касса последний раз ПРИСЛАЛА итоги. Без этого «продаж нет»
            // не отличить от «касса молчит»: обе выглядят пустой датой продажи.
            usage_at: st?.updated_at ?? null,
            receipts7: days.reduce((a, d) => a + d.receipts, 0),
          }
        }
        const licenses = (await licR.json()).map(r =>
          ({ ...decorate(r, r.id, 'license'), renewals: byRenewal.get(r.id) || [], key_at: keyAt.get(r.id) ?? null,
            // undefined — неизвестно: касса не сдала ключ или облако не ответило
            copy: keyAt.has(r.id) && copies ? copyOf.get(r.id) ?? null : undefined }))
        // Один ПК — одна карточка. После активации касса перестаёт слать /trial
        // (license.service.ts: с лицензией работает /status), поэтому строка в
        // trials навсегда застывает в статусе «пробный» и клиент двоился — и в
        // пробных, и в платящих. Отсекаем по machine_id, а не по статусу:
        // статус «licensed» этой строке никто никогда не проставлял. По факту
        // лицензии чинятся и уже накопленные строки, без переустановки касс.
        const licensedMachines = new Set(
          licenses.map(l => String(l.machine_id || '').trim()).filter(Boolean))
        // Лицензия выдана, но ещё не активирована (machine_id пустой) — триал
        // прятать нечем и не нужно: человек всё ещё на пробе.
        const trials = (await trialR.json())
          .filter(r => !licensedMachines.has(String(r.machine_id || '').trim()))
          .map(r => ({ ...decorate(r, r.machine_id, 'trial'), shop: shopOf.get(String(r.machine_id || '').trim().toUpperCase()) || null }))
        return json({ licenses, trials, points, missingCols, kaspiPhone: (env.OWNER_KASPI_PHONE || '').trim() })
      }

      if (pathname === '/api/renew') {
        const { id, days, amount, seen } = await request.json()
        const n = Number(days)
        if (!id || !Number.isFinite(n) || n <= 0) return json({ error: 'Нужны id и положительное число дней' }, 400)

        const getRes = await sbFetch(`${db.url}/rest/v1/licenses?id=eq.${encodeURIComponent(id)}&select=customer,expires_at`, { headers: db.headers })
        if (!getRes.ok) return json({ error: `Supabase: ${getRes.status}` }, 502)
        const rows = await getRes.json()
        if (!rows.length) return json({ error: 'Лицензия не найдена' }, 404)

        // Та же логика, что в license-renew.mjs: продлеваем от сегодня или от
        // текущего срока — что позже; заодно снимаем revoked (оплатил = вернули).
        const have = rows[0].expires_at || null
        if (seen !== undefined && !sameTime(seen, have)) {
          const me = { id, customer: rows[0].customer }
          const done = await finishRenew(db, [me], me, { seen, have, n, amount })
          return done ? json(done) : movedOn(have)
        }
        const now = new Date()
        const cur = rows[0].expires_at ? new Date(rows[0].expires_at) : null
        const base = cur && cur > now ? cur : now
        const newExpires = new Date(base.getTime() + n * 86400000).toISOString()

        // Условие на прежний срок — от двух «Продлить» с двух устройств разом
        const patch = await patchRenewed(db, `id=eq.${encodeURIComponent(id)}&expires_at=${have ? 'eq.' + encodeURIComponent(have) : 'is.null'}`,
          { expires_at: newExpires, revoked: false })
        if (!patch.ok) return json({ error: `Supabase: ${patch.status} ${await patch.text()}` }, 502)
        if (await patchedNone(patch)) return movedOn(newExpires)

        // История продлений: раньше от платежа не оставалось ничего, кроме
        // сдвинутой даты. На вопрос «сколько он уже заплатил и как давно с
        // нами» ответить было нечем — а это первое, что смотрят перед скидкой
        // или перед тем, как отпускать клиента.
        //
        // Запись не отменяет продление: не удалась — срок сдвинут, а панель
        // говорит об этом словами.
        const wrote = await writePayments(db, [{
          license_id: String(id), days: n, amount: paidSum(amount),
          from_expires: have, to_expires: newExpires,
        }])
        return json({ ok: true, customer: rows[0].customer, expires_at: newExpires, ...(wrote ? {} : { warning: NOT_WRITTEN }) })
      }


      // --- Точки: несколько касс одного магазина — одно продление ------------
      // Точка — только группа: у каждой кассы своя лицензия, привязка и цена.
      // Продление точки сдвигает срок у всех её касс до ОДНОЙ даты, и каждая
      // касса подтягивает его обычной проверкой /status — кассы про точки
      // ничего не знают, обновлять их ради этого не нужно.
      if (pathname === '/api/points/save') {
        const { id, name } = await request.json()
        const nm = String(name ?? '').trim().slice(0, 80)
        if (!nm) return json({ error: 'Нужно название точки' }, 400)
        const r = id
          ? await sbFetch(`${db.url}/rest/v1/points?id=eq.${encodeURIComponent(id)}`, {
              method: 'PATCH', headers: { ...db.headers, Prefer: 'return=representation' }, body: JSON.stringify({ name: nm }) })
          : await sbFetch(`${db.url}/rest/v1/points`, {
              method: 'POST', headers: { ...db.headers, Prefer: 'return=representation' }, body: JSON.stringify({ name: nm }) })
        if (!r.ok) return json({ error: `Supabase: ${r.status} ${await r.text()}` }, 502)
        const rows = await r.json()
        return json({ ok: true, point: rows[0] ?? null })
      }

      if (pathname === '/api/points/assign') {
        const { license_id, point_id } = await request.json()
        if (!license_id) return json({ error: 'Нужен id лицензии' }, 400)
        // Касса, добавленная в точку, сразу получает срок точки (самый поздний
        // среди её касс): у точки один срок. Раньше срок выравнивался только
        // следующим «Продлить точку», и до него касса истекала отдельно.
        // Если у кассы срок позже точки — не урезаем оплаченные дни: срок
        // выровняется при продлении точки.
        let patch = { point_id: point_id || null }, aligned = null
        if (point_id) {
          const [mineR, othersR] = await Promise.all([
            sbFetch(`${db.url}/rest/v1/licenses?id=eq.${encodeURIComponent(license_id)}&select=id,expires_at`, { headers: db.headers }),
            sbFetch(`${db.url}/rest/v1/licenses?point_id=eq.${encodeURIComponent(point_id)}&id=neq.${encodeURIComponent(license_id)}&revoked=not.is.true&select=expires_at`, { headers: db.headers }),
          ])
          if (!mineR.ok || !othersR.ok) return json({ error: `Supabase: ${mineR.status}/${othersR.status}` }, 502)
          const mine = (await mineR.json())[0]
          const target = pointExpiresAt(await othersR.json())
          // Бессрочную кассу не трогаем; срок позже точки — тоже (см. выше)
          if (mine && target && mine.expires_at && new Date(mine.expires_at) < new Date(target)) {
            patch = { ...patch, expires_at: target }
            aligned = { from: mine.expires_at, to: target }
          }
        }
        const r = await sbFetch(`${db.url}/rest/v1/licenses?id=eq.${encodeURIComponent(license_id)}`, {
          method: 'PATCH', headers: { ...db.headers, Prefer: 'return=minimal' }, body: JSON.stringify(patch) })
        if (!r.ok) return json({ error: `Supabase: ${r.status} ${await r.text()}` }, 502)
        // В историю продлений — как у «Продлить точку», без суммы: иначе срок
        // кассы сдвинулся бы молча, и в карточке было бы не видно почему
        if (aligned) {
          await sbFetch(`${db.url}/rest/v1/license_renewals`, {
            method: 'POST', headers: { ...db.headers, Prefer: 'return=minimal' },
            body: JSON.stringify({ license_id: String(license_id), amount: null, from_expires: aligned.from, to_expires: aligned.to,
              days: Math.max(1, Math.ceil((new Date(aligned.to).getTime() - Math.max(Date.now(), new Date(aligned.from).getTime())) / 86400000)) }),
          }).catch(() => {})
        }
        return json({ ok: true, aligned })
      }

      // --- Отменить последнее продление --------------------------------------
      // Продлили не того или на год вместо месяца. Возвращаем прежний срок и
      // убираем оплату. Точка записана одной вставкой — у её строк одно время
      // создания, поэтому откатывается вся разом.
      if (pathname === '/api/renew/undo') {
        const { id, renewal_id } = await request.json()
        if (!id || !Number(renewal_id)) return json({ error: 'Нужны id лицензии и номер продления' }, 400)
        const J = `${db.url}/rest/v1/license_renewals`, L = `${db.url}/rest/v1/licenses`
        const read = async (u) => { const r = await sbFetch(u, { headers: db.headers }); if (!r.ok) throw new Error(`Supabase: ${r.status}`); return r.json() }
        const list = (ids) => ids.map(x => encodeURIComponent('"' + x + '"')).join(',')
        try {
          const [row] = await read(`${J}?id=eq.${Number(renewal_id)}&license_id=eq.${encodeURIComponent(id)}&select=id,from_expires,to_expires,created_at`)
          if (!row) return json({ ok: true, already: true })     // повтор: уже отменено
          if (!row.from_expires) return json({ error: 'Это первая оплата — срок до неё неизвестен' }, 400)
          const batch = await read(`${J}?created_at=eq.${encodeURIComponent(row.created_at)}&to_expires=eq.${encodeURIComponent(row.to_expires)}&select=id,license_id,from_expires,to_expires`)
          const lics = await read(`${L}?id=in.(${list(batch.map(b => b.license_id))})&select=id,customer,expires_at`)
          // Сначала проверяем всех, потом меняем: откатить полточки хуже, чем ничего
          const plan = batch.map(b => ({ ...b, lic: lics.find(l => l.id === b.license_id) })).filter(b => b.lic)
          const moved = plan.find(b => !sameTime(b.lic.expires_at, b.to_expires) && !sameTime(b.lic.expires_at, b.from_expires))
          if (moved) return json({ error: `Срок «${moved.lic.customer}» уже меняли после этой оплаты: сейчас ${moved.lic.expires_at ? 'до ' + ruDay(moved.lic.expires_at) : 'бессрочно'}` }, 409)
          for (const b of plan) {
            if (sameTime(b.lic.expires_at, b.from_expires)) continue
            const r = await sbFetch(`${L}?id=eq.${encodeURIComponent(b.license_id)}&expires_at=eq.${encodeURIComponent(b.to_expires)}`, {
              method: 'PATCH', headers: { ...db.headers, Prefer: 'return=minimal' }, body: JSON.stringify({ expires_at: b.from_expires }) })
            if (!r.ok) throw new Error(`Supabase: ${r.status}`)
          }
          const del = await sbFetch(`${J}?id=in.(${batch.map(b => Number(b.id)).join(',')})`, { method: 'DELETE', headers: db.headers })
          if (!del.ok) throw new Error(`Срок возвращён, но оплата не убралась (${del.status}) — нажмите ещё раз`)
          return json({ ok: true, expires_at: row.from_expires, count: plan.length })
        } catch (e) { return json({ error: String(e.message || e) }, 502) }
      }

      if (pathname === '/api/points/renew') {
        const { point_id, days, amount, seen } = await request.json()
        const n = Number(days)
        if (!point_id || !Number.isFinite(n) || n <= 0) return json({ error: 'Нужны точка и положительное число дней' }, 400)
        const members = (cols) => sbFetch(`${db.url}/rest/v1/licenses?point_id=eq.${encodeURIComponent(point_id)}&select=${cols}&order=created_at.asc`, { headers: db.headers })
        let getRes = await members('id,customer,expires_at,revoked,hidden')
        if (getRes.status === 400) getRes = await members('id,customer,expires_at,revoked')   // колонки hidden ещё нет
        if (!getRes.ok) return json({ error: `Supabase: ${getRes.status}` }, 502)
        const all = await getRes.json()
        if (!all.length) return json({ error: 'В точке нет касс' }, 404)
        // Бессрочную и отозванную не трогаем: первая становилась срочной, вторая
        // оживала сама и раздавала остальным свой срок
        const lics = all.filter(l => !l.revoked && l.expires_at)
        if (!lics.length) return json({ error: 'В точке нет касс со сроком — продлевать нечего' }, 400)
        // От самой поздней даты точки (или от сегодня): кассы выравниваются,
        // и ни одна не теряет уже оплаченные дни
        const now = Date.now()
        const have = pointExpiresAt(lics)
        // Платит видимая касса: скрытую «Сводка» не считает, и деньги пропадали
        const payer = lics.find(l => !l.hidden) || lics[0]
        if (seen !== undefined && !sameTime(seen, have)) {
          const done = await finishRenew(db, lics, payer, { seen, have, n, amount })
          return done ? json(done) : movedOn(have)
        }
        const newExpires = new Date(Math.max(now, new Date(have).getTime()) + n * 86400000).toISOString()
        const patch = await patchRenewed(db, `point_id=eq.${encodeURIComponent(point_id)}&revoked=not.is.true&expires_at=lt.${encodeURIComponent(newExpires)}`,
          { expires_at: newExpires })
        if (!patch.ok) return json({ error: `Supabase: ${patch.status} ${await patch.text()}` }, 502)
        if (await patchedNone(patch)) return movedOn(newExpires)
        // История — у каждой кассы, а сумма один раз: иначе «Получено»
        // посчитало бы оплату точки дважды
        const wrote = await writePayments(db, lics.map(l => ({
          license_id: String(l.id), days: Math.max(1, Math.ceil((new Date(newExpires).getTime() - Math.max(now, new Date(l.expires_at).getTime())) / 86400000)),
          amount: l === payer ? paidSum(amount) : null,
          from_expires: l.expires_at, to_expires: newExpires,
        })))
        return json({ ok: true, expires_at: newExpires, count: lics.length, customers: lics.map(l => l.customer), ...(wrote ? {} : { warning: NOT_WRITTEN }) })
      }

      // --- Код сброса PIN администратора -------------------------------------
      // Касса больше не сбрасывает PIN по id лицензии (он не секрет). Код —
      // подпись ключом лицензий, а ключ есть только у функции pin-reset; она
      // пускает того, кто читает licenses своим ключом, то есть сервис-роль.
      if (pathname === '/api/pinResetCode') {
        const { license_id } = await request.json()
        if (!license_id) return json({ error: 'Нужен id лицензии' }, 400)
        let r
        try {
          r = await sbFetch(`${db.url}/functions/v1/pin-reset`, {
            method: 'POST', headers: db.headers, body: JSON.stringify({ license_id }) })
        } catch { return json({ error: 'Функция pin-reset не ответила' }, 504) }
        const d = await r.json().catch(() => null)
        if (r.status === 404 && !d) return json({ error: 'Функция pin-reset не выложена' }, 502)
        if (!d?.ok) {
          const why = { not_activated: 'Лицензия ещё не привязана к компьютеру', not_found: 'Лицензия не найдена', denied: 'Функция не приняла ключ панели' }[d?.reason]
          return json({ error: why ?? `pin-reset: ${d?.reason ?? r.status}` }, 502)
        }
        return json({ code: d.code, machine: d.machine, expires_at: d.expires_at })
      }

      // --- Расход Claude API (блок на «Сводке») ------------------------------
      // { save } — пополнение и порог; функция сама проверит и сохранит в
      // vendor_settings лицензий. Без save — только посчитать.
      if (pathname === '/api/claude/usage') {
        const body = await request.json().catch(() => ({}))
        const payload = body && 'save' in body ? { save: body.save } : body && 'saveMain' in body ? { saveMain: body.saveMain } : {}
        const price = invoicePrice(sb2(env))
        let r
        try {
          r = await fetch(`${db.url}/functions/v1/claude-usage`, {
            method: 'POST', headers: db.headers, body: JSON.stringify(payload),
            signal: AbortSignal.timeout(CLAUDE_TIMEOUT_MS),
          })
        } catch { return json({ error: 'Функция claude-usage не ответила' }, 504) }
        const reply = claudeUsageReply(r.status, await r.json().catch(() => null))
        const invoice = reply.body.ok ? await price : null
        return json(invoice ? { ...reply.body, invoice } : reply.body, reply.status)
      }

      // --- Лимиты сервисов (блок «Сервисы» на «Сводке») -----------------------
      if (pathname === '/api/services/usage') {
        let r
        try {
          r = await fetch(`${db.url}/functions/v1/services-usage`, {
            method: 'POST', headers: db.headers, body: '{}',
            signal: AbortSignal.timeout(SERVICES_TIMEOUT_MS),
          })
        } catch { return json({ error: 'Функция services-usage не ответила' }, 504) }
        const reply = servicesUsageReply(r.status, await r.json().catch(() => null))
        return json(reply.body, reply.status)
      }

      // --- Ключ восстановления облачной копии ---------------------------------
      // Касса сдаёт ключ сама (функция venue-key). Здесь — разрешить кассе
      // забрать его после переустановки и посмотреть глазами. Каждое действие
      // пишется в key_audit: ключ открывает базу клиента.
      if (pathname === '/api/keys/allow') {
        const { license_id, hours } = await request.json()
        if (!license_id) return json({ error: 'Нужен id лицензии' }, 400)
        const h = Math.min(72, Math.max(1, Number(hours) || 24))
        const until = new Date(Date.now() + h * 3600000).toISOString()
        const r = await sbFetch(`${db.url}/rest/v1/licenses?id=eq.${encodeURIComponent(license_id)}`, {
          method: 'PATCH', headers: { ...db.headers, Prefer: 'return=minimal' }, body: JSON.stringify({ restore_until: until }) })
        if (!r.ok) return json({ error: `Supabase: ${r.status} ${await r.text()}` }, 502)
        await sbFetch(`${db.url}/rest/v1/key_audit`, {
          method: 'POST', headers: { ...db.headers, Prefer: 'return=minimal' },
          body: JSON.stringify({ license_id, action: 'allow', note: `на ${h} ч` }) }).catch(() => {})
        return json({ ok: true, restore_until: until })
      }

      // Клиент сменил компьютер: лицензия привязана к коду старого железа, и тот
      // же код активации на новом не примется (machine_mismatch). Раньше
      // выдавали новую лицензию — и теряли и историю, и ключ восстановления,
      // который лежит у старой. Отвязываем: клиент вводит тот же код на новом
      // компьютере, и лицензия привязывается к нему (activate: machine_id пуст).
      if (pathname === '/api/license/unbind') {
        const { id } = await request.json()
        if (!id) return json({ error: 'Нужен id лицензии' }, 400)
        const r = await sbFetch(`${db.url}/rest/v1/licenses?id=eq.${encodeURIComponent(id)}`, {
          method: 'PATCH', headers: { ...db.headers, Prefer: 'return=minimal' }, body: JSON.stringify({ machine_id: null }) })
        if (!r.ok) return json({ error: `Supabase: ${r.status} ${await r.text()}` }, 502)
        await sbFetch(`${db.url}/rest/v1/key_audit`, {
          method: 'POST', headers: { ...db.headers, Prefer: 'return=minimal' },
          body: JSON.stringify({ license_id: id, action: 'unbind', note: 'отвязана от компьютера для переноса' }) }).catch(() => {})
        return json({ ok: true })
      }

      // Новую лицензию уже выдали (по заявке с нового компьютера) — ключи
      // старой копируются ей, чтобы восстановление нашло облачную копию.
      if (pathname === '/api/keys/copy') {
        const { from_id, to_id } = await request.json()
        if (!from_id || !to_id || from_id === to_id) return json({ error: 'Нужны две разные лицензии' }, 400)
        const kr = await sbFetch(`${db.url}/rest/v1/venue_keys?license_id=eq.${encodeURIComponent(from_id)}&select=venue_id,venue_key,app_version`, { headers: db.headers })
        if (!kr.ok) return json({ error: `Supabase: ${kr.status} ${await kr.text()}` }, 502)
        const keys = await kr.json()
        if (!keys.length) return json({ error: 'У той лицензии ключ не сдан' }, 404)
        const ins = await sbFetch(`${db.url}/rest/v1/venue_keys?on_conflict=license_id,venue_id`, {
          method: 'POST', headers: { ...db.headers, Prefer: 'return=minimal,resolution=ignore-duplicates' },
          body: JSON.stringify(keys.map(k => ({ license_id: to_id, venue_id: k.venue_id, venue_key: k.venue_key, app_version: k.app_version ?? null }))) })
        if (!ins.ok) return json({ error: `Supabase: ${ins.status} ${await ins.text()}` }, 502)
        await sbFetch(`${db.url}/rest/v1/key_audit`, {
          method: 'POST', headers: { ...db.headers, Prefer: 'return=minimal' },
          body: JSON.stringify([
            { license_id: to_id, action: 'keys_copied_in', note: `с лицензии ${from_id}` },
            { license_id: from_id, action: 'keys_copied_out', note: `на лицензию ${to_id}` },
          ]) }).catch(() => {})
        return json({ ok: true, count: keys.length })
      }

      if (pathname === '/api/keys/reveal') {
        const { license_id } = await request.json()
        if (!license_id) return json({ error: 'Нужен id лицензии' }, 400)
        const [kr, ar] = await Promise.all([
          sbFetch(`${db.url}/rest/v1/venue_keys?license_id=eq.${encodeURIComponent(license_id)}&select=venue_id,venue_key,app_version,updated_at&order=updated_at.desc`, { headers: db.headers }),
          sbFetch(`${db.url}/rest/v1/key_audit?license_id=eq.${encodeURIComponent(license_id)}&select=action,note,created_at&order=created_at.desc&limit=20`, { headers: db.headers }),
        ])
        if (!kr.ok) return json({ error: `Supabase: ${kr.status} ${await kr.text()}` }, 502)
        await sbFetch(`${db.url}/rest/v1/key_audit`, {
          method: 'POST', headers: { ...db.headers, Prefer: 'return=minimal' },
          body: JSON.stringify({ license_id, action: 'reveal' }) }).catch(() => {})
        return json({ ok: true, keys: await kr.json(), audit: ar.ok ? await ar.json() : [] })
      }

      if (pathname === '/api/issue') {
        // Новая лицензия под активацию по коду: строка в таблице, id = код
        // активации (его вводят на кассе; .lic подписывает функция activate).
        const { customer, days, terminals, notes, contact, price, machine_id, paid, force } = await request.json()
        if (!customer || !String(customer).trim()) return json({ error: 'Укажите клиента' }, 400)
        const n = Number(days)
        const body = {
          customer: String(customer).trim(),
          expires_at: Number.isFinite(n) && n > 0 ? new Date(Date.now() + n * 86400000).toISOString() : null,
          terminals: Math.max(1, Number(terminals) || 1),
          notes: (notes || '').trim() || null
        }
        // Телефон и цена — в отдельной пачке: их колонки добавлены ALTER-ами
        // позже, и на проекте, где SQL ещё не выполнили, лишнее поле уронило бы
        // весь выпуск лицензии. Поэтому при отказе пробуем ещё раз без них.
        const extra = {}
        const phone = (contact || '').trim()
        if (phone) extra.contact = phone
        const p = Number(price)
        if (Number.isFinite(p) && p >= 0) extra.price = Math.round(p)

        // Выпуск для конкретного компьютера (из карточки пробной установки):
        // лицензия сразу привязана, и касса забирает её сама функцией claim —
        // код клиенту диктовать не надо. Та же защита от дубля, что у одобрения
        // заявки: вторая живая лицензия на ту же машину сломала бы claim.
        const mid = String(machine_id || '').trim().toUpperCase()
        if (mid) {
          const dup = await sbFetch(`${db.url}/rest/v1/licenses?machine_id=eq.${encodeURIComponent(mid)}&select=id,revoked,expires_at,created_at`, { headers: db.headers })
          if (!dup.ok) return json({ error: `Supabase: ${dup.status} ${await dup.text()}` }, 502)
          const live = (await dup.json()).filter(l => l.revoked !== true)
          if (justIssued(live[0])) return json({ ok: true, already: true, id: live[0].id, expires_at: live[0].expires_at })
          if (live.length) return json({ error: `На этот компьютер уже выпущена лицензия ${live[0].id}` }, 409)
          body.machine_id = mid
        } else if (!force) {
          // Ответ потерялся, нажали ещё раз — выходили две лицензии. Но две
          // кассы одному магазину подряд — обычное дело, поэтому не запрет, а
          // вопрос: панель переспросит и пришлёт force.
          const since = encodeURIComponent(new Date(Date.now() - 10 * 60000).toISOString())
          const twin = await sbFetch(`${db.url}/rest/v1/licenses?customer=eq.${encodeURIComponent(body.customer)}&created_at=gte.${since}&select=id&limit=1`, { headers: db.headers })
          const [t] = twin.ok ? await twin.json() : []
          if (t) return json({ error: `Лицензия для «${body.customer}» уже выпущена только что: ${t.id}`, code: 'recent', id: t.id }, 409)
        }
        const insert = (b) => sbFetch(`${db.url}/rest/v1/licenses`, {
          method: 'POST',
          headers: { ...db.headers, Prefer: 'return=representation' },
          body: JSON.stringify(b)
        })
        let ins = await insert({ ...body, ...extra })
        // Выпуск лицензии — то, ради чего панель вообще нужна: ронять его
        // из-за невыполненного ALTER нельзя. Лучше без телефона и цены.
        if (!ins.ok && Object.keys(extra).length) ins = await insert(body)
        if (!ins.ok) return json({ error: await sqlHint(ins, ['contact', 'price']) }, 502)
        const [row] = await ins.json()
        // Первая оплата — такая же, как продление: без записи её не было в «Получено»
        const wrote = !paid || !paidSum(price) || await writePayments(db, [{
          license_id: String(row.id), days: Number(days) || null, amount: paidSum(price), from_expires: null, to_expires: row.expires_at }])
        return json({ ok: true, id: row.id, expires_at: row.expires_at, ...(wrote ? {} : { warning: 'Лицензия выпущена, но оплата не записалась — в «Получено» её не будет' }) })
      }

      if (pathname === '/api/revoke') {
        const { id, revoked } = await request.json()
        if (!id || typeof revoked !== 'boolean') return json({ error: 'Нужны id и revoked (true/false)' }, 400)
        const patch = await sbFetch(`${db.url}/rest/v1/licenses?id=eq.${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { ...db.headers, Prefer: 'return=minimal' },
          body: JSON.stringify({ revoked })
        })
        if (!patch.ok) return json({ error: `Supabase: ${patch.status} ${await patch.text()}` }, 502)
        return json({ ok: true })
      }

      // Правка карточки клиента. Раньше правились только заметки: имя задавалось
      // один раз при выпуске и оставалось навсегда, телефона не было вовсе.
      //
      // Белый список полей, а не «что прислали, то и пишем»: срок, привязка к
      // машине и revoked меняются своими каналами со своей логикой (продление
      // считает от текущей даты, привязку ставит /activate). Попади они сюда —
      // и лицензию можно было бы «продлить» мимо всех проверок.
      // Здоровье облака лицензий: подписывает ли оно вообще. Секретов ответ не
      // содержит — только «ok/missing» и номер версии функции.
      // ── Push: подписка этого браузера ────────────────────────────────
      // Открытый ключ VAPID: браузер обязан передать его в subscribe().
      if (pathname === '/api/push/key') {
        return json({ key: (await vapidKeys(db)).pub })
      }

      // Подписка идемпотентна: панель переподписывается при каждом открытии,
      // потому что браузер может обновить endpoint сам и молча.
      if (pathname === '/api/push/subscribe') {
        const b = await request.json().catch(() => ({}))
        const s = b.sub || b
        const keys = s.keys || {}
        if (!s.endpoint || !keys.p256dh || !keys.auth) return json({ error: 'Подписка неполная' }, 400)
        const r = await sbFetch(`${db.url}/rest/v1/push_subs`, {
          method: 'POST',
          headers: { ...db.headers, Prefer: 'resolution=merge-duplicates' },
          body: JSON.stringify({
            endpoint: s.endpoint, p256dh: keys.p256dh, auth: keys.auth,
            label: b.label || null, failed_at: null,
          }),
        })
        if (!r.ok) return json({ error: 'Нет таблицы push_subs — выполните SQL из license-server/supabase/schema.sql' }, 502)
        return json({ ok: true })
      }

      if (pathname === '/api/push/unsubscribe') {
        const { endpoint } = await request.json().catch(() => ({}))
        if (!endpoint) return json({ error: 'Не указан endpoint' }, 400)
        await sbFetch(`${db.url}/rest/v1/push_subs?endpoint=eq.${encodeURIComponent(endpoint)}`,
          { method: 'DELETE', headers: db.headers })
        return json({ ok: true })
      }

      // Проверочное уведомление. Без него «подписался» — это просто надпись:
      // разрешение выдано, а дойдёт ли до телефона, выяснялось бы аварией.
      if (pathname === '/api/push/test') {
        try {
          const res = await pushAll(env, db, {
            title: 'iMag', body: 'Уведомления работают', tag: 'test', url: '/',
          })
          return json(res)
        } catch (e) {
          return json({ error: String(e.message || e) }, 502)
        }
      }

      // Журнал одной кассы. Отдельно от списка клиентов: там он тянулся бы у
      // всех сразу и на каждое обновление панели.
      if (pathname === '/api/client/log') {
        const { id } = await request.json().catch(() => ({}))
        if (!id) return json({ error: 'Не указан клиент' }, 400)
        const r = await sbFetch(
          `${db.url}/rest/v1/licenses?select=last_log,last_log_at&id=eq.${encodeURIComponent(id)}`,
          { headers: db.headers })
        if (!r.ok) return json({ error: 'Журнал недоступен: ' + await r.text() }, 502)
        const row = (await r.json())[0] || {}
        return json({ text: row.last_log ?? null, at: row.last_log_at ?? null })
      }

      if (pathname === '/api/health') {
        try {
          const r = await sbFetch(LIC_FN_URL, { headers: { accept: 'application/json' } })
          if (!r.ok) return json({ ok: false, error: `функция лицензий: ${r.status}` })
          const d = await r.json()
          return json({
            ok: !!d?.ok,
            signing_key: d?.signing_key ?? null,
            table_licenses: d?.table_licenses ?? null,
            version: d?.version ?? null,
          })
        } catch (e) {
          return json({ ok: false, error: `функция лицензий не ответила: ${String(e).slice(0, 120)}` })
        }
      }

      // «Запросить лог с кассы»: ставим метку, кассе её передаст функция
      // status при следующем выходе на связь (want_log), и та дошлёт журнал.
      // Молчание дольше 15–20 минут — тоже ответ: у кассы нет интернета,
      // и проблема не в лицензии.
      if (pathname === '/api/requestLog') {
        const { id } = await request.json()
        if (!id) return json({ error: 'Нужен id лицензии' }, 400)
        const r = await sbFetch(`${db.url}/rest/v1/licenses?id=eq.${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { ...db.headers, Prefer: 'return=minimal' },
          body: JSON.stringify({ log_requested_at: new Date().toISOString() }),
        })
        if (!r.ok) return json({ error: await sqlHint(r, ['log_requested_at']) }, 502)
        return json({ ok: true })
      }

      // Команда кассе: слово из закрытого списка кладётся в строку лицензии,
      // функция status передаст его кассе при следующем звонке (до 15 минут),
      // касса выполнит и отчитается в cmd_done_at/cmd_result. Список сверяется
      // и здесь, и в кассе: панель не даёт заказать то, чего касса не умеет,
      // а касса не исполняет то, чего не знает, — защита с двух сторон.
      if (pathname === '/api/requestCmd') {
        const { id, cmd } = await request.json()
        if (!id) return json({ error: 'Нужен id лицензии' }, 400)
        const CMDS = ['restart', 'resync']
        if (cmd !== null && !CMDS.includes(cmd)) {
          return json({ error: `Неизвестная команда. Панель умеет: ${CMDS.join(', ')}` }, 400)
        }
        const r = await sbFetch(`${db.url}/rest/v1/licenses?id=eq.${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { ...db.headers, Prefer: 'return=minimal' },
          // null — отмена: касса ещё не забрала, вендор передумал.
          body: JSON.stringify(cmd === null
            ? { cmd: null, cmd_requested_at: null }
            : { cmd, cmd_requested_at: new Date().toISOString() }),
        })
        if (!r.ok) return json({ error: await sqlHint(r, ['cmd', 'cmd_requested_at']) }, 502)
        return json({ ok: true })
      }

      // «Обновления»: выключено — касса остаётся на своей версии. Одно решение на
      // всю точку: её кассы обмениваются данными, и на разных версиях спорят.
      if (pathname === '/api/updates/set') {
        const { id, on } = await request.json()
        if (!id || typeof on !== 'boolean') return json({ error: 'Нужны id лицензии и on' }, 400)
        const own = await sbFetch(`${db.url}/rest/v1/licenses?id=eq.${encodeURIComponent(id)}&select=id,point_id`, { headers: db.headers })
        if (!own.ok) return json({ error: await sqlHint(own, ['point_id']) }, 502)
        const lic = (await own.json())[0]
        if (!lic) return json({ error: 'Лицензия не найдена' }, 404)
        const where = lic.point_id ? `point_id=eq.${encodeURIComponent(lic.point_id)}` : `id=eq.${encodeURIComponent(id)}`
        const r = await sbFetch(`${db.url}/rest/v1/licenses?${where}`, {
          method: 'PATCH', headers: { ...db.headers, Prefer: 'return=minimal' }, body: JSON.stringify({ updates_off: !on }),
        })
        if (!r.ok) return json({ error: await sqlHint(r, ['updates_off']) }, 502)
        return json({ ok: true })
      }

      if (pathname === '/api/edit') {
        const body = await request.json()
        const id = body?.id
        if (!id) return json({ error: 'Нужен id' }, 400)

        const patch = {}
        if ('customer' in body) {
          const v = String(body.customer ?? '').trim()
          if (!v) return json({ error: 'Имя клиента не может быть пустым' }, 400)
          patch.customer = v
        }
        if ('contact' in body) patch.contact = String(body.contact ?? '').trim() || null
        // Город ставит вендор при одобрении, а не касса в заявке: в свободное
        // поле на кассе впишут что угодно, и «Шиели»/«шиели»/«Шиели р-н»
        // разъедутся в три разных города. Здесь список сам собой сходится к
        // тем названиям, что уже есть.
        if ('city' in body) patch.city = String(body.city ?? '').trim() || null
        if ('notes' in body) patch.notes = String(body.notes ?? '').trim() || null
        if ('hidden' in body) {
          if (typeof body.hidden !== 'boolean') return json({ error: 'hidden — true или false' }, 400)
          patch.hidden = body.hidden
        }
        if ('terminals' in body) {
          const n = Number(body.terminals)
          if (!Number.isFinite(n) || n < 1) return json({ error: 'Терминалов — целое число от 1' }, 400)
          patch.terminals = Math.floor(n)
        }
        // Телефоны и планшеты точки — касса получит число в лицензии при
        // следующей проверке. 0 — мобильные устройства точке не положены.
        if ('phones' in body) {
          const n = Number(body.phones)
          if (!Number.isFinite(n) || n < 0 || n > 50) return json({ error: 'Мобильных устройств — целое число от 0 до 50' }, 400)
          patch.phones = Math.floor(n)
        }
        // Цена ОДНОГО продления, а не «в месяц»: кто-то платит помесячно, кто-то
        // за год — приводить это к общему периоду значит гадать. Панель ставит
        // сумму в календарь платежей ровно в тот день, когда лицензия истекает.
        if ('price' in body) {
          if (body.price === null || body.price === '') patch.price = null
          else {
            const n = Number(body.price)
            if (!Number.isFinite(n) || n < 0) return json({ error: 'Цена — число от 0' }, 400)
            patch.price = Math.round(n)
          }
        }
        // «Отложить»: клиент остаётся в списке и в цифрах, но до этой даты не
        // попадает в «требует внимания сегодня». Без этого молчащая касса, про
        // которую уже позвонили и договорились, висела в блоке каждый день и
        // приучала не читать его вовсе.
        if ('snoozed_until' in body) {
          const v = String(body.snoozed_until ?? '').trim()
          if (!v) patch.snoozed_until = null
          else if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return json({ error: 'Дата — в виде ГГГГ-ММ-ДД' }, 400)
          else patch.snoozed_until = v
        }
        if (!Object.keys(patch).length) return json({ error: 'Нечего менять' }, 400)

        const patchLic = (p) => sbFetch(`${db.url}/rest/v1/licenses?id=eq.${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { ...db.headers, Prefer: 'return=minimal' },
          body: JSON.stringify(p)
        })
        const r = await patchLic(patch)
        if (r.ok) {
          // Лимит — на точку: ставим его всем кассам точки, иначе каждая
          // считала бы по своему числу
          if ('phones' in patch) {
            const pr = await sbFetch(`${db.url}/rest/v1/licenses?id=eq.${encodeURIComponent(id)}&select=point_id`, { headers: db.headers })
            const pointId = pr.ok ? (await pr.json())?.[0]?.point_id : null
            if (pointId) {
              const r3 = await sbFetch(`${db.url}/rest/v1/licenses?point_id=eq.${encodeURIComponent(pointId)}`, {
                method: 'PATCH', headers: { ...db.headers, Prefer: 'return=minimal' }, body: JSON.stringify({ phones: patch.phones }),
              })
              if (!r3.ok) return json({ ok: true, warning: 'Сохранено у этой кассы, но не у остальных касс точки — повторите.' })
            }
          }
          return json({ ok: true })
        }
        // Колонка city добавлена ALTER-ом позже остальных. Пока SQL не выполнен,
        // PATCH с ней падает ЦЕЛИКОМ — и правка имени, телефона и цены пропадает
        // заодно с городом, хотя к городу отношения не имеет. Сохраняем всё
        // остальное и честно говорим, что город не записан.
        if ('city' in patch) {
          const { city, ...rest } = patch
          if (Object.keys(rest).length) {
            const r2 = await patchLic(rest)
            if (r2.ok) return json({
              ok: true,
              warning: 'Всё сохранено, кроме города: в базе нет колонки city. Выполните SQL из license-server/supabase/schema.sql в Supabase → SQL Editor.'
            })
          }
        }
        return json({ error: await sqlHint(r, ['contact', 'hidden', 'price', 'snoozed_until', 'city', 'phones']) }, 502)
      }

      // --- Вкладка «Облако»: живы ли облачные функции ------------------------
      // Панель, как и вся админка, читает только таблицы. Функция при этом
      // может лежать — и снаружи это неотличимо от «клиентов нет». Однажды
      // уже вышло боком: `trial` не была выложена, таблица оставалась пустой,
      // и это читалось как «демо никто не ставит». Спрашиваем сами функции:
      // на GET они отдают только версию и готовность, без данных и ключей.
      if (pathname === '/api/cloud') {
        const mon = sb2(env)
        const fns = [
          { name: 'activate',           base: db.url,  what: 'выдаёт лицензию при активации по коду' },
          { name: 'status',             base: db.url,  what: 'проверка лицензии и автопродление срока' },
          { name: 'claim',              base: db.url,  what: 'касса забирает одобренную заявку' },
          { name: 'request-activation', base: db.url,  what: 'касса присылает заявку на активацию' },
          { name: 'trial',              base: db.url,  what: 'телеметрия пробных установок' },
          { name: 'pay-claim',          base: db.url,  what: 'касса: «Я оплатил» — пометка и push вендору' },
          { name: 'claude-usage',       base: db.url,  what: 'расход Claude API и push о низком остатке' },
          { name: 'push-notify',        base: db.url,  what: 'уведомления на телефон: оплата, заявка, сбой' },
          { name: 'venue-key',          base: db.url,  what: 'касса сдаёт ключ облачной копии' },
          { name: 'pin-reset',          base: db.url,  what: 'код сброса PIN администратора' },
          { name: 'services-usage',     base: db.url,  what: 'лимиты Supabase, Cloudflare и GitHub' },
          { name: 'parse-invoice',      base: mon.url, what: 'распознавание накладной по фото' },
          { name: 'backup-url',         base: mon.url, what: 'облачные копии касс' },
          { name: 'dish-photo',         base: mon.url, what: 'техкарта по фото блюда' },
          { name: 'sup-sales',          base: mon.url, what: 'ответы о продажах в чате поддержки' },
        ]
        const ask = async (f) => {
          if (!f.base) return { name: f.name, what: f.what, ok: false, verdict: 'не задан адрес проекта' }
          try {
            const r = await sbFetch(`${f.base}/functions/v1/${f.name}`, { method: 'GET' })
            const text = await r.text()
            let d = {}
            try { d = JSON.parse(text) } catch { /* не JSON — значит код старый */ }
            if (r.status === 404) return { name: f.name, what: f.what, ok: false, verdict: 'не выложена' }
            // Версию умеет называть только код, выложенный после 03.08.2026.
            // Без этого различия «старая, но живая» выглядела бы как «нет вовсе».
            if (!d.version) return { name: f.name, what: f.what, ok: false, verdict: 'старая версия — выложите заново' }
            // Функция может отвечать и при этом не работать: нет таблицы или
            // не задан ключ подписи. Тихий отказ — самый дорогой.
            const bad = []
            if (d.table_activation_requests === 'no_table') bad.push('нет таблицы activation_requests')
            if (d.table_licenses === 'no_table') bad.push('нет таблицы licenses')
            if (d.signing_key === 'missing') bad.push('не задан LICENSE_PRIVATE_KEY')
            if (d.paid_claim_column === 'missing') bad.push('нет колонки paid_claim_at — выполните schema.sql')
            if (d.admin_key === 'missing') bad.push('не задан ANTHROPIC_ADMIN_KEY')
            if (d.sql === 'missing' || d.limit === 'missing') bad.push('не выполнен SQL этой функции')
            if (d.ai_key === 'missing') bad.push('нет ключа Claude')
            if (d.bucket && d.bucket !== 'ok') bad.push('нет хранилища копий')
            return { name: f.name, what: f.what, version: d.version, ok: bad.length === 0, verdict: bad.join(' · ') || 'работает' }
          } catch {
            return { name: f.name, what: f.what, ok: false, verdict: 'не отвечает' }
          }
        }
        // Беду показывает «Сводка», поэтому спрашиваем дважды: секундный сбой —
        // не поломка, а ложная тревога приучает её не читать.
        const probe = async (f) => { const a = await ask(f); return a.ok || !f.base ? a : ask(f) }
        return json({ rows: await Promise.all(fns.map(probe)) })
      }

      // --- Вкладка «Заявки»: активация без ввода кода ------------------------
      // Касса шлёт заявку (функция request-activation), владелец одобряет,
      // касса сама забирает лицензию (claim). Заявок не было видно нигде:
      // код компьютера приходилось выпрашивать у клиента — ровно то, ради
      // чего заявки и делались.
      if (pathname.startsWith('/api/requests/')) {
        if (pathname === '/api/requests/list') {
          // countOnly — для красной точки в меню: «ждут решения» это заявка без
          // лицензии и не отклонённая, ровно тот же отбор, что в списке.
          const { countOnly } = await request.json().catch(() => ({}))
          const qs = countOnly
            ? 'select=machine_id&status=neq.rejected&license_id=is.null&limit=200'
            : 'select=machine_id,shop,contact,business_type,app_version,status,license_id,created_at,updated_at,decided_at&order=created_at.desc&limit=200'
          const r = await sbFetch(`${db.url}/rest/v1/activation_requests?${qs}`, { headers: db.headers })
          if (!r.ok) return json({ error: `Supabase: ${r.status} ${await r.text()}` }, 502)
          const rows = await r.json()
          // Одобрена, но касса за лицензией ещё не пришла: решения она больше не
          // ждёт. Без этого «Одобрить» висела дальше, и второе нажатие отвечало
          // «уже выпущена лицензия».
          const open = countOnly ? rows : rows.filter(x => x.status !== 'rejected' && !x.license_id)
          const mids = [...new Set(open.map(x => String(x.machine_id || '').trim().toUpperCase()).filter(Boolean))]
          if (mids.length) {
            const l = await sbFetch(`${db.url}/rest/v1/licenses?machine_id=in.(${mids.map(m => encodeURIComponent('"' + m.replace(/["\\]/g, '') + '"')).join(',')})&revoked=not.is.true&select=id,machine_id,expires_at`, { headers: db.headers })
            const has = l.ok ? await l.json() : []
            for (const x of open) {
              const mine = has.filter(y => String(y.machine_id).toUpperCase() === String(x.machine_id || '').trim().toUpperCase())
              const good = mine.find(y => !y.expires_at || new Date(y.expires_at) > new Date())
              // Срок старой лицензии вышел: касса её не получит, новую на этот
              // компьютер не выпустить — такой заявке нужно продление
              if (good) x.issued = good.id
              else if (mine.length) x.lapsed = { id: mine[0].id, expires_at: mine[0].expires_at }
            }
          }
          const total = open.filter(x => !x.issued).length
          return json({ rows: countOnly ? [] : rows, total })
        }

        // Одобрение = строка в licenses с этим machine_id: отдельного
        // «выключателя» нет, claim ищет именно лицензию. Статус заявки здесь
        // НЕ трогаем — его ставит claim, когда касса реально забрала лицензию.
        // Иначе «одобрено» появлялось бы сразу и скрывало случай «одобрили, а
        // касса так и не пришла».
        if (pathname === '/api/requests/approve') {
          const { machine_id, customer, days, terminals, price, contact, notes, paid } = await request.json()
          const mid = String(machine_id || '').trim().toUpperCase()
          if (!mid) return json({ error: 'Нужен код компьютера' }, 400)
          if (!String(customer || '').trim()) return json({ error: 'Укажите клиента' }, 400)

          // Повторное одобрение завело бы вторую лицензию на ту же машину:
          // claim берёт самую свежую, а старая осталась бы висеть в списке.
          const dup = await sbFetch(`${db.url}/rest/v1/licenses?machine_id=eq.${encodeURIComponent(mid)}&select=id,revoked,expires_at,created_at`, { headers: db.headers })
          if (!dup.ok) return json({ error: `Supabase: ${dup.status} ${await dup.text()}` }, 502)
          const live = (await dup.json()).filter(l => l.revoked !== true)
          if (justIssued(live[0])) return json({ ok: true, already: true, id: live[0].id, expires_at: live[0].expires_at })
          if (live.length) return json({ error: `На этот компьютер уже выпущена лицензия ${live[0].id}` }, 409)

          const n = Number(days)
          const body = {
            customer: String(customer).trim(),
            machine_id: mid,
            expires_at: Number.isFinite(n) && n > 0 ? new Date(Date.now() + n * 86400000).toISOString() : null,
            terminals: Math.max(1, Number(terminals) || 1),
            notes: String(notes || '').trim() || 'Одобрено по заявке из панели'
          }
          // Цена и телефон — как при выпуске (/api/issue): без них «Ожидается
          // за 30 дней» в сводке врало, а звонить было некуда. Их колонки
          // добавлены ALTER-ами позже, поэтому на проекте без них одобрение не
          // падает, а повторяется без этой пачки — касса важнее цены в списке.
          const extra = {}
          const phone = String(contact || '').trim()
          if (phone) extra.contact = phone
          const p = price === null || price === '' || price === undefined ? NaN : Number(price)
          if (Number.isFinite(p) && p >= 0) extra.price = Math.round(p)
          const insert = (b) => sbFetch(`${db.url}/rest/v1/licenses`, {
            method: 'POST',
            headers: { ...db.headers, Prefer: 'return=representation' },
            body: JSON.stringify(b)
          })
          let ins = await insert({ ...body, ...extra })
          if (!ins.ok && Object.keys(extra).length) ins = await insert(body)
          if (!ins.ok) return json({ error: await sqlHint(ins, ['contact', 'price']) }, 502)
          const [row] = await ins.json()
          // Первая оплата — такая же, как продление: без записи её не было в «Получено»
          const wrote = !paid || !paidSum(price) || await writePayments(db, [{
            license_id: String(row.id), days: Number(days) || null, amount: paidSum(price), from_expires: null, to_expires: row.expires_at }])
          return json({ ok: true, id: row.id, expires_at: row.expires_at, ...(wrote ? {} : { warning: 'Лицензия выпущена, но оплата не записалась — в «Получено» её не будет' }) })
        }

        if (pathname === '/api/requests/reject') {
          const { machine_id } = await request.json()
          const mid = String(machine_id || '').trim().toUpperCase()
          if (!mid) return json({ error: 'Нужен код компьютера' }, 400)
          const patch = await sbFetch(`${db.url}/rest/v1/activation_requests?machine_id=eq.${encodeURIComponent(mid)}`, {
            method: 'PATCH',
            headers: { ...db.headers, Prefer: 'return=minimal' },
            body: JSON.stringify({ status: 'rejected', decided_at: new Date().toISOString(), updated_at: new Date().toISOString() })
          })
          if (!patch.ok) return json({ error: `Supabase: ${patch.status} ${await patch.text()}` }, 502)
          return json({ ok: true })
        }
      }

      // --- Вкладка «Штрихкоды»: общий словарь mon_barcodes (проект монитора) ---
      // ── Словарь написаний из накладных ────────────────────────────────
      // Кассы шлют сюда имена, которые у них не сопоставились. Вендор
      // привязывает штрихкод один раз — и все магазины начинают распознавать
      // эту строку сами. Очередь отсортирована по частоте: сперва то, что
      // реально возят, а не то, что пришло последним.
      if (pathname.startsWith('/api/aliases/')) {
        const db2 = sb2(env)
        if (!db2.url || !env.MONITOR_SUPABASE_SERVICE_ROLE_KEY) {
          return json({ error: 'Не заданы секреты MONITOR_SUPABASE_URL / MONITOR_SUPABASE_SERVICE_ROLE_KEY' }, 500)
        }

        // Поиск СРАЗУ ПО ВСЕМ трём состояниям.
        //
        // Раньше искали в текущей вкладке, и это регулярно заводило в тупик:
        // «Ждут кода» — там штрихкода ещё нет, по нему не найдётся ничего
        // никогда; не нашёл в «Привязанных» — значит ищи в «Отклонённых»;
        // а вывод «этого написания в словаре НЕТ ВООБЩЕ» получался только
        // после трёх заходов, и обычно не получался (24.08.2026).
        // Пустой ответ здесь — уже ответ, окончательный.
        if (pathname === '/api/aliases/search') {
          const { q } = await request.json().catch(() => ({}))
          const needle = String(q ?? '').trim()
          if (needle.length < 3) return json({ rows: [], total: 0 })
          const like = encodeURIComponent('*' + needle + '*')
          const r = await sbFetch(
            `${db2.url}/rest/v1/mon_invoice_aliases` +
            `?or=(raw_name.ilike.${like},barcode.ilike.${like})` +
            '&order=updated_at.desc&limit=200',
            { headers: db2.headers })
          if (!r.ok) return json({ error: `Supabase: ${r.status} ${await r.text()}` }, 502)
          const raw = await r.json()
          // Группируем так же, как список: одно написание присылает каждое
          // заведение своей строкой, и в поиске оно должно быть одной находкой.
          const rows = groupAliases(raw)
          // Состояние — главное, что нужно знать в поиске: ждёт кода, привязано
          // или отклонено. Берём по самой свежей строке группы.
          const st = new Map()
          for (const x of raw) {
            const k = x.raw_name_norm
            const prev = st.get(k)
            if (!prev || String(x.updated_at ?? '') > prev.at) st.set(k, { s: x.status, at: String(x.updated_at ?? '') })
          }
          for (const g of rows) g.status = st.get(g.raw_name_norm)?.s ?? null
          const names = await catalogNames(db2,
            [...new Set(rows.map(g => g.barcode || g.proposed).filter(Boolean))])
          if (names) for (const g of rows) {
            const code = g.barcode || g.proposed
            if (code) g.code_names = names.get(code) ?? []
          }
          return json({ rows, total: rows.length })
        }

        if (pathname === '/api/aliases/list') {
          const { status, countOnly } = await request.json().catch(() => ({}))
          const st = status === 'approved' || status === 'rejected' ? status : 'pending'
          // Считаем РАЗНЫЕ написания, а не строки: одно и то же название
          // присылает каждое заведение своей строкой, и бейдж, считающий строки,
          // обещал бы работы втрое больше, чем есть на самом деле.
          if (countOnly) {
            const r = await sbFetch(
              `${db2.url}/rest/v1/mon_invoice_aliases?select=raw_name_norm&status=eq.${st}&limit=5000`,
              { headers: db2.headers })
            if (!r.ok) return json({ error: `Supabase: ${r.status} ${await r.text()}` }, 502)
            return json({ rows: [], total: new Set((await r.json()).map(x => x.raw_name_norm)).size })
          }
          // Забираем ВСЕ строки статуса, а не первую тысячу. Группировка идёт по
          // написанию и складывает строки разных заведений — оборви выборку на
          // середине, и «прислали три точки» превратится в «одна», то есть
          // бесспорное перестанет быть бесспорным. Плюс хвост очереди раньше
          // был недостижим. Групп после схлопывания в разы меньше строк, поэтому
          // отдаём их целиком, а листает уже панель.
          const raw = []
          for (let from = 0; from < 20000; from += 1000) {
            const r = await sbFetch(
              // id в конце — обязательно. Без него порядок не однозначен:
              // 13.12.2026 одним SQL одобрено 827 строк с одинаковыми hits и
              // updated_at, и граница страницы в 1000 резала эту кучу как
              // придётся. Одна строка попадала на обе страницы (а другая ни на
              // одну), группировка видела её дважды — и «1 точка» становилась
              // «2 точки», то есть бесспорной (22.12.2026).
              `${db2.url}/rest/v1/mon_invoice_aliases?status=eq.${st}&order=hits.desc,updated_at.desc,id.asc&limit=1000&offset=${from}`,
              { headers: db2.headers })
            if (!r.ok) return json({ error: `Supabase: ${r.status} ${await r.text()}` }, 502)
            const part = await r.json()
            raw.push(...part)
            if (part.length < 1000) break
          }
          const rows = groupAliases(raw)
          const names = await catalogNames(db2,
            [...new Set(rows.map(g => g.barcode || g.proposed).filter(Boolean))])
          if (names) for (const g of rows) {
            const code = g.barcode || g.proposed
            // Пустой массив и null — разные вещи: «кода в справочнике нет» и
            // «спросить не удалось». Во втором случае карточка молчит.
            if (code) g.code_names = names.get(code) ?? []
          }
          return json({ rows, total: rows.length })
        }

        // Подсказка модератору: что вообще лежит в справочнике под похожим
        // именем. Иначе штрихкод пришлось бы искать в другой вкладке и носить
        // его сюда руками.
        if (pathname === '/api/aliases/suggest') {
          const { q } = await request.json().catch(() => ({}))
          const needle = String(q || '').trim()
          if (needle.length < 3) return json({ rows: [] })
          const r = await sbFetch(
            `${db2.url}/rest/v1/mon_barcodes?select=barcode,name,category,unit&status=eq.approved&name=ilike.*${encodeURIComponent(needle)}*&limit=20`,
            { headers: db2.headers })
          if (!r.ok) return json({ error: `Supabase: ${r.status} ${await r.text()}` }, 502)
          return json({ rows: await r.json() })
        }

        // Привязка кода = одобрение. Кассы тянут только строки со статусом
        // approved И непустым кодом, поэтому одно без другого смысла не имеет.
        if (pathname === '/api/aliases/bind') {
          const { id, barcode, force } = await request.json()
          const bc = String(barcode || '').trim()
          if (!id || !/^\d{8,14}$/.test(bc)) return json({ error: 'Нужны id и штрихкод из 8–14 цифр' }, 400)
          const norm = await aliasNorm(db2, id)
          if (!norm.ok) return norm.res
          const patch = await sbFetch(aliasByNorm(db2, norm.value, force === true), {
            method: 'PATCH',
            headers: { ...db2.headers, Prefer: 'return=minimal' },
            body: JSON.stringify({ barcode: bc, status: 'approved', updated_at: new Date().toISOString() })
          })
          if (!patch.ok) return json({ error: `Supabase: ${patch.status} ${await patch.text()}` }, 502)
          return json({ ok: true })
        }

        // Бесспорные строки — одним нажатием. Одобряем только то, где сами
        // магазины независимо привязали ОДИН и тот же код с трёх точек: искать
        // такой код руками нечего, а очередь без этого растёт быстрее, чем
        // вендор успевает её разбирать.
        if (pathname === '/api/aliases/approve-trusted') {
          const r = await sbFetch(
            `${db2.url}/rest/v1/mon_invoice_aliases?status=eq.pending&limit=5000`,
            { headers: db2.headers })
          if (!r.ok) return json({ error: `Supabase: ${r.status} ${await r.text()}` }, 502)
          const trusted = groupAliases(await r.json()).filter(g => g.trusted)
          // Больше 40 за вызов не берём. У каждой строки свой код, одним PATCH
          // их не одобрить, а на бесплатном тарифе Cloudflare воркеру положено
          // не больше 50 ВНЕШНИХ подзапросов на вызов: полсотни бесспорных
          // строк — и кнопка просто отваливалась бы с ошибкой посередине.
          // Остаток возвращаем числом, чтобы панель сказала «нажмите ещё раз».
          const batch = trusted.slice(0, 40)
          let approved = 0
          for (const g of batch) {
            const patch = await sbFetch(aliasByNorm(db2, g.raw_name_norm), {
              method: 'PATCH',
              headers: { ...db2.headers, Prefer: 'return=minimal' },
              body: JSON.stringify({ barcode: g.proposed, status: 'approved', updated_at: new Date().toISOString() })
            })
            if (patch.ok) approved++
          }
          return json({ ok: true, approved, left: Math.max(0, trusted.length - batch.length) })
        }

        // Ошиблись кодом — строка возвращается в очередь без кода. Кассы
        // забирают только approved с непустым кодом и замещают зеркало целиком,
        // поэтому снятая привязка исчезает и у них (при следующем запуске).
        if (pathname === '/api/aliases/unbind') {
          const { id } = await request.json()
          if (!id) return json({ error: 'Нужен id' }, 400)
          const norm = await aliasNorm(db2, id)
          if (!norm.ok) return norm.res
          const patch = await sbFetch(aliasByNorm(db2, norm.value, true), {
            method: 'PATCH',
            headers: { ...db2.headers, Prefer: 'return=minimal' },
            body: JSON.stringify({ barcode: null, status: 'pending', updated_at: new Date().toISOString() })
          })
          if (!patch.ok) return json({ error: `Supabase: ${patch.status} ${await patch.text()}` }, 502)
          return json({ ok: true })
        }

        // Мусор из распознавания («итого», «н д с», обрывки шапки) — в
        // отклонённые, а не удалять: иначе та же касса пришлёт его снова.
        if (pathname === '/api/aliases/reject') {
          const { id } = await request.json()
          if (!id) return json({ error: 'Нужен id' }, 400)
          const norm = await aliasNorm(db2, id)
          if (!norm.ok) return norm.res
          const patch = await sbFetch(aliasByNorm(db2, norm.value), {
            method: 'PATCH',
            headers: { ...db2.headers, Prefer: 'return=minimal' },
            body: JSON.stringify({ status: 'rejected', updated_at: new Date().toISOString() })
          })
          if (!patch.ok) return json({ error: `Supabase: ${patch.status} ${await patch.text()}` }, 502)
          return json({ ok: true })
        }

        return json({ error: 'Неизвестный маршрут' }, 404)
      }

      if (pathname.startsWith('/api/catalog/')) {
        const db2 = sb2(env)
        // Внутримагазинный код: EAN-13 с префиксом «2». Отдаём его отдельным
        // фильтром, а не чистим скопом: в KZ этот диапазон встречается и на
        // настоящих товарах (2900094315692 — альбом, есть в НКТ), так что
        // отличить «своё, напечатанное кассой» от заводского может только
        // человек, глядя на название.
        const INTERNAL_FILTER = `&barcode=match.${encodeURIComponent('^2[0-9]{12}$')}`
        // «Изменено с» — чтобы разбирать очередь порциями по дню, а не
        // проматывать одно и то же сверху вниз.
        const sinceFilter = (v) => {
          const d = String(v || '').trim()
          return /^\d{4}-\d{2}-\d{2}$/.test(d) ? `&updated_at=gte.${d}` : ''
        }
        if (!db2.url || !env.MONITOR_SUPABASE_SERVICE_ROLE_KEY) {
          return json({ error: 'Не заданы секреты MONITOR_SUPABASE_URL / MONITOR_SUPABASE_SERVICE_ROLE_KEY' }, 500)
        }

        // Перепроверка одобренных карточек (ревизия 13.12.2026). Карточка с
        // пометкой review остаётся одобренной и уходит на кассы как раньше —
        // пометка лишь говорит вендору «посмотри»: почему её стоит проверить.
        if (pathname === '/api/catalog/reviewCounts') {
          const out = {}
          for (const reason of ['', ...REVIEW_REASONS]) {
            const r = await sbFetch(`${db2.url}/rest/v1/mon_barcodes?select=barcode&status=eq.approved${reviewFilter(reason || 'any')}&limit=1`,
              { headers: { ...db2.headers, Prefer: 'count=exact' } })
            if (!r.ok) return json({ error: `Supabase: ${r.status} ${await r.text()}` }, 502)
            out[reason || 'any'] = Number((r.headers.get('content-range') || '').split('/')[1]) || 0
          }
          const h = await sbFetch(`${db2.url}/rest/v1/mon_barcodes?select=barcode&status=eq.hidden&limit=1`,
            { headers: { ...db2.headers, Prefer: 'count=exact' } })
          if (!h.ok) return json({ error: `Supabase: ${h.status} ${await h.text()}` }, 502)
          out.hidden = Number((h.headers.get('content-range') || '').split('/')[1]) || 0
          return json({ counts: out })
        }

        // Вернуть скрытые карточки на кассы — снова одобренные.
        if (pathname === '/api/catalog/unhide') {
          const { barcodes } = await request.json()
          const list = Array.isArray(barcodes) ? [...new Set(barcodes.map(b => String(b).trim()).filter(Boolean))] : []
          if (!list.length) return json({ error: 'Не выбраны штрихкоды' }, 400)
          if (list.length > 500) return json({ error: 'За раз не больше 500 штрихкодов' }, 400)
          const inList = list.map(b => encodeURIComponent('"' + b.replace(/"/g, '') + '"')).join(',')
          const patch = await sbFetch(`${db2.url}/rest/v1/mon_barcodes?status=eq.hidden&barcode=in.(${inList})`, {
            method: 'PATCH',
            headers: { ...db2.headers, Prefer: 'return=minimal' },
            body: JSON.stringify({ status: 'approved' })
          })
          if (!patch.ok) return json({ error: `Supabase: ${patch.status} ${await patch.text()}` }, 502)
          return json({ ok: true, count: list.length })
        }

        // Сколько помеченных в каждой категории — для разбора группами.
        if (pathname === '/api/catalog/reviewCategories') {
          const { review } = await request.json().catch(() => ({}))
          const reason = review === 'hidden' || review === 'any' || REVIEW_REASONS.includes(review) ? review : 'any'
          const r = await sbFetch(`${db2.url}/rest/v1/rpc/mon_review_categories`, {
            method: 'POST', headers: db2.headers, body: JSON.stringify({ p_reason: reason })
          })
          if (!r.ok) return json({ error: `Supabase: ${r.status} ${await r.text()}` }, 502)
          return json({ rows: await r.json() })
        }

        // «Всё верно»: снять пометку у выбранных штрихкодов или у всей
        // категории. Снимается только просматриваемая причина (sql/mon_review_fns.sql),
        // по штрихкоду — во всех заведениях сразу, как и прочие массовые действия.
        if (pathname === '/api/catalog/reviewOk') {
          const { barcodes, review, category } = await request.json()
          const reason = review === 'any' || REVIEW_REASONS.includes(review) ? review : null
          if (!reason) return json({ error: 'Не указана пометка' }, 400)
          const list = Array.isArray(barcodes) ? [...new Set(barcodes.map(b => String(b).trim()).filter(Boolean))] : []
          if (!list.length && typeof category !== 'string') return json({ error: 'Не выбраны штрихкоды' }, 400)
          if (list.length > 500) return json({ error: 'За раз не больше 500 штрихкодов' }, 400)
          const r = await sbFetch(`${db2.url}/rest/v1/rpc/mon_review_ok`, {
            method: 'POST', headers: db2.headers,
            body: JSON.stringify(list.length
              ? { p_reason: reason, p_barcodes: list }
              : { p_reason: reason, p_category: category })
          })
          if (!r.ok) return json({ error: `Supabase: ${r.status} ${await r.text()}` }, 502)
          return json({ ok: true, count: Number(await r.json()) || 0 })
        }

        if (pathname === '/api/catalog/pending') {
          // Та же экономия, что у накладных: бейджу нужно число, а не двести
          // карточек товаров на каждое открытие панели.
          const { countOnly, internalOnly, since, page } = await request.json().catch(() => ({}))
          // Страницы. Без них очередь показывала 200 самых свежих карточек, а
          // всё, что глубже, было недостижимо в принципе: разобрать хвост можно
          // было только разобрав сперва весь верх.
          const off = Math.max(0, Number(page) || 0) * 200
          const qs = countOnly
            ? 'select=barcode&status=eq.pending&limit=1'
            : `status=eq.pending&order=updated_at.desc,barcode.asc,venue_id.asc&limit=200&offset=${off}${internalOnly ? INTERNAL_FILTER : ''}${sinceFilter(since)}`
          const r = await sbFetch(`${db2.url}/rest/v1/mon_barcodes?${qs}`, {
            headers: { ...db2.headers, Prefer: 'count=exact' }
          })
          if (!r.ok) return json({ error: `Supabase: ${r.status} ${await r.text()}` }, 502)
          const total = Number((r.headers.get('content-range') || '').split('/')[1])
          return json({ rows: await r.json(), total: Number.isFinite(total) ? total : null })
        }

        // Существующие категории — для подсказки при вводе. Без неё одна и та же
        // категория заводилась то «Напитки», то «напитки», то «Вода/напитки»:
        // руками попасть в уже заведённое название нечем.
        if (pathname === '/api/catalog/categories') {
          const seen = new Set()
          // Сперва функция: она делает настоящий distinct по всему справочнику.
          // Выборка строк ниже — запасной путь, пока mon_categories не выложена;
          // она берёт ПЕРВЫЕ 5000 строк, а не все категории, поэтому заведённая
          // на дальней карточке категория в подсказку не попадала.
          const rpc = await sbFetch(`${db2.url}/rest/v1/rpc/mon_categories`, {
            method: 'POST', headers: db2.headers, body: '{}'
          })
          if (rpc.ok) {
            for (const row of await rpc.json()) {
              // Функция отдаёт объекты {category}, но пустая категория внутри
              // объекта — это null, а не сам объект: без явной проверки строка
              // превращалась в «[object Object]» и попадала в подсказку.
              const c = String(typeof row === 'string' ? row : (row?.category ?? '')).trim()
              if (c) seen.add(c)
            }
            return json({ rows: [...seen].sort((a, b) => a.localeCompare(b, 'ru')) })
          }
          const r = await sbFetch(
            `${db2.url}/rest/v1/mon_barcodes?select=category&category=not.is.null&limit=5000`,
            { headers: db2.headers })
          if (!r.ok) return json({ error: `Supabase: ${r.status} ${await r.text()}` }, 502)
          for (const row of await r.json()) {
            const c = String(row.category || '').trim()
            if (c) seen.add(c)
          }
          return json({ rows: [...seen].sort((a, b) => a.localeCompare(b, 'ru')) })
        }

        // Разбор самих категорий: сколько карточек в каждой, чтобы видеть дубли
        // («Напитки» и «напитки») и понимать, что во что сливаешь.
        if (pathname === '/api/catalog/categoryStats') {
          const r = await sbFetch(`${db2.url}/rest/v1/rpc/mon_categories`, {
            method: 'POST', headers: db2.headers, body: '{}'
          })
          if (!r.ok) {
            return json({ error: 'Нужна функция mon_categories — выполните SQL из supabase/monitor-schema.sql' }, 502)
          }
          const rows = (await r.json()).map(x => ({ category: String(x.category ?? '').trim(), cnt: Number(x.cnt) || 0 }))
          return json({ rows: rows.filter(x => x.category) })
        }

        // Переименование категории = слияние: если такое имя уже есть, карточки
        // просто сойдутся в одну. Пустое имя очищает поле — карточки остаются,
        // пропадает только их отнесение к категории.
        if (pathname === '/api/catalog/renameCategory') {
          const { from, to } = await request.json()
          const src = String(from || '').trim()
          if (!src) return json({ error: 'Не указана категория' }, 400)
          const dst = String(to || '').trim() || null
          if (dst === src) return json({ error: 'Имя не изменилось' }, 400)
          const r = await sbFetch(
            `${db2.url}/rest/v1/mon_barcodes?category=eq.${encodeURIComponent(src)}`, {
              method: 'PATCH',
              headers: { ...db2.headers, Prefer: 'return=minimal' },
              body: JSON.stringify({ category: dst })
            })
          if (!r.ok) return json({ error: `Supabase: ${r.status} ${await r.text()}` }, 502)
          return json({ ok: true })
        }

        if (pathname === '/api/catalog/list') {
          const { q, page, internalOnly, since, sort, review, category } = await request.json()
          const term = String(q || '').trim()
          const per = 200
          const off = Math.max(0, Number(page) || 0) * per
          // order=barcode.asc — стабильная пагинация (updated_at «плавает»),
          // и одинаковые штрихкоды идут подряд, значит дубли схлопываются в пределах страницы.
          // По умолчанию порядок по штрихкоду: пагинация стабильна, а одинаковые
          // коды идут подряд и дубли схлопываются в пределах страницы. Сортировка
          // по дате нужна для разбора «что приехало недавно» — там дубли уже
          // могут разъехаться по страницам, это плата за свежесть сверху.
          // Хвост barcode,venue_id (первичный ключ) — чтобы страницы не
          // пересекались на строках с одинаковой датой (массовые правки).
          const order = (sort === 'updated' ? 'updated_at.desc'
            : sort === 'stale' ? 'updated_at.asc'   // «сначала нетронутые»: то, что правил только что, уезжает в хвост
            : 'barcode.asc') + (sort === 'updated' || sort === 'stale' ? ',barcode.asc,venue_id.asc' : ',venue_id.asc')
          // 'hidden' — скрытые с касс (внутренние коды «2…», ревизия 13.12.2026):
          // кассы их не получают, но вендор должен их видеть и мочь вернуть.
          let qs = `status=eq.${review === 'hidden' ? 'hidden' : 'approved'}&order=${order}&limit=${per}&offset=${off}`
          qs += sinceFilter(since)
          if (term) qs += `&or=(barcode.ilike.*${encodeURIComponent(term)}*,name.ilike.*${encodeURIComponent(term)}*)`
          if (internalOnly) qs += INTERNAL_FILTER
          qs += reviewFilter(review)
          // Категория при перепроверке: '' — карточки без категории.
          if (typeof category === 'string') {
            qs += category === '' ? '&category=is.null' : `&category=eq.${encodeURIComponent(category)}`
          }
          // count=estimated, а не exact: точный подсчёт по справочнику из сотен
          // тысяч строк — полный проход по таблице на КАЖДЫЙ ввод буквы в
          // поиске. Именно так запрос и повисал в «Pending». Оценки хватает:
          // число рядом со списком отвечает на «много или мало», а не на
          // «сколько ровно».
          const r = await sbFetch(`${db2.url}/rest/v1/mon_barcodes?${qs}`, { headers: { ...db2.headers, Prefer: 'count=estimated' } })
          if (!r.ok) return json({ error: `Supabase: ${r.status} ${await r.text()}` }, 502)
          const total = Number((r.headers.get('content-range') || '').split('/')[1])
          const all = await r.json()
          // Разные магазины могут завести один штрихкод под свою цену — в каталоге
          // дублей одного штрихкода не показываем, оставляем первую запись.
          const seen = new Set()
          const rows = all.filter(row => (seen.has(row.barcode) ? false : (seen.add(row.barcode), true)))
          return json({ rows, total: Number.isFinite(total) ? total : null })
        }

        if (pathname === '/api/catalog/approve') {
          const { venue_id, barcode } = await request.json()
          if (!venue_id || !barcode) return json({ error: 'Нужны venue_id и barcode' }, 400)
          const patch = await sbFetch(`${db2.url}/rest/v1/mon_barcodes?venue_id=eq.${encodeURIComponent(venue_id)}&barcode=eq.${encodeURIComponent(barcode)}`, {
            method: 'PATCH',
            headers: { ...db2.headers, Prefer: 'return=minimal' },
            body: JSON.stringify({ status: 'approved' })
          })
          if (!patch.ok) return json({ error: `Supabase: ${patch.status} ${await patch.text()}` }, 502)
          return json({ ok: true })
        }

        // Отмена одобрения: карточка возвращается в очередь. Нужна кнопке
        // «Отменить» в тосте — одобрить по ошибке легко, а искать потом эту
        // строку в каталоге из сотен тысяч записей нечем.
        if (pathname === '/api/catalog/unapprove') {
          const { venue_id, barcode } = await request.json()
          if (!venue_id || !barcode) return json({ error: 'Нужны venue_id и barcode' }, 400)
          const patch = await sbFetch(`${db2.url}/rest/v1/mon_barcodes?venue_id=eq.${encodeURIComponent(venue_id)}&barcode=eq.${encodeURIComponent(barcode)}`, {
            method: 'PATCH',
            headers: { ...db2.headers, Prefer: 'return=minimal' },
            body: JSON.stringify({ status: 'pending' })
          })
          if (!patch.ok) return json({ error: `Supabase: ${patch.status} ${await patch.text()}` }, 502)
          return json({ ok: true })
        }

        if (pathname === '/api/catalog/reject' || pathname === '/api/catalog/delete') {
          const { venue_id, barcode } = await request.json()
          if (!venue_id || !barcode) return json({ error: 'Нужны venue_id и barcode' }, 400)
          const del = await sbFetch(`${db2.url}/rest/v1/mon_barcodes?venue_id=eq.${encodeURIComponent(venue_id)}&barcode=eq.${encodeURIComponent(barcode)}`, {
            method: 'DELETE',
            headers: { ...db2.headers, Prefer: 'return=minimal' }
          })
          if (!del.ok) return json({ error: `Supabase: ${del.status} ${await del.text()}` }, 502)
          return json({ ok: true })
        }

        if (pathname === '/api/catalog/bulkCategory') {
          // Массовая смена категории у выбранных карточек. Матч по barcode —
          // применяется ко всем заведениям (как и категоризация SQL-скриптом).
          // updated_at НЕ трогаем — не провоцируем ресинк на кассах.
          const { barcodes, category } = await request.json()
          const list = Array.isArray(barcodes) ? [...new Set(barcodes.map(b => String(b).trim()).filter(Boolean))] : []
          if (!list.length) return json({ error: 'Не выбраны штрихкоды' }, 400)
          if (list.length > 500) return json({ error: 'За раз не больше 500 штрихкодов' }, 400)
          const cat = String(category || '').trim() || null
          const inList = list.map(b => encodeURIComponent('"' + b.replace(/"/g, '') + '"')).join(',')
          const patch = await sbFetch(`${db2.url}/rest/v1/mon_barcodes?barcode=in.(${inList})`, {
            method: 'PATCH',
            headers: { ...db2.headers, Prefer: 'return=minimal' },
            body: JSON.stringify({ category: cat })
          })
          if (!patch.ok) return json({ error: `Supabase: ${patch.status} ${await patch.text()}` }, 502)
          return json({ ok: true, count: list.length })
        }

        if (pathname === '/api/catalog/bulkDelete') {
          // Удаление выбранных карточек по штрихкоду — во всех заведениях сразу
          // (как и массовая смена категории). Нужно для разбора внутренних
          // кодов «2…»: их присылали импортом каталога десятками, а удалять по
          // одной кнопкой «отклонить» — работа на вечер.
          const { barcodes } = await request.json()
          const list = Array.isArray(barcodes) ? [...new Set(barcodes.map(b => String(b).trim()).filter(Boolean))] : []
          if (!list.length) return json({ error: 'Не выбраны штрихкоды' }, 400)
          if (list.length > 500) return json({ error: 'За раз не больше 500 штрихкодов' }, 400)
          const inList = list.map(b => encodeURIComponent('"' + b.replace(/"/g, '') + '"')).join(',')
          const del = await sbFetch(`${db2.url}/rest/v1/mon_barcodes?barcode=in.(${inList})`, {
            method: 'DELETE',
            headers: { ...db2.headers, Prefer: 'return=minimal' }
          })
          if (!del.ok) return json({ error: `Supabase: ${del.status} ${await del.text()}` }, 502)
          return json({ ok: true, count: list.length })
        }

        if (pathname === '/api/catalog/similar') {
          // Подсказка «похожие карточки» при модерации: SQL-функция
          // mon_match_product (sql/mon_matching.sql) — сперва выученный алиас,
          // иначе топ похожих названий по триграммам.
          // Тот же штрихкод ищем отдельно: по названию он всплывал, только если
          // и имена похожи, а под чужим именем дубль проходил незамеченным.
          const { q, limit, barcode } = await request.json()
          const term = String(q || '').trim()
          const code = String(barcode || '').trim()
          if (!term && !code) return json({ error: 'Нужен текст для поиска' }, 400)
          const same = code ? await sbFetch(`${db2.url}/rest/v1/mon_barcodes?barcode=eq.${encodeURIComponent(code)}&status=eq.approved&select=barcode,name&limit=1`, { headers: db2.headers }) : null
          if (same && !same.ok) return json({ error: `Supabase: ${same.status} ${await same.text()}` }, 502)
          const dup = same ? (await same.json()).map(x => ({ ...x, match_kind: 'code', score: 1 })) : []
          if (!term) return json({ rows: dup })   // без названия — только код
          const r = await sbFetch(`${db2.url}/rest/v1/rpc/mon_match_product`, {
            method: 'POST',
            headers: db2.headers,
            body: JSON.stringify({ q: term, max_results: Math.max(1, Math.min(10, Number(limit) || 5)) })
          })
          if (!r.ok) return json({ error: `Supabase: ${r.status} ${await r.text()}` }, 502)
          return json({ rows: [...dup, ...(await r.json()).filter(x => !dup.length || x.barcode !== code)] })
        }

        if (pathname === '/api/catalog/upsert') {
          const { venue_id, barcode, name, category, price, unit, status } = await request.json()
          if (!barcode || !String(barcode).trim()) return json({ error: 'Укажите штрихкод' }, 400)
          if (!name || !String(name).trim()) return json({ error: 'Укажите название' }, 400)
          const n = price === '' || price === null || price === undefined ? null : Number(price)
          if (n !== null && !Number.isFinite(n)) return json({ error: 'Некорректная цена' }, 400)
          const body = {
            venue_id: (venue_id && String(venue_id).trim()) || 'panel-owner',
            barcode: String(barcode).trim(),
            name: String(name).trim(),
            category: String(category || '').trim() || null,
            price: n,
            unit: String(unit || '').trim() || null,
            // По умолчанию — одобрено: руками вендор заводит уже готовую строку.
            // 'pending' приходит только от кнопки «Отменить» после отклонения:
            // карточка возвращается ровно туда, откуда её убрали, — в очередь.
            // 'hidden' — правка скрытой карточки не возвращает её на кассы:
            // для этого есть отдельная кнопка «Вернуть на кассы».
            status: status === 'pending' ? 'pending' : status === 'hidden' ? 'hidden' : 'approved',
            // Вендор открыл карточку и сохранил — значит, посмотрел её:
            // пометка «на проверку» больше не нужна.
            review: null,
            updated_at: new Date().toISOString()
          }
          const r = await sbFetch(`${db2.url}/rest/v1/mon_barcodes?on_conflict=venue_id,barcode`, {
            method: 'POST',
            headers: { ...db2.headers, Prefer: 'resolution=merge-duplicates,return=representation' },
            body: JSON.stringify(body)
          })
          if (!r.ok) return json({ error: `Supabase: ${r.status} ${await r.text()}` }, 502)
          const [row] = await r.json()
          return json({ ok: true, row })
        }

        return json({ error: 'Неизвестный путь' }, 404)
      }

      // --- Вкладка «Техкарты»: общий каталог техкарт (проект монитора) ---
      // Кассы анонимно присылают свои техкарты; облако сводит блюда, которые
      // прислали 3 и больше точек (по продукту, который есть хотя бы у
      // половины, — самая частая корзина «сколько примерно»; граммов в облаке
      // нет). Вендор правит и одобряет — на кассы уходит только одобренное.
      // SQL — supabase/techcards-schema.sql репозитория кассы.
      if (pathname.startsWith('/api/techcards/')) {
        const db2 = sb2(env)
        if (!db2.url || !env.MONITOR_SUPABASE_SERVICE_ROLE_KEY) {
          return json({ error: 'Не заданы секреты MONITOR_SUPABASE_URL / MONITOR_SUPABASE_SERVICE_ROLE_KEY' }, 500)
        }
        const rpc = (fn, body) => sbFetch(`${db2.url}/rest/v1/rpc/${fn}`, {
          method: 'POST', headers: db2.headers, body: JSON.stringify(body || {})
        })
        const tcError = async (r) => {
          const text = await r.text()
          if (r.status === 404 || /PGRST202|Could not find the function/.test(text)) {
            return 'В облаке нет каталога техкарт — выполните supabase/techcards-schema.sql (репозиторий кассы) в проекте монитора'
          }
          // Колонки out_b нет — в облаке каталог прежнего формата (с граммами)
          if (/42703|out_b/.test(text)) {
            return 'В облаке каталог техкарт прежнего формата — повторно выполните supabase/techcards-schema.sql (репозиторий кассы) в проекте монитора'
          }
          // Отказ самой функции (raise exception) — уже человеческим текстом
          try { const m = JSON.parse(text)?.message; if (m) return m } catch { /* не JSON */ }
          return `Supabase: ${r.status} ${text}`
        }

        // Список и счётчик. Свод пересчитывается на каждом открытии: присланного
        // немного, а без пересчёта вкладка показывала бы вчерашний свод.
        if (pathname === '/api/techcards/list') {
          const { status, countOnly } = await request.json().catch(() => ({}))
          const st = TC_STATUSES.includes(status) ? status : 'pending'
          const b = await rpc('mon_tc_rebuild', {})
          if (!b.ok) return json({ error: await tcError(b) }, 502)
          const total = Number(await b.json()) || 0
          if (countOnly) return json({ total })
          const r = await sbFetch(`${db2.url}/rest/v1/mon_tc_review?status=eq.${st}&order=points.desc,name.asc&limit=500`,
            { headers: db2.headers })
          if (!r.ok) return json({ error: await tcError(r) }, 502)
          const rows = await r.json()
          // Что уже стоит на кассах: версия и правка вендора — от неё и начинаем
          const t = await sbFetch(`${db2.url}/rest/v1/mon_tc_templates?select=kind,grp,name,section,out_qty,out_b,cook_min,lines,points,version,approved_at&limit=2000`,
            { headers: db2.headers })
          if (!t.ok) return json({ error: await tcError(t) }, 502)
          const by = new Map((await t.json()).map(x => [x.kind + '|' + x.grp, x]))
          return json({ total, rows: rows.map(x => ({ ...x, template: by.get(x.kind + '|' + x.grp) ?? null })) })
        }

        if (pathname === '/api/techcards/approve') {
          const { kind, grp, tpl } = await request.json().catch(() => ({}))
          if (!['dish', 'prep'].includes(kind) || !grp) return json({ error: 'Не указана техкарта' }, 400)
          const v = techcardTpl(tpl)
          if (v.error) return json({ error: v.error }, 400)
          const r = await rpc('mon_tc_approve', { p_kind: kind, p_grp: String(grp), p_tpl: v.tpl })
          if (!r.ok) return json({ error: await tcError(r) }, 502)
          return json({ ok: true, version: Number(await r.json()) || 1 })
        }

        if (pathname === '/api/techcards/reject') {
          const { kind, grp } = await request.json().catch(() => ({}))
          if (!['dish', 'prep'].includes(kind) || !grp) return json({ error: 'Не указана техкарта' }, 400)
          const r = await rpc('mon_tc_reject', { p_kind: kind, p_grp: String(grp) })
          if (!r.ok) return json({ error: await tcError(r) }, 502)
          if ((await r.json()) !== 'ok') return json({ error: 'Свода уже нет — обновите список' }, 404)
          return json({ ok: true })
        }

        // Снять одобренную: шаблон удаляется — касса замещает свою копию целиком
        // и при следующей загрузке теряет его. Свод — в «отклонены» с текущим
        // числом точек, иначе одобренный свод без шаблона висел бы в «одобрены»,
        // а вернётся он на проверку по общему правилу mon_tc_rebuild: прислали
        // больше точек, чем было при решении. Сперва шаблон: если упадёт
        // второй шаг, карточка останется в «одобрены» и снятие можно повторить.
        if (pathname === '/api/techcards/withdraw') {
          const { kind, grp } = await request.json().catch(() => ({}))
          if (!['dish', 'prep'].includes(kind) || !grp) return json({ error: 'Не указана техкарта' }, 400)
          const del = await sbFetch(`${db2.url}/rest/v1/mon_tc_templates?kind=eq.${kind}&grp=eq.${encodeURIComponent(String(grp))}`, {
            method: 'DELETE', headers: { ...db2.headers, Prefer: 'return=representation' }
          })
          if (!del.ok) return json({ error: await tcError(del) }, 502)
          const removed = (await del.json()).length
          const r = await rpc('mon_tc_reject', { p_kind: kind, p_grp: String(grp) })
          if (!r.ok) return json({ error: await tcError(r) }, 502)
          if ((await r.json()) !== 'ok' && !removed) return json({ error: 'Техкарты уже нет — обновите список' }, 404)
          return json({ ok: true })
        }

        return json({ error: 'Неизвестный путь' }, 404)
      }

      // --- Вкладка «Приёмки»: разбор ИИ-распознаваний mon_ai_invoices (монитор) ---
      if (pathname.startsWith('/api/invoices/')) {
        const db2 = sb2(env)
        if (!db2.url || !env.MONITOR_SUPABASE_SERVICE_ROLE_KEY) {
          return json({ error: 'Не заданы секреты MONITOR_SUPABASE_URL / MONITOR_SUPABASE_SERVICE_ROLE_KEY' }, 500)
        }

        if (pathname === '/api/invoices/pending') {
          // countOnly — для красной точки в меню. Без него бейдж на КАЖДОМ
          // открытии панели тянул до сотни распознаваний целиком, вместе с
          // фотографиями накладных в base64: мегабайты трафика ради одной
          // цифры. Сами фото нужны только на открытой вкладке.
          const { countOnly, reviewed } = await request.json().catch(() => ({}))
          // Двенадцать, а не сто. Каждая строка тащит ФОТО накладной в base64 —
          // сотня таких строк это десятки мегабайт, которые воркер ещё и
          // разбирает и собирает заново. На лимите памяти изолят просто
          // убивают, и браузер показывает «Failed to fetch» — причём не
          // обязательно на «Накладных»: вместе с изолятом умирают и запросы
          // соседних вкладок, отправленные в тот же момент.
          // «Разобранные» — те же накладные, но уже без фотографий (их стирает
          // кнопка «Разобрано»). Нужны, когда выяснилось, что код привязан не
          // тот: распознанный текст остаётся навсегда, а вернуться к нему было
          // нечем — карточка исчезала из списка насовсем.
          const qs = countOnly
            ? 'select=id&reviewed_at=is.null&limit=1'
            : reviewed
              ? 'reviewed_at=not.is.null&order=reviewed_at.desc&limit=12'
              : 'reviewed_at=is.null&order=created_at.desc&limit=12'
          const r = await sbFetch(`${db2.url}/rest/v1/mon_ai_invoices?${qs}`, {
            headers: { ...db2.headers, Prefer: 'count=exact' }
          })
          if (!r.ok) return json({ error: `Supabase: ${r.status} ${await r.text()}` }, 502)
          const total = Number((r.headers.get('content-range') || '').split('/')[1])
          const rows = await r.json()
          // Чья накладная: клиент звонит «криво распознало», а в очереди был
          // только поставщик. Связь «заведение → лицензия» — через сданный ключ.
          if (!countOnly && rows.length) {
            try {
              const quote = (xs) => [...new Set(xs)].filter(Boolean).map(x => encodeURIComponent('"' + String(x).replace(/["\\]/g, '') + '"')).join(',')
              const get = async (p) => { const r2 = await sbFetch(`${db.url}/rest/v1/${p}`, { headers: db.headers }); return r2.ok ? r2.json() : [] }
              const keys = await get(`venue_keys?venue_id=in.(${quote(rows.map(x => x.venue_id))})&select=license_id,venue_id`)
              const lics = keys.length ? await get(`licenses?id=in.(${quote(keys.map(k => k.license_id))})&select=id,customer`) : []
              for (const x of rows) x.shop = lics.find(l => keys.some(k => k.venue_id === x.venue_id && k.license_id === l.id))?.customer || null
            } catch { /* имя — подсказка, без него накладная разбирается так же */ }
          }
          // Кнопка «Привязать коды» и пометки у строк. Помечаем КАЖДУЮ строку:
          // без этого непонятно, почему кнопка обещает меньше кодов, чем видно
          // на фотографии, и грешат на панель.
          if (!countOnly) {
            const pairs = rows.map(row => invoiceCodePairs(row.items))
            // Считаем повторы по ИСХОДНОМУ набору: invoiceCodePairs их уже
            // выбросил, и по его результату они не видны.
            const dups = rows.map(row => dupBarcodes((row.items || [])
              .map(it => ({ barcode: invoiceItemCode(it).barcode, keys: itemKeys(it) }))
              .filter(p => p.barcode && p.keys.length)))
            // Состояние КАЖДОГО написания, а не только «ждёт ли». Иначе строка
            // «этого написания нет в словаре» и строка «привязано» выглядят
            // одинаково серыми, и вендор ищет во вкладке «Названия» работу,
            // которой никто не делал.
            const allKeys = [...new Set(rows.flatMap(r2 => (r2.items || []).flatMap(itemKeys)))]
            const st = await normStatuses(db2, allKeys)
            // Привязать можно и то, чего в словаре ещё нет: пара «имя + код»
            // лежит на самой накладной. Нельзя только переписать чужое решение —
            // уже привязанное или отклонённое как мусор.
            const canBind = (keys) => {
              const state = aliasState(st, keys)
              return state === null || state === 'pending' || state === 'absent'
            }
            const known = (keys) => !st ? null : keys.some(k => st.has(k))
            rows.forEach((row, i) => {
              const dup = dups[i]
              row.code_count = pairs[i].filter(p => canBind(p.keys)).length
              // Сколько кодов в накладной вообще. Нужно, чтобы отличить
              // «работа сделана» от «читаемых кодов тут нет»: без этого
              // карточка молча остаётся без кнопки, и непонятно, что произошло.
              row.code_total = pairs[i].length
              const live = new Set(pairs[i].filter(p => canBind(p.keys)).map(p => p.barcode))
              for (const it of row.items || []) {
                const c = invoiceItemCode(it)
                // Код, вбитый вендором с бумаги. Он лежит ОТДЕЛЬНЫМ полем, а
                // распознанное в строке не трогается: по нему считается
                // качество моделей, и затирать промах модели правкой человека
                // значит хвалить её за чужую работу.
                const fix = String(it.barcode_fixed ?? '').trim()
                const eff = fix || c.barcode
                it.code = eff
                it.code_fixed = !!fix
                // Чем разобрано: подсказка в строке должна называть причину, а
                // не оставлять вендора гадать по цвету.
                const state = aliasState(st, itemKeys(it))
                it.code_state = state
                // Код есть, но привязывать нечего: написание уже разобрано —
                // привязано или отклонено. Единственный случай серого.
                //
                // Считаем ПО СОСТОЯНИЮ написания, а не по остатку живых пар:
                // строки с задвоенным кодом в пары не попадают вовсе, и по
                // ним «сделано» было бы правдой ещё до того, как вендор их
                // привязал руками — а гаснуть они обязаны именно после.
                it.code_done = !!eff && (state
                  ? state === 'approved' || state === 'rejected'
                  : !live.has(eff))
                it.code_bad = eff ? null : c.found
                // Тот же код у другого товара этой накладной — ошибка чтения,
                // а не совпадение. Показываем словами, иначе строка выглядит
                // как «уже привязано» и вендор о ней не узнает.
                it.code_dup = !!eff && dup.has(eff)
                // Есть ли это написание в словаре вообще. null — спросить не
                // удалось (словарь недоступен), и врать в обе стороны нельзя.
                it.name_known = known(itemKeys(it))
              }
              // Задвоенные коды, которые ЕЩЁ ждут руки. Разобранные считать
              // нельзя: карточка бы вечно требовала работы, уже сделанной.
              row.code_dup_count = new Set((row.items || [])
                .filter(it => it.code_dup && !it.code_done).map(it => it.code)).size
            })

            // Подсказка вместо красного кода: чем он МОГ быть. Перебираем
            // замены одной цифры и оставляем те, что нашлись в справочнике, —
            // случайное совпадение там почти невозможно, а сверять тринадцать
            // цифр с бумагой глазами приходилось на каждой строке.
            const bad = [...new Set(rows.flatMap(row =>
              (row.items || []).map(it => it.code_bad).filter(Boolean)))]
            if (bad.length) {
              const fixes = new Map(bad.map(b => [b, oneDigitFixes(b)]))
              const known = await catalogNames(db2, [...new Set([...fixes.values()].flat())])
              if (known) for (const row of rows) for (const it of row.items || []) {
                if (!it.code_bad) continue
                it.code_fix = (fixes.get(it.code_bad) || [])
                  .filter(c => (known.get(c) || []).length)
                  .slice(0, 3)
                  .map(c => ({ barcode: c, name: known.get(c)[0] }))
              }
            }
          }

          // Сколько места занято фотографиями. Считаем по средней из тех, что
          // уже приехали: точную сумму дал бы только SQL, а место кончается
          // молча — база бесплатного тарифа не бесконечная, и узнать об этом
          // хочется раньше, чем перестанут приходить накладные.
          let photos = null
          if (!countOnly) {
            const pr = await sbFetch(
              `${db2.url}/rest/v1/mon_ai_invoices?select=id&image_b64=not.is.null&limit=1`,
              { headers: { ...db2.headers, Prefer: 'count=exact' } })
            const cnt = pr.ok ? Number((pr.headers.get('content-range') || '').split('/')[1]) : NaN
            const have = rows.filter(x => x.image_b64).map(x => x.image_b64.length * 0.75)
            if (Number.isFinite(cnt) && have.length) {
              photos = { count: cnt, approx_bytes: Math.round(cnt * have.reduce((a, b) => a + b, 0) / have.length) }
            } else if (Number.isFinite(cnt)) {
              photos = { count: cnt, approx_bytes: null }
            }
          }
          return json({ rows, total: Number.isFinite(total) ? total : null, photos })
        }

        // Привязать коды прямо из накладной. Результат тот же, что от ручного
        // ввода в «Названиях», только без переписывания цифр с фотографии:
        // распознавание их уже прочитало, а очередь написаний ждёт именно их.
        if (pathname === '/api/invoices/bindCodes') {
          const { id } = await request.json()
          if (!id) return json({ error: 'Нужен id' }, 400)
          const r = await sbFetch(
            `${db2.url}/rest/v1/mon_ai_invoices?id=eq.${encodeURIComponent(id)}&select=items`,
            { headers: db2.headers })
          if (!r.ok) return json({ error: `Supabase: ${r.status} ${await r.text()}` }, 502)
          const [row] = await r.json()
          if (!row) return json({ error: 'Накладная не найдена' }, 404)
          const pairs = invoiceCodePairs(row.items)
          // Не больше 40 за вызов: у каждого написания свой код, одним PATCH их
          // не привязать, а воркеру на бесплатном тарифе положено 50 внешних
          // подзапросов — остаток возвращаем числом, панель попросит нажать ещё.
          const batch = pairs.slice(0, 40)
          const st = await normStatuses(db2, [...new Set(batch.flatMap(p => p.keys))])
          let bound = 0, names = 0, added = 0, addError = null
          // Ключи, которые этот вызов уже завёл. Две строки накладной с разными
          // ключами (код внутри имени и без) сводятся к одному написанию —
          // второй запрос за ним лишь тратит подзапрос воркера.
          const done = new Set()
          for (const p of batch) {
            const state = aliasState(st, p.keys)
            // Уже разобрано вендором (привязано или отклонено как мусор) —
            // молча переписывать его накладной нельзя.
            if (state === 'approved' || state === 'rejected') continue
            // Написания нет ни у кого: накладная — единственный его источник, и
            // пара «имя + код» на ней уже есть. Заводим сами, не дожидаясь, пока
            // на эту же строку споткнётся следующий магазин.
            if (state === 'absent') {
              const key = p.keys[p.keys.length - 1]
              if (done.has(key)) continue
              done.add(key)
              const res = await vendorAlias(db2, { keys: p.keys, name: p.clean || p.name, barcode: p.barcode })
              if (res.error) addError ??= res.error
              else if (res.added) { names++; added++ }
              continue
            }
            const patch = await sbFetch(aliasByNorms(db2, p.keys) + '&select=id', {
              method: 'PATCH',
              headers: { ...db2.headers, Prefer: 'return=representation' },
              body: JSON.stringify({
                barcode: p.barcode, status: 'approved', updated_at: new Date().toISOString(),
              }),
            })
            if (!patch.ok) continue
            const hit = await patch.json().catch(() => [])
            if (hit.length) { names++; bound += hit.length }
          }
          return json({ ok: true, codes: pairs.length, names, bound, added, error: addError, left: Math.max(0, pairs.length - batch.length) })
        }

        // Один код на одну строку накладной — руками. Нужен там, где
        // распознавание ошиблось в цифре: владелец видит бумагу, панель нет.
        // Контрольную сумму здесь НЕ требуем (человек уже сверился с бумагой),
        // но говорим о ней в ответе: молча привязанный «не сходящийся» код —
        // это чужой товар во всех магазинах, и знать об этом надо.
        //
        // Название берём из накладной по номеру строки, а не из запроса: по
        // нему решение уедет на все точки с этим написанием.
        if (pathname === '/api/invoices/bindOne') {
          const { id, index, barcode } = await request.json()
          const bc = String(barcode || '').trim()
          if (!id || !Number.isInteger(index) || !/^\d{8,14}$/.test(bc)) {
            return json({ error: 'Нужны накладная, номер строки и штрихкод из 8–14 цифр' }, 400)
          }
          const r = await sbFetch(
            `${db2.url}/rest/v1/mon_ai_invoices?id=eq.${encodeURIComponent(id)}&select=items`,
            { headers: db2.headers })
          if (!r.ok) return json({ error: `Supabase: ${r.status} ${await r.text()}` }, 502)
          const [row] = await r.json()
          const it = (row?.items || [])[index]
          if (!it) return json({ error: 'Строка накладной не найдена' }, 404)
          const keys = itemKeys(it)
          if (!keys.length) return json({ error: 'У строки нет пригодного названия' }, 400)
          // Поправку вендора запоминаем В САМОЙ накладной, иначе строка после
          // привязки снова красная: распознанные цифры в журнале остались
          // прежними, и панель каждый раз читает их заново.
          //
          // Отдельным полем, не поверх barcode: по распознанному считается
          // качество моделей, и промах модели, затёртый рукой человека, — это
          // похвала за чужую работу.
          const items = (row.items || []).map((x, n) => n === index ? { ...x, barcode_fixed: bc } : x)
          const saved = await sbFetch(
            `${db2.url}/rest/v1/mon_ai_invoices?id=eq.${encodeURIComponent(id)}`,
            { method: 'PATCH', headers: db2.headers, body: JSON.stringify({ items }) })
          const st = await normStatuses(db2, keys)
          const state = aliasState(st, keys)
          // Написания нет в словаре — заводим его прямо с накладной. Имя и код
          // тут оба перед глазами, ждать чужой заявки незачем.
          if (state === 'absent') {
            const { raw, clean } = invoiceItemCode(it)
            const res = await vendorAlias(db2, { keys, name: clean || raw, barcode: bc })
            if (res.error) return json({ error: 'Не удалось завести написание в словаре. ' + res.error }, 502)
            // Пусто — строку только что завёл параллельный запрос (двойной
            // тап). Его код не переписываем: говорим, где поменять.
            if (!res.added) {
              return json({ ok: true, bound: 0, added: 0, checksum: validBarcode(bc),
                note: 'Код у этого написания уже привязан. Поменять его можно в «Названиях» → «Привязанные».' })
            }
            return json({ ok: true, bound: 1, added: 1, checksum: validBarcode(bc), note: null })
          }
          const patch = await sbFetch(aliasByNorms(db2, keys) + '&select=id', {
            method: 'PATCH',
            headers: { ...db2.headers, Prefer: 'return=representation' },
            body: JSON.stringify({
              barcode: bc, status: 'approved', updated_at: new Date().toISOString(),
            }),
          })
          if (!patch.ok) return json({ error: `Supabase: ${patch.status} ${await patch.text()}` }, 502)
          const hit = await patch.json().catch(() => [])
          // Не изменилось ничего — значит написание уже разобрано вендором, и
          // накладная не имеет права переписать это решение молча.
          const note = hit.length
            ? (saved.ok ? null : 'Привязано, но поправку в накладной сохранить не вышло — строка останется красной.')
            : state === 'rejected'
              ? 'Это написание отклонено как мусор. Вернуть его можно в «Названиях» → «Отклонённые».'
              : 'Код у этого написания уже привязан. Поменять его можно в «Названиях» → «Привязанные».'
          return json({ ok: true, bound: hit.length, added: 0, checksum: validBarcode(bc), note })
        }

        // Что за модель сейчас распознаёт, как она себя показала на живых
        // накладных и во сколько это обходится. Одно окно вместо догадок.
        if (pathname === '/api/invoices/models') {
          // Каждый кусок окна добывается отдельно и падает отдельно. Раньше
          // любой сбойный запрос ронял весь ответ, и окно вечно показывало
          // «Загрузка…» — ни данных, ни причины.
          const notes = []
          const grab = async (what, url, headers) => {
            try {
              const r = await sbFetch(url, { headers })
              if (!r.ok) {
                const text = await r.text()
                notes.push(`${what}: ${/does not exist|PGRST205|PGRST204|42P01|42703/.test(text)
                  ? 'нет в базе (SQL из monitor-schema.sql не выполнен)'
                  : r.status + ' ' + text.slice(0, 120)}`)
                return null
              }
              return { rows: await r.json().catch(() => []), headers: r.headers }
            } catch (e) {
              notes.push(`${what}: ${String(e).slice(0, 120)}`)
              return null
            }
          }

          let current = null
          const set = await grab('настройки', `${db2.url}/rest/v1/mon_settings?select=key,value`, db2.headers)
          for (const row of set?.rows ?? []) {
            if (row.key === 'invoice_model') current = typeof row.value === 'string' ? row.value : row.value?.model
          }

          // Качество — по последним распознаваниям. Фото не тянем: они тяжёлые,
          // а для счёта не нужны. Колонок расхода может ещё не быть — тогда
          // просим без них: качество показать всё равно можно.
          const cols = 'model,items,declared_total'
          let inv = await grab('накладные', `${db2.url}/rest/v1/mon_ai_invoices?select=${cols},in_tokens,out_tokens&order=created_at.desc&limit=300`, db2.headers)
          if (!inv) {
            notes.length = 0   // первая попытка — разведка, её жалобу не показываем
            inv = await grab('накладные', `${db2.url}/rest/v1/mon_ai_invoices?select=${cols}&order=created_at.desc&limit=300`, db2.headers)
          }
          const stats = modelStats(inv?.rows ?? [])

          const from = new Date().toISOString().slice(0, 8) + '01'
          const use = await grab('расход', `${db2.url}/rest/v1/mon_ai_usage?select=count&day=gte.${from}&limit=5000`, db2.headers)
          const done = (use?.rows ?? []).reduce((a, r) => a + (Number(r.count) || 0), 0)

          // Список моделей — у функции: он собран из её ключей.
          const fn = await fnModels()
          if (!fn) notes.push('модели: parse-invoice не отдала список (нужна версия ≥ 2026-08-20.3)')
          const models = fn?.models ?? []

          // Деньги — только настоящие. Считаются по записанным токенам и
          // опубликованному прайсу; накладные без записи в счёт не идут.
          // Какая модель работает СЕЙЧАС. Считаем здесь, один раз: имена
          // приходят в двух формах («claude-sonnet-5» у модели по умолчанию,
          // «anthropic:claude-sonnet-5» в списке), и сравнение их как есть уже
          // дважды давало пустоту — то нулевую статистику, то список, где ни
          // одна модель не помечена выбранной.
          const nowId = bareModel(current || fn?.model || '')
          for (const m of models) m.isCurrent = !!nowId && bareModel(m.id) === nowId

          // Статистику вешаем прямо на модель: сопоставление по имени —
          // единственное место, где можно снова разъехаться с базой.
          for (const m of models) {
            const st = stats.find(x => x.model === bareModel(m.id))
            if (!st) { m.stat = null; continue }
            st.usd = st.paid ? modelCost(m, st.tokIn, st.tokOut) : null
            st.usdPer = st.usd != null ? st.usd / st.paid : null
            m.stat = st
          }
          const measured = stats.reduce((a, s) => a + (s.usd || 0), 0)
          const paid = stats.reduce((a, s) => a + s.paid, 0)

          // Счёт организации и остаток — не здесь: их считает функция
          // claude-usage (админский ключ только у неё), показывает «Сводка».
          return json({
            current, done, notes,
            // Модель по умолчанию — та, на которой функция работает, пока выбор
            // не сделан. Без неё панель показывала бы первую из списка, а это
            // другая модель и другая цена.
            fallback: fn?.model ?? null,
            models, providers: fn?.providers ?? [], fnVersion: fn?.version ?? null,
            measuredUsd: paid ? measured : null,
            measuredOn: paid,
            stats,
          })
        }

        // Смена модели. Белый список — и здесь, и в функции: модель, которой
        // нет в списке, означала бы отказ распознавания у всех клиентов сразу.
        if (pathname === '/api/invoices/setModel') {
          const { model } = await request.json()
          const patch = []
          if (model !== undefined) {
            // Сверяем с тем, что функция реально умеет вызвать: модель не из
            // её списка означала бы отказ распознавания у всех клиентов сразу.
            const fn = await fnModels()
            if (!fn) return json({ error: 'parse-invoice не отдала список моделей' }, 502)
            if (!fn.models.some(m => m.id === model)) return json({ error: 'Неизвестная модель' }, 400)
            patch.push({ key: 'invoice_model', value: model, updated_at: new Date().toISOString() })
          }
          if (!patch.length) return json({ error: 'Нечего менять' }, 400)
          const up = await sbFetch(`${db2.url}/rest/v1/mon_settings?on_conflict=key`, {
            method: 'POST',
            headers: { ...db2.headers, Prefer: 'resolution=merge-duplicates,return=minimal' },
            body: JSON.stringify(patch),
          })
          if (!up.ok) {
            const text = await up.text()
            if (/does not exist|PGRST205|42P01/.test(text)) {
              return json({ error: 'Нет таблицы mon_settings (SQL из monitor-schema.sql не выполнен)' }, 502)
            }
            return json({ error: `Supabase: ${up.status} ${text}` }, 502)
          }
          return json({ ok: true })
        }

        if (pathname === '/api/invoices/review') {
          const { id } = await request.json()
          if (!id) return json({ error: 'Нужен id' }, 400)
          // «Разобрано»: ставим reviewed_at и стираем фото (image_b64=null);
          // распознанный JSON остаётся навсегда.
          const patch = await sbFetch(`${db2.url}/rest/v1/mon_ai_invoices?id=eq.${encodeURIComponent(id)}`, {
            method: 'PATCH',
            headers: { ...db2.headers, Prefer: 'return=minimal' },
            body: JSON.stringify({ reviewed_at: new Date().toISOString(), image_b64: null })
          })
          if (!patch.ok) return json({ error: `Supabase: ${patch.status} ${await patch.text()}` }, 502)
          return json({ ok: true })
        }

        if (pathname === '/api/invoices/delete') {
          const { id } = await request.json()
          if (!id) return json({ error: 'Нужен id' }, 400)
          const del = await sbFetch(`${db2.url}/rest/v1/mon_ai_invoices?id=eq.${encodeURIComponent(id)}`, {
            method: 'DELETE',
            headers: { ...db2.headers, Prefer: 'return=minimal' }
          })
          if (!del.ok) return json({ error: `Supabase: ${del.status} ${await del.text()}` }, 502)
          return json({ ok: true })
        }

        return json({ error: 'Неизвестный путь' }, 404)
      }

      return json({ error: 'Неизвестный путь' }, 404)
    } catch (e) {
      // Истёкшее ожидание надо называть своим именем: «Pending» в браузере не
      // объясняет ничего, а причина почти всегда одна — уснувший бесплатный
      // проект Supabase, который просыпается от первого же запроса.
      if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
        return json({ error: 'Supabase не ответил за 15 секунд. Похоже, проект заснул (бесплатный тариф) — откройте его в дашборде Supabase и повторите.' }, 504)
      }
      return json({ error: String(e?.message ?? e) }, 500)
    }
  }
}
