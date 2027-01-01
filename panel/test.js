// Смоук-тест панели: серверные маршруты воркера + свёртки дневных итогов.
// Клиентская половина прежнего теста гоняла <script> из константы PAGE через
// DOM-заглушку — с переездом интерфейса на React страницы больше нет, и вместе
// с ней ушли те проверки. Осталось то, что реально может молча сломаться:
// маршруты, права, разбор ответов облака и арифметика денег.
// Запуск: node panel/test.js
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { reviewFilter, REVIEW_REASONS } from './public/_worker.js'
import { pointExpiresAt, kzDay, groupAliases, invoiceItemCode, invoiceCodePairs, dupBarcodes, invoiceNameKey, oneDigitFixes, modelStats, modelCost, bareModel, claudeUsageReply, servicesUsageReply, pushEvents, encryptPush, b64u, EXPIRE_SOON_DAYS } from './public/_worker.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WORKER_PATH = path.join(__dirname, 'public', '_worker.js')

// Статику в «Advanced mode» отдаёт платформа, в тесте её нет — подставляем
// минимальную заглушку, иначе воркер честно ответит «сборка не найдена».
const ASSETS = {
  async fetch(req) {
    const u = new URL(req instanceof URL ? req.href : typeof req === 'string' ? req : req.url)
    if (u.pathname === '/' || u.pathname === '/index.html') {
      return new Response('<!doctype html><title>iMag — панель</title>', {
        status: 200, headers: { 'Content-Type': 'text/html' },
      })
    }
    return new Response('not found', { status: 404 })
  },
}

async function testServerRoutes() {
  const tmp = path.join(os.tmpdir(), 'imag_panel_worker_test_' + Date.now() + '.mjs')
  fs.copyFileSync(WORKER_PATH, tmp)
  let worker
  try {
    const mod = await import(pathToFileURL(tmp).href)
    worker = mod.default
  } finally {
    fs.unlinkSync(tmp)
  }

  const home = await worker.fetch(new Request('https://x.test/'), { ASSETS })
  assert.strictEqual(home.status, 200, 'корень отдаёт собранное приложение')
  assert.ok((await home.text()).includes('<title>iMag'), 'это именно страница панели')

  // Неизвестный путь — не 404, а маршрут внутри одностраничного приложения.
  const spa = await worker.fetch(new Request('https://x.test/clients'), { ASSETS })
  assert.strictEqual(spa.status, 200, 'неизвестный путь отдаёт index.html, а не 404')

  // Без ASSETS воркер обязан сказать, ЧТО не так, а не отдать пустоту.
  const noAssets = await worker.fetch(new Request('https://x.test/'), {})
  assert.strictEqual(noAssets.status, 500, 'без сборки — внятная ошибка')
  assert.ok((await noAssets.text()).includes('Сборка не найдена'))

  const noAuth = await worker.fetch(new Request('https://x.test/api/clients', { method: 'POST' }), { PANEL_PASSWORD: 'secret' })
  assert.strictEqual(noAuth.status, 401, 'missing x-panel-key should 401')

  // keepalive доступен без пароля и методом GET; без секретов оба пинга падают → 502
  const keepalive = await worker.fetch(new Request('https://x.test/api/keepalive'), { PANEL_PASSWORD: 'secret' })
  assert.strictEqual(keepalive.status, 502, 'keepalive without Supabase secrets should 502')
  const ka = await keepalive.json()
  assert.deepStrictEqual(ka, { ok: false, licenses: false, monitor: false }, 'keepalive should report both projects down')

  const authed = (path, body) => worker.fetch(new Request('https://x.test' + path, {
    method: 'POST', headers: { 'x-panel-key': 'secret' }, body: JSON.stringify(body || {})
  }), { PANEL_PASSWORD: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k',
       MONITOR_SUPABASE_URL: 'https://mon.test', MONITOR_SUPABASE_SERVICE_ROLE_KEY: 'mk' })

  const noMonitorSecrets = await worker.fetch(new Request('https://x.test/api/catalog/pending', {
    method: 'POST', headers: { 'x-panel-key': 'secret' }
  }), { PANEL_PASSWORD: 'secret' })
  assert.strictEqual(noMonitorSecrets.status, 500, 'catalog route without monitor Supabase secrets should 500')

  const noBarcode = await authed('/api/catalog/upsert', { name: 'Товар' })
  assert.strictEqual(noBarcode.status, 400, 'upsert without barcode should 400')

  const noName = await authed('/api/catalog/upsert', { barcode: '123' })
  assert.strictEqual(noName.status, 400, 'upsert without name should 400')

  const badPrice = await authed('/api/catalog/upsert', { barcode: '123', name: 'Товар', price: 'abc' })
  assert.strictEqual(badPrice.status, 400, 'non-numeric price should 400')

  const noKeyApprove = await authed('/api/catalog/approve', { barcode: '123' })
  assert.strictEqual(noKeyApprove.status, 400, 'approve without venue_id should 400')

  const noKeyReject = await authed('/api/catalog/reject', { venue_id: 'v1' })
  assert.strictEqual(noKeyReject.status, 400, 'reject without barcode should 400')

  const noQuery = await authed('/api/catalog/similar', {})
  assert.strictEqual(noQuery.status, 400, 'similar without query text should 400')
  // Дубль — по самому коду: под чужим именем похожих нет, а код уже на кассах
  {
    const real = global.fetch, seen = []
    let same = [{ barcode: '487', name: 'Соль' }]
    global.fetch = async (url) => {
      seen.push(String(url))
      return new Response(JSON.stringify(String(url).includes('rpc/') ? [{ barcode: '111', name: 'Кислота', score: 1, match_kind: 'fuzzy' }, { barcode: '487', name: 'Соль', score: 0.4, match_kind: 'fuzzy' }] : same), { status: 200 })
    }
    try {
      const d = await (await authed('/api/catalog/similar', { q: 'кислота', barcode: '487' })).json()
      assert.deepStrictEqual(d.rows.map(x => [x.barcode, x.match_kind]), [['487', 'code'], ['111', 'fuzzy']], 'тот же код — первым и один раз')
      assert.ok(seen.some(u => u.includes('barcode=eq.487') && u.includes('status=eq.approved')), 'сама карточка из очереди дублем не считается')
      same = []
      assert.strictEqual((await (await authed('/api/catalog/similar', { q: 'кислота', barcode: '999' })).json()).rows.length, 2)
      same = [{ barcode: '487', name: 'Соль' }]
      assert.deepStrictEqual((await (await authed('/api/catalog/similar', { barcode: '487' })).json()).rows.map(x => x.match_kind), ['code'], 'карточку без имени по коду тоже проверяем')
    } finally { global.fetch = real }
  }

  // Одобрение заявки создаёт лицензию — обе проверки обязаны отсекать запрос
  // ДО обращения к базе, иначе тест полез бы в сеть.
  const apprNoMid = await authed('/api/requests/approve', { customer: 'Кафе' })
  assert.strictEqual(apprNoMid.status, 400, 'approve without machine_id should 400')

  const apprNoCust = await authed('/api/requests/approve', { machine_id: 'AAAA-BBBB' })
  assert.strictEqual(apprNoCust.status, 400, 'approve without customer should 400')

  const rejNoMid = await authed('/api/requests/reject', {})
  assert.strictEqual(rejNoMid.status, 400, 'reject without machine_id should 400')

  // Правка карточки. Все проверки обязаны отсекать запрос ДО обращения к базе,
  // иначе тест полез бы в сеть.
  const editNoId = await authed('/api/edit', { customer: 'Кафе' })
  assert.strictEqual(editNoId.status, 400, 'правка без id — отказ')

  const editEmptyName = await authed('/api/edit', { id: 'x', customer: '   ' })
  assert.strictEqual(editEmptyName.status, 400, 'пустое имя клиента — отказ')

  const editNothing = await authed('/api/edit', { id: 'x' })
  assert.strictEqual(editNothing.status, 400, 'нечего менять — отказ')

  // Город: пустая строка обязана сохраняться как NULL, иначе фильтр «Все
  // города» показывал бы отдельный пустой город.
  {
    const real = global.fetch
    let body = null
    global.fetch = async (u, init) => { body = JSON.parse(init.body); return new Response('[]', { status: 200 }) }
    await authed('/api/edit', { id: 'x', city: '  ' })
    global.fetch = real
    assert.strictEqual(body.city, null, 'пустой город — NULL, а не пустая строка')
  }

  const editBadTerm = await authed('/api/edit', { id: 'x', terminals: 0 })
  assert.strictEqual(editBadTerm.status, 400, 'ноль терминалов — отказ')

  for (const bad of [-1, 51, 'много']) {
    const r = await authed('/api/edit', { id: 'x', phones: bad })
    assert.equal(r.status, 400, `телефонов ${bad} — отказ`)
    assert.match((await r.json()).error, /Мобильных устройств/)
  }
  const editBadHidden = await authed('/api/edit', { id: 'x', hidden: 'да' })
  assert.strictEqual(editBadHidden.status, 400, 'hidden строкой — отказ')

  // Цена и «отложить до даты» — деньги и календарь: мусор в них тихо ломает
  // и плитку «ожидается за 30 дней», и блок внимания.
  const editBadPrice = await authed('/api/edit', { id: 'x', price: 'дорого' })
  assert.strictEqual(editBadPrice.status, 400, 'цена не числом — отказ')

  const editNegPrice = await authed('/api/edit', { id: 'x', price: -1 })
  assert.strictEqual(editNegPrice.status, 400, 'отрицательная цена — отказ')

  const editBadDate = await authed('/api/edit', { id: 'x', snoozed_until: '15.09.2026' })
  assert.strictEqual(editBadDate.status, 400, 'дата не в виде ГГГГ-ММ-ДД — отказ')

  // Белый список: срок и привязку через эту ручку менять нельзя — у них свои
  // каналы со своей логикой. Одни только запрещённые поля = «нечего менять».
  const editForbidden = await authed('/api/edit', { id: 'x', expires_at: '2099-01-01', machine_id: 'AAA', revoked: true })
  assert.strictEqual(editForbidden.status, 400, 'поля вне белого списка не проходят')

  // Выпуск лицензии сразу на компьютер (из карточки пробной установки): такая
  // лицензия забирается кассой сама. Вторая живая лицензия на ту же машину
  // сломала бы claim — проверка обязана сработать ДО вставки.
  {
    const real = global.fetch
    global.fetch = async (url) => String(url).includes('machine_id=eq.')
      ? new Response(JSON.stringify([{ id: 'уже-есть', revoked: false }]), { status: 200 })
      : new Response('[]', { status: 200 })
    const r = await authed('/api/issue', { customer: 'Кафе', days: 30, machine_id: 'aaaa-bbbb' })
    global.fetch = real
    assert.strictEqual(r.status, 409, 'дубль лицензии на ту же машину — отказ')
    assert.ok((await r.json()).error.includes('уже-есть'), 'в ошибке назван номер существующей лицензии')
  }

  // Продление — деньги клиента. Журнал продлений появился позже, и на проекте,
  // где SQL ещё не выполнили, его таблицы нет. Подписка обязана продлиться всё
  // равно: терять оплату из-за отсутствующего журнала нельзя.
  {
    const real = global.fetch
    let renewed = false
    global.fetch = async (url, init) => {
      const u = String(url)
      if (u.includes('license_renewals')) return new Response('{"code":"42P01"}', { status: 404 })
      if (init?.method === 'PATCH') { renewed = true; return new Response(null, { status: 204 }) }
      return new Response(JSON.stringify([{ customer: 'Кафе', expires_at: null }]), { status: 200 })
    }
    const r = await authed('/api/renew', { id: 'x', days: 30, amount: 15000 })
    global.fetch = real
    assert.strictEqual(r.status, 200, 'продление проходит даже без таблицы истории')
    assert.ok(renewed, 'срок лицензии при этом реально сдвинут')
  }

  // Продление снимает пометку «Я оплатил». Колонки может не быть — тогда
  // продление всё равно проходит, вторым запросом без пометки.
  for (const hasColumn of [true, false]) {
    const real = global.fetch
    const patches = []
    global.fetch = async (url, init) => {
      const u = String(url)
      if (u.includes('license_renewals')) return new Response(null, { status: 201 })
      if (init?.method === 'PATCH') {
        const body = JSON.parse(init.body)
        patches.push(body)
        if ('paid_claim_at' in body && !hasColumn) return new Response('{"code":"PGRST204"}', { status: 400 })
        return new Response(null, { status: 204 })
      }
      return new Response(JSON.stringify([{ customer: 'Кафе', expires_at: null }]), { status: 200 })
    }
    const r = await authed('/api/renew', { id: 'x', days: 30 })
    global.fetch = real
    assert.strictEqual(r.status, 200, 'продление проходит ' + (hasColumn ? 'с колонкой' : 'без колонки paid_claim_at'))
    assert.strictEqual(patches[0].paid_claim_at, null, 'пометка «оплатил» снимается вместе со сдвигом срока')
    assert.ok(patches[0].expires_at, 'в том же запросе — новый срок')
    if (hasColumn) assert.strictEqual(patches.length, 1)
    else {
      assert.strictEqual(patches.length, 2, 'без колонки — повтор без пометки')
      assert.ok(!('paid_claim_at' in patches[1]) && patches[1].expires_at, 'срок всё равно сдвинут')
    }
  }

  const renewNoDays = await authed('/api/renew', { id: 'x' })
  assert.strictEqual(renewNoDays.status, 400, 'продление без числа дней — отказ')

  // Точка: одна кнопка продлевает все кассы магазина до ОДНОЙ даты — от самой
  // поздней из них, чтобы ни одна не потеряла оплаченные дни. Сумма в истории
  // одна: иначе сводка посчитала бы оплату точки дважды.
  {
    const real = global.fetch
    const later = new Date(Date.now() + 40 * 86400000).toISOString()
    const sooner = new Date(Date.now() + 10 * 86400000).toISOString()
    let patched = null, journal = null
    global.fetch = async (url, init) => {
      const u = String(url)
      if (u.includes('license_renewals')) { journal = JSON.parse(init.body); return new Response(null, { status: 201 }) }
      if (init?.method === 'PATCH') { patched = { url: u, body: JSON.parse(init.body) }; return new Response(null, { status: 204 }) }
      return new Response(JSON.stringify([
        { id: 'k1', customer: 'Улжан 1', expires_at: later },
        { id: 'k2', customer: 'Улжан 2', expires_at: sooner },
      ]), { status: 200 })
    }
    const r = await authed('/api/points/renew', { point_id: 'p1', days: 30, amount: 10000 })
    global.fetch = real
    assert.strictEqual(r.status, 200)
    const out = await r.json()
    const expect = new Date(new Date(later).getTime() + 30 * 86400000).toISOString()
    assert.strictEqual(out.expires_at, expect, 'продление от самой поздней даты точки')
    assert.strictEqual(out.count, 2)
    assert.ok(patched.url.includes('point_id=eq.p1'), 'сдвигаются все кассы точки одним запросом')
    assert.strictEqual(patched.body.expires_at, expect)
    assert.strictEqual(patched.body.paid_claim_at, null, 'продление точки снимает «оплатил» у всех её касс')
    assert.strictEqual(journal.length, 2, 'в истории — у каждой кассы')
    assert.deepStrictEqual(journal.map(j => j.amount), [10000, null], 'сумма — один раз')
    assert.ok(journal[1].days >= 59, 'отстававшая касса дотянута до общей даты')
  }
  {
    const real = global.fetch
    global.fetch = async () => new Response('[]', { status: 200 })
    const empty = await authed('/api/points/renew', { point_id: 'p1', days: 30 })
    global.fetch = real
    assert.strictEqual(empty.status, 404, 'точка без касс — отказ, а не тихий успех')
  }
  assert.strictEqual((await authed('/api/points/renew', { point_id: 'p1' })).status, 400, 'без дней — отказ')

  // Касса, добавленная в точку, сразу получает срок точки (самый поздний
  // среди касс точки) — с записью в историю. Срок позже точки не урезается.
  for (const [mine, expectAligned, label] of [
    [new Date(Date.now() + 5 * 86400000).toISOString(), true, 'отстающая касса дотянута до срока точки'],
    [new Date(Date.now() + 90 * 86400000).toISOString(), false, 'срок позже точки — оплаченные дни не урезаются'],
    [null, false, 'бессрочная касса не получает срок'],
  ]) {
    const real = global.fetch
    const pointDate = new Date(Date.now() + 40 * 86400000).toISOString()
    let patched = null, journal = null
    global.fetch = async (url, init) => {
      const u = String(url)
      if (u.includes('license_renewals')) { journal = JSON.parse(init.body); return new Response(null, { status: 201 }) }
      if (init?.method === 'PATCH') { patched = JSON.parse(init.body); return new Response(null, { status: 204 }) }
      if (u.includes('id=eq.k3')) return new Response(JSON.stringify([{ id: 'k3', expires_at: mine }]), { status: 200 })
      return new Response(JSON.stringify([{ expires_at: pointDate }, { expires_at: new Date(Date.now() + 10 * 86400000).toISOString() }]), { status: 200 })
    }
    const r = await authed('/api/points/assign', { license_id: 'k3', point_id: 'p1' })
    global.fetch = real
    assert.strictEqual(r.status, 200)
    const out = await r.json()
    assert.strictEqual(patched.point_id, 'p1')
    if (expectAligned) {
      assert.strictEqual(patched.expires_at, pointDate, label)
      assert.deepStrictEqual(out.aligned, { from: mine, to: pointDate })
      assert.strictEqual(journal.amount, null, 'выравнивание — без суммы')
    } else {
      assert.ok(!('expires_at' in patched), label)
      assert.strictEqual(out.aligned, null)
      assert.strictEqual(journal, null)
    }
  }
  assert.strictEqual(pointExpiresAt([]), null)
  assert.strictEqual(pointExpiresAt([{ expires_at: null }]), null, 'бессрочные — без срока')
  assert.strictEqual((await authed('/api/points/save', { name: '  ' })).status, 400, 'точка без названия — отказ')

  // Восстановление облачной копии: разрешение ограничено по времени (не
  // дольше 3 суток), и каждое действие с ключом пишется в журнал.
  {
    const real = global.fetch
    const writes = []
    global.fetch = async (url, init) => {
      const u = String(url)
      if (init?.method === 'PATCH' || init?.method === 'POST') writes.push({ u, body: JSON.parse(init.body) })
      if (u.includes('venue_keys')) return new Response(JSON.stringify([{ venue_id: 'XUTD', venue_key: 'k'.repeat(20), updated_at: '2026-11-24' }]), { status: 200 })
      return new Response(init?.method ? null : '[]', { status: init?.method ? 204 : 200 })
    }
    const a = await authed('/api/keys/allow', { license_id: 'L1', hours: 500 })
    assert.strictEqual(a.status, 200)
    const until = new Date((await a.json()).restore_until).getTime()
    assert.ok(until - Date.now() <= 72 * 3600000 + 5000, 'не дольше трёх суток')
    assert.ok(writes.some(w => w.u.includes('licenses?id=eq.L1') && w.body.restore_until), 'срок разрешения записан у лицензии')
    assert.ok(writes.some(w => w.u.includes('key_audit') && w.body.action === 'allow'), 'разрешение — в журнале')
    const rv = await authed('/api/keys/reveal', { license_id: 'L1' })
    const body = await rv.json()
    global.fetch = real
    assert.strictEqual(body.keys[0].venue_id, 'XUTD')
    assert.ok(writes.some(w => w.u.includes('key_audit') && w.body.action === 'reveal'), 'просмотр ключа — в журнале')
  }
  assert.strictEqual((await authed('/api/keys/allow', {})).status, 400, 'без лицензии — отказ')

  // Смена компьютера: отвязка — отдельной кнопкой и с записью в журнал;
  // через обычное редактирование привязку по-прежнему не поменять.
  {
    const real = global.fetch
    const writes = []
    global.fetch = async (url, init) => { writes.push({ u: String(url), m: init?.method, body: init?.body ? JSON.parse(init.body) : null }); return new Response(null, { status: 204 }) }
    const r = await authed('/api/license/unbind', { id: 'L1' })
    global.fetch = real
    assert.strictEqual(r.status, 200)
    assert.ok(writes.some(w => w.m === 'PATCH' && w.u.includes('licenses?id=eq.L1') && w.body.machine_id === null), 'привязка снята')
    assert.ok(writes.some(w => w.u.includes('key_audit') && w.body.action === 'unbind'), 'отвязка — в журнале')
  }
  {
    const real = global.fetch
    let inserted = null
    global.fetch = async (url, init) => {
      const u = String(url)
      if (u.includes('venue_keys?license_id=eq.OLD')) return new Response(JSON.stringify([{ venue_id: 'XUTD', venue_key: 'k'.repeat(20) }]), { status: 200 })
      if (u.includes('venue_keys?on_conflict')) { inserted = JSON.parse(init.body); return new Response(null, { status: 201 }) }
      return new Response(null, { status: 201 })
    }
    const r = await authed('/api/keys/copy', { from_id: 'OLD', to_id: 'NEW' })
    global.fetch = real
    assert.strictEqual(r.status, 200)
    assert.deepStrictEqual(inserted.map(k => [k.license_id, k.venue_id]), [['NEW', 'XUTD']], 'ключ старой лицензии — у новой')
  }
  assert.strictEqual((await authed('/api/keys/copy', { from_id: 'A', to_id: 'A' })).status, 400, 'сама в себя — отказ')

  // Колонки contact/hidden добавляются отдельными ALTER. Пока их нет, Supabase
  // отвечает «PGRST204 column ... does not exist» — владельцу это не говорит
  // ничего. Подменяем fetch и проверяем, что наружу уходит инструкция.
  {
    const real = global.fetch
    global.fetch = async () => new Response(
      JSON.stringify({ code: 'PGRST204', message: "Column 'hidden' of relation 'licenses' does not exist" }),
      { status: 400 })
    const r = await authed('/api/edit', { id: 'x', hidden: true })
    global.fetch = real
    assert.strictEqual(r.status, 502)
    const d = await r.json()
    assert.ok(d.error.includes('нет колонки'), 'ошибка объясняет, ЧЕГО не хватает: ' + d.error)
    assert.ok(d.error.includes('schema.sql'), 'и говорит, что именно выполнить')
    assert.ok(!d.error.includes('PGRST204'), 'сырой код Supabase наружу не уходит')
  }

  // Бейдж в меню спрашивает только число. Если сюда вернётся полный список,
  // каждое открытие панели снова начнёт тянуть фотографии накладных.
  {
    const real = global.fetch
    let asked = ''
    global.fetch = async (url) => {
      asked = String(url)
      return new Response('[]', { status: 200, headers: { 'content-range': '0-0/7' } })
    }
    const r = await authed('/api/invoices/pending', { countOnly: true })
    global.fetch = real
    assert.strictEqual((await r.json()).total, 7, 'счётчик отдаётся')
    assert.ok(asked.includes('select=id'), 'фото не запрашиваются: ' + asked)
    assert.ok(asked.includes('limit=1'), 'строки не тянутся: ' + asked)
  }

  // Каталог — самая большая таблица во всём хозяйстве. Точный подсчёт по ней
  // это полный проход на каждую букву в поиске: запрос повисал в «Pending».
  {
    const real = global.fetch
    let prefer = ''
    global.fetch = async (url, init) => {
      prefer = init?.headers?.Prefer || ''
      return new Response('[]', { status: 200, headers: { 'content-range': '0-0/12345' } })
    }
    const r = await authed('/api/catalog/list', { q: '', page: 0 })
    global.fetch = real
    assert.strictEqual(r.status, 200)
    assert.strictEqual(prefer, 'count=estimated', 'каталог считается оценкой, а не полным проходом')
  }

  // Страницы очереди: без offset хвост очереди был недостижим — видны только
  // 200 самых свежих карточек, а разобрать их можно было только сверху.
  {
    const real = global.fetch
    let url = ''
    global.fetch = async (u) => { url = String(u); return new Response('[]', { status: 200, headers: { 'content-range': '0-0/500' } }) }
    await authed('/api/catalog/pending', { page: 2 })
    global.fetch = real
    assert.ok(url.includes('offset=400'), 'вторая страница очереди берётся со смещением')
  }

  // Фильтр внутренних кодов «2…» — ровно EAN-13, а не «всё, что начинается с 2»:
  // иначе под нож попадали бы восьмизначные заводские коды.
  {
    const real = global.fetch
    let url = ''
    global.fetch = async (u) => { url = String(u); return new Response('[]', { status: 200, headers: { 'content-range': '0-0/1' } }) }
    await authed('/api/catalog/pending', { internalOnly: true })
    global.fetch = real
    assert.ok(decodeURIComponent(url).includes('barcode=match.^2[0-9]{12}$'), 'фильтр внутренних кодов')
  }

  // Отмена одобрения возвращает карточку в очередь — без venue_id непонятно,
  // чью строку возвращать, значит запрос обязан отсекаться до базы.
  const unapNoKey = await authed('/api/catalog/unapprove', { barcode: '123' })
  assert.strictEqual(unapNoKey.status, 400, 'отмена одобрения без venue_id — отказ')

  // Отмена отклонения возвращает строку ИМЕННО в очередь: если бы upsert
  // молча ставил approved, отменённое отклонение втащило бы карточку в каталог.
  {
    const real = global.fetch
    let body = null
    global.fetch = async (u, init) => { body = JSON.parse(init.body); return new Response('[{}]', { status: 200 }) }
    await authed('/api/catalog/upsert', { venue_id: 'v1', barcode: '123', name: 'Товар', status: 'pending' })
    global.fetch = real
    assert.strictEqual(body.status, 'pending', 'статус pending доходит до базы')
  }
  {
    const real = global.fetch
    let body = null
    global.fetch = async (u, init) => { body = JSON.parse(init.body); return new Response('[{}]', { status: 200 }) }
    await authed('/api/catalog/upsert', { venue_id: 'v1', barcode: '123', name: 'Товар', status: 'что угодно' })
    global.fetch = real
    assert.strictEqual(body.status, 'approved', 'посторонний статус не проходит')
  }

  // Сортировка «сначала нетронутые» — правленое только что уезжает в хвост.
  {
    const real = global.fetch
    let url = ''
    global.fetch = async (u) => { url = String(u); return new Response('[]', { status: 200, headers: { 'content-range': '0-0/9' } }) }
    await authed('/api/catalog/list', { q: '', page: 0, sort: 'stale' })
    global.fetch = real
    assert.ok(url.includes('order=updated_at.asc'), 'нетронутые идут первыми')
  }

  // Переименование категории — массовая правка справочника: пустое имя-источник
  // задело бы всё подряд, а «переименовать в себя» просто гоняло бы базу впустую.
  const renNoFrom = await authed('/api/catalog/renameCategory', { to: 'Напитки' })
  assert.strictEqual(renNoFrom.status, 400, 'переименование без исходной категории — отказ')

  const renSame = await authed('/api/catalog/renameCategory', { from: 'Напитки', to: ' Напитки ' })
  assert.strictEqual(renSame.status, 400, 'имя не изменилось — отказ')

  // Пустое «во что» = очистить категорию: в базу уходит null, а не пустая
  // строка, иначе в списке появилась бы категория с именем «».
  {
    const real = global.fetch
    let body = null, url = ''
    global.fetch = async (u, init) => { url = String(u); body = JSON.parse(init.body); return new Response('', { status: 204 }) }
    await authed('/api/catalog/renameCategory', { from: 'Напитки', to: '  ' })
    global.fetch = real
    assert.strictEqual(body.category, null, 'очистка пишет null')
    assert.ok(decodeURIComponent(url).includes('category=eq.Напитки'), 'правим только эту категорию')
  }

  const bulkDelEmpty = await authed('/api/catalog/bulkDelete', { barcodes: [] })
  assert.strictEqual(bulkDelEmpty.status, 400, 'массовое удаление без выбора — отказ')

  const bulkDelMany = await authed('/api/catalog/bulkDelete', { barcodes: Array.from({ length: 501 }, (_, i) => String(i)) })
  assert.strictEqual(bulkDelMany.status, 400, 'больше 500 штрихкодов за раз — отказ')

  // Подсказка категорий: дубли и регистр схлопываются на сервере, иначе в
  // выпадающем списке было бы по три «Напитки» подряд.
  {
    const real = global.fetch
    global.fetch = async () => new Response(JSON.stringify(
      [{ category: 'Напитки' }, { category: ' Напитки ' }, { category: null }, { category: 'Бакалея' }]),
      { status: 200 })
    const r = await authed('/api/catalog/categories')
    global.fetch = real
    assert.deepStrictEqual((await r.json()).rows, ['Бакалея', 'Напитки'], 'категории без дублей и по алфавиту')
  }

  // /api/cloud опрашивает сами облачные функции — подменяем fetch, чтобы тест
  // не ходил в сеть и чтобы проверить РАЗБОР всех вариантов ответа.
  const realFetch = global.fetch
  let blink = 1
  global.fetch = async (url) => {
    const u = String(url)
    if (u.endsWith('/functions/v1/backup-url') && blink-- > 0) throw new Error('сеть моргнула')
    if (u.endsWith('/functions/v1/trial')) return new Response('{"error":"not found"}', { status: 404 })
    if (u.endsWith('/functions/v1/status')) return new Response('старый ответ без версии', { status: 200 })
    if (u.endsWith('/functions/v1/activate')) {
      return new Response(JSON.stringify({ version: '1', table_licenses: 'ok', signing_key: 'missing' }), { status: 200 })
    }
    if (u.endsWith('/functions/v1/pay-claim')) {
      return new Response(JSON.stringify({ version: '1', table_licenses: 'ok', paid_claim_column: 'missing' }), { status: 200 })
    }
    if (u.endsWith('/functions/v1/claude-usage')) {
      return new Response(JSON.stringify({ version: '1', admin_key: 'missing', sql: 'ok' }), { status: 200 })
    }
    return new Response(JSON.stringify({ version: '1' }), { status: 200 })
  }
  const cloud = await authed('/api/cloud')
  global.fetch = realFetch

  assert.strictEqual(cloud.status, 200, '/api/cloud should answer 200')
  const cl = await cloud.json()
  assert.strictEqual(cl.rows.length, 15, 'опрашиваются все функции, от которых зависят клиенты')
  assert.strictEqual(cl.rows.find(r => r.name === 'backup-url').ok, true, 'секундный сбой — спросили второй раз, тревоги нет')
  const byName = Object.fromEntries(cl.rows.map(r => [r.name, r]))
  assert.strictEqual(byName.trial.verdict, 'не выложена', '404 should read as "not deployed"')
  assert.strictEqual(byName.status.verdict, 'старая версия — выложите заново', 'answer without a version should read as stale')
  assert.strictEqual(byName.claim.ok, true, 'a versioned healthy answer should read as working')
  assert.strictEqual(byName.activate.ok, false, 'missing signing key should mark activate as broken')
  assert.ok(byName.activate.verdict.includes('LICENSE_PRIVATE_KEY'), 'activate verdict should name the missing key')
  assert.strictEqual(byName['pay-claim'].ok, false, 'без колонки paid_claim_at «Я оплатил» не работает')
  assert.ok(byName['pay-claim'].verdict.includes('paid_claim_at'), 'и вердикт называет колонку')
  assert.strictEqual(byName['claude-usage'].ok, false, 'без админского ключа расход Claude не посчитать')
  assert.ok(byName['claude-usage'].verdict.includes('ANTHROPIC_ADMIN_KEY'), 'и вердикт называет секрет')

  console.log('серверные маршруты: OK')
}

