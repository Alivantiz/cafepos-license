// Нижняя панель разделов — только на телефоне. Бургер требовал двух касаний
// (открыть меню, выбрать) и жил в верхнем углу, куда большой палец не достаёт.
// Иконки нарисованы прямо здесь: в панели нет библиотеки иконок, а тащить её
// ради пяти штук незачем.
const I = (props) => (
  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props} />
)

// Значки — по утверждённым макетам (16.12.2026)
const ICONS = {
  // Сводка — плитки
  summary: <I><rect x="3" y="3" width="7" height="9" rx="1.5" /><rect x="14" y="3" width="7" height="5" rx="1.5" /><rect x="14" y="12" width="7" height="9" rx="1.5" /><rect x="3" y="16" width="7" height="5" rx="1.5" /></I>,
  // Клиенты — люди
  clients: <I><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" /></I>,
  // Заявки — входящий лоток
  requests: <I><path d="M22 12h-6l-2 3h-4l-2-3H2" /><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11Z" /></I>,
  // Товары — коробка: накладные, каталог и названия это одна работа
  goods: <I><path d="m7.5 4.27 9 5.15" /><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" /><path d="m3.3 7 8.7 5 8.7-5M12 22V12" /></I>,
}

// Настройки. Рисуем, а не ставим ⚙ символом: эмодзи на iPhone
// цветной и выпадает из набора одинаковых штриховых иконок.
export const SettingsIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 8h9M17 8h3M4 16h3M11 16h9" />
    <circle cx="15" cy="8" r="2.2" /><circle cx="9" cy="16" r="2.2" /></svg>
)

/**
 * tabs — [{id, label, badge, urgent}]. Пять штук — потолок: шестая подпись на
 * узком экране уже не помещается.
 */
export default function TabBar({ tabs, active, onPick }) {
  return (
    <nav className="tabbar">
      {tabs.map(t => (
        <button key={t.id} className={'tab' + (active === t.id ? ' active' : '')}
          onClick={() => onPick(t.id)} aria-label={t.badge > 0 ? `${t.label}, ${t.badge}` : t.label}>
          <span className="tab-ico">
            {ICONS[t.id]}
            {/* Красный — только срочное (клиент ждёт); очередь товаров — серым.
                «99+», а не «99»: в боковом меню то же место показывает 3718, и
                телефон с компьютером говорили разное. aria-label кнопки
                перекрывает содержимое — поэтому число продублировано в нём. */}
            {t.badge > 0 && <i className={'dot' + (t.urgent ? ' urgent' : '')} aria-hidden="true">{t.badge > 99 ? '99+' : t.badge}</i>}
          </span>
          <span className="tab-label">{t.label}</span>
        </button>
      ))}
    </nav>
  )
}
