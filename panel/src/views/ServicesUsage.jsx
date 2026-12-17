// Лимиты сервисов — блок «Сервисы» на «Сводке», под Claude API (макет владельца
// 17.12.2026). Кончится бесплатное у Supabase, Cloudflare или GitHub — встанут
// облачные копии, панель или сборки, поэтому лимиты рядом с остальными «моими
// деньгами», а не в кабинетах трёх сервисов.
//
// Цифры собирает облачная функция services-usage (токены сервисов — только у
// неё), откуда что берётся — её _shared/services-usage.ts в репо кассы.
// Функция отдаёт сохранённый снимок, если ему меньше 10 минут: открытие
// «Сводки» и тап по «Обновлено в…» чужие API чаще не дёргают. Жёлтое или
// красное — плашка сверху и push на телефон (раз в сутки на показатель).
import { useApi } from '../api'
import { Icon } from '../ui'

const MB = 1024 * 1024, GB = 1024 * MB
const NB = '\u00a0'

/** 2100 → «2 100» (неразрывный пробел, как в макете). */
export const num = (n) => String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, NB)
/** 0.78 → «0,78», 12 → «12»: копейки только когда они есть. */
const dec = (n) => (Math.round((Number(n) || 0) * 100) / 100).toFixed(2).replace(/\.?0+$/, '').replace('.', ',')

/** «сколько из скольких» строки снимка. */
export function amount(r) {
  if (r.unit === 'usd') return `$${dec(r.used)} из $${dec(r.limit)}`
  if (r.unit === 'bytes') {
    // Единица — по потолку: 500 МБ считаем в мегабайтах, 1 ГБ — в гигабайтах
    return r.limit >= GB ? `${dec(r.used / GB)} из ${dec(r.limit / GB)} ГБ` : `${num(r.used / MB)} из ${num(r.limit / MB)} МБ`
  }
  return `${num(r.used)} из ${num(r.limit)}`
}

const lower = (s) => s.charAt(0).toLowerCase() + s.slice(1)

/** Строки плашки: всё жёлтое и красное, сначала красное. */
export function alerts(services) {
  const out = []
  for (const s of services || []) for (const r of s.rows || []) {
    if (r.level === 'green') continue
    const pct = Math.round(r.pct)
    out.push({ key: r.key, red: r.level === 'red', text: `${s.title}: ${lower(r.label)} — ${pct >= 100 ? 'лимит исчерпан' : `осталось ${100 - pct}%`}` })
  }
  return out.sort((a, b) => b.red - a.red)
}

/** «Обновлено в 14:05»; не сегодня — с датой. now — для тестов. */
export function updated(at, now = Date.now()) {
  if (!at) return ''
  const d = new Date(at), t = new Date(now)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  if (d.toDateString() === t.toDateString()) return `Обновлено в ${hm}`
  return `Обновлено ${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')} в ${hm}`
}

const LEVEL = { green: 'ok', yellow: 'wa', red: 'bad' }

export function ServicesList({ d, loading, onReload }) {
  const warn = alerts(d.services)
  return (
    <>
      {warn.length > 0 && (
        <div className="svc-alert" role="alert">
          {warn.map(a => <div key={a.key}><span aria-hidden>{Icon.alert}</span>{a.text}</div>)}
        </div>
      )}
      <div className="list">
        {d.services.map(s => (
          <div key={s.id} className="svc">
            <div className="svc-hd"><b>{s.title}</b><span>{s.plan}</span></div>
            {s.missing && <div className="svc-note">не подключено — добавьте секрет {s.missing}</div>}
            {s.error && <div className="svc-note">не удалось получить: {s.error}</div>}
            {s.rows.map(r => (
              <div key={r.key} className={'svc-row ' + LEVEL[r.level]}>
                <span className="n">{r.label}</span>
                <span className="v">{amount(r)}</span>
                {/* Ненулевое — хотя бы точка: «2 100 из 100 000» не должно выглядеть пустым */}
                <div className="bar"><i style={{ width: (r.used > 0 ? Math.max(1.5, Math.min(100, r.pct)) : 0) + '%' }} /></div>
              </div>
            ))}
          </div>
        ))}
      </div>
      {/* Тап — собрать заново (функция всё равно не чаще раза в 10 минут) */}
      <button type="button" className="svc-foot" onClick={onReload} disabled={loading}>
        {loading ? 'Обновляю…' : updated(d.at)}
      </button>
    </>
  )
}

export default function ServicesUsage() {
  const q = useApi('services/usage')
  const d = q.data
  return (
    <section className="sect">
      <h2 className="sect-h">Сервисы</h2>
      {q.error && !d && <div className="card" style={{ color: 'var(--red)' }}>{q.error}</div>}
      {!d && !q.error && <div className="list"><div className="empty">Загрузка…</div></div>}
      {d?.services && <ServicesList d={d} loading={q.loading} onReload={q.reload} />}
    </section>
  )
}