// ── Деньги: одно продление — один раз ─────────────────────────────────
// Настоящий воркер на маленькой базе в памяти, которая понимает условия eq /
// lt / gte / in / not.is.true / is.null — те, на которых держится защита.
async function testMoneyOnce() {
  const tmp = path.join(os.tmpdir(), 'imag_panel_money_test_' + Date.now() + '.mjs')
  fs.copyFileSync(WORKER_PATH, tmp)
  let worker
  try { worker = (await import(pathToFileURL(tmp).href)).default } finally { fs.unlinkSync(tmp) }
  const D = 86400000, at = (d) => new Date(Date.now() + d * D).toISOString()
  let db, journalFails = false, blip = 0
  const fits = (row, [k, cond]) => {
    if (['select', 'order', 'limit'].includes(k)) return true
    const v = row[k] ?? null, arg = cond.slice(cond.indexOf('.') + 1), t = (x) => (/^\d{4}-/.test(x) ? +new Date(x) : x)
    if (cond === 'is.null') return v === null
    if (cond === 'not.is.true') return v !== true
    if (cond.startsWith('in.')) return arg.slice(1, -1).split(',').map(x => x.replace(/"/g, '')).includes(String(v))
    if (v === null) return false
    if (cond.startsWith('eq.')) return t(String(v)) === t(arg)
    if (cond.startsWith('neq.')) return String(v) !== arg
    if (cond.startsWith('lt.')) return t(v) < t(arg)
    if (cond.startsWith('gte.')) return t(v) >= t(arg)
    throw new Error('условие ' + cond)
  }
  const real = global.fetch
  global.fetch = async (url, init = {}) => {
    const u = new URL(url), name = u.pathname.split('/').pop(), rows = db[name] || (db[name] = [])
    const hit = rows.filter(r => [...u.searchParams].every(p => fits(r, p)))
    if (init.method === 'POST') {
      if (name === 'license_renewals' && journalFails) return new Response('{}', { status: 500 })
      const stamp = at(0)
    const add = [].concat(JSON.parse(init.body)).map((r, i) => ({ id: 'N' + (rows.length + i + 1), created_at: stamp, ...r }))
      rows.push(...add)
      return new Response(JSON.stringify(add), { status: 201 })
    }
    if (init.method === 'DELETE') { db[name] = rows.filter(r => !hit.includes(r)); return new Response(null, { status: 204 }) }
    if (init.method === 'PATCH') { hit.forEach(r => Object.assign(r, JSON.parse(init.body))); return new Response(JSON.stringify(hit), { status: 200 }) }
    if (name === 'licenses' && blip-- > 0) return new Response('{}', { status: 503 })
    return new Response(JSON.stringify(hit), { status: 200 })
  }
  const call = async (p, body) => {
    const r = await worker.fetch(new Request('https://x.test/api/' + p, { method: 'POST', headers: { 'x-panel-key': 'secret' }, body: JSON.stringify(body || {}) }),
      { PANEL_PASSWORD: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k', MONITOR_SUPABASE_URL: 'https://mon.test', MONITOR_SUPABASE_SERVICE_ROLE_KEY: 'k' })
    return { status: r.status, ...(await r.json()) }
  }
  const left = (id) => Math.round((new Date(db.licenses.find(l => l.id === id).expires_at) - Date.now()) / D)
  try {
    // Ответ потерялся — нажали второй раз с тем же увиденным сроком
    const seen = at(2)
    db = { licenses: [{ id: 'A', customer: 'Кафе', expires_at: seen, revoked: false }] }
    assert.strictEqual((await call('renew', { id: 'A', days: 30, amount: 8000, seen })).status, 200)
    const again = await call('renew', { id: 'A', days: 30, amount: 8000, seen })
    assert.ok(again.status === 200 && again.already, 'повтор — тот же успех, а не второе продление')
    assert.strictEqual(again.expires_at, db.licenses[0].expires_at)
    assert.strictEqual(left('A'), 32, 'срок сдвинут один раз')
    assert.strictEqual(db.license_renewals.length, 1, 'оплата одна')
    // Оборвалось между сроком и оплатой — повтор дописывает оплату, срок не трогает
    db.license_renewals = []
    const fix = await call('renew', { id: 'A', days: 30, amount: 8000, seen })
    assert.ok(fix.status === 200 && left('A') === 32 && db.license_renewals.length === 1 && db.license_renewals[0].amount === 8000)
    // Срок изменил кто-то другой — говорим об этом и ничего не делаем
    const other = await call('renew', { id: 'A', days: 90, amount: 8000, seen })
    assert.ok(other.status === 409 && other.code === 'moved' && other.expires_at === db.licenses[0].expires_at && left('A') === 32)
    // Следующий месяц: срок увидели новый — продлеваем как обычно
    assert.strictEqual((await call('renew', { id: 'A', days: 30, amount: 8000, seen: db.licenses[0].expires_at })).status, 200)
    assert.strictEqual(left('A'), 62)

    // Два устройства разом: увидели одно и то же, сервер прочитал одно и то же
    db = { licenses: [{ id: 'A', customer: 'Кафе', expires_at: seen, revoked: false }] }
    const both = await Promise.all([1, 2].map(() => call('renew', { id: 'A', days: 30, amount: 8000, seen })))
    assert.deepStrictEqual(both.map(r => r.status).sort(), [200, 409], 'проходит одно')
    assert.strictEqual(db.license_renewals.length, 1)

    // Оплата не записалась — срок сдвинут, но об этом сказано
    journalFails = true
    const w = await call('renew', { id: 'A', days: 30, amount: 8000 })
    assert.ok(w.status === 200 && /не записалась/.test(w.warning), 'молчаливой потери оплаты нет')
    journalFails = false

    // Точка: бессрочную и отозванную не трогаем, деньги — на видимой кассе
    const p = { point_id: 'P', revoked: false, hidden: false }
    db = { licenses: [
      { ...p, id: 'h', customer: 'Скрытая', hidden: true, expires_at: at(1) },
      { ...p, id: 'a', customer: 'Касса', expires_at: seen },
      { ...p, id: 'f', customer: 'Бессрочная', expires_at: null },
      { ...p, id: 'r', customer: 'Отозванная', revoked: true, expires_at: at(200) },
    ] }
    const pt = await call('points/renew', { point_id: 'P', days: 30, amount: 16000, seen })
    assert.strictEqual(pt.status, 200)
    assert.strictEqual(pt.count, 2)
    assert.deepStrictEqual([left('h'), left('a'), left('r')], [32, 32, 200], 'срок отозванной никому не достался')
    assert.strictEqual(db.licenses[2].expires_at, null, 'бессрочная осталась бессрочной')
    assert.strictEqual(db.licenses[3].revoked, true, 'отозванная не ожила')
    assert.deepStrictEqual(db.license_renewals.filter(r => r.amount).map(r => [r.license_id, r.amount]), [['a', 16000]], 'сумма — на видимой кассе')
    assert.ok((await call('points/renew', { point_id: 'P', days: 30, amount: 16000, seen })).already, 'повтор по точке — тот же успех')
    assert.ok(left('a') === 32 && db.license_renewals.length === 2)
    db.license_renewals = []
    await call('points/renew', { point_id: 'P', days: 30, amount: 16000, seen })
    assert.deepStrictEqual(db.license_renewals.filter(r => r.amount).map(r => [r.license_id, r.amount]), [['a', 16000]], 'и дописывает оплату')

    // Отмена последнего продления: срок назад, оплаты нет; повтор безвреден
    db = { licenses: [{ id: 'A', customer: 'Кафе', expires_at: seen, revoked: false }] }
    await call('renew', { id: 'A', days: 365, amount: 8000, seen })
    const rid = db.license_renewals[0].id = 1
    assert.strictEqual((await call('renew/undo', { id: 'A', renewal_id: rid })).status, 200)
    assert.ok(left('A') === 2 && db.license_renewals.length === 0, 'срок и оплата вернулись')
    assert.ok((await call('renew/undo', { id: 'A', renewal_id: rid })).already)
    // После оплаты срок уже меняли — не трогаем
    db.license_renewals = [{ id: 2, license_id: 'A', from_expires: at(-5), to_expires: at(25), created_at: at(0) }]
    assert.strictEqual((await call('renew/undo', { id: 'A', renewal_id: 2 })).status, 409)
    assert.ok(left('A') === 2 && db.license_renewals.length === 1)
    // Точка откатывается целиком: у строк одной вставки одно время
    const when = at(0), to = at(40)
    db = { licenses: [{ id: 'a', customer: '1', expires_at: to }, { id: 'b', customer: '2', expires_at: to }],
      license_renewals: [{ id: 3, license_id: 'a', amount: 16000, from_expires: at(10), to_expires: to, created_at: when }, { id: 4, license_id: 'b', from_expires: at(3), to_expires: to, created_at: when }] }
    assert.strictEqual((await call('renew/undo', { id: 'b', renewal_id: 4 })).count, 2)
    assert.ok(left('a') === 10 && left('b') === 3 && db.license_renewals.length === 0)

    // Выпуск: повтор без кода компьютера переспрашивает, вторая касса — можно
    db = { licenses: [] }
    const one = await call('issue', { customer: 'Кафе', days: 30, price: 8000, paid: true })
    assert.strictEqual(one.status, 200)
    assert.strictEqual(db.license_renewals[0].amount, 8000, 'первая оплата записана')
    const twin = await call('issue', { customer: 'Кафе', days: 30, price: 8000 })
    assert.ok(twin.status === 409 && twin.code === 'recent' && twin.id === one.id, 'повтор — вопрос с кодом первой')
    assert.strictEqual((await call('issue', { customer: 'Кафе', days: 30, price: 8000, force: true })).status, 200)
    assert.strictEqual(db.licenses.length, 2)
    assert.strictEqual(db.license_renewals.length, 1, 'без «оплата получена» оплаты нет')

    // Заявка: повтор — тот же успех; одобренная решения больше не ждёт
    db = { licenses: [], activation_requests: [{ machine_id: 'PC-1', shop: 'Лавка', status: 'new', license_id: null }, { machine_id: 'PC-2', shop: 'Кафе', status: 'new', license_id: null }] }
    const ok1 = await call('requests/approve', { machine_id: 'PC-1', customer: 'Лавка', days: 30, price: 8000 })
    const ok2 = await call('requests/approve', { machine_id: 'PC-1', customer: 'Лавка', days: 30, price: 8000 })
    assert.ok(ok2.status === 200 && ok2.id === ok1.id && db.licenses.length === 1, 'вторая лицензия не выходит')
    const list = await call('requests/list')
    assert.deepStrictEqual(list.rows.map(r => r.issued || null), [ok1.id, null])
    assert.strictEqual(list.total, 1)
    assert.strictEqual((await call('requests/list', { countOnly: true })).total, 1, 'значок и список согласны')

    // Прежняя лицензия этого компьютера истекла — заявка не «одобрена», ей нужно продление
    db.licenses = [{ id: 'OLD', machine_id: 'PC-2', expires_at: at(-9), revoked: false }]
    const back = await call('requests/list')
    assert.ok(back.total === 2 && back.rows[1].lapsed.id === 'OLD' && !back.rows[1].issued)

    // Секундный сбой базы не прячет «Я оплатил»
    db = { licenses: [{ id: 'A', customer: 'Кафе', expires_at: seen, paid_claim_at: at(0) }], usage_daily: [{ subject: 'A', day: kzDay(0), receipts: 3 }, { subject: 'A', day: kzDay(-6), receipts: 4 }, { subject: 'A', day: kzDay(-7), receipts: 100 }] }
    blip = 1
    const cl = await call('clients')
    assert.strictEqual(cl.status, 200)
    assert.deepStrictEqual(cl.missingCols, [])
    assert.ok(cl.licenses[0].paid_claim_at)
    assert.strictEqual(cl.licenses[0].receipts7, 7, 'неделя — семь дней, а не восемь')
    assert.ok(!('revenue7' in cl.licenses[0]), 'выручка в панель не уходит')
    assert.ok(!('copy' in cl.licenses[0]), 'ключ не сдан — про копию молчим')
    // Дата копии — самая свежая из нового и старого хранилища
    db.venue_keys = [{ license_id: 'A', venue_id: 'V1', updated_at: at(-9) }]
    db.mon_backup_files = []
    db.mon_backups = [{ venue_id: 'V1', created_at: at(-15), size_bytes: 1000 }]
    assert.ok(Math.round((Date.now() - new Date((await call('clients')).licenses[0].copy.at)) / D) === 15)
    db.mon_backup_files = [{ venue_id: 'V1', created_at: at(-1), size_bytes: 5e6 }]
    assert.strictEqual((await call('clients')).licenses[0].copy.size, 5e6)
    db.mon_backup_files = db.mon_backups = []
    assert.strictEqual((await call('clients')).licenses[0].copy, null, 'ключ есть, копии нет')
    // Чья накладная
    db.mon_ai_invoices = [{ id: 1, venue_id: 'V1', items: [], reviewed_at: null }, { id: 2, venue_id: 'V9', items: [], reviewed_at: null }]
    assert.deepStrictEqual((await call('invoices/pending')).rows.map(r => r.shop), ['Кафе', null])
  } finally { global.fetch = real }
  console.log('деньги один раз, точка, первая оплата, заявки: OK')
}

// ── Отрисовка вкладок ─────────────────────────────────────────────────
// Сборка молча пропускает ошибки, которые случаются только при отрисовке. Так
// уже вышло: обращение к переменной до её объявления роняло «Заявки»,
// «Каталог», «Накладные» и «Облако» целиком — на сводке то же выражение
// обрывалось раньше по `||`, поэтому поломки не было видно вовсе.
//
// Рисуем каждую вкладку на сервере: сеть при этом не нужна (эффекты в SSR не
// выполняются), достаточно, чтобы отрисовка не бросила исключение.
async function testViewsRender() {
  const esbuild = await import('esbuild')
  // Собираем рядом с исходниками, а не в /tmp: оттуда node не находит react.
  const out = path.join(__dirname, '.app-render-test.mjs')
  await esbuild.build({
    entryPoints: [path.join(__dirname, 'src', 'App.jsx')],
    bundle: true, format: 'esm', jsx: 'automatic', outfile: out,
    external: ['react', 'react/jsx-runtime', 'react-dom'], loader: { '.css': 'empty' },
  })

  // Панель написана для браузера: пароль лежит в localStorage, вкладка — в
  // адресе. В node этих объектов нет, подставляем самое необходимое.
  globalThis.localStorage = {
    store: { panel_pw: 'x' },
    getItem(k) { return this.store[k] ?? null },
    setItem(k, v) { this.store[k] = String(v) },
    removeItem(k) { delete this.store[k] },
  }
  const { renderToString } = await import('react-dom/server')
  const React = await import('react')
  const { default: App, goodsBadge } = await import(pathToFileURL(out).href)
  fs.unlinkSync(out)

  // Значок «Товаров» — только пришедшее: остаток «Названий» и «Проверки» его не
  // зажигает, иначе при нуле новых висело 99+ и значок перестали замечать.
  assert.strictEqual(goodsBadge({ aliases: 956, review: 1200 }), 0, 'названия и проверка значок не зажигают')
  assert.strictEqual(goodsBadge({ catalog: 2, invoices: 1, techcards: 3, aliases: 956, review: 40 }), 6,
    'новые карточки + накладные + техкарты')

  for (const view of ['summary', 'clients', 'trials', 'requests', 'catalog', 'review', 'aliases', 'invoices', 'techcards', 'pay', 'clients/A1']) {
    globalThis.location = { hash: '#/' + view, href: 'https://x.test/#/' + view }
    const html = renderToString(React.createElement(App))
    assert.ok(html.includes('iMag'), `вкладка «${view}» отрисовалась`)
    // Нижняя панель мест — единственная навигация на телефоне: бокового меню
    // там больше нет, и если она пропадёт, переключаться станет нечем.
    assert.ok(html.includes('tabbar') && html.includes('Товары'),
      `на вкладке «${view}» есть нижняя панель мест`)
  }
  // Список клиентов: выручки нет, порядок по сроку, просроченные сверху, беда —
  // словами. Форма лицензии: бессрочных больше не выдаём.
  const out2 = path.join(__dirname, '.clients-render-test.mjs')
  await esbuild.build({
    stdin: { contents: "export { default as Clients } from './Clients.jsx'\nexport { default as LicenseForm } from './LicenseForm.jsx'", resolveDir: path.join(__dirname, 'src', 'views') },
    bundle: true, format: 'esm', jsx: 'automatic', outfile: out2,
    external: ['react', 'react/jsx-runtime', 'react-dom'], loader: { '.css': 'empty' },
  })
  const { Clients, LicenseForm } = await import(pathToFileURL(out2).href)
  fs.unlinkSync(out2)
  const at = (d) => new Date(Date.now() + d * 86400000).toISOString()
  const li = (id, d, x) => ({ id, subject: id, customer: 'К-' + id, machine_id: 'M', expires_at: d == null ? null : at(d), telemetry: true, revenue7: 777777, last_sale_at: at(0), last_seen_at: at(0), ...x })
  for (const narrow of [true, false]) {
    const list = renderToString(React.createElement(Clients, { narrow, filter: 'all', setFilter() {}, ui: { q: '', city: '', sort: null, open: [] }, setUi() {}, cities: [], onOpen() {},
      data: { points: [], trials: [], licenses: [li('позже', 20), li('бессрочная', null), li('ушла', -60), li('просрочена', -3), li('молчит', 9, { last_sale_at: at(-5.5) }), li('скоро', 1)] } })).replace(/<!-- -->/g, '')
    assert.ok(!/777|ыручка/.test(list), 'выручки в списке нет')
    assert.deepStrictEqual([...list.matchAll(/К-([а-я]+)<\/div>/g)].map(m => m[1]), ['просрочена', 'скоро', 'молчит', 'позже', 'бессрочная', 'ушла'], 'по сроку, просроченные сверху, ушедшие в конце')
    assert.ok(list.includes('продаж нет 5 дн'), 'беда названа словами')
  }
  const lf = renderToString(React.createElement(LicenseForm, { verb: 'Выпустить', submit() {} }))
  assert.ok(!/ессрочн/.test(lf) && lf.includes('30 дн') && lf.includes('1 год') && lf.includes('Другой'), 'бессрочной в форме нет, другой срок — есть')
  console.log('отрисовка вкладок: OK')
}

// ── Один ПК — одна карточка ───────────────────────────────────────────
// Купивший клиент оставался и в пробных, и в платящих: касса после активации
// перестаёт слать /trial, и строка в trials замирает навсегда. Отсекаем её по
// machine_id лицензии — здесь проверяем, что отсекаем ровно ту, что нужно.
async function testTrialsMerge() {
  const tmp = path.join(os.tmpdir(), 'imag_panel_merge_test_' + Date.now() + '.mjs')
  fs.copyFileSync(WORKER_PATH, tmp)
  let worker
  try {
    const mod = await import(pathToFileURL(tmp).href)
    worker = mod.default
  } finally {
    fs.unlinkSync(tmp)
  }

  const rows = (url) => {
    if (url.includes('/rest/v1/licenses')) return [
      { id: 1, customer: 'Магазин у дома', machine_id: 'PC-КУПИЛ', expires_at: null, revoked: false },
      { id: 2, customer: 'Выдана, но не ставили', machine_id: null, expires_at: null, revoked: false },
    ]
    if (url.includes('/rest/v1/trials')) return [
      { machine_id: 'PC-КУПИЛ', status: 'trial' },      // тот же ПК — карточка уже есть в лицензиях
      { machine_id: 'PC-ПРОБУЕТ', status: 'trial' },    // честный триал
      { machine_id: '', status: 'trial' },              // мусорная строка без ПК
    ]
    // Название пробной берётся из заявки на активацию — в trials его нет.
    if (url.includes('/rest/v1/activation_requests')) return [{ machine_id: 'PC-ПРОБУЕТ', shop: 'Гулдер' }]
    return []
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => new Response(JSON.stringify(rows(String(url))), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  })
  let data
  try {
    const res = await worker.fetch(new Request('https://x.test/api/clients', {
      method: 'POST', headers: { 'x-panel-key': 'secret' }, body: '{}',
    }), { PANEL_PASSWORD: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k' })
    assert.strictEqual(res.status, 200, '/api/clients отвечает')
    data = await res.json()
  } finally {
    globalThis.fetch = realFetch
  }

  const machines = data.trials.map(t => t.machine_id)
  assert.ok(!machines.includes('PC-КУПИЛ'), 'купивший не двоится в пробных')
  assert.ok(machines.includes('PC-ПРОБУЕТ'), 'настоящий триал остался')
  assert.ok(machines.includes(''), 'лицензия без machine_id не прячет чужие триалы')
  assert.strictEqual(data.licenses.length, 2, 'лицензии не тронуты')
  assert.strictEqual(data.trials.find(t => t.machine_id === 'PC-ПРОБУЕТ').shop, 'Гулдер', 'у пробной — название из заявки')
  assert.strictEqual(data.trials.find(t => t.machine_id === '').shop, null, 'без заявки — без названия')
  console.log('склейка пробных с лицензиями: OK')
}

// Здоровье облака лицензий. Пустой секрет подписи однажды остановил кассы у
// клиентов, и заметили это они, а не вендор: снаружи это видно только через
// служебный ответ функции.
async function testHealthRoute() {
  const tmp = path.join(os.tmpdir(), 'imag_panel_health_test_' + Date.now() + '.mjs')
  fs.copyFileSync(WORKER_PATH, tmp)
  let worker
  try { worker = (await import(pathToFileURL(tmp).href)).default } finally { fs.unlinkSync(tmp) }
  const call = () => worker.fetch(new Request('https://x.test/api/health', {
    method: 'POST', headers: { 'x-panel-key': 'secret' }, body: '{}'
  }), { PANEL_PASSWORD: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k' })

  const real = global.fetch
  const asked = []
  global.fetch = async (url) => {
    const u = String(url)
    asked.push(u)
    if (u.includes('/functions/v1/status')) {
      return new Response(JSON.stringify({ ok: false, signing_key: 'missing', table_licenses: 'ok', version: '7' }), { status: 200 })
    }
    return new Response('[]', { status: 200 })
  }
  const d = await (await call()).json()
  global.fetch = real
  assert.ok(asked[0].includes('/functions/v1/status'), 'спрашиваем функцию лицензий: ' + asked[0])
  assert.strictEqual(d.signing_key, 'missing', 'состояние ключа подписи доезжает до панели')
  assert.strictEqual(d.ok, false)
  // Бейдж «Клиентов» убран (22.12.2026) — лицензии здесь больше не спрашиваем.
  assert.strictEqual(asked.length, 1, 'один запрос — только функция лицензий')

  const real2 = global.fetch
  global.fetch = async () => { throw new Error('нет связи') }
  const down = await (await call()).json()
  global.fetch = real2
  assert.strictEqual(down.ok, false, 'функция не ответила — это тоже «не в порядке»')
  assert.ok(down.error, 'и причина названа')

  console.log('здоровье облака лицензий: OK')
}

// Маршруты словаря написаний: их четыре, и половина принимает id/штрихкод —
// молча проглоченный мусор здесь означает привязку не к тому товару во всех
// магазинах сразу.
async function testAliasRoutes() {
  const tmp = path.join(os.tmpdir(), 'imag_panel_alias_test_' + Date.now() + '.mjs')
  fs.copyFileSync(WORKER_PATH, tmp)
  let worker
  try { worker = (await import(pathToFileURL(tmp).href)).default } finally { fs.unlinkSync(tmp) }

  const call = (p, body) => worker.fetch(new Request('https://x.test' + p, {
    method: 'POST', headers: { 'x-panel-key': 'secret' }, body: JSON.stringify(body || {})
  }), { PANEL_PASSWORD: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k',
       MONITOR_SUPABASE_URL: 'https://mon.test', MONITOR_SUPABASE_SERVICE_ROLE_KEY: 'mk' })

  assert.strictEqual((await call('/api/aliases/bind', { id: 1 })).status, 400, 'привязка без штрихкода — 400')
  assert.strictEqual((await call('/api/aliases/bind', { id: 1, barcode: '123' })).status, 400, 'короткий штрихкод — 400')
  assert.strictEqual((await call('/api/aliases/bind', { barcode: '4870071003189' })).status, 400, 'привязка без id — 400')
  assert.strictEqual((await call('/api/aliases/reject', {})).status, 400, 'отклонение без id — 400')
  assert.strictEqual((await call('/api/aliases/нет-такого', {})).status, 404, 'неизвестный маршрут словаря — 404')

  // Предложенный магазинами код надо показывать вместе с ТОВАРОМ, за которым
  // он стоит: иначе согласиться с чужой привязкой можно только вслепую.
  {
    const real = global.fetch
    let askedCatalog = ''
    global.fetch = async (url) => {
      const u = String(url)
      if (u.includes('mon_barcodes')) {
        askedCatalog = u
        return new Response(JSON.stringify([
          { barcode: '4870204391237', name: 'Пепси 0.5' },
          { barcode: '4870204391237', name: 'Pepsi 0,5 л' },
        ]), { status: 200 })
      }
      return new Response(JSON.stringify([
        { id: 1, raw_name_norm: 'пепси05', raw_name: 'Пепси 0.5', hits: 3, barcode: '4870204391237' },
      ]), { status: 200 })
    }
    const d = await (await call('/api/aliases/list', { status: 'pending' })).json()
    global.fetch = real
    assert.ok(askedCatalog.includes('status=eq.approved'), 'название берём из одобренного справочника')
    assert.deepStrictEqual(d.rows[0].code_names, ['Пепси 0.5', 'Pepsi 0,5 л'],
      'показываем ВСЕ названия под этим кодом — разнобой и есть повод не соглашаться')
  }

  const noSecrets = await worker.fetch(new Request('https://x.test/api/aliases/list', {
    method: 'POST', headers: { 'x-panel-key': 'secret' }, body: '{}'
  }), { PANEL_PASSWORD: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k' })
  assert.strictEqual(noSecrets.status, 500, 'без секретов облака — внятная ошибка, а не пустота')

  // Подсказка по слишком короткому запросу не идёт в базу вовсе
  const short = await call('/api/aliases/suggest', { q: 'ко' })
  assert.strictEqual(short.status, 200)
  assert.deepStrictEqual((await short.json()).rows, [], 'запрос короче трёх букв — пустой ответ без похода в базу')

  // Ключ таблицы — (venue_id, raw_name_norm): одно написание лежит СТРОКОЙ НА
  // КАЖДОЕ заведение. Решение вендора обязано уходить на все строки с этим
  // написанием, иначе одобренное всплывает в очереди снова у каждой точки.
  {
    const real = global.fetch
    let patched = ''
    global.fetch = async (url, init) => {
      if (init?.method === 'PATCH') { patched = String(url); return new Response(null, { status: 204 }) }
      return new Response(JSON.stringify([{ raw_name_norm: 'маккофи 3в1' }]), { status: 200 })
    }
    const r = await call('/api/aliases/bind', { id: 7, barcode: '4870204391234' })
    global.fetch = real
    assert.strictEqual(r.status, 200, 'привязка проходит')
    assert.ok(patched.includes('raw_name_norm=eq.'), 'решение уходит по написанию, а не по id: ' + patched)
    assert.ok(!patched.includes('id=eq.7'), 'одна строка из многих не патчится в одиночку')
    assert.ok(patched.includes('status=eq.pending'), 'уже разобранное чужим кодом не переписываем')
  }

  // Исправление ошибки: «Изменить код» и «Отвязать» правят УЖЕ разобранные
  // строки — без force они бы молча не нашли ни одной (фильтр pending).
  {
    const real = global.fetch
    let patched = '', body = null
    global.fetch = async (url, init) => {
      if (init?.method === 'PATCH') { patched = String(url); body = JSON.parse(init.body); return new Response(null, { status: 204 }) }
      return new Response(JSON.stringify([{ raw_name_norm: 'маккофи 3в1' }]), { status: 200 })
    }
    const r = await call('/api/aliases/bind', { id: 7, barcode: '4870204391234', force: true })
    assert.strictEqual(r.status, 200, 'замена кода проходит')
    assert.ok(!patched.includes('status=eq.pending'), 'с force правим и разобранные: ' + patched)

    const u = await call('/api/aliases/unbind', { id: 7 })
    global.fetch = real
    assert.strictEqual(u.status, 200, 'отвязка проходит')
    assert.strictEqual(body.status, 'pending', 'отвязанное возвращается в очередь')
    assert.strictEqual(body.barcode, null, 'код снимается — кассы тянут только строки с кодом')
    assert.ok(!patched.includes('status=eq.pending'), 'отвязка ищет строку без фильтра по статусу')
  }
  assert.strictEqual((await call('/api/aliases/unbind', {})).status, 400, 'отвязка без id — 400')

  // Написание берётся из базы по id, а не из тела запроса: подменённая норма
  // увела бы чужой товар на этот штрихкод во всех магазинах разом.
  {
    const real = global.fetch
    global.fetch = async () => new Response('[]', { status: 200 })
    const r = await call('/api/aliases/bind', { id: 999, barcode: '4870204391234', raw_name_norm: 'чужое' })
    global.fetch = real
    assert.strictEqual(r.status, 404, 'несуществующая строка — отказ, а не привязка по присланной норме')
  }

  // Очередь схлопывается по написанию, hits складываются: товар, который возят
  // все понемногу, иначе всегда уступал бы одной активной точке.
  const grouped = groupAliases([
    { id: 1, raw_name_norm: 'а', raw_name: 'А', hits: 2, supplier: null },
    { id: 2, raw_name_norm: 'б', raw_name: 'Б', hits: 5, supplier: 'Поставщик' },
    { id: 3, raw_name_norm: 'а', raw_name: 'А', hits: 4, supplier: 'Второй' },
  ])
  assert.strictEqual(grouped.length, 2, 'одно написание — одна карточка')
  assert.strictEqual(grouped[0].raw_name_norm, 'а', 'сверху то, что встречается чаще суммарно')
  assert.strictEqual(grouped[0].hits, 6, 'hits всех точек сложены')
  assert.strictEqual(grouped[0].venues, 2, 'видно, сколько точек ждут привязки')
  assert.strictEqual(grouped[0].supplier, 'Второй', 'поставщик подхвачен у той строки, где он есть')

  // Магазины сами привязывают коды сканером в приёмке и присылают их сюда.
  // Сошлись три независимые точки на одном коде — вендору остаётся согласиться.
  const trusted = groupAliases([
    { id: 1, raw_name_norm: 'к', raw_name: 'К', hits: 1, barcode: '4870000000011' },
    { id: 2, raw_name_norm: 'к', raw_name: 'К', hits: 1, barcode: '4870000000011' },
    { id: 3, raw_name_norm: 'к', raw_name: 'К', hits: 1, barcode: '4870000000011' },
  ])[0]
  assert.strictEqual(trusted.proposed, '4870000000011', 'код предложен самими магазинами')
  assert.strictEqual(trusted.proposed_venues, 3, 'посчитано, сколько точек за него')
  assert.strictEqual(trusted.trusted, true, 'три точки — бесспорно')

  const twoOnly = groupAliases([
    { id: 1, raw_name_norm: 'д', raw_name: 'Д', hits: 1, barcode: '4870000000022' },
    { id: 2, raw_name_norm: 'д', raw_name: 'Д', hits: 1, barcode: '4870000000022' },
  ])[0]
  assert.strictEqual(twoOnly.trusted, true, 'две точки — бесспорно, как у облачного автоодобрения')

  const oneOnly = groupAliases([
    { id: 1, raw_name_norm: 'о', raw_name: 'О', hits: 1, barcode: '4870000000022' },
  ])[0]
  assert.strictEqual(oneOnly.trusted, false, 'одна точка — ждёт вендора')
  assert.strictEqual(oneOnly.proposed, '4870000000022', 'но код уже подставлен')

  const internal = groupAliases([
    { id: 1, raw_name_norm: 'в', raw_name: 'В', hits: 1, barcode: '2000000000015' },
    { id: 2, raw_name_norm: 'в', raw_name: 'В', hits: 1, barcode: '2000000000015' },
  ])[0]
  assert.strictEqual(internal.trusted, false, 'внутренний код «2…» сам не одобряется')
  assert.strictEqual(internal.risky, true, 'и помечен для вендора')

  const box = groupAliases([
    { id: 1, raw_name_norm: 'я', raw_name: 'Я', hits: 1, barcode: '14870000000019' },
    { id: 2, raw_name_norm: 'я', raw_name: 'Я', hits: 1, barcode: '14870000000019' },
  ])[0]
  assert.strictEqual(box.trusted, false, '14 цифр — код коробки, сам не одобряется')

  const conflict = groupAliases([
    { id: 1, raw_name_norm: 'с', raw_name: 'С', hits: 1, barcode: '4870000000033' },
    { id: 2, raw_name_norm: 'с', raw_name: 'С', hits: 1, barcode: '4870000000033' },
    { id: 3, raw_name_norm: 'с', raw_name: 'С', hits: 1, barcode: '4870000000033' },
    { id: 4, raw_name_norm: 'с', raw_name: 'С', hits: 1, barcode: '4870000000044' },
  ])[0]
  assert.strictEqual(conflict.disputed, true, 'точки прислали разные коды — это спор');
  assert.strictEqual(conflict.trusted, false, 'спорное не одобряем автоматом даже при трёх точках')
  assert.deepStrictEqual(conflict.proposals.map(x => x.code), ['4870000000033', '4870000000044'], 'спорной строке видны все варианты, лидер первым')

  // Время группы — самое свежее из всех точек. По нему «Привязанные» кладут
  // сверху то, что вендор разобрал только что: по частоте оно улетает в хвост,
  // где его не найти вовсе.
  const fresh = groupAliases([
    { id: 1, raw_name_norm: 'а', raw_name: 'А', hits: 9, updated_at: '2026-01-01T00:00:00Z' },
    { id: 2, raw_name_norm: 'а', raw_name: 'А', hits: 1, updated_at: '2026-08-19T10:00:00Z' },
  ])[0]
  assert.strictEqual(fresh.updated_at, '2026-08-19T10:00:00Z', 'берём самое свежее время, а не первое по частоте')

  const noCodes = groupAliases([{ id: 1, raw_name_norm: 'п', raw_name: 'П', hits: 3 }])[0]
  assert.strictEqual(noCodes.proposed, null, 'никто кода не прислал — предлагать нечего')
  assert.strictEqual(noCodes.trusted, false, 'без кода одобрять нечего')

  console.log('маршруты словаря написаний: OK')

  // Пометки «на проверку» в каталоге: фильтр строится только из известных
  // причин — произвольный текст в адрес запроса к базе не попадает.
  assert.strictEqual(reviewFilter(''), '', 'без фильтра — весь каталог')
  assert.strictEqual(reviewFilter('any'), '&review=not.is.null', 'любая пометка')
  assert.strictEqual(reviewFilter('x),or=(status.eq.pending'), '', 'неизвестная причина игнорируется')
  assert.ok(reviewFilter(REVIEW_REASONS[0]).startsWith('&review=cs.'), 'одна причина — через «содержит»')
  {
    // Подсчёт пометок: по запросу на причину + скрытые; число — из content-range.
    const real = global.fetch
    const seen = []
    global.fetch = async (url) => {
      seen.push(String(url))
      return new Response('[]', { status: 200, headers: { 'content-range': '0-0/7' } })
    }
    const { default: worker } = await import(pathToFileURL(WORKER_PATH).href)
    const r = await worker.fetch(new Request('https://x.test/api/catalog/reviewCounts', {
      method: 'POST', headers: { 'x-panel-key': 'secret' }, body: '{}'
    }), { PANEL_PASSWORD: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k', MONITOR_SUPABASE_URL: 'https://mon.test', MONITOR_SUPABASE_SERVICE_ROLE_KEY: 'mk' })
    global.fetch = real
    assert.strictEqual(r.status, 200, 'подсчёт пометок отвечает')
    const { counts } = await r.json()
    assert.strictEqual(counts.any, 7, 'всего на проверке')
    assert.strictEqual(counts.hidden, 7, 'скрытые с касс')
    assert.ok(seen.every(u => u.startsWith('https://mon.test/rest/v1/mon_barcodes?')), 'спрашиваем только монитор')
    assert.ok(seen.some(u => u.includes('status=eq.hidden')), 'скрытые считаются отдельно')
  }
  console.log('пометки на проверку: OK')
}

// Коды из уже распознанных накладных. Тут две опасности: привязать код,
// прочитанный с ошибкой (уедет чужой товар во все магазины), и разойтись с
// кассой в подсчёте ключа (привязка молча не найдёт ни одной строки очереди).
async function testInvoiceCodes() {
  // Ключ считается как norm() кассы: регистр, пробелы и «/12 шт» не в счёт,
  // казахские буквы сводятся к русским парам.
  assert.strictEqual(invoiceNameKey('Сметана Нежный 1,2%'), 'сметананежный1,2%')
  assert.strictEqual(invoiceNameKey('Пепси 0.5 / 12 шт.'), 'пепси05')
  assert.strictEqual(invoiceNameKey('Жаннұр құрт'), invoiceNameKey('Жаннур курт'))

  // Колонка со штрихкодом — самый простой случай.
  assert.strictEqual(invoiceItemCode({ name: 'Пепси', barcode: '4870204391237' }).barcode, '4870204391237')
  // Внутренний код поставщика (5–8 цифр без контрольной) кодом не считаем.
  assert.strictEqual(invoiceItemCode({ name: 'Пепси', barcode: '12345' }).barcode, null)
  // Ошибка распознавания в одной цифре не проходит контрольную сумму.
  assert.strictEqual(invoiceItemCode({ name: 'Пепси', barcode: '4870204391234' }).barcode, null)

  // Код, напечатанный ВНУТРИ наименования: вынимаем и вырезаем из имени.
  const inName = invoiceItemCode({ name: 'Сметана Нежный 1,2% / ШК: 4870204391237' })
  assert.strictEqual(inName.barcode, '4870204391237', 'код из наименования найден')
  assert.strictEqual(inName.clean, 'Сметана Нежный 1,2%', 'имя очищено от кода')

  // Пары: два ключа на строку (имя с кодом и без), дубли схлопнуты, мусор отсеян.
  const pairs = invoiceCodePairs([
    { name: 'Сметана Нежный 1,2% / ШК: 4870204391237' },
    { name: 'Сметана Нежный 1,2% / ШК: 4870204391237' },
    { name: 'Итого', barcode: '' },
  ])
  assert.strictEqual(pairs.length, 1, 'одно написание — одна привязка')
  assert.strictEqual(pairs[0].keys.length, 2, 'ищем и по старому ключу (с кодом), и по новому')
  assert.ok(pairs[0].keys.includes(invoiceNameKey('Сметана Нежный 1,2%')), 'очищенный ключ в списке')

  // Битый код надо ОТЛИЧАТЬ от отсутствующего: в первом случае владелец
  // поправит одну цифру руками, во втором смотреть нечего.
  const bad = invoiceItemCode({ name: 'Пепси', barcode: '4870204391234' })
  assert.strictEqual(bad.barcode, null, 'код с неверной контрольной не привязываем')
  assert.strictEqual(bad.found, '4870204391234', 'но показываем: распознавание ошиблось в цифре')
  assert.strictEqual(invoiceItemCode({ name: 'Пепси' }).found, null, 'кода в строке нет вовсе')

  const tmp = path.join(os.tmpdir(), 'imag_panel_inv_test_' + Date.now() + '.mjs')
  fs.copyFileSync(WORKER_PATH, tmp)
  let worker
  try { worker = (await import(pathToFileURL(tmp).href)).default } finally { fs.unlinkSync(tmp) }
  const call = (p, body) => worker.fetch(new Request('https://x.test' + p, {
    method: 'POST', headers: { 'x-panel-key': 'secret' }, body: JSON.stringify(body || {})
  }), { PANEL_PASSWORD: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k',
       MONITOR_SUPABASE_URL: 'https://mon.test', MONITOR_SUPABASE_SERVICE_ROLE_KEY: 'mk' })

  assert.strictEqual((await call('/api/invoices/bindCodes', {})).status, 400, 'привязка без id — 400')

  // Накладная — сама по себе источник пар «написание → код»: обе половины
  // напечатаны на бумаге. Раньше кнопка умела только одобрять то, что кассы уже
  // прислали в очередь, и готовую пару выбрасывала, если у ЭТОГО магазина товар
  // уже заведён. Следующему магазину приходилось спотыкаться о ту же строку
  // заново (24.08.2026).
  {
    const real = global.fetch
    let patched = '', body = null, inserted = null
    global.fetch = async (url, init) => {
      const u = String(url)
      if (init?.method === 'PATCH') {
        patched = u; body = JSON.parse(init.body)
        return new Response(JSON.stringify([{ id: 1 }, { id: 2 }]), { status: 200 })
      }
      if (init?.method === 'POST' && u.includes('mon_invoice_aliases')) {
        inserted = JSON.parse(init.body)
        return new Response(JSON.stringify([{ id: 9 }]), { status: 201 })
      }
      // Словарь знает только сметану — она ждёт кода. Про Dizzy не слышал никто.
      if (u.includes('mon_invoice_aliases')) {
        return new Response(JSON.stringify([
          { raw_name_norm: invoiceNameKey('Сметана Нежный 1,2%'), status: 'pending', barcode: null },
        ]), { status: 200 })
      }
      return new Response(JSON.stringify([{ items: [
        { name: 'Сметана Нежный 1,2% / ШК: 4870204391237' },
        { name: 'Dizzy Энерджи без/алк. 0,33', barcode: '4605627012366' },
        { name: 'Пепси 0.5', barcode: '4870204391234' },   // битая контрольная — не берём
      ] }]), { status: 200 })
    }
    const r = await call('/api/invoices/bindCodes', { id: 5 })
    global.fetch = real
    const d = await r.json()
    assert.strictEqual(r.status, 200, 'привязка проходит')
    assert.strictEqual(d.codes, 2, 'в накладной два пригодных кода')
    assert.strictEqual(d.names, 2, 'привязаны оба: и ждавшее очереди, и новое')
    assert.strictEqual(d.bound, 2, 'решение уехало на все точки с этим написанием')
    assert.strictEqual(d.added, 1, 'написание, которого в словаре не было, заведено с накладной')
    assert.ok(patched.includes('raw_name_norm=in.'), 'ищем по обоим ключам одним запросом: ' + patched)
    assert.ok(patched.includes('status=eq.pending'), 'уже разобранное чужим кодом не переписываем')
    assert.strictEqual(body.barcode, '4870204391237')
    assert.strictEqual(body.status, 'approved', 'код без статуса кассы не заберут')
    assert.strictEqual(inserted.barcode, '4605627012366', 'новая строка несёт код с накладной')
    assert.strictEqual(inserted.status, 'approved', 'заводит её вендор — она сразу готова к выдаче')
    assert.strictEqual(inserted.raw_name_norm, invoiceNameKey('Dizzy Энерджи без/алк. 0,33'),
      'ключ считается ровно как на кассе')
  }

  // Повтор той же кнопки (двойной тап, вторая вкладка) не должен падать 409 на
  // написании, которое только что завёл первый запрос (22.12.2026, «Глина\\60»).
  // Пишем с ON CONFLICT DO NOTHING; пустой ответ — «уже было», не ошибка и не
  // «новое». Две строки накладной, сходящиеся к одному написанию, — один запрос.
  {
    const real = global.fetch
    const posts = []
    global.fetch = async (url, init) => {
      const u = String(url)
      if (init?.method === 'POST' && u.includes('mon_invoice_aliases')) {
        posts.push({ url: u, prefer: init.headers.Prefer, body: JSON.parse(init.body) })
        // Первую строку успел завести параллельный запрос — облако её пропустило.
        return new Response(posts.length === 1 ? '[]' : JSON.stringify([{ id: 11 }]), { status: 201 })
      }
      if (u.includes('mon_invoice_aliases')) return new Response('[]', { status: 200 })
      return new Response(JSON.stringify([{ items: [
        { name: 'Глина\\60', barcode: '6979203143798' },
        { name: 'Пепси 0.5 / ШК: 4870204391237' },
        { name: 'Пепси 0.5', barcode: '4605627012366' },   // то же написание, другой код
      ] }]), { status: 200 })
    }
    const r = await call('/api/invoices/bindCodes', { id: 567 })
    global.fetch = real
    const d = await r.json()
    assert.strictEqual(r.status, 200)
    assert.strictEqual(d.error, null, 'повтор написания — не ошибка')
    assert.strictEqual(posts.length, 2, 'одно написание — один запрос за вызов')
    assert.ok(posts.every(p => p.url.includes('on_conflict=venue_id,raw_name_norm')), 'пишем по ключу словаря')
    assert.ok(posts.every(p => /resolution=ignore-duplicates/.test(p.prefer)), 'повтор пропускается, а не перезаписывает')
    assert.ok(posts.every(p => !('hits' in p.body)), 'hits не трогаем: его считают кассы')
    assert.strictEqual(d.added, 1, 'новым считаем только то, что легло этим вызовом')
    assert.strictEqual(d.names, 1)
  }

  // То же для ручной привязки строки: повтор не 502, а честная подсказка.
  {
    const real = global.fetch
    global.fetch = async (url, init) => {
      const u = String(url)
      if (init?.method === 'PATCH' && u.includes('mon_ai_invoices')) return new Response(null, { status: 204 })
      if (init?.method === 'POST' && u.includes('mon_invoice_aliases')) return new Response('[]', { status: 201 })
      if (u.includes('mon_invoice_aliases')) return new Response('[]', { status: 200 })
      return new Response(JSON.stringify([{ items: [{ name: 'Глина\\60', barcode: '6979203143798' }] }]), { status: 200 })
    }
    const r = await call('/api/invoices/bindOne', { id: 567, index: 0, barcode: '6979203143798' })
    global.fetch = real
    const d = await r.json()
    assert.strictEqual(r.status, 200, 'повтор ручной привязки не падает')
    assert.strictEqual(d.added, 0)
    assert.ok(/уже привязан/.test(d.note), 'говорим, что код уже стоит и где его поменять')
  }

  // Уже разобранное вендором накладная переписывать не смеет: ни привязанное
  // чужим кодом, ни отклонённое как мусор.
  {
    const real = global.fetch
    let posted = 0, patched = 0
    global.fetch = async (url, init) => {
      const u = String(url)
      if (init?.method === 'PATCH') { patched++; return new Response('[]', { status: 200 }) }
      if (init?.method === 'POST' && u.includes('mon_invoice_aliases')) {
        posted++; return new Response('[]', { status: 201 })
      }
      if (u.includes('mon_invoice_aliases')) {
        return new Response(JSON.stringify([
          { raw_name_norm: invoiceNameKey('Сметана Нежный 1,2%'), status: 'approved', barcode: '4605627012366' },
          { raw_name_norm: invoiceNameKey('Мусор строка накладной'), status: 'rejected', barcode: null },
        ]), { status: 200 })
      }
      return new Response(JSON.stringify([{ items: [
        { name: 'Сметана Нежный 1,2% / ШК: 4870204391237' },
        { name: 'Мусор строка накладной', barcode: '4605627012366' },
      ] }]), { status: 200 })
    }
    const d = await (await call('/api/invoices/bindCodes', { id: 6 })).json()
    global.fetch = real
    assert.strictEqual(d.names, 0, 'разобранное не трогаем')
    assert.strictEqual(posted, 0, 'и не заводим дубль поверх чужого решения')
    assert.strictEqual(patched, 0, 'запроса на правку тоже не делаем')
  }

  // Кнопка обязана обещать ровно то, что изменится: касса шлёт в очередь
  // только несопоставленные строки, и код, которого там нет, не привяжется.
  {
    const real = global.fetch
    global.fetch = async (url) => {
      const u = String(url)
      if (u.includes('mon_invoice_aliases')) {
        // Ждёт кода только «Пепси»; сметана уже привязана раньше.
        return new Response(JSON.stringify([
          { raw_name_norm: invoiceNameKey('Пепси 0.5'), status: 'pending', barcode: null },
          { raw_name_norm: invoiceNameKey('Сметана Нежный 1,2%'), status: 'approved', barcode: '4605627012366' },
        ]), { status: 200 })
      }
      return new Response(JSON.stringify([{ id: 5, items: [
        { name: 'Пепси 0.5', barcode: '4870204391237' },
        { name: 'Сметана Нежный 1,2% / ШК: 4605627012366' },
      ] }]), { status: 200, headers: { 'content-range': '0-0/1' } })
    }
    const r = await call('/api/invoices/pending', {})
    global.fetch = real
    const [row] = (await r.json()).rows
    assert.strictEqual(row.code_count, 1, 'разобранное вендором не считаем')
    // Серый остался ровно за одним смыслом: написание УЖЕ разобрано. Всё
    // остальное — работа, которую кнопка сделает.
    const bySmetana = row.items.find(x => /Сметана/.test(x.name))
    assert.strictEqual(bySmetana.code_state, 'approved', 'сметана привязана раньше')
    const byPepsi = row.items.find(x => /Пепси/.test(x.name))
    assert.strictEqual(byPepsi.code_state, 'pending', 'пепси ждёт кода')
    assert.strictEqual(byPepsi.code_done, false, 'ждущая строка помечена как живая')
    assert.strictEqual(bySmetana.code_done, true, 'разобранная — приглушена')
    assert.strictEqual(row.code_total, 2, 'всего кодов в накладной — чтобы отличить «сделано» от «читать нечего»')
  }

  // Написания нет в словаре вовсе — и это РАБОТА, а не тупик: имя и код есть на
  // самой накладной. Раньше такая строка была серой и «привязывать нечего»,
  // хотя привязать её можно было прямо отсюда (24.08.2026).
  {
    const real = global.fetch
    global.fetch = async (url) => {
      const u = String(url)
      // Словарь пуст: этих написаний в него никто не присылал.
      if (u.includes('mon_invoice_aliases')) return new Response('[]', { status: 200 })
      return new Response(JSON.stringify([{ id: 7, items: [
        { name: 'Dizzy Энерджи без/алк. 0,33', barcode: '4870204391510' },
      ] }]), { status: 200, headers: { 'content-range': '0-0/1' } })
    }
    const r = await call('/api/invoices/pending', {})
    global.fetch = real
    const [row] = (await r.json()).rows
    assert.strictEqual(row.code_count, 1, 'пара «имя + код» с накладной привязывается сама')
    assert.strictEqual(row.items[0].code_state, 'absent', 'в словаре его нет')
    assert.strictEqual(row.items[0].code_done, false, 'и серым, будто работа сделана, оно не показывается')
  }

  // Красная строка после ручной привязки обязана перестать быть красной. Сама
  // привязка ничего не меняет в журнале распознавания, и панель каждый раз
  // читала оттуда те же неверные цифры — работа выглядела несделанной.
  {
    const real = global.fetch
    let patchedInvoice = null
    global.fetch = async (url, init) => {
      const u = String(url)
      if (init?.method === 'PATCH' && u.includes('mon_ai_invoices')) {
        patchedInvoice = JSON.parse(init.body)
        return new Response(null, { status: 204 })
      }
      if (init?.method === 'PATCH') return new Response(JSON.stringify([{ id: 3 }]), { status: 200 })
      if (u.includes('mon_invoice_aliases')) {
        return new Response(JSON.stringify([
          { raw_name_norm: invoiceNameKey('Сметановка 20% 185г'), status: 'pending', barcode: null },
        ]), { status: 200 })
      }
      return new Response(JSON.stringify([{ items: [
        { name: 'Сметановка 20% 185г', barcode: '4605627012365' },   // контрольная не сходится
      ] }]), { status: 200 })
    }
    const d = await (await call('/api/invoices/bindOne', { id: 5, index: 0, barcode: '4605627012366' })).json()
    global.fetch = real
    assert.strictEqual(d.note, null, 'привязка прошла молча')
    assert.strictEqual(patchedInvoice.items[0].barcode_fixed, '4605627012366',
      'поправка сохранена В НАКЛАДНОЙ, иначе строка снова красная')
    assert.strictEqual(patchedInvoice.items[0].barcode, '4605627012365',
      'распознанное не затираем: по нему считается качество моделей')
  }

  // …и после этого строка показывается серой, с пометкой «вбито рукой».
  {
    const real = global.fetch
    global.fetch = async (url) => {
      const u = String(url)
      if (u.includes('mon_invoice_aliases')) {
        return new Response(JSON.stringify([
          { raw_name_norm: invoiceNameKey('Сметановка 20% 185г'), status: 'approved', barcode: '4605627012366' },
        ]), { status: 200 })
      }
      return new Response(JSON.stringify([{ id: 9, items: [
        { name: 'Сметановка 20% 185г', barcode: '4605627012365', barcode_fixed: '4605627012366' },
      ] }]), { status: 200, headers: { 'content-range': '0-0/1' } })
    }
    const [row] = (await (await call('/api/invoices/pending', {})).json()).rows
    global.fetch = real
    const it = row.items[0]
    assert.strictEqual(it.code, '4605627012366', 'показываем поправленный код, а не распознанный')
    assert.strictEqual(it.code_bad, null, 'красным он больше не горит')
    assert.strictEqual(it.code_fixed, true, 'но видно, что цифры вбиты рукой, а не прочитаны')
    assert.strictEqual(it.code_done, true, 'и что работа сделана')
  }

  // Качество моделей считается по РАСПОЗНАННОМУ: поправка вендора не должна
  // превращать промах модели в её заслугу.
  {
    const st = modelStats([{ model: 'A', items: [
      { name: 'Сметановка 20% 185г', barcode: '4605627012365', barcode_fixed: '4605627012366' },
    ] }])[0]
    assert.strictEqual(st.codeOk, 0, 'модель ошиблась — так и остаётся')
    assert.strictEqual(st.codeAll, 1, 'а код в строке она вернула')
  }

  // Задвоенный код после ручной привязки обязан ГАСНУТЬ. Массовая кнопка такие
  // строки не берёт (решает человек с фотографией), но привязанная руками
  // строка оставалась жёлтой — вендор не видел, что уже сделал.
  {
    const real = global.fetch
    global.fetch = async (url) => {
      const u = String(url)
      if (u.includes('mon_invoice_aliases')) {
        // «Сары-Агаш» уже привязан руками, «БОНУС!» ещё нет.
        return new Response(JSON.stringify([
          { raw_name_norm: invoiceNameKey('Сары-Агаш Асем-Ай 1,0 л'), status: 'approved', barcode: '4870200192159' },
        ]), { status: 200 })
      }
      return new Response(JSON.stringify([{ id: 8, items: [
        { name: 'Сары-Агаш Асем-Ай 1,0 л', barcode: '4870200192159' },
        { name: 'БОНУС! Сары-Аг 1,0 л *6шт', barcode: '4870200192159' },
      ] }]), { status: 200, headers: { 'content-range': '0-0/1' } })
    }
    const [row] = (await (await call('/api/invoices/pending', {})).json()).rows
    global.fetch = real
    const done = row.items.find(x => /^Сары/.test(x.name))
    const left = row.items.find(x => /БОНУС/.test(x.name))
    assert.strictEqual(done.code_done, true, 'привязанная строка гаснет, хотя код задвоен')
    assert.strictEqual(left.code_done, false, 'вторая всё ещё ждёт руки')
    assert.strictEqual(row.code_dup_count, 1,
      'и карточка считает только неразобранные дубли, а не требует работы, которая сделана')
  }

  // Подсказка вместо красного кода: замена одной цифры, прошедшая контрольную
  // сумму. Из 117 замен их около десятка, а настоящий товар отсеет справочник.
  const fixes = oneDigitFixes('4605627012365')
  assert.ok(fixes.includes('4605627012366'), 'верный код среди кандидатов')
  assert.ok(fixes.length < 20, 'кандидатов десяток, а не сотня: ' + fixes.length)
  assert.ok(fixes.every(c => c.length === 13), 'длина не меняется')
  assert.deepStrictEqual(oneDigitFixes('12345'), [], 'на мусор кандидатов не строим')

  {
    const real = global.fetch
    global.fetch = async (url) => {
      const u = String(url)
      if (u.includes('mon_barcodes')) {
        return new Response(JSON.stringify([{ barcode: '4605627012366', name: 'Сметановка 20% 185г' }]), { status: 200 })
      }
      if (u.includes('mon_invoice_aliases')) return new Response('[]', { status: 200 })
      return new Response(JSON.stringify([{ id: 5, items: [
        { name: 'Сметановка 20% 185г / ШК: 4605627012365' },   // распознано с ошибкой в цифре
      ] }]), { status: 200, headers: { 'content-range': '0-0/1' } })
    }
    const [row] = (await (await call('/api/invoices/pending', {})).json()).rows
    global.fetch = real
    assert.deepStrictEqual(row.items[0].code_fix,
      [{ barcode: '4605627012366', name: 'Сметановка 20% 185г' }],
      'подсказываем только те замены, что нашлись в справочнике')
  }

  // «Разобранные» — отдельный список: фото у них стёрто, а текст цел.
  {
    const real = global.fetch
    const asked = []
    global.fetch = async (url) => {
      asked.push(String(url))
      return new Response('[]', { status: 200, headers: { 'content-range': '0-0/3' } })
    }
    await call('/api/invoices/pending', { reviewed: true })
    global.fetch = real
    assert.ok(asked[0].includes('reviewed_at=not.is.null'), 'просим именно разобранные: ' + asked[0])
  }

  // Ручная привязка одной строки. Контрольной суммы не требуем — владелец
  // держит бумагу в руках, — но название берём из накладной, а не из запроса.
  assert.strictEqual((await call('/api/invoices/bindOne', { id: 5, index: 0 })).status, 400,
    'без штрихкода — 400')
  assert.strictEqual((await call('/api/invoices/bindOne', { id: 5, barcode: '4605627006662' })).status, 400,
    'без номера строки — 400')
  {
    const real = global.fetch
    let body = null, patched = ''
    global.fetch = async (url, init) => {
      if (init?.method === 'PATCH') {
        patched = String(url); body = JSON.parse(init.body)
        return new Response(JSON.stringify([{ id: 3 }]), { status: 200 })
      }
      if (String(url).includes('mon_invoice_aliases')) {
        return new Response(JSON.stringify([
          { raw_name_norm: invoiceNameKey('Сметановка 20% 185г / ШК: 4605627012365'), status: 'pending', barcode: null },
        ]), { status: 200 })
      }
      return new Response(JSON.stringify([{ items: [{ name: 'Сметановка 20% 185г / ШК: 4605627012365' }] }]), { status: 200 })
    }
    const r = await call('/api/invoices/bindOne', { id: 5, index: 0, barcode: '4605627012365' })
    global.fetch = real
    const d = await r.json()
    assert.strictEqual(r.status, 200, 'привязка не сошедшегося кода проходит — решает человек')
    assert.strictEqual(d.checksum, false, 'но панель говорит, что контрольная не сошлась')
    assert.strictEqual(body.barcode, '4605627012365', 'привязан именно введённый код')
    assert.ok(patched.includes('raw_name_norm=in.'), 'ищем по написанию строки накладной: ' + patched)
  }
  // Уже разобранное вендором строка накладной переписать не может — но и
  // молчать нельзя: говорим, куда идти менять.
  {
    const real = global.fetch
    // Написание в словаре ЕСТЬ и уже разобрано: менять код надо в «Названиях».
    global.fetch = async (url, init) => {
      if (init?.method === 'PATCH') return new Response('[]', { status: 200 })
      if (String(url).includes('mon_invoice_aliases')) {
        return new Response(JSON.stringify([
          { raw_name_norm: invoiceNameKey('Пепси 0.5'), status: 'approved', barcode: '4605627012366' },
        ]), { status: 200 })
      }
      return new Response(JSON.stringify([{ items: [{ name: 'Пепси 0.5' }] }]), { status: 200 })
    }
    const d = await (await call('/api/invoices/bindOne', { id: 5, index: 0, barcode: '4870204391237' })).json()
    global.fetch = real
    assert.ok(d.note && d.note.includes('Названиях'), 'уже привязано — объясняем, куда идти: ' + d.note)
  }
  // Написания в словаре нет вовсе — заводим его прямо с накладной. Имя и код
  // напечатаны на бумаге, ждать, пока на эту строку споткнётся чужая касса,
  // незачем.
  {
    const real = global.fetch
    let inserted = null, patched = 0
    global.fetch = async (url, init) => {
      const u = String(url)
      if (init?.method === 'PATCH' && u.includes('mon_ai_invoices')) return new Response(null, { status: 204 })
      if (init?.method === 'PATCH') { patched++; return new Response('[]', { status: 200 }) }
      if (init?.method === 'POST' && u.includes('mon_invoice_aliases')) {
        inserted = JSON.parse(init.body)
        return new Response(JSON.stringify([{ id: 9 }]), { status: 201 })
      }
      if (u.includes('mon_invoice_aliases')) return new Response('[]', { status: 200 })
      return new Response(JSON.stringify([{ items: [{ name: 'Пепси 0.5 / ШК: 4870204391237' }] }]), { status: 200 })
    }
    const d = await (await call('/api/invoices/bindOne', { id: 5, index: 0, barcode: '4870204391237' })).json()
    global.fetch = real
    assert.strictEqual(d.added, 1, 'написание заведено с накладной')
    assert.strictEqual(d.note, null, 'и никаких «привязывать нечего»')
    assert.strictEqual(patched, 0, 'править было нечего — сразу заводим')
    assert.strictEqual(inserted.raw_name_norm, invoiceNameKey('Пепси 0.5'),
      'в словарь ложится написание БЕЗ кода внутри имени — так его шлют кассы')
    assert.strictEqual(inserted.venue_id, 'panel-owner', 'это решение вендора, а не заявка точки')
  }

  // Расход берётся только из записанных токенов: накладные без записи в счёт
  // не идут, иначе цена за накладную выйдет ниже настоящей.
  {
    const st = modelStats([
      { model: 'A', items: [], in_tokens: 4000, out_tokens: 5000 },
      { model: 'A', items: [] },                                    // старая, без записи
    ])[0]
    assert.strictEqual(st.invoices, 2, 'обе накладные посчитаны')
    assert.strictEqual(st.paid, 1, 'но расход известен только по одной')
    assert.strictEqual(st.tokOut, 5000, 'исходящие сложены — в них и размышления')
  }

  // Старые распознавания записаны как «claude-sonnet-5», новые — как
  // «anthropic:claude-sonnet-5». Сравнение как есть теряло всю прежнюю
  // статистику: у модели, которой распознано сто накладных, стоял ноль.
  assert.strictEqual(bareModel('anthropic:claude-sonnet-5'), 'claude-sonnet-5')
  assert.strictEqual(bareModel('claude-sonnet-5'), 'claude-sonnet-5')
  {
    const st = modelStats([
      { model: 'claude-sonnet-5', items: [] },
      { model: 'anthropic:claude-sonnet-5', items: [] },
    ])
    assert.strictEqual(st.length, 1, 'обе формы записи — одна модель')
    assert.strictEqual(st[0].invoices, 2)
  }

  // Качество модели считается по самой накладной: количество × цена = сумма
  // строки, сумма строк = напечатанный итог, у штрихкода сходится контрольная.
  {
    const st = modelStats([
      { model: 'A', declared_total: 1100, items: [
        { name: 'Пепси', quantity: 2, price: 500, line_total: 900, barcode: '4870204391237' },  // 2×500 ≠ 900
        { name: 'Кола', quantity: 1, price: 200, line_total: 200, barcode: '4870204391234' },   // код врёт
      ] },
    ])[0]
    assert.strictEqual(st.invoices, 1)
    assert.strictEqual(st.lines, 2)
    assert.strictEqual(st.sumPct, 50, 'одна строка из двух сходится по сумме')
    assert.strictEqual(st.codePct, 50, 'один код из двух проходит контрольную цифру')
    assert.strictEqual(st.totalPct, 100, 'итог 1100 = 900 + 200 — напечатанные суммы строк')
  }
  {
    const empty = modelStats([{ model: 'B', items: [{ name: 'Хлеб' }] }])[0]
    assert.strictEqual(empty.sumPct, null, 'без напечатанных сумм долю не выдумываем')
    assert.strictEqual(empty.codePct, null, 'без кодов — тоже')
  }

  // Смена модели сверяется со списком САМОЙ функции: панель не хранит копию,
  // иначе предлагала бы то, что функция вызвать не умеет.
  {
    const real = global.fetch
    let asked = ''
    global.fetch = async (url) => {
      asked = String(url)
      if (asked.includes('/functions/v1/parse-invoice')) {
        return new Response(JSON.stringify({
          version: 'x', providers: ['anthropic'],
          models: [{ id: 'anthropic:claude-sonnet-5', name: 'Sonnet 5', in: 2, out: 10 }],
        }), { status: 200 })
      }
      return new Response('[]', { status: 200 })
    }
    const bad = await call('/api/invoices/setModel', { model: 'anthropic:выдумка' })
    const ok = await call('/api/invoices/setModel', { model: 'anthropic:claude-sonnet-5' })
    global.fetch = real
    assert.strictEqual(bad.status, 400, 'модель не из списка функции — отказ')
    assert.strictEqual(ok.status, 200, 'модель из списка — принимается')
  }
  // Деньги считаются ТОЛЬКО по фактическим токенам и опубликованному прайсу.
  assert.strictEqual(modelCost({ in: 2, out: 10 }, 1e6, 1e6), 12, 'вход по своей цене, выход по своей')
  assert.strictEqual(modelCost({ in: 2, out: 10 }, 0, 0), 0, 'нет токенов — нет суммы')

  // Модель по умолчанию приходит без префикса, список — с префиксом. Пока их
  // сравнивали как есть, ни одна модель не была помечена «сейчас».
  {
    const real = global.fetch
    global.fetch = async (url) => {
      const u = String(url)
      if (u.includes('/functions/v1/parse-invoice')) {
        return new Response(JSON.stringify({
          model: 'claude-sonnet-5',
          models: [
            { id: 'anthropic:claude-sonnet-5', name: 'Sonnet 5', in: 2, out: 10 },
            { id: 'anthropic:claude-haiku-4-5', name: 'Haiku 4.5', in: 1, out: 5 },
          ],
        }), { status: 200 })
      }
      return new Response('[]', { status: 200 })
    }
    const d = await (await call('/api/invoices/models', {})).json()
    global.fetch = real
    assert.strictEqual(d.models.filter(m => m.isCurrent).length, 1, 'ровно одна модель помечена текущей')
    assert.strictEqual(d.models.find(m => m.isCurrent).name, 'Sonnet 5', 'и это модель по умолчанию')
  }

  {
    // Живой случай 24.08.2026: накладная на пять напитков, у всех строк один и
    // тот же штрихкод. На фотографии колонка кодов узкая и печатается мелко —
    // ИИ протянул первое значение вниз по столбцу. Привязать такое значит
    // выдать пяти разным товарам один код и сломать поиск в кассе у ВСЕХ, кто
    // читает общий словарь. Такие пары выбрасываются, а строки помечаются.
    const items = [
      { name: 'Dizzy Энерджи без/алк. 0,33', barcode: '4870204391510' },
      { name: 'GRANAT газир. безалк. 0,45*24', barcode: '4870204391510' },
      { name: 'Мохито Lime & Mint ал/б 0,45*24', barcode: '4870204391510' },
    ]
    assert.deepStrictEqual(invoiceCodePairs(items), [],
      'один код на разных товарах — массовая кнопка их не берёт')

    // Но это НЕ всегда ошибка: один товар может идти двумя строками — обычная
    // и бонусная. Отличить по названиям нельзя («Мохито Lime & Mint 0,45» и
    // «Мохито Strawberry Lime & Mint 0,5» похожи сильнее), поэтому решение
    // остаётся за вендором: массово не привязываем, поштучно даём.
    const bonus = [
      { name: 'Сары-Агаш Асем-Ай Минеральная вода с газом 1,0 л', barcode: '4870200192159' },
      { name: 'БОНУС! Сары-АгАсем-Ай Минеральная вода с газом 1,0 л *6шт', barcode: '4870200192159' },
    ]
    assert.deepStrictEqual(invoiceCodePairs(bonus), [], 'скопом не берём и здесь')
    assert.strictEqual(dupBarcodes(bonus.map(b => ({ barcode: b.barcode, keys: [invoiceNameKey(b.name)] }))).size, 1,
      'но строку помечаем, чтобы вендор посмотрел на фото')

    // А законный повтор — то же написание несколькими строками (фасовки) —
    // по-прежнему привязывается, и ровно один раз.
    const same = [
      { name: 'Мохито Lime & Mint ал/б 0,45*24', barcode: '4870204391510' },
      { name: 'Мохито Lime & Mint ал/б 0,45*24', barcode: '4870204391510' },
    ]
    assert.strictEqual(invoiceCodePairs(same).length, 1, 'одно написание — одна привязка')

    // Разные товары с разными кодами не страдают.
    const ok = [
      { name: 'Dizzy Энерджи без/алк. 0,33', barcode: '4870204391510' },
      { name: 'GRANAT газир. безалк. 0,45*24', barcode: '4870204391527' },
    ]
    assert.strictEqual(invoiceCodePairs(ok).length, 2, 'честные пары не трогаем')
    assert.strictEqual(dupBarcodes(invoiceCodePairs(ok)).size, 0)
  }

  console.log('коды из накладных: OK')
}


// Шифрование push сделано руками по RFC 8291, и проверить его иначе как
// расшифровав нечем: push-служба на кривое тело отвечает 201 и молча ничего
// не показывает. Здесь тест играет за браузер — заводит свою пару ключей и
// разбирает то, что отдал воркер.
async function testPushCrypto({ encryptPush, b64u }, label) {
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const uaPub = new Uint8Array(await crypto.subtle.exportKey('raw', ua.publicKey))
  const auth = crypto.getRandomValues(new Uint8Array(16))
  const text = JSON.stringify({ title: 'iMag', body: 'Касса не работает' })

  const body = new Uint8Array(await encryptPush(text, b64u.enc(uaPub), b64u.enc(auth)))
  const salt = body.slice(0, 16)
  const rs = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0)
  assert.strictEqual(rs, 4096, 'размер записи в заголовке')
  assert.strictEqual(body[20], 65, 'длина открытого ключа отправителя')
  const asPub = body.slice(21, 21 + 65)
  const ct = body.slice(21 + 65)

  const hkdf = async (s_, ikm, info, len) => {
    const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: s_, info }, k, len * 8))
  }
  const cat = (...ps) => {
    const out = new Uint8Array(ps.reduce((n, x) => n + x.length, 0))
    let o = 0; for (const x of ps) { out.set(x, o); o += x.length }
    return out
  }
  const asKey = await crypto.subtle.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, ua.privateKey, 256))
  const te = new TextEncoder()
  const ikm = await hkdf(auth, shared, cat(te.encode('WebPush: info\0'), uaPub, asPub), 32)
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12)
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt'])
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, aes, ct))
  assert.strictEqual(plain[plain.length - 1], 2, 'признак последней записи')
  assert.strictEqual(new TextDecoder().decode(plain.slice(0, -1)), text, 'браузер прочитает то же, что отправили')

  // base64url без «=» и без «+/» — иначе браузер не примет ключ VAPID.
  const enc = b64u.enc(new Uint8Array([251, 255, 190, 0]))
  assert.ok(!/[+/=]/.test(enc), 'base64url, а не обычный base64: ' + enc)
  assert.deepStrictEqual([...b64u.dec(enc)], [251, 255, 190, 0], 'обратный разбор')
  console.log(`шифрование push (${label}): OK`)
}

function testPushEvents({ pushEvents, EXPIRE_SOON_DAYS }, label) {
  const now = Date.parse('2026-08-21T10:00:00Z')
  const day = 86400000
  const lic = (o) => ({ id: 'L1', customer: 'Марал', revoked: false, hidden: false, ...o })

  // SOS: ключ включает время — вторая авария у той же кассы это новое событие.
  const a = pushEvents({ licenses: [lic({ last_sos_at: new Date(now - 3600e3).toISOString(), last_sos: { status: 'blocked' } })] }, now)
  assert.strictEqual(a.length, 1)
  assert.ok(a[0].body.includes('Марал') && a[0].body.includes('не запускается'), 'неизвестный код — по-русски, без «blocked»')
  const inv = pushEvents({ licenses: [lic({ last_sos_at: new Date(now - 3600e3).toISOString(), last_sos: { status: 'invalid' } })] }, now)
  assert.ok(inv[0].title === 'Касса не работает' && inv[0].body.includes('лицензия не прошла проверку'))

  // Кончился срок — не «Касса не работает»: ни в льготные сутки (valid+grace
  // expired), ни после. Одно «Лицензия истекла» на срок; продлили или клиент
  // нажал «Я оплатил» — молчим.
  const past = new Date(now - 2 * 3600e3).toISOString()
  const sosAt = new Date(now - 3600e3).toISOString()
  const grace = pushEvents({ licenses: [lic({ expires_at: past, last_sos_at: sosAt, last_sos: { status: 'valid', grace: 'expired' } })] }, now)
  assert.strictEqual(grace.length, 1)
  assert.ok(grace[0].title === 'Лицензия истекла' && grace[0].body.includes('последние сутки') && !/valid|expired/.test(grace[0].body))
  const shut = pushEvents({ licenses: [lic({ expires_at: past, last_sos_at: sosAt, last_sos: { status: 'expired' } })] }, now)
  assert.ok(shut[0].title === 'Лицензия истекла' && shut[0].body.includes('касса закрыта'))
  assert.strictEqual(shut[0].key, grace[0].key, 'на один срок — одно уведомление, сколько бы SOS ни пришло')
  const renewed = pushEvents({ licenses: [lic({ expires_at: new Date(now + 30 * day).toISOString(), last_sos_at: sosAt, last_sos: { status: 'expired' } })] }, now)
  assert.ok(!renewed.some(e => e.title === 'Лицензия истекла' || e.title === 'Касса не работает'), 'уже продлили — молчим')
  const claimed = pushEvents({ licenses: [lic({ expires_at: past, paid_claim_at: sosAt, last_sos_at: sosAt, last_sos: { status: 'expired' } })] }, now)
  assert.ok(!claimed.some(e => e.title === 'Лицензия истекла'), 'нажал «Я оплатил» — хватает «Клиент оплатил»')
  const b = pushEvents({ licenses: [lic({ last_sos_at: new Date(now - 2 * day).toISOString(), last_sos: {} })] }, now)
  assert.strictEqual(b.length, 0, 'позавчерашний SOS — уже не новость')

  // Окончание подписки: только ближние дни, и только у живых лицензий.
  const soon = new Date(now + 2 * day).toISOString()
  assert.strictEqual(pushEvents({ licenses: [lic({ expires_at: soon })] }, now).length, 1)
  assert.strictEqual(pushEvents({ licenses: [lic({ expires_at: soon, revoked: true })] }, now).length, 0, 'отозванная не тревожит')
  assert.strictEqual(pushEvents({ licenses: [lic({ expires_at: soon, hidden: true })] }, now).length, 0, 'скрытая (своя касса) не тревожит')
  assert.strictEqual(pushEvents({ licenses: [lic({ expires_at: new Date(now + (EXPIRE_SOON_DAYS + 5) * day).toISOString() })] }, now).length, 0)
  assert.strictEqual(pushEvents({ licenses: [lic({ expires_at: new Date(now - 5 * day).toISOString() })] }, now).length, 0,
    'просроченную неделю назад напоминать поздно — это уже разговор, а не срочность')

  // Ключ события устойчив: та же лицензия и та же дата — тот же ключ, значит
  // проверка раз в четверть часа не пришлёт одно и то же 96 раз в сутки.
  const k1 = pushEvents({ licenses: [lic({ expires_at: soon })] }, now)[0].key
  const k2 = pushEvents({ licenses: [lic({ expires_at: soon })] }, now + 3600e3)[0].key
  assert.strictEqual(k1, k2, 'ключ не зависит от момента проверки')

  // «Я оплатил» с кассы: будим сразу, ключ — время нажатия (повтор через
  // полчаса — новое напоминание), вчерашнее нажатие уже не новость.
  const paidAt = new Date(now - 60e3).toISOString()
  const p = pushEvents({ licenses: [lic({ paid_claim_at: paidAt })] }, now)
  assert.strictEqual(p.length, 1)
  assert.strictEqual(p[0].key, `paid:L1:${paidAt}`)
  assert.strictEqual(p[0].title, 'Клиент оплатил')
  assert.strictEqual(p[0].tag, 'paid')
  assert.strictEqual(p[0].url, '/#/clients/L1')
  assert.ok(p[0].body.includes('Марал') && p[0].body.includes('проверьте Kaspi'), p[0].body)
  assert.strictEqual(pushEvents({ licenses: [lic({ paid_claim_at: new Date(now - 2 * day).toISOString() })] }, now).length, 0,
    'позавчерашнее «оплатил» не будит')
  assert.strictEqual(pushEvents({ licenses: [lic({ paid_claim_at: null })] }, now).length, 0, 'нет отметки — нет события')
  const later = new Date(now - 10e3).toISOString()
  assert.notStrictEqual(pushEvents({ licenses: [lic({ paid_claim_at: later })] }, now)[0].key, p[0].key,
    'новое нажатие (через полчаса) — новый ключ')

  const r = pushEvents({ requests: [{ machine_id: 'M1', shop: 'Гулдер', city_raw: 'Шиели' }] }, now)
  assert.strictEqual(r[0].key, 'req:M1')
  assert.ok(r[0].body.includes('Гулдер') && r[0].body.includes('Шиели'))
  console.log(`события для уведомлений (${label}): OK`)
}

// Облачная копия pushEvents и шифрования (функция push-notify проекта
// лицензий) лежит в репозитории кассы. Нашёлся рядом — гоняем на ней те же
// проверки: копии обязаны вести себя одинаково, иначе после переезда телефон
// владельца начнёт звонить не о том. Не нашёлся (CI этого репозитория) —
// пропуск: там же у копии свой тест (tests/license-push-events.test.ts).
async function cloudPushCopy() {
  const rel = path.join('license-server', 'supabase', 'functions', '_shared')
  const roots = [process.env.IMAG_DIR, path.join(__dirname, '..', '..', 'imag'), path.join(__dirname, '..', '..', '..', 'imag')]
  const dir = roots.filter(Boolean).map(r => path.join(r, rel)).find(d => fs.existsSync(path.join(d, 'push-events.ts')))
  if (!dir) return null
  const esbuild = await import('esbuild')
  const load = async (name) => {
    const out = path.join(os.tmpdir(), `imag_cloud_${name}_${Date.now()}.mjs`)
    await esbuild.build({ entryPoints: [path.join(dir, name + '.ts')], bundle: false, format: 'esm', outfile: out, logLevel: 'error' })
    try { return await import(pathToFileURL(out).href) } finally { fs.unlinkSync(out) }
  }
  return { ...(await load('push-events')), ...(await load('webpush')), dir }
}


// Маршрут проверки событий дёргается cron-воркером без пароля — и обязан
// быть безобидным: ничего не отдавать наружу и не слать одно и то же дважды.
async function testPushCheckRoute() {
  const tmp = path.join(os.tmpdir(), 'imag_panel_push_test_' + Date.now() + '.mjs')
  fs.copyFileSync(WORKER_PATH, tmp)
  let worker
  try { worker = (await import(pathToFileURL(tmp).href)).default } finally { fs.unlinkSync(tmp) }
  const ENV = { PANEL_PASSWORD: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k' }
  const call = () => worker.fetch(new Request('https://x.test/api/push/check'), ENV)

  const real = global.fetch
  try {
    // Подписок нет — дальше воркер не ходит: некому слать.
    const asked = []
    global.fetch = async (url) => { asked.push(String(url)); return new Response('[]', { status: 200 }) }
    const empty = await (await call()).json()
    assert.strictEqual(empty.subs, 0, 'нет подписок — нет работы')
    assert.strictEqual(asked.length, 1, 'один запрос, а не выборка лицензий впустую')

    // Подписка есть, событие есть, но ключ уже занят прошлой проверкой —
    // уведомление НЕ уходит. Это единственная защита от 96 звонков в сутки.
    let pushed = 0
    global.fetch = async (url, init) => {
      const u = String(url)
      if (u.includes('push_subs')) return new Response(JSON.stringify([{ endpoint: 'https://push.test/1', p256dh: 'x', auth: 'y' }]), { status: 200 })
      if (u.includes('activation_requests')) return new Response(JSON.stringify([{ machine_id: 'M1', shop: 'Гулдер' }]), { status: 200 })
      if (u.includes('licenses')) return new Response('[]', { status: 200 })
      // push_state: POST с ignore-duplicates возвращает только новые строки
      if (u.includes('push_state') && init?.method === 'POST') return new Response('[]', { status: 201 })
      if (u.includes('push_state')) return new Response('[]', { status: 200 })
      pushed++
      return new Response('', { status: 201 })
    }
    const seen = await (await call()).json()
    assert.strictEqual(seen.events, 1, 'событие нашли')
    assert.strictEqual(seen.fresh, 0, 'но про него уже уведомляли')
    assert.strictEqual(pushed, 0, 'и второй раз не шлём')

    // «Я оплатил»: выборка по paid_claim_at находит кассу, событие paid
    // заявляется в push_state. Колонки нет (SQL не выполнен) — пусто, не 502.
    for (const hasColumn of [true, false]) {
      let claimed = []
      const paidAt = new Date(Date.now() - 60e3).toISOString()
      global.fetch = async (url, init) => {
        const u = String(url)
        if (u.includes('push_subs')) return new Response(JSON.stringify([{ endpoint: 'https://push.test/1', p256dh: 'x', auth: 'y' }]), { status: 200 })
        if (u.includes('activation_requests')) return new Response('[]', { status: 200 })
        if (u.includes('paid_claim_at=gte.')) {
          return hasColumn
            ? new Response(JSON.stringify([{ id: 'L9', customer: 'Айгерим', paid_claim_at: paidAt, revoked: false, hidden: false }]), { status: 200 })
            : new Response('{"code":"42703"}', { status: 400 })
        }
        if (u.includes('licenses')) return new Response('[]', { status: 200 })
        if (u.includes('push_state') && init?.method === 'POST') { claimed = JSON.parse(init.body); return new Response('[]', { status: 201 }) }
        return new Response('[]', { status: 200 })
      }
      const res = await call()
      assert.strictEqual(res.status, 200)
      const out = await res.json()
      if (hasColumn) {
        assert.strictEqual(out.events, 1, 'оплатившего клиента нашли')
        assert.deepStrictEqual(claimed.map(c => c.key), [`paid:L9:${paidAt}`], 'ключ события — лицензия и время нажатия')
      } else {
        assert.strictEqual(out.ok, true, 'без колонки проверка не падает')
        assert.strictEqual(out.events, 0)
      }
    }
  } finally { global.fetch = real }
  console.log('маршрут проверки событий: OK')
}


// ── Реквизиты оплаты лицензии ─────────────────────────────────────────
// Касса без лицензии берёт цену и Kaspi QR без пароля — значит наружу должно
// уходить ровно то, что клиент и так видит на экране, и ничего из соседних
// ключей mon_settings. Сохранение — только под паролем и только чистое.
async function testPayInfoRoute() {
  const tmp = path.join(os.tmpdir(), 'imag_panel_pay_test_' + Date.now() + '.mjs')
  fs.copyFileSync(WORKER_PATH, tmp)
  let worker
  try { worker = (await import(pathToFileURL(tmp).href)).default } finally { fs.unlinkSync(tmp) }
  const ENV = { PANEL_PASSWORD: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k',
    MONITOR_SUPABASE_URL: 'https://mon.test', MONITOR_SUPABASE_SERVICE_ROLE_KEY: 'mk' }
  const get = () => worker.fetch(new Request('https://x.test/api/pay-info'), ENV)
  const post = (body, key = 'secret') => worker.fetch(new Request('https://x.test/api/pay-info', {
    method: 'POST', headers: key ? { 'x-panel-key': key } : {}, body: JSON.stringify(body),
  }), ENV)
  const QR = 'https://qr.kaspi.kz/1117901981537202655411295603746268576476'
  const good = { price: 8000, kaspi_qr_url: QR, phone: '+7 (706) 406-03-03', whatsapp: '', holder: 'Руслан И.', note: '' }

  const real = global.fetch
  try {
    // Публичное чтение: без пароля, только белый список полей, с кэшем.
    let asked = ''
    global.fetch = async (url) => {
      asked = String(url)
      return new Response(JSON.stringify([{
        value: { price: 8000, kaspi_qr_url: QR, phone: '77064060303', whatsapp: '77064060303',
          holder: 'Руслан И.', note: null, secret: 'нельзя', ai_topups: [1] },
        updated_at: '2026-10-15T10:00:00Z',
      }]), { status: 200 })
    }
    const r = await get()
    assert.strictEqual(r.status, 200, 'GET без пароля отдаёт реквизиты')
    assert.strictEqual(r.headers.get('Cache-Control'), 'public, max-age=300', 'кэш пять минут')
    assert.ok(asked.includes('key=eq.license_pay'), 'читаем ровно один ключ, а не всю таблицу настроек')
    const d = await r.json()
    assert.deepStrictEqual(Object.keys(d).sort(),
      ['holder', 'kaspi_qr_url', 'note', 'phone', 'price', 'updated_at', 'whatsapp'], 'наружу только белый список')
    assert.strictEqual(d.price, 8000)
    assert.strictEqual(d.kaspi_qr_url, QR)

    // Чужая ссылка, попавшая в базу руками, наружу не уходит.
    global.fetch = async () => new Response(JSON.stringify([{
      value: { price: 8000, kaspi_qr_url: 'https://evil.test/pay', phone: '77064060303' }, updated_at: null,
    }]), { status: 200 })
    assert.strictEqual((await (await get()).json()).kaspi_qr_url, null, 'не-Kaspi ссылку не отдаём')

    // Не задано — 404, касса покажет свои встроенные реквизиты.
    global.fetch = async () => new Response('[]', { status: 200 })
    const none = await get()
    assert.strictEqual(none.status, 404, 'реквизитов нет — 404')
    assert.ok((await none.json()).error, 'с понятной ошибкой')

    // Сохранение — под паролем. Пишется в два облака: mon_settings монитора
    // (для /api/pay-info старых касс) и vendor_settings лицензий (оттуда
    // status/trial отдают реквизиты новым кассам) — wrote/wroteLic.
    let wrote = null, wroteLic = null, licFails = false
    global.fetch = async (url, init) => {
      if (init?.method === 'POST') {
        const w = { url: String(url), body: JSON.parse(init.body) }
        if (w.url.startsWith('https://db.test/')) {
          wroteLic = w
          if (licFails) return new Response('{"code":"PGRST205","message":"Could not find the table public.vendor_settings"}', { status: 404 })
        } else wrote = w
        return new Response(null, { status: 201 })
      }
      return new Response('[]', { status: 200 })
    }
    assert.strictEqual((await post(good, null)).status, 401, 'без пароля сохранить нельзя')
    assert.strictEqual((await post(good, 'wrong')).status, 401, 'с чужим паролем тоже')
    assert.strictEqual(wrote, null, 'и в базу ничего не ушло')

    // Валидация: каждая ошибка отсекается до базы.
    const bad = [
      [{ ...good, price: 0 }, 'нулевая цена'],
      [{ ...good, price: 8000.5 }, 'дробная цена'],
      [{ ...good, price: 10_000_001 }, 'цена больше потолка'],
      [{ ...good, price: 'дорого' }, 'цена словами'],
      [{ ...good, kaspi_qr_url: 'https://evil.test/qr' }, 'не-Kaspi ссылка'],
      [{ ...good, kaspi_qr_url: 'http://qr.kaspi.kz/123' }, 'Kaspi по http'],
      [{ ...good, phone: '87064060303' }, 'телефон с 8'],
      [{ ...good, phone: '706406030' }, 'короткий телефон'],
      [{ ...good, whatsapp: '123' }, 'кривой WhatsApp'],
      [{ ...good, note: 'х'.repeat(301) }, 'длинный текст'],
    ]
    for (const [body, what] of bad) {
      const r = await post(body)
      assert.strictEqual(r.status, 400, `${what} — отказ`)
      assert.ok(/[а-я]/i.test((await r.json()).error), `${what} — ошибка по-русски`)
    }
    assert.strictEqual(wrote, null, 'ни одна кривая форма до базы не дошла')
    assert.strictEqual(wroteLic, null, 'и до облака лицензий тоже')

    // Чистая форма: телефон без мусора, WhatsApp по умолчанию = телефон, лишнее отброшено.
    const ok = await post({ ...good, extra: 'мусор' })
    assert.strictEqual(ok.status, 200, 'нормальная форма сохраняется')
    assert.ok(wrote.url.includes('mon_settings?on_conflict=key'), 'upsert по ключу')
    assert.strictEqual(wrote.body[0].key, 'license_pay')
    assert.deepStrictEqual(wrote.body[0].value, {
      price: 8000, kaspi_qr_url: QR, phone: '77064060303', whatsapp: '77064060303', holder: 'Руслан И.', note: null,
    }, 'в базу — только проверенные поля')
    const okBody = await ok.json()
    assert.strictEqual(okBody.info.whatsapp, '77064060303')
    assert.strictEqual(okBody.warning, undefined, 'оба облака приняли — без предупреждения')
    assert.ok(wroteLic.url.includes('/rest/v1/vendor_settings?on_conflict=key'), 'та же запись — в облако лицензий')
    assert.deepStrictEqual(wroteLic.body, wrote.body, 'в облако лицензий — ровно то же, что в монитор')

    // Облако лицензий без таблицы (SQL не выполнен): сохранение для старых
    // касс не отменяется, но владелец видит, что новые кассы его не получат.
    licFails = true
    const half = await post(good)
    assert.strictEqual(half.status, 200, 'mon_settings записан — сохранение состоялось')
    assert.ok(/vendor_settings/.test((await half.json()).warning), 'предупреждение называет, чего не хватает')
    licFails = false

    // Пустая ссылка допустима: тогда касса просто предлагает перевод по номеру.
    assert.strictEqual((await post({ ...good, kaspi_qr_url: '' })).status, 200, 'без QR тоже можно')
    assert.strictEqual(wrote.body[0].value.kaspi_qr_url, null)
    assert.strictEqual((await post({ ...good, kaspi_qr_url: 'https://pay.kaspi.kz/pay/abc123' })).status, 200, 'pay.kaspi.kz принимается')
  } finally { global.fetch = real }
  console.log('реквизиты оплаты: OK')
}

// Сводка: сверху «Требует действия» — только когда в нём что-то есть
// (оплатили, заявки, касса не работает); дел нет — тонкая строка. Звонков и
// WhatsApp в сводке нет: сводка — про решения, звонят из карточки.
// «Платежи»: кто когда платит — до конца месяца (сумма плитки «Ожидается»),
// следующий месяц, а просроченные прошлого месяца — первыми, до 30 дней
async function testPayments() {
  const esbuild = await import('esbuild')
  const out = path.join(__dirname, '.payments-test.mjs')
  await esbuild.build({
    entryPoints: [path.join(__dirname, 'src', 'views', 'Payments.jsx')],
    bundle: true, format: 'esm', jsx: 'automatic', outfile: out,
    external: ['react', 'react/jsx-runtime', 'react-dom'], loader: { '.css': 'empty' },
  })
  try {
    const { paymentGroups, monthMoney } = await import(pathToFileURL(out).href + '?t=' + Date.now())
    const now = Date.parse('2026-12-14T10:00:00Z'), day = 86400000
    const at = (d) => new Date(now + d * day).toISOString()
    const list = [
      { id: 'a', customer: 'Береке', price: 8000, expires_at: at(3) },
      { id: 'b', customer: 'Айгерим', price: 8000, expires_at: at(5) },
      { id: 'c', customer: 'Самал', price: 10000, expires_at: at(10) },
      { id: 'd', customer: 'Жар', price: 8000, expires_at: at(-3) },
      { id: 'e', customer: 'Давно ушёл', price: 8000, expires_at: at(-60) },
      { id: 'f', customer: 'Отозвана', price: 8000, expires_at: at(2), revoked: true },
      { id: 'g', customer: 'Бессрочная', price: 8000, expires_at: null },
      { id: 'h', customer: 'Через два месяца', price: 8000, expires_at: at(60) },
      { id: 'i', customer: 'Январь', price: 9000, expires_at: at(25) },
      { id: 'j', customer: 'Просрочена с ноября', price: 7000, expires_at: at(-20) },
    ]
    const g = paymentGroups(list, now)
    assert.deepStrictEqual(g.map(x => x.id), ['overdue', 'month', 'next'], 'группы по календарю')
    assert.deepStrictEqual(g.map(x => x.title), ['Просрочены с прошлого месяца', 'До конца декабря', 'Январь'])
    assert.deepStrictEqual(g[1].items.map(c => c.id), ['d', 'a', 'b', 'c'], 'внутри — по дате, просроченные сверху')
    assert.strictEqual(g[1].sum, monthMoney(list, now).expected, 'сумма группы — та же, что на плитке «Ожидается»')
    assert.deepStrictEqual(g[0].items.map(c => c.id), ['j'], 'просрочка прошлого месяца — только последние 30 дней')
    assert.deepStrictEqual(g[2].items.map(c => c.id), ['i'], 'следующий месяц — без того, что дальше')
    assert.deepStrictEqual(paymentGroups([list[0]], now).map(x => x.id), ['month'], 'пустые группы не показываем')
  } finally { fs.rmSync(out, { force: true }) }
}

async function testSummaryReasons() {
  const esbuild = await import('esbuild')
  const out = path.join(__dirname, '.summary-test.mjs')
  await esbuild.build({
    entryPoints: [path.join(__dirname, 'src', 'views', 'Summary.jsx')],
    bundle: true, format: 'esm', jsx: 'automatic', outfile: out,
    external: ['react', 'react/jsx-runtime', 'react-dom'], loader: { '.css': 'empty' },
  })
  globalThis.localStorage ||= {
    store: { panel_pw: 'x' },
    getItem(k) { return this.store[k] ?? null },
    setItem(k, v) { this.store[k] = String(v) },
    removeItem(k) { delete this.store[k] },
  }
  const { renderToString } = await import('react-dom/server')
  const React = await import('react')
  const { default: Summary, paidCount, monthMoney } = await import(pathToFileURL(out).href)
  fs.unlinkSync(out)

  // Деньги за календарный месяц по UTC+5: 20.12.2026 13:45 местного.
  {
    const now = Date.parse('2026-12-20T08:45:00Z')
    const m = monthMoney([
      { price: 8000, expires_at: '2026-12-24T16:47:44Z', renewals: [{ amount: 8000, created_at: '2026-11-23T18:45:11Z' }] },
      { price: 8000, expires_at: '2026-12-28T03:57:37Z' },
      { price: null, expires_at: '2027-01-02T07:04:21Z' },
      // продление в 00:20 1 декабря по-местному — это декабрь, хотя по UTC ещё ноябрь
      { price: 8000, expires_at: '2027-03-01T09:19:58Z', renewals: [{ amount: 15000, created_at: '2026-11-30T19:20:00Z' }] },
      { price: 8000, expires_at: '2027-01-07T19:23:47Z', renewals: [{ amount: 8000, created_at: '2026-11-08T09:04:25Z' }, { amount: 8000, created_at: '2026-12-08T19:23:48Z' }] },
      { price: 5000, expires_at: '2026-12-10T05:00:00Z' }, // просрочена в этом месяце — всё ещё ждём
      { price: 8000, expires_at: '2026-09-29T19:00:00Z' }, // давно ушла — не ждём
      { price: 8000, expires_at: '2026-12-26T00:00:00Z', revoked: true },
      { price: 8000, expires_at: '2026-12-26T00:00:00Z', hidden: true, renewals: [{ amount: 100, created_at: '2026-12-02T00:00:00Z' }] },
      { price: 8000, expires_at: '2026-12-31T19:00:00Z' }, // 1 января 00:00 по-местному — уже январь
    ], now)
    assert.strictEqual(m.month, 'декабрь')
    assert.strictEqual(m.income, 23000, 'получено с 1-го числа по местному времени')
    assert.strictEqual(m.expected, 21000, 'ждём до конца месяца + просроченные в этом месяце')
    assert.strictEqual(m.soon.length, 3)
    assert.strictEqual(m.overdue, 1)
    assert.strictEqual(m.noPrice, 0)
  }

  const year = new Date(Date.now() + 300 * 86400000).toISOString()
  const data = {
    licenses: [
      { subject: 'A', id: 'A', customer: 'Rich smart', expires_at: year, telemetry: true, last_sale_at: null, price: 8000 },
      { subject: 'B', id: 'B', customer: 'Марал', expires_at: year, telemetry: true, last_sale_at: new Date(Date.now() - 5 * 86400000).toISOString() },
    ],
    trials: [],
  }
  const calm = renderToString(React.createElement(Summary, { data, onOpen() {}, onFilter() {} }))
  assert.ok(!/null|undefined|NaN/.test(calm.replace(/<[^>]+>/g, ' ')), 'в тексте сводки нет «null»/«NaN»')
  assert.ok(!calm.includes('Требуют внимания'), 'дел нет — блока «Требуют внимания» нет')
  assert.ok(calm.includes('сбоев нет'), 'вместо него — одна спокойная строка')
  assert.ok(calm.includes('Молчат') && calm.includes('3+ дня без продаж') && calm.includes('Деньги за ') && calm.includes('Получено'),
    'обзор всегда развёрнут')
  assert.ok(!/wa\.me|WhatsApp|tel:/.test(calm), 'звонков и WhatsApp в сводке нет')

  // «Я оплатил» — в «Требует действия», даже у отложенного клиента; кнопка
  // называет дату и сумму (цена ОДНОГО продления, без умножения).
  const paidAt = new Date(Date.now() - 2 * 60000).toISOString()
  const exp = new Date(Date.now() + 5 * 86400000)
  const paid = { subject: 'C', id: 'C', customer: 'Айгерим', expires_at: exp.toISOString(), price: 8000,
    telemetry: true, last_sale_at: null, paid_claim_at: paidAt, snoozed_until: '2999-01-01' }
  const withPaid = renderToString(React.createElement(Summary, { onOpen() {}, onFilter() {},
    data: { ...data, licenses: [...data.licenses, paid] } }))
  assert.ok(withPaid.includes('Требуют внимания'), 'есть дело — есть блок')
  assert.ok(withPaid.includes('Айгерим') && withPaid.includes('Оплатил'), 'оплативший — в «Требуют внимания»')
  // Когда нажал «Я оплатил» — в карточке клиента («Оплатил · сегодня 09:40»), см. тест карточки
  // Срок продления (от конца текущего) — в листе продления, он проверен в тесте карточки
  assert.ok(withPaid.includes('>Продлить<'), 'у оплатившего — кнопка «Продлить»')
  assert.ok(/Оплатил <b>8\s000 ₸/.test(withPaid) && !/24\s000/.test(withPaid), 'сумма — цена клиента как есть, без умножения')
  assert.strictEqual(paidCount([...data.licenses, paid]), 1, 'счётчик «оплатили» на вкладке')
  assert.strictEqual(paidCount([{ ...paid, renewals: [{ created_at: new Date().toISOString() }] }]), 0,
    'продлили после нажатия — счётчик гаснет')

  // Касса прислала SOS за сутки и с тех пор не выходила на связь.
  const sos = { subject: 'D', id: 'D', customer: 'Сауна «Жар»', expires_at: year, telemetry: true,
    last_sos: { status: 'invalid' }, last_sos_at: new Date(Date.now() - 3600000).toISOString(),
    last_seen_at: new Date(Date.now() - 5 * 3600000).toISOString() }
  const withSos = renderToString(React.createElement(Summary, { onOpen() {}, onFilter() {},
    data: { ...data, licenses: [...data.licenses, sos, { ...sos, subject: 'E', id: 'E', customer: 'Вылечилась',
      last_seen_at: new Date().toISOString() }] } }))
  assert.ok(withSos.includes('Сбой ·') && withSos.includes('Сауна «Жар»'), 'лежащая касса — в делах')
  assert.ok(!withSos.includes('Вылечилась'), 'вышедшая на связь после SOS — нет')
  // Плитки считают то же, что фильтры «Клиентов»: точка — один клиент, истёкшие
  // (до 30 дней) — в «Истекают».
  const iso = (d) => new Date(Date.now() + d * 86400000).toISOString()
  const many = { points: [{ id: 'P', name: 'Нұр' }], trials: [], licenses: [
    { id: '1', subject: '1', customer: 'Нұр-1', point_id: 'P', expires_at: iso(40) },
    { id: '2', subject: '2', customer: 'Нұр-2', point_id: 'P', expires_at: iso(40) },
    { id: '3', subject: '3', customer: 'Арман', expires_at: iso(-4) },
    { id: '4', subject: '4', customer: 'Ушёл', expires_at: iso(-40) },
    { id: '5', subject: '5', customer: 'Самал', expires_at: iso(9) }] }
  const tiles = renderToString(React.createElement(Summary, { onOpen() {}, onFilter() {}, data: many })).replace(/<!-- -->/g, '')
  const tile = (label) => tiles.match(new RegExp(`>${label}<svg.*?class="cell-n[^"]*">(\\d+)<`))?.[1]
  assert.strictEqual(tile('Платят'), '2', 'точка с двумя кассами — один клиент')
  assert.strictEqual(tile('Истекают'), '2', 'истекает и недавно истёкшая; давно ушедшая — нет')
  console.log('сводка: OK')
}

// Плашка «названия совпадают / не совпадают» в «Названиях»: кириллица и
// латиница сводятся к одному скелету, окончания не мешают.
async function testNameMatch() {
  const { nameMatch } = await import('./src/names.js')
  assert.strictEqual(nameMatch('Кока-кола 1л ж/б', 'Coca-Cola 1 л'), true, 'кириллица = латиница')
  assert.strictEqual(nameMatch('Рис девзира 1кг фас', 'Хлеб Бородинский'), false, 'чужой товар — не совпадает')
  assert.strictEqual(nameMatch('Хлеб Бородинский', 'Хлеб «Бородинский» нарезка'), true)
  assert.strictEqual(nameMatch('Сникерс', 'Snickers 50 g'), true)
  assert.strictEqual(nameMatch('Пепси 0.5', 'Фанта 0,5 л'), false, 'одни цифры и литры — не совпадение')
  assert.strictEqual(nameMatch('Товар', ''), null, 'сравнивать не с чем — null')
  console.log('совпадение названий: OK')
}


// Колонка, которой нет в базе, выглядела как «данных нет»: журнал кассы вечно
// «запрошен», а сохранять его некуда. Панель отступала по колонкам МОЛЧА —
// и причину приходилось искать в Supabase, мимо самой панели.
// Команда кассе из панели: слово из закрытого списка → строка лицензии →
// функция status передаст кассе. Список сверяется и здесь: панель не даёт
// заказать то, чего касса не умеет.
async function testCmdRoute() {
  const tmp = path.join(os.tmpdir(), 'imag_panel_cmd_test_' + Date.now() + '.mjs')
  fs.copyFileSync(WORKER_PATH, tmp)
  let worker
  try { worker = (await import(pathToFileURL(tmp).href)).default } finally { fs.unlinkSync(tmp) }
  const call = (body) => worker.fetch(new Request('https://x.test/api/requestCmd', {
    method: 'POST', headers: { 'x-panel-key': 'secret' }, body: JSON.stringify(body),
  }), { PANEL_PASSWORD: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k' })

  assert.strictEqual((await call({ cmd: 'restart' })).status, 400, 'без id — 400')
  {
    const r = await call({ id: 'L1', cmd: 'format_c' })
    assert.strictEqual(r.status, 400, 'чужое слово панель не отправляет')
    assert.ok((await r.json()).error.includes('restart'), 'и называет, что умеет')
  }
  const real = global.fetch
  let patched = null
  global.fetch = async (url, init) => {
    if (init?.method === 'PATCH') { patched = JSON.parse(init.body); return new Response(null, { status: 204 }) }
    return new Response('[]', { status: 200 })
  }
  await call({ id: 'L1', cmd: 'restart' })
  assert.strictEqual(patched.cmd, 'restart', 'слово легло в строку лицензии')
  assert.ok(patched.cmd_requested_at, 'с меткой времени — по ней касса отличает новую просьбу')
  await call({ id: 'L1', cmd: null })
  global.fetch = real
  assert.strictEqual(patched.cmd, null, 'отмена чистит слово')
  assert.strictEqual(patched.cmd_requested_at, null, 'и метку')
  // «Обновления»: одна касса — по id, касса точки — вся точка разом
  const upd = (body) => worker.fetch(new Request('https://x.test/api/updates/set', {
    method: 'POST', headers: { 'x-panel-key': 'secret' }, body: JSON.stringify(body),
  }), { PANEL_PASSWORD: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k' })
  assert.strictEqual((await upd({ id: 'L1' })).status, 400, 'без on — 400, а не «выключить»')
  let point = null, where = null, bad = false
  global.fetch = async (url, init) => {
    if (init?.method === 'PATCH') {
      where = String(url).split('?')[1]; patched = JSON.parse(init.body)
      return bad ? new Response(`{"code":"PGRST204","message":"Could not find the 'updates_off' column"}`, { status: 400 }) : new Response(null, { status: 204 })
    }
    return new Response(JSON.stringify(String(url).includes('id=eq.L1') ? [{ id: 'L1', point_id: point }] : []), { status: 200 })
  }
  try {
    assert.strictEqual((await upd({ id: 'L1', on: false })).status, 200)
    assert.deepStrictEqual([where, patched], ['id=eq.L1', { updates_off: true }])
    point = 'P1'
    await upd({ id: 'L1', on: true })
    assert.deepStrictEqual([where, patched], ['point_id=eq.P1', { updates_off: false }], 'вся точка')
    where = null
    assert.strictEqual((await upd({ id: 'НЕТ', on: false })).status, 404)
    assert.strictEqual(where, null, 'чужого не тронули')
    bad = true
    const r = await upd({ id: 'L1', on: false })
    assert.strictEqual(r.status, 502); assert.ok((await r.json()).error.includes('updates_off'), 'называет колонку')
  } finally { global.fetch = real }
  console.log('команды кассе: OK')
}

// Одобрение заявки — та же форма, что выпуск лицензии: цена и телефон
// записываются сразу. Раньше их не было вовсе, и «Ожидается за 30 дней» в
// сводке врало. Колонки price/contact добавлены ALTER-ами позже — без них
// одобрение не падает, а повторяется без этой пачки.
async function testApproveRoute() {
  const tmp = path.join(os.tmpdir(), 'imag_panel_approve_test_' + Date.now() + '.mjs')
  fs.copyFileSync(WORKER_PATH, tmp)
  let worker
  try { worker = (await import(pathToFileURL(tmp).href)).default } finally { fs.unlinkSync(tmp) }
  const call = (body) => worker.fetch(new Request('https://x.test/api/requests/approve', {
    method: 'POST', headers: { 'x-panel-key': 'secret' }, body: JSON.stringify(body),
  }), { PANEL_PASSWORD: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k' })

  const real = global.fetch
  const posted = []
  let failExtra = false
  global.fetch = async (url, init) => {
    if (init?.method === 'POST' && String(url).includes('/rest/v1/licenses')) {
      const b = JSON.parse(init.body)
      posted.push(b)
      if (failExtra && ('price' in b || 'contact' in b)) {
        return new Response('{"code":"PGRST204","message":"Could not find the \'price\' column"}', { status: 400 })
      }
      return new Response(JSON.stringify([{ id: 'IMAG-NEW', expires_at: b.expires_at }]), { status: 201 })
    }
    return new Response('[]', { status: 200 })     // дублей на этот компьютер нет
  }
  try {
    const r = await call({ machine_id: 'pc-1', customer: ' Кафе «Самал» ', days: 30, terminals: 2,
      price: 9000, contact: '+7 702 111 22 33' })
    assert.strictEqual(r.status, 200, 'одобрение проходит')
    const b = posted[0]
    assert.strictEqual(b.machine_id, 'PC-1', 'код компьютера — заглавными, как его ищет claim')
    assert.strictEqual(b.customer, 'Кафе «Самал»')
    assert.strictEqual(b.price, 9000, 'цена записана при одобрении')
    assert.strictEqual(b.contact, '+7 702 111 22 33', 'и телефон')
    assert.strictEqual(b.terminals, 2)
    assert.ok(b.expires_at && new Date(b.expires_at) > new Date(), 'срок в будущем')
    assert.strictEqual(b.notes, 'Одобрено по заявке из панели', 'без заметки — пометка, откуда лицензия')

    posted.length = 0
    await call({ machine_id: 'PC-2', customer: 'Без цены', days: 0, price: '', contact: '', notes: 'звонить после 11' })
    assert.ok(!('price' in posted[0]), 'пустая цена не превращается в ноль')
    assert.ok(!('contact' in posted[0]), 'пустой телефон не пишется')
    assert.strictEqual(posted[0].expires_at, null, '0 дней — бессрочная, как раньше')
    assert.strictEqual(posted[0].notes, 'звонить после 11', 'заметка из формы')

    posted.length = 0
    failExtra = true
    const old = await call({ machine_id: 'PC-3', customer: 'Старая база', days: 30, price: 8000, contact: '+7 700' })
    assert.strictEqual(old.status, 200, 'нет колонок цены/телефона — одобрение всё равно проходит')
    assert.strictEqual(posted.length, 2, 'вторая попытка — без цены и телефона')
    assert.ok(!('price' in posted[1]) && posted[1].machine_id === 'PC-3')
  } finally { global.fetch = real }
  console.log('одобрение заявки с ценой и телефоном: OK')
}

// Версия кассы в списке клиентов. Живая (из телеметрии usage_state) важнее
// застывшей в заявке триала; а пока SQL с колонкой не выполнен, падение
// запроса не должно стоить ВСЕЙ телеметрии — отступаем на старый список.
async function testAppVersion() {
  const tmp = path.join(os.tmpdir(), 'imag_panel_ver_test_' + Date.now() + '.mjs')
  fs.copyFileSync(WORKER_PATH, tmp)
  let worker
  try { worker = (await import(pathToFileURL(tmp).href)).default } finally { fs.unlinkSync(tmp) }
  const clients = () => worker.fetch(new Request('https://x.test/api/clients', {
    method: 'POST', headers: { 'x-panel-key': 'secret' }, body: '{}',
  }), { PANEL_PASSWORD: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k' })

  const real = global.fetch
  try {
    global.fetch = async (url) => {
      const u = String(url)
      if (u.includes('/licenses?select=')) {
        return new Response(JSON.stringify([{ id: 'L1', customer: 'Назым', machine_id: 'M1' }]), { status: 200 })
      }
      if (u.includes('/usage_state?')) {
        return new Response(JSON.stringify([
          { subject: 'L1', registers: 1, locations: 1, last_sale_at: null, updated_at: '2026-08-24', app_version: '1.26.15' },
        ]), { status: 200 })
      }
      return new Response('[]', { status: 200 })
    }
    let d = await (await clients()).json()
    assert.strictEqual(d.licenses[0].app_version, '1.26.15', 'версия из телеметрии видна у платящего')

    // Колонки ещё нет: первый запрос с app_version падает — телеметрия обязана
    // приехать по старому списку колонок, а не пропасть.
    let stateCalls = 0
    global.fetch = async (url) => {
      const u = String(url)
      if (u.includes('/licenses?select=')) {
        return new Response(JSON.stringify([{ id: 'L1', customer: 'Назым', machine_id: 'M1' }]), { status: 200 })
      }
      if (u.includes('/usage_state?')) {
        stateCalls++
        if (u.includes('app_version')) {
          return new Response('{"message":"column usage_state.app_version does not exist"}', { status: 400 })
        }
        return new Response(JSON.stringify([
          { subject: 'L1', registers: 2, locations: 1, last_sale_at: null, updated_at: '2026-08-24' },
        ]), { status: 200 })
      }
      return new Response('[]', { status: 200 })
    }
    d = await (await clients()).json()
    assert.strictEqual(stateCalls, 2, 'после падения запрос повторён без версии')
    assert.strictEqual(d.licenses[0].registers, 2, 'телеметрия не потеряна')
    assert.strictEqual(d.licenses[0].app_version, null, 'версии честно нет, а не мусор')
  } finally { global.fetch = real }
  console.log('версия кассы у клиентов: OK')
}

async function testMissingColumns() {
  const tmp = path.join(os.tmpdir(), 'imag_panel_cols_test_' + Date.now() + '.mjs')
  fs.copyFileSync(WORKER_PATH, tmp)
  let worker
  try { worker = (await import(pathToFileURL(tmp).href)).default } finally { fs.unlinkSync(tmp) }

  const real = global.fetch
  try {
    // Supabase не принимает две последние колонки — как если бы ALTER не выполнили.
    const asked = []
    global.fetch = async (url) => {
      const u = String(url)
      asked.push(u)
      if (u.includes('/licenses?select=')) {
        // Колонки под журнал в базе нет — как если бы ALTER не выполнили.
        if (u.includes('last_log_at')) {
          return new Response('{"message":"column licenses.last_log_at does not exist"}', { status: 400 })
        }
        return new Response('[]', { status: 200 })
      }
      return new Response('[]', { status: 200 })
    }
    const r = await worker.fetch(new Request('https://x.test/api/clients', {
      method: 'POST', headers: { 'x-panel-key': 'secret' }, body: '{}',
    }), { PANEL_PASSWORD: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k' })
    const d = await r.json()
    assert.ok(Array.isArray(d.missingCols), 'панель отчитывается, что выбросила')
    assert.ok(d.missingCols.includes('last_log_at'), 'и называет колонку: ' + JSON.stringify(d.missingCols))
    assert.ok(Array.isArray(d.licenses), 'но клиентов всё равно отдаёт — без списка панель бесполезна')
    // Текст журнала в списке не запрашивается вовсе: до 30 КБ на клиента при
    // каждом обновлении панели ради строчки «получен тогда-то».
    assert.ok(!asked.some(u => /licenses\?select=[^&]*last_log(?!_at)/.test(u)),
      'список клиентов не тянет тексты журналов')
  } finally { global.fetch = real }
  console.log('отсутствующие колонки названы: OK')
}


// Карточка клиента не покрывалась отрисовкой: она видна только при выбранном
// клиенте, и забытый импорт (useApi) собирался без ошибки, а падал уже у
// вендора — ровно посреди разбора аварии. Рендерим её отдельно.
async function testClientCardRender() {
  const esbuild = await import('esbuild')
  const out = path.join(__dirname, '.card-render-test.mjs')
  await esbuild.build({
    entryPoints: [path.join(__dirname, 'src', 'views', 'ClientCard.jsx')],
    bundle: true, format: 'esm', jsx: 'automatic', outfile: out,
    external: ['react', 'react/jsx-runtime', 'react-dom'], loader: { '.css': 'empty' },
  })
  globalThis.localStorage ||= {
    store: { panel_pw: 'x' },
    getItem(k) { return this.store[k] ?? null },
    setItem(k, v) { this.store[k] = String(v) },
    removeItem(k) { delete this.store[k] },
  }
  const { renderToString } = await import('react-dom/server')
  const React = await import('react')
  const out2 = out.replace('.mjs', '-2.mjs')
  fs.copyFileSync(out, out2)
  const { default: ClientCard } = await import(pathToFileURL(out).href)
  fs.unlinkSync(out)

  const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)
  const c = {
    subject: 'a1', id: 'a1', customer: 'Назым', kind: 'license', machine_id: 'M1',
    expires_at: new Date(Date.now() + 30 * 86400000).toISOString(),
    last_seen_at: new Date(Date.now() - 9 * 60000).toISOString(),
    log_requested_at: new Date(Date.now() - 53 * 60000).toISOString(),
    last_log_at: null, telemetry: true, days: [{ day: day(1), revenue: 1000, receipts: 2 }],
    renewals: [],
  }
  const html = renderToString(React.createElement(ClientCard, {
    c, onBack() {}, onChanged() {}, kaspiPhone: '', cities: [], missingCols: ['last_log', 'last_log_at'],
  }))
  assert.ok(html.includes('Назым'), 'карточка отрисовалась')
  // Выручки клиентов в панели нет (решение владельца): главное — срок и работает ли касса
  assert.ok(!/ыручка|редний чек|лучший день/.test(html), 'выручки и чеков в карточке нет')
  assert.ok(html.includes('через 30 дней') && html.includes('связь 9 мин'), 'срок и связь — на месте')
  const forever = renderToString(React.createElement(ClientCard, { c: { ...c, expires_at: null }, onBack() {}, onChanged() {}, missingCols: [] }))
  assert.ok(forever.includes('бессрочная'), 'выданная раньше бессрочная показывается')
  // Связь после запроса — значит виновата не касса, и это должно быть сказано.
  assert.ok(html.includes('ПОСЛЕ запроса'), 'сказано, что касса выходила на связь после запроса')
  // Колонок нет — сохранять журнал некуда, и молчать об этом нельзя.
  assert.ok(html.includes('нет колонок под журнал'), 'названа причина: нет колонок')

  // Вылечившаяся касса не должна неделю висеть красным: к вечно красному
  // привыкают и перестают его читать.
  const sosOld = new Date(Date.now() - 3 * 3600000).toISOString()
  const withSos = (seenAt) => renderToString(React.createElement(ClientCard, {
    c: { ...c, last_sos: { status: 'invalid', app: '1.26.12' }, last_sos_at: sosOld, last_seen_at: seenAt },
    onBack() {}, onChanged() {}, kaspiPhone: '', cities: [], missingCols: [],
  }))
  const stillBad = withSos(new Date(Date.now() - 5 * 3600000).toISOString())
  assert.ok(stillBad.includes('Сбой ·') && stillBad.includes('tile red'), 'связи после SOS не было — кричим')
  const recovered = withSos(new Date(Date.now() - 60000).toISOString())
  assert.ok(recovered.includes('с тех пор на связи'), 'вылечилась — говорим спокойно')

  // Управление кассой: отправленная команда видна со статусом, выполненная —
  // с результатом. Красный про отсутствующие колонки — той же честности, что
  // у журнала: кнопка, которая молча ставит метку в никуда, хуже отсутствия.
  const base = { onBack() {}, onChanged() {}, kaspiPhone: '', cities: [] }
  const sent = renderToString(React.createElement(ClientCard, {
    ...base, missingCols: [],
    c: { ...c, cmd: 'restart', cmd_requested_at: new Date(Date.now() - 120000).toISOString(), cmd_done_at: null },
  }))
  assert.ok(sent.includes('Управление кассой'), 'блок управления есть')
  assert.ok(sent.includes('перезапуск кассы') && sent.includes('заберёт при выходе на связь'),
    'отправленная команда названа по-русски и со сроком')
  assert.ok(sent.includes('Отменить'), 'пока касса не забрала — можно передумать')
  const done = renderToString(React.createElement(ClientCard, {
    ...base, missingCols: [],
    c: { ...c, cmd: 'resync', cmd_requested_at: new Date(Date.now() - 600000).toISOString(),
         cmd_done_at: new Date(Date.now() - 60000).toISOString(), cmd_result: 'справочник: 120, написания: 7' },
  }))
  assert.ok(done.includes('выполнено') && done.includes('справочник: 120'),
    'выполненная команда показывает отчёт кассы')
  const noCols = renderToString(React.createElement(ClientCard, {
    ...base, missingCols: ['cmd', 'cmd_requested_at'], c,
  }))
  assert.ok(noCols.includes('нет колонок под команды'), 'нет колонок — сказано прямо')
  assert.ok(!recovered.includes('tile red'), 'и не красным')

  // «Я оплатил» с кассы: пометка со временем и кнопкой продления. После
  // продления (запись в истории позже нажатия) и без колонки — пометки нет.
  const paidAt = new Date(Date.now() - 4 * 60000).toISOString()
  const hm = new Date(paidAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
  const paid = renderToString(React.createElement(ClientCard, { ...base, missingCols: [], c: { ...c, paid_claim_at: paidAt } }))
  assert.ok(paid.includes('>Оплатил<') && paid.includes(`сегодня ${hm}`), 'пометка «оплатил» со временем нажатия')
  assert.strictEqual((paid.match(/>Продлить</g) || []).length, 1, 'кнопка «Продлить» одна — в пометке второй нет')
  const renewedAfter = renderToString(React.createElement(ClientCard, { ...base, missingCols: [],
    c: { ...c, paid_claim_at: paidAt, renewals: [{ created_at: new Date().toISOString(), days: 30 }] } }))
  assert.ok(!renewedAfter.includes('>Оплатил<'), 'продлили после нажатия — пометки нет')
  const noColumn = renderToString(React.createElement(ClientCard, { ...base, missingCols: ['paid_claim_at'], c }))
  assert.ok(!noColumn.includes('>Оплатил<'), 'колонки нет — карточка рисуется без пометки')

  // Шапка карточки: «Продлить» и звонок под именем, WhatsApp у клиентов нет;
  // «Отозвать» — только в «⋯», на виду его нет; журнал — в «Обслуживании».
  const head = renderToString(React.createElement(ClientCard, { ...base, missingCols: [], c: { ...c, contact: '+7 701 555 12 34', price: 8000 } }))
  assert.ok(head.includes('href="tel:+77015551234"'), 'звонок — ссылкой tel:')
  assert.ok(!/wa\.me|WhatsApp/.test(head), 'WhatsApp у клиентов нет')
  assert.ok(!head.includes('Отозвать'), '«Отозвать» не на виду, а в «⋯»')
  assert.ok(head.includes('>Обслуживание<') && head.includes('Журнал кассы'), 'журнал и перезапуск свёрнуты в «Обслуживание»')
  assert.ok(head.indexOf('>Продлить<') < head.indexOf('>Обслуживание<'), '«Продлить» — выше обслуживания')

  // Лист продления: сумма — цена ОДНОГО продления, не умножается; срок — от
  // конца текущего.
  const { RenewSheet } = await import(pathToFileURL(out2).href)
  const exp = new Date(Date.now() + 5 * 86400000)
  const sheet = renderToString(React.createElement(RenewSheet, { c: { ...c, price: 8000, expires_at: exp.toISOString() }, onClose() {}, onDone() {} }))
  const to = new Date(exp.getTime() + 30 * 86400000).toLocaleDateString('ru-RU')
  assert.ok(sheet.includes('Проверьте, что деньги пришли в Kaspi'), 'лист напоминает проверить Kaspi')
  assert.ok(sheet.includes('Деньги пришли — продлить'), 'главная кнопка — «Деньги пришли — продлить»')
  assert.ok(sheet.includes(to), 'срок — от конца текущего: ' + to)
  assert.ok(/value="8\s000"/.test(sheet), 'сумма подставлена из цены клиента и редактируется')
  assert.ok(sheet.includes('30 дн') && sheet.includes('90 дн') && sheet.includes('1 год'), 'срок — чипами')
  fs.unlinkSync(out2)
  console.log('карточка клиента: OK')
}


// Вкладка «Ждут кода» — те написания, у которых штрихкода ЕЩЁ НЕТ. Искать там
// по коду нельзя в принципе, а панель советовала «попробуйте название или код»
// и оставляла вендора в недоумении: где же тогда привязано (24.08.2026).
// Поиск по словарю — общий, а не по текущей вкладке. Внутри одной вкладки он
// врал: у ждущих кода штрихкода ещё нет, и поиск по коду там пуст всегда — а
// пустота читалась как «нет в словаре» (24.08.2026, дважды подряд).
async function testAliasSearch() {
  const src = fs.readFileSync(path.join(__dirname, 'src', 'views', 'Aliases.jsx'), 'utf8')
  assert.ok(src.includes("api('aliases/search'"), 'ищем на сервере по всем вкладкам')
  assert.ok(!src.includes("list = list.filter(r => String(r.raw_name"),
    'фильтрация внутри текущей вкладки убрана')
  assert.ok(src.includes('showStatus'), 'у находки видно её состояние')
  assert.ok(src.includes('во вкладке'), 'и названо вкладкой, где её потом искать')

  const tmp = path.join(os.tmpdir(), 'imag_panel_search_test_' + Date.now() + '.mjs')
  fs.copyFileSync(WORKER_PATH, tmp)
  let worker
  try { worker = (await import(pathToFileURL(tmp).href)).default } finally { fs.unlinkSync(tmp) }
  const call = (p, body) => worker.fetch(new Request('https://x.test' + p, {
    method: 'POST', headers: { 'x-panel-key': 'secret' }, body: JSON.stringify(body || {})
  }), { PANEL_PASSWORD: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k',
       MONITOR_SUPABASE_URL: 'https://mon.test', MONITOR_SUPABASE_SERVICE_ROLE_KEY: 'mk' })

  const short = await call('/api/aliases/search', { q: 'ко' })
  assert.deepStrictEqual((await short.json()).rows, [], 'запрос короче трёх символов в базу не ходит')

  const real = global.fetch
  let asked = ''
  global.fetch = async (url) => {
    const u = String(url)
    if (u.includes('mon_barcodes')) return new Response(JSON.stringify([]), { status: 200 })
    asked = u
    return new Response(JSON.stringify([
      // одно написание из двух точек: в поиске это ОДНА находка
      { id: 1, raw_name_norm: 'дизи', raw_name: 'ДИЗИ', status: 'approved', barcode: '4870204391237', hits: 2, updated_at: '2026-08-01' },
      { id: 2, raw_name_norm: 'дизи', raw_name: 'ДИЗИ', status: 'approved', barcode: '4870204391237', hits: 1, updated_at: '2026-08-20' },
      { id: 3, raw_name_norm: 'дизи мини', raw_name: 'ДИЗИ мини', status: 'rejected', barcode: null, hits: 1, updated_at: '2026-08-10' },
    ]), { status: 200 })
  }
  const d = await (await call('/api/aliases/search', { q: 'дизи' })).json()
  global.fetch = real
  assert.ok(!asked.includes('status=eq.'), 'состояние не фильтруем — ищем по всем трём вкладкам: ' + asked)
  assert.ok(asked.includes('raw_name.ilike.') && asked.includes('barcode.ilike.'),
    'ищем и по названию, и по коду')
  assert.strictEqual(d.rows.length, 2, 'строки одного написания схлопнуты в одну находку')
  const byName = Object.fromEntries(d.rows.map(r => [r.raw_name_norm, r.status]))
  assert.strictEqual(byName['дизи'], 'approved', 'состояние находки видно')
  assert.strictEqual(byName['дизи мини'], 'rejected', 'отклонённые тоже находятся')
  console.log('поиск в «Названиях»: OK')
}

// Увеличение фотографии накладной. Страница зумом не тянется — панель работает
// как приложение, — поэтому просмотр свой, и он обязан хотя бы собираться и
// рисоваться: сломанный импорт тут виден только на телефоне.
async function testPhotoView() {
  const esbuild = await import('esbuild')
  const out = path.join(__dirname, '.photo-render-test.mjs')
  await esbuild.build({
    entryPoints: [path.join(__dirname, 'src', 'ui.jsx')],
    bundle: true, format: 'esm', jsx: 'automatic', outfile: out,
    external: ['react', 'react/jsx-runtime', 'react-dom'], loader: { '.css': 'empty' },
  })
  const { renderToString } = await import('react-dom/server')
  const React = await import('react')
  const { PhotoView } = await import(pathToFileURL(out).href)
  fs.unlinkSync(out)
  const html = renderToString(React.createElement(PhotoView, {
    src: 'data:image/jpeg;base64,AAAA', alt: 'Фото накладной', onClose: () => {},
  }))
  assert.ok(html.includes('data:image/jpeg;base64,AAAA'), 'снимок в просмотре есть')
  assert.ok(html.includes('Закрыть'), 'и его есть чем закрыть — на телефоне это единственный выход')

  const src = fs.readFileSync(path.join(__dirname, 'src', 'views', 'Invoices.jsx'), 'utf8')
  assert.ok(src.includes('PhotoView') && src.includes('setPhoto('),
    'фото в карточке открывает просмотр')
  console.log('увеличение фото: OK')
}

// Список «Клиенты» по точкам: строка точки собирает кассы, касса без точки
// и пробные остаются как были, срок — самый ранний.
async function testPointGrouping() {
  const { groupByPoint, searchText } = await import('./src/points.js')
  const day = (shift) => new Date(Date.now() + shift * 86400000).toISOString()
  const lic = (o) => ({ kind: 'license', revoked: false, hidden: false, telemetry: true, days: [], ...o })
  const sale1 = day(-1), sale2 = day(-3)
  const rows = groupByPoint([
    lic({ id: 'a', subject: 'a', customer: 'Улжан 1', point_id: 7, expires_at: day(30), revenue7: 6500000, revenue30: 20000000, receipts30: 4000, last_sale_at: sale1, days: [{ day: '2026-12-01', revenue: 100, receipts: 2 }] }),
    lic({ id: 'b', subject: 'b', customer: 'Улжан 2', point_id: 7, expires_at: day(30), revenue7: 1400000, revenue30: 5000000, receipts30: 1000, last_sale_at: sale2, contact: '+7 700', days: [{ day: '2026-12-01', revenue: 50, receipts: 1 }] }),
    lic({ id: 'c', subject: 'c', customer: 'Марал', point_id: null, expires_at: day(1), revenue7: 5100000 }),
  ], [{ kind: 'trial', subject: 't1', customer: 'Проба' }], [{ id: 7, name: 'Улжан' }, { id: 8, name: 'Пустая' }])
  assert.deepStrictEqual(rows.map(r => r.subject), ['point:7', 'c', 't1'], 'точка одной строкой, без точки и пробные — как были; пустая точка не показывается')
  const p = rows[0]
  assert.strictEqual(p.customer, 'Улжан')
  assert.strictEqual(p.members.length, 2)
  assert.strictEqual(p.last_sale_at, sale1, 'последняя продажа — самая свежая из касс')
  assert.ok(!Object.keys(p).some(k => /revenue|avgCheck|days/.test(k)), 'выручку точки панель не считает — владельцу она не нужна')
  assert.strictEqual(p.contact, '+7 700')
  assert.ok(searchText(p).includes('улжан 2'), 'поиск находит точку по имени кассы')
  // Истекает одна касса — истекает точка. Срок — одна строка: второй вызов
  // day(5) мог попасть в следующую миллисекунду, и тест падал через раз.
  const in5 = day(5)
  const [q] = groupByPoint([
    lic({ id: 'x', subject: 'x', customer: 'К1', point_id: 1, expires_at: day(40) }),
    lic({ id: 'y', subject: 'y', customer: 'К2', point_id: 1, expires_at: in5 }),
  ], [], [{ id: 1, name: 'Точка' }])
  assert.strictEqual(q.expires_at, in5, 'срок точки — самый ранний из живых касс')
  console.log('список по точкам: OK')
}

// ── Общий каталог техкарт ─────────────────────────────────────────────
// Своды (3+ кафе, медиана) строит облако; панель пересчитывает свод при
// открытии, показывает, что уже стоит на кассах, и проверяет правку вендора
// до облака — чтобы ответить по-человечески сразу.
async function testTechcards() {
  const { techcardTpl, TC_BUCKETS } = await import('./public/_worker.js')
  // Граммов нет: строка — продукт, единица, корзина «сколько примерно»
  assert.ok(techcardTpl({ name: 'П', section: 'Горячее', lines: [{ product: 'Рис', unit: 'г', b: '60-100' }] }).error, 'название из одной буквы — отказ')
  assert.match(techcardTpl({ name: 'Плов', lines: [{ product: 'Рис', unit: 'г', b: '60-100' }] }).error, /раздел/, 'без раздела — отказ: по нему касса заводит категорию')
  assert.match(techcardTpl({ name: 'Плов', section: 'Горячее', lines: [{ product: 'Рис', unit: 'г' }] }).error, /сколько примерно/, 'без корзины — отказ')
  assert.match(techcardTpl({ name: 'Плов', section: 'Горячее', lines: [{ product: 'Рис', qty: 100, unit: 'г' }] }).error, /сколько примерно/, 'граммы вместо корзины — отказ')
  assert.match(techcardTpl({ name: 'Плов', section: 'Горячее', lines: [{ product: 'Яйцо', unit: 'шт', b: '60-100' }] }).error, /сколько примерно/, 'корзина чужой единицы — отказ')
  assert.match(techcardTpl({ name: 'Плов', section: 'Горячее', lines: [{ product: 'Рис', unit: 'кг', b: '0-10' }] }).error, /г, мл или шт/)
  assert.match(techcardTpl({ name: 'Плов', section: 'Горячее', lines: [] }).error, /нет ни одного/)
  assert.match(techcardTpl({ name: 'Плов', section: 'Горячее', out_b: '350', lines: [{ product: 'Рис', unit: 'г', b: '60-100' }] }).error, /Выход/)
  assert.deepStrictEqual(techcardTpl({ name: ' Плов ', section: 'Горячее', out_b: '200-400', cook_min: '',
    lines: [{ product: 'Рис', unit: 'г', b: '60-100', qty: 100 }, { product: 'Тесто', unit: 'г', b: '30-60', prep: true }] }).tpl,
  { name: 'Плов', section: 'Горячее', out_b: '200-400', cook_min: null,
    lines: [{ product: 'Рис', unit: 'г', b: '60-100' }, { product: 'Тесто', unit: 'г', b: '30-60', prep: true }] },
  'корзина вместо граммов (лишние граммы не уходят), пустое время, пометка заготовки')

  const tmp = path.join(os.tmpdir(), 'imag_panel_tc_test_' + Date.now() + '.mjs')
  fs.copyFileSync(WORKER_PATH, tmp)
  let worker
  try { worker = (await import(pathToFileURL(tmp).href)).default } finally { fs.unlinkSync(tmp) }
  const call = (p, body) => worker.fetch(new Request('https://x.test' + p, {
    method: 'POST', headers: { 'x-panel-key': 'secret' }, body: JSON.stringify(body || {})
  }), { PANEL_PASSWORD: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k',
       MONITOR_SUPABASE_URL: 'https://mon.test', MONITOR_SUPABASE_SERVICE_ROLE_KEY: 'mk' })

  assert.strictEqual((await call('/api/techcards/approve', { kind: 'dish' })).status, 400, 'одобрение без свода — 400')
  assert.strictEqual((await call('/api/techcards/approve', { kind: 'dish', grp: 'плов', tpl: { name: 'Плов' } })).status, 400, 'кривая правка — 400 до облака')
  assert.strictEqual((await call('/api/techcards/reject', { kind: 'x', grp: 'плов' })).status, 400)
  assert.strictEqual((await call('/api/techcards/withdraw', { kind: 'x', grp: 'плов' })).status, 400, 'снятие: чужой kind — 400 до облака')
  assert.strictEqual((await call('/api/techcards/withdraw', { kind: 'dish' })).status, 400, 'снятие без grp — 400')
  assert.strictEqual((await call('/api/techcards/нет', {})).status, 404)

  const real = global.fetch
  try {
    // SQL ещё не выполнен — внятная подсказка, что выполнить
    global.fetch = async () => new Response(JSON.stringify({ code: 'PGRST202', message: 'Could not find the function public.mon_tc_rebuild' }), { status: 404 })
    const miss = await call('/api/techcards/list', {})
    assert.strictEqual(miss.status, 502)
    assert.match((await miss.json()).error, /techcards-schema\.sql/)

    // Список: сперва пересчёт свода, затем очередь и что уже на кассах
    const asked = []
    global.fetch = async (url, init) => {
      const u = String(url)
      asked.push((init?.method || 'GET') + ' ' + u)
      if (u.includes('/rpc/mon_tc_rebuild')) return new Response('2', { status: 200 })
      if (u.includes('/mon_tc_review')) return new Response(JSON.stringify([{ kind: 'dish', grp: 'плов', name: 'плов', points: 4, lines: [] }]), { status: 200 })
      if (u.includes('/mon_tc_templates')) {
        assert.match(u, /select=[^&]*\bout_b\b/, 'шаблон на кассах — с корзиной выхода')
        return new Response(JSON.stringify([{ kind: 'dish', grp: 'плов', name: 'Плов', version: 2 }]), { status: 200 })
      }
      if (u.includes('/rpc/mon_tc_approve')) {
        const b = JSON.parse(init.body)
        assert.deepStrictEqual(Object.keys(b), ['p_kind', 'p_grp', 'p_tpl'])
        assert.deepStrictEqual(b.p_tpl.lines, [{ product: 'Рис', unit: 'г', b: '60-100' }], 'в облако — корзина, не граммы')
        return new Response('3', { status: 200 })
      }
      if (u.includes('/rpc/mon_tc_reject')) return new Response('"not_found"', { status: 200 })
      return new Response('[]', { status: 200 })
    }
    const list = await (await call('/api/techcards/list', { status: 'pending' })).json()
    assert.ok(asked[0].includes('/rpc/mon_tc_rebuild'), 'свод пересчитан до чтения очереди')
    assert.ok(asked[1].includes('status=eq.pending'))
    assert.strictEqual(list.total, 2)
    assert.strictEqual(list.rows[0].template.version, 2, 'к своду приложен шаблон, что уже на кассах')
    assert.deepStrictEqual(await (await call('/api/techcards/list', { countOnly: true })).json(), { total: 2 }, 'счётчик — без чтения очереди')

    const ok = await call('/api/techcards/approve', { kind: 'dish', grp: 'плов',
      tpl: { name: 'Плов', section: 'Горячее', lines: [{ product: 'Рис', unit: 'г', b: '60-100' }] } })
    assert.deepStrictEqual(await ok.json(), { ok: true, version: 3 })
    assert.strictEqual((await call('/api/techcards/reject', { kind: 'dish', grp: 'плов' })).status, 404, 'свода уже нет — 404')

    // Снятие с касс: сперва удаляется шаблон (его отдаёт mon_tc_pull), затем
    // свод уходит в «отклонены» с текущим числом точек — само не вернётся
    const wd = []
    let tplLeft = [{ kind: 'dish', grp: 'плов и (ко), 1' }], reject = '"ok"'
    global.fetch = async (url, init) => {
      wd.push({ m: init?.method || 'GET', u: String(url), h: init?.headers, b: init?.body })
      if (String(url).includes('/mon_tc_templates')) { const x = tplLeft; tplLeft = []; return new Response(JSON.stringify(x), { status: 200 }) }
      if (String(url).includes('/rpc/mon_tc_reject')) return new Response(reject, { status: 200 })
      return new Response('[]', { status: 200 })
    }
    const w = await call('/api/techcards/withdraw', { kind: 'dish', grp: 'плов и (ко), 1' })
    assert.deepStrictEqual(await w.json(), { ok: true })
    assert.strictEqual(wd.length, 2)
    assert.strictEqual(wd[0].m, 'DELETE')
    assert.strictEqual(wd[0].u, 'https://mon.test/rest/v1/mon_tc_templates?kind=eq.dish&grp=eq.' + encodeURIComponent('плов и (ко), 1'), 'удаляется ровно эта строка')
    assert.strictEqual(wd[0].h.Authorization, 'Bearer mk', 'сервис-ролью монитора')
    assert.strictEqual(wd[1].m, 'POST')
    assert.ok(wd[1].u.endsWith('/rest/v1/rpc/mon_tc_reject'))
    assert.deepStrictEqual(JSON.parse(wd[1].b), { p_kind: 'dish', p_grp: 'плов и (ко), 1' })
    // Шаблона уже нет и свода нет — 404; свода нет, но шаблон удалён — снято
    reject = '"not_found"'
    assert.strictEqual((await call('/api/techcards/withdraw', { kind: 'dish', grp: 'плов' })).status, 404, 'снимать нечего — 404')
    tplLeft = [{ kind: 'prep', grp: 'тесто' }]
    assert.strictEqual((await call('/api/techcards/withdraw', { kind: 'prep', grp: 'тесто' })).status, 200, 'свод выпал из очереди, шаблон всё равно снят')
    // Удаление не прошло — свод не трогаем
    wd.length = 0
    global.fetch = async (url, init) => { wd.push(String(url)); return new Response('{"message":"boom"}', { status: 500 }) }
    assert.strictEqual((await call('/api/techcards/withdraw', { kind: 'dish', grp: 'плов' })).status, 502)
    assert.ok(!wd.some(u => u.includes('mon_tc_reject')), 'без удаления шаблона свод не отклоняется')

    // Отказ самой функции — её текстом
    global.fetch = async () => new Response(JSON.stringify({ code: 'P0001', message: 'Свода «плов» нет — обновите очередь' }), { status: 400 })
    const gone = await call('/api/techcards/approve', { kind: 'dish', grp: 'плов', tpl: { name: 'Плов', section: 'Горячее', lines: [{ product: 'Рис', unit: 'г', b: '0-10' }] } })
    assert.strictEqual((await gone.json()).error, 'Свода «плов» нет — обновите очередь')

    // SQL прежнего формата (нет колонки out_b) — подсказка повторить схему
    global.fetch = async (url) => (String(url).includes('/rpc/mon_tc_rebuild') ? new Response('1', { status: 200 })
      : String(url).includes('/mon_tc_review') ? new Response('[]', { status: 200 })
        : new Response(JSON.stringify({ code: '42703', message: 'column mon_tc_templates.out_b does not exist' }), { status: 400 }))
    const old = await call('/api/techcards/list', {})
    assert.strictEqual(old.status, 502)
    assert.match((await old.json()).error, /повторно выполните supabase\/techcards-schema\.sql/)
  } finally { global.fetch = real }

  // Карточка свода: корзины в черновике, названия — от прошлой правки вендора
  const esbuild = await import('esbuild')
  const out = path.join(__dirname, '.techcards-render-test.mjs')
  await esbuild.build({
    entryPoints: [path.join(__dirname, 'src', 'views', 'Techcards.jsx')],
    bundle: true, format: 'esm', jsx: 'automatic', outfile: out,
    external: ['react', 'react/jsx-runtime', 'react-dom'], loader: { '.css': 'empty' },
  })
  const mod = await import(pathToFileURL(out).href)
  fs.unlinkSync(out)
  assert.deepStrictEqual(mod.TC_BUCKETS, TC_BUCKETS, 'корзины вкладки — те же, что проверяет сервер')
  assert.deepStrictEqual(['0-10', '60-100', '400+'].map(b => mod.bucketText(b, 'г')), ['до 10 г', '60–100 г', 'больше 400 г'])
  assert.deepStrictEqual(['1', '2-3', '4+'].map(b => mod.bucketText(b, 'шт')), ['1 шт', '2–3 шт', 'от 4 шт'])
  assert.strictEqual(mod.bucketText('2-3', 'г'), '', 'корзина чужой единицы — пусто')
  const r = { kind: 'dish', grp: 'плов', name: 'плов', points: 5, decided_points: 4, out_qty: null, out_b: '200-400', cook_min: 5, status: 'pending',
    lines: [{ key: 'рис', product: 'рис девзира', unit: 'г', b: '60-100', b_points: 4, points: 5, prep: false },
            { key: 'тесто', product: 'тесто', unit: 'г', b: '30-60', b_points: 2, points: 3, prep: true }],
    template: { name: 'Плов', section: 'Горячее', version: 2, points: 4, approved_at: '2026-12-10T00:00:00Z', lines: [{ product: 'Рис девзира (лазер)', unit: 'г', b: '60-100' }] } }
  const d = mod.draftOf(r)
  assert.strictEqual(d.name, 'Плов')
  assert.strictEqual(d.section, 'Горячее')
  assert.strictEqual(d.out_b, '200-400')
  assert.deepStrictEqual(d.lines.map(l => [l.product, l.b, l.prep]), [['Рис девзира', '60-100', false], ['Тесто', '30-60', true]])
  assert.strictEqual(mod.lineNote(d.lines[0], r.points), 'у 4 из 5 кафе')
  assert.strictEqual(mod.lineNote({ ...d.lines[0], b: '100-200' }, r.points), 'обычно 60–100 г · у 4 из 5 кафе', 'поменяли — видно, сколько было')
  assert.strictEqual(mod.lineNote(d.lines[1], r.points), 'заготовка · у 2 из 5 кафе · продукт есть у 3')
  const { renderToString } = await import('react-dom/server')
  const React = await import('react')
  globalThis.location = { hash: '#/techcards', href: 'https://x.test/#/techcards' }
  const html = renderToString(React.createElement(mod.default, {}))
  assert.ok(html.includes('Загрузка'), 'вкладка рисуется до ответа сервера')
  // Карточка: продукт, «обычно 60–100 г · у 4 из 5 кафе», выбор корзины; граммов нет
  const card = renderToString(React.createElement(mod.TechcardCard, { r, tab: 'pending', onDone: () => {} }))
  assert.ok(card.includes('у 4 из 5 кафе'), 'под продуктом — у скольких кафе')
  assert.ok(card.includes('>60–100 г<'), 'справа в строке — корзина свода')
  assert.ok(!/<select|<input/.test(card), 'полей в карточке нет — правка в листе')
  assert.ok(!/медиан|\b102\b/.test(card), 'граммов и медиан нет')
  // Лист продукта: корзина свода отмечена, можно выбрать другую и убрать строку
  const line = renderToString(React.createElement(mod.LineSheet, { l: d.lines[0], note: '', onChange() {}, onClose() {} }))
  assert.ok(line.includes('Сколько примерно, г'), 'корзину можно поправить')
  assert.match(line, /aria-checked="true">60–100 г</, 'выбрана корзина свода')
  assert.ok(line.includes('Убрать строку'), 'строку можно убрать')
  console.log('каталог техкарт: OK')
}

// ── Расход Claude API ─────────────────────────────────────────────────
// Считает облачная функция claude-usage (проект лицензий): админский ключ
// Anthropic только у неё. Панель — пересылка с ключом сервис-роли и перевод
// отказов функции на русский. Сама в Anthropic панель больше не ходит.
async function testClaudeUsage() {
  const src = fs.readFileSync(WORKER_PATH, 'utf8')
  assert.ok(!src.includes('env.ANTHROPIC_ADMIN_KEY'), 'админский ключ Anthropic панель не читает')
  assert.ok(!src.includes('api.anthropic.com'), 'и в Anthropic сама не ходит')

  const tmp = path.join(os.tmpdir(), 'imag_panel_claude_test_' + Date.now() + '.mjs')
  fs.copyFileSync(WORKER_PATH, tmp)
  let worker
  try { worker = (await import(pathToFileURL(tmp).href)).default } finally { fs.unlinkSync(tmp) }
  const ENV = { PANEL_PASSWORD: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k',
    MONITOR_SUPABASE_URL: 'https://mon.test', MONITOR_SUPABASE_SERVICE_ROLE_KEY: 'mk', ANTHROPIC_ADMIN_KEY: 'sk-ant-admin-старый' }
  const call = (body, key = 'secret') => worker.fetch(new Request('https://x.test/api/claude/usage', {
    method: 'POST', headers: { 'x-panel-key': key }, body: JSON.stringify(body),
  }), ENV)

  assert.strictEqual((await call({}, 'wrong')).status, 401, 'без пароля панели — 401, функцию не зовём')

  const real = global.fetch
  const seen = []
  let answer = null, prices = false
  global.fetch = async (url, init) => {
    const u = String(url)
    // Цена накладной: токены последних распознаваний и прайс моделей
    if (u.includes('mon_ai_invoices?')) { if (!prices) throw new TypeError('нет связи'); return new Response(JSON.stringify([{ model: 'claude-sonnet-5', in_tokens: 4000, out_tokens: 3000 }, { model: 'claude-sonnet-5', in_tokens: 5000, out_tokens: 4000 }, { model: 'снятая', in_tokens: 9, out_tokens: 9 }]), { status: 200 }) }
    if (u.endsWith('/parse-invoice')) return new Response(JSON.stringify({ models: [{ id: 'anthropic:claude-sonnet-5', in: 2, out: 10 }] }), { status: 200 })
    seen.push({ url: String(url), init })
    return typeof answer === 'function' ? answer() : new Response(JSON.stringify(answer), { status: answer?.ok === false && answer.reason === 'bad_budget' ? 400 : 200 })
  }
  try {
    const data = { ok: true, version: '2026-12-16.1', through: '2026-12-15', month: { from: '2026-12-01', usd: 12.5, by_model: [], by_key: [] },
      prev_month: { from: '2026-11-01', to: '2026-12-01', usd: 30, by_model: [], by_key: [] }, yesterday_usd: 1.5, avg_daily_usd: 1,
      days: [{ day: '2026-12-15', usd: 1.5 }], budget: { topup_usd: 50, topup_at: '2026-12-01', threshold_usd: 10 },
      balance: { spent_since_usd: 12.5, remaining_usd: 37.5, avg_daily_usd: 1, days_left: 37.5, low: false, reason: null, clamped: false } }
    answer = data
    const r = await call({})
    assert.strictEqual(r.status, 200)
    assert.deepStrictEqual(await r.json(), data, 'ответ функции — как есть')
    assert.strictEqual(seen.length, 1, 'один вызов — функции')
    assert.strictEqual(seen[0].url, 'https://db.test/functions/v1/claude-usage', 'функция проекта лицензий')
    assert.strictEqual(seen[0].init.method, 'POST')
    assert.strictEqual(seen[0].init.headers.Authorization, 'Bearer k', 'пропуск — ключ сервис-роли панели')
    assert.strictEqual(seen[0].init.body, '{}', 'без save — только посчитать')
    assert.ok(!JSON.stringify(seen[0].init).includes('sk-ant'), 'админский ключ из окружения панели никуда не уходит')

    prices = true
    assert.deepStrictEqual((await (await call({})).json()).invoice, { usd: 0.044, n: 2 }, 'средняя цена накладной; модель без прайса не считаем')
    prices = false
    seen.length = 0
    await call({ save: { topup_usd: 50, topup_at: '2026-12-01', threshold_usd: 10 }, лишнее: 1 })
    assert.deepStrictEqual(JSON.parse(seen[0].init.body), { save: { topup_usd: 50, topup_at: '2026-12-01', threshold_usd: 10 } }, 'пересылаем только save')
    // Основной счёт (кредиты подписки): остаток — тем же путём, main — как есть
    seen.length = 0
    answer = { ...data, main: { left_usd: 99.99, of_usd: 100, renews_at: '2027-01-14', active: true, avg_daily_usd: 0, yesterday_usd: 0, month: { usd: 0 } } }
    const rm = await (await call({ saveMain: { left_usd: 99.99, renews_at: '2027-01-14' }, лишнее: 1 })).json()
    assert.deepStrictEqual(JSON.parse(seen[0].init.body), { saveMain: { left_usd: 99.99, renews_at: '2027-01-14' } }, 'пересылаем только saveMain')
    assert.strictEqual(rm.main.left_usd, 99.99)
    answer = data

    // Ошибки настройки — 200 с текстом и настройками: блок даёт поправить пополнение
    answer = { ok: false, reason: 'no_admin_key', budget: data.budget }
    {
      const d = await (await call({})).json()
      assert.strictEqual(d.ok, false)
      assert.ok(d.error.includes('ANTHROPIC_ADMIN_KEY') && d.error.includes('Supabase'), 'говорит, какой секрет и где завести')
      assert.deepStrictEqual(d.budget, data.budget, 'настройки показываем и без ключа')
    }
    answer = { ok: false, reason: 'admin_key_rejected', status: 401 }
    assert.ok((await (await call({})).json()).error.includes('sk-ant-admin'), 'обычный ключ вместо админского — так и говорим')
    answer = { ok: false, reason: 'anthropic', status: 529, detail: 'overloaded' }
    assert.ok((await (await call({})).json()).error.includes('529'), 'сбой Anthropic — с кодом')

    // Показывать нечего — 502 с причиной
    answer = { ok: false, reason: 'no_sql' }
    {
      const r2 = await call({})
      assert.strictEqual(r2.status, 502)
      assert.ok((await r2.json()).error.includes('schema.sql'), 'без SQL — какой файл выполнить')
    }
    answer = { ok: false, reason: 'bad_budget' }
    assert.strictEqual((await call({ save: { topup_usd: 0 } })).status, 400, 'кривое пополнение — 400')
    answer = () => new Response('<html>404</html>', { status: 404 })
    {
      const r3 = await call({})
      assert.strictEqual(r3.status, 502)
      assert.strictEqual((await r3.json()).error, 'Функция claude-usage не выложена')
    }
    answer = () => { throw new TypeError('fetch failed') }
    assert.strictEqual((await call({})).status, 504, 'функция не ответила — 504 с текстом')

    // Окно модели распознавания больше не считает счёт само
    seen.length = 0
    answer = () => new Response('[]', { status: 200 })
    const models = await worker.fetch(new Request('https://x.test/api/invoices/models', {
      method: 'POST', headers: { 'x-panel-key': 'secret' }, body: '{}' }), ENV)
    assert.strictEqual(models.status, 200)
    assert.ok(!seen.some(x => x.url.includes('anthropic.com')), 'окно модели в Anthropic не ходит, даже если старый ключ остался в Cloudflare')
    const md = await models.json()
    assert.ok(!('billUsd' in md) && !('topups' in md), 'старого счёта и журнала пополнений в ответе нет')
  } finally { global.fetch = real }

  // Разбор ответа — отдельно, на случай не-JSON
  assert.deepStrictEqual(claudeUsageReply(500, null).status, 502)
  assert.ok(claudeUsageReply(500, null).body.error.includes('не JSON'))

  // Блок на «Сводке»: подписи и форма
  const esbuild = await import('esbuild')
  const out = path.join(__dirname, '.claude-usage-render-test.mjs')
  await esbuild.build({
    entryPoints: [path.join(__dirname, 'src', 'views', 'ClaudeUsage.jsx')],
    bundle: true, format: 'esm', jsx: 'automatic', outfile: out,
    external: ['react', 'react/jsx-runtime', 'react-dom'], loader: { '.css': 'empty' },
  })
  const mod = await import(pathToFileURL(out).href)
  fs.unlinkSync(out)
  assert.strictEqual(mod.usd(12.345), '$12.35')
  assert.strictEqual(mod.usd(null), '—')
  assert.strictEqual(mod.invoicesLeft(5.82, 0.0412), 140, '141 → 140: две значащие цифры')
  assert.strictEqual(mod.invoicesLeft(99.99, 0.0412), 2400)
  assert.strictEqual(mod.invoicesLeft(0.3, 0.0412), 7)
  assert.strictEqual(mod.invoicesLeft(-1, 0.0412), 0)
  assert.strictEqual(mod.invoicesLeft(5, undefined), null, 'цена неизвестна — не выдумываем')
  assert.strictEqual(mod.invoicesLeft(null, 0.04), null, 'остаток не вписан')
  assert.deepStrictEqual(mod.budgetFromForm({ topup: '50,5', at: '2026-12-01', thr: '' }), { topup_usd: 50.5, topup_at: '2026-12-01' }, 'пустой порог — умолчание функции')
  assert.deepStrictEqual(mod.budgetFromForm({ topup: '50', at: '2026-12-01', thr: '5' }), { topup_usd: 50, topup_at: '2026-12-01', threshold_usd: 5 })
  assert.strictEqual(mod.budgetFromForm({ topup: '', at: '2026-12-01' }), null, 'без суммы не сохраняем')
  assert.strictEqual(mod.budgetFromForm({ topup: '50', at: '' }), null, 'без даты не сохраняем')
  const { renderToString } = await import('react-dom/server')
  const React = await import('react')
  const html = renderToString(React.createElement(mod.default, {}))
  assert.ok(html.includes('Claude API') && html.includes('Загрузка'), 'блок рисуется до ответа сервера')
  console.log('расход Claude API: OK')
}

// ── Лимиты сервисов (блок «Сервисы» на «Сводке») ─────────────────────
// Собирает облачная функция services-usage (токены Cloudflare и GitHub только
// у неё). Панель — пересылка с ключом сервис-роли и вид по макету 17.12.2026.
async function testServicesUsage() {
  const src = fs.readFileSync(WORKER_PATH, 'utf8')
  assert.ok(!/CLOUDFLARE_API_TOKEN|GITHUB_BILLING_TOKEN|api\.github\.com/.test(src), 'токенов сервисов панель не читает и в GitHub сама не ходит')

  const tmp = path.join(os.tmpdir(), 'imag_panel_services_test_' + Date.now() + '.mjs')
  fs.copyFileSync(WORKER_PATH, tmp)
  let worker
  try { worker = (await import(pathToFileURL(tmp).href)).default } finally { fs.unlinkSync(tmp) }
  const ENV = { PANEL_PASSWORD: 'secret', SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'k',
    MONITOR_SUPABASE_URL: 'https://mon.test', MONITOR_SUPABASE_SERVICE_ROLE_KEY: 'mk' }
  const call = (key = 'secret') => worker.fetch(new Request('https://x.test/api/services/usage', {
    method: 'POST', headers: { 'x-panel-key': key }, body: '{"лишнее":1}',
  }), ENV)
  assert.strictEqual((await call('wrong')).status, 401, 'без пароля панели — 401')

  const real = global.fetch
  const seen = []
  let answer = null
  global.fetch = async (url, init) => { seen.push({ url: String(url), init }); return typeof answer === 'function' ? answer() : new Response(JSON.stringify(answer), { status: 200 }) }
  try {
    const snap = { ok: true, cached: true, at: '2026-12-17T09:05:00Z', services: [] }
    answer = snap
    const r = await call()
    assert.strictEqual(r.status, 200)
    assert.deepStrictEqual(await r.json(), snap, 'снимок — как есть')
    assert.strictEqual(seen[0].url, 'https://db.test/functions/v1/services-usage', 'функция проекта лицензий')
    assert.strictEqual(seen[0].init.headers.Authorization, 'Bearer k', 'пропуск — ключ сервис-роли панели')
    assert.strictEqual(seen[0].init.body, '{}', 'тело панели функции не пересылаем')
    answer = { ok: false, reason: 'no_sql' }
    { const r2 = await call(); assert.strictEqual(r2.status, 502); assert.ok((await r2.json()).error.includes('schema.sql'), 'без SQL — какой файл выполнить') }
    answer = () => new Response('<html>404</html>', { status: 404 })
    assert.strictEqual((await (await call()).json()).error, 'Функция services-usage не выложена')
    answer = () => { throw new TypeError('fetch failed') }
    assert.strictEqual((await call()).status, 504, 'функция не ответила — 504')
  } finally { global.fetch = real }
  assert.strictEqual(servicesUsageReply(500, null).status, 502)

  // Вид блока
  const esbuild = await import('esbuild')
  const out = path.join(__dirname, '.services-usage-render-test.mjs')
  await esbuild.build({
    entryPoints: [path.join(__dirname, 'src', 'views', 'ServicesUsage.jsx')],
    bundle: true, format: 'esm', jsx: 'automatic', outfile: out,
    external: ['react', 'react/jsx-runtime', 'react-dom'], loader: { '.css': 'empty' },
  })
  const mod = await import(pathToFileURL(out).href)
  fs.unlinkSync(out)
  const NB = '\u00a0', MB = 1024 * 1024, GB = 1024 * MB
  assert.strictEqual(mod.num(2100), `2${NB}100`)
  assert.strictEqual(mod.num(100000), `100${NB}000`)
  assert.strictEqual(mod.amount({ unit: 'count', used: 2100, limit: 100000 }), `2${NB}100 из 100${NB}000`, 'как в макете')
  assert.strictEqual(mod.amount({ unit: 'usd', used: 7.68, limit: 12 }), '$7,68 из $12')
  assert.strictEqual(mod.amount({ unit: 'bytes', used: 0.78 * GB, limit: GB }), '0,78 из 1 ГБ')
  assert.strictEqual(mod.amount({ unit: 'bytes', used: 243 * MB, limit: 500 * MB }), '243 из 500 МБ')
  const svc = [
    { id: 'supabase', title: 'Supabase', plan: 'Free', rows: [
      { key: 'supabase.db', label: 'База (монитор и лицензии)', used: 243 * MB, limit: 500 * MB, unit: 'bytes', pct: 48.6, level: 'green' },
      { key: 'supabase.storage', label: 'Облачные копии и фото', used: 0.78 * GB, limit: GB, unit: 'bytes', pct: 78, level: 'yellow' }] },
    { id: 'cloudflare', title: 'Cloudflare', plan: 'Free', rows: [], missing: 'CLOUDFLARE_API_TOKEN' },
    { id: 'github', title: 'GitHub', plan: 'Free', rows: [
      { key: 'github.storage', label: 'Место под сборки', used: 0.46 * GB, limit: 500 * MB, unit: 'bytes', pct: 94, level: 'red' }] },
  ]
  assert.deepStrictEqual(mod.alerts(svc).map(a => `${a.s.title}: ${a.r.label} — ${a.left}`), ['GitHub: Место под сборки — осталось 6%', 'Supabase: Облачные копии и фото — осталось 22%'], 'сначала красное')
  assert.deepStrictEqual(mod.alerts([{ title: 'X', rows: [{ key: 'k', label: 'Actions', pct: 104, level: 'red' }] }]).map(a => `${a.s.title}: ${a.r.label} — ${a.left}`), ['X: Actions — лимит исчерпан'])
  assert.strictEqual(mod.alerts(svc.slice(1, 2)).length, 0, 'всё зелёное — разворачивать нечего')
  const t = new Date(2026, 11, 17, 14, 5).getTime()
  assert.strictEqual(mod.updated(new Date(2026, 11, 17, 14, 5).toISOString(), t), 'Обновлено в 14:05')
  assert.strictEqual(mod.updated(new Date(2026, 11, 16, 8, 17).toISOString(), t), 'Обновлено 16.12 в 08:17', 'не сегодня — с датой')
  const { renderToString } = await import('react-dom/server')
  const React = await import('react')
  // Список зовёт updated() с настоящим «сейчас», поэтому время отметки —
  // сегодняшнее: с фиксированным 17.12 тест падал со следующего дня.
  const nowAt = new Date(); nowAt.setSeconds(0, 0)
  const html = renderToString(React.createElement(mod.ServicesList, { d: { at: nowAt.toISOString(), services: svc }, loading: false, onReload: () => {} })).replace(/<!-- -->/g, '')
  assert.ok(html.includes('role="alert"') && html.includes('осталось 6%'), 'кончающееся — развёрнуто, с остатком')
  assert.ok(html.includes('не подключено — добавьте секрет CLOUDFLARE_API_TOKEN'), 'нет секрета — так и пишем')
  assert.ok(html.includes('bar t-amber') && html.includes('bar t-red') && !html.includes('bar t-green'), 'полосы — только у жёлтого и красного')
  assert.ok(html.includes('Остальное в порядке'), 'зелёное — под одной строкой')
  assert.ok(html.includes(mod.updated(nowAt.toISOString())) && html.includes('Обновлено в '), 'отметка «Обновлено в чч:мм»')

  // services-usage 2026-12-17.2: база Supabase — строка на проект (500 МБ
  // каждому), файлы — одна на организацию. Выше — прежний ответ с одной
  // строкой базы: пока функцию не выложили, приходит он, и блок не должен
  // ломаться ни на том, ни на другом.
  const perProject = [{ id: 'supabase', title: 'Supabase', plan: 'Free', rows: [
    { key: 'supabase.db.monitor', label: 'База монитора и доставки', used: 460 * MB, limit: 500 * MB, unit: 'bytes', pct: 92, level: 'red' },
    { key: 'supabase.db.license', label: 'База лицензий', used: 27 * MB, limit: 500 * MB, unit: 'bytes', pct: 5.4, level: 'green' },
    { key: 'supabase.storage', label: 'Облачные копии и фото', used: 0.2 * GB, limit: GB, unit: 'bytes', pct: 20, level: 'green' }] }]
  const html2 = renderToString(React.createElement(mod.ServicesList, { d: { at: new Date(t).toISOString(), services: perProject }, loading: false, onReload: () => {} })).replace(/<!-- -->/g, '')
  assert.ok(html2.includes('База монитора и доставки') && html2.includes(`460 из 500 МБ`), 'база монитора — своей строкой против 500 МБ')
  assert.ok(html2.includes('База лицензий') && html2.includes(`27 из 500 МБ`), 'база лицензий — своей строкой против 500 МБ')
  assert.deepStrictEqual(mod.alerts(perProject).map(a => `${a.s.title}: ${a.r.label} — ${a.left}`), ['Supabase: База монитора и доставки — осталось 8%'], 'развёрнута строка, у которой потолок')
  const empty = renderToString(React.createElement(mod.default, {}))
  assert.ok(empty.includes('Сервисы') && empty.includes('Загрузка'), 'блок рисуется до ответа сервера')
  console.log('лимиты сервисов: OK')
}

try {
  await testServerRoutes()
  await testPointGrouping()
  await testAliasRoutes()
  await testTechcards()
  await testHealthRoute()
  await testMissingColumns()
  await testCmdRoute()
  await testApproveRoute()
  await testAppVersion()
  await testInvoiceCodes()
  await testTrialsMerge()
  await testPushCrypto({ encryptPush, b64u }, 'панель')
  await testPushCheckRoute()
  await testPayInfoRoute()
  await testClaudeUsage()
  await testServicesUsage()
  testPushEvents({ pushEvents, EXPIRE_SOON_DAYS }, 'панель')
  const cloud = await cloudPushCopy()
  if (cloud) {
    testPushEvents(cloud, 'облако, ' + cloud.dir)
    await testPushCrypto(cloud, 'облако')
  } else console.log('облачная копия push (репозиторий кассы) рядом не найдена — пропуск')
  await testMoneyOnce()
  await testViewsRender()
  await testSummaryReasons()
  await testPayments()
  await testClientCardRender()
  await testAliasSearch()
  await testNameMatch()
  await testPhotoView()
  console.log('ВСЁ OK')
} catch (e) {
  console.error('УПАЛО:', e.message)
  process.exit(1)
}
