/**
 * The hero's dashboard, built in HTML (owner, 2026-12-23), at one fixed design size (1380 × 860).
 * HeroFlight places, scales and tilts it with one matrix3d, so this markup never changes size.
 * It is a sample of the Health ID EHR home for a demo hospital: sample data, never a real patient.
 */

const STATS = [
  { label: 'Patients seen', value: '128', note: '+12% on last week', up: true },
  { label: 'Lab tests', value: '42', note: '6 waiting for sample', up: false },
  { label: 'Prescriptions', value: '67', note: '9 to dispense', up: false },
  { label: 'Paid today', value: '₦1,240,500', note: '+8% on yesterday', up: true },
] as const

// Patients seen by hour, 8:00 to 18:00 (sample).
const VISITS = [6, 11, 15, 19, 14, 12, 17, 22, 18, 13, 9]
const QUEUE = [
  ['Adaeze Okafor', 'Consultation', 'Waiting 12 min'],
  ['Ibrahim Musa', 'Lab · Full blood count', 'Sample taken'],
  ['Kemi Balogun', 'Pharmacy · Amoxicillin', 'Paid'],
  ['Tunde Ade', 'Triage', 'Vitals taken'],
] as const

const ICONS = ['M4 11.5 12 5l8 6.5V20H4z', 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8a7 7 0 0 1 14 0', 'M9 3h6v5l4 9a3 3 0 0 1-3 4H8a3 3 0 0 1-3-4l4-9z', 'M7 4h10v16H7zM10 8h4M10 12h4', 'M4 7h16v10H4zM4 11h16', 'M12 3v18M3 12h18']

function line(values: readonly number[], width: number, height: number) {
  const max = Math.max(...values)
  const step = width / (values.length - 1)
  const points = values.map((value, index) => [index * step, height - (value / max) * (height - 12) - 6] as const)
  const path = points.map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ')
  return { path, area: `${path} L${width} ${height} L0 ${height} Z`, points }
}

export function HeroDashboard() {
  const chart = line(VISITS, 760, 220)
  return (
    <div className="hd" aria-hidden="true">
      <aside className="hd-rail">
        <span className="hd-logo" />
        {ICONS.map((d, index) => (
          <span key={d} className={`hd-rail-icon${index === 0 ? ' is-on' : ''}`}>
            <svg viewBox="0 0 24 24" width="20" height="20"><path d={d} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" /></svg>
          </span>
        ))}
      </aside>
      <div className="hd-main">
        <header className="hd-top">
          <nav className="hd-tabs">
            {['Overview', 'Patients', 'Laboratory', 'Pharmacy', 'Billing'].map((tab, index) => <span key={tab} className={index === 0 ? 'is-on' : undefined}>{tab}</span>)}
          </nav>
          <span className="hd-search"><svg viewBox="0 0 24 24" width="16" height="16"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.8" /><path d="m16 16 4 4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>Search a patient by Health ID</span>
          <span className="hd-avatar">TB</span>
        </header>
        <div className="hd-body">
          <div className="hd-welcome">
            <div>
              <p className="hd-hello">Welcome, Dr Bello</p>
              <p className="hd-sub">Demo Hospital · sample data</p>
            </div>
            <div className="hd-periods">{['Today', 'Week', 'Month'].map((p, index) => <span key={p} className={index === 0 ? 'is-on' : undefined}>{p}</span>)}</div>
          </div>
          <div className="hd-stats">
            {STATS.map(stat => (
              <div key={stat.label} className="hd-stat">
                <p className="hd-stat-label">{stat.label}</p>
                <p className="hd-stat-value">{stat.value}</p>
                <p className={`hd-stat-note${stat.up ? ' is-up' : ''}`}>{stat.note}</p>
              </div>
            ))}
          </div>
          <div className="hd-grid">
            <div className="hd-card hd-chart">
              <div className="hd-card-head"><b>Patients seen today</b><span>By hour</span></div>
              <svg viewBox="0 0 760 220" width="100%" height="220" preserveAspectRatio="none">
                <defs>
                  <linearGradient id="hd-area" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#2563eb" stopOpacity=".22" /><stop offset="1" stopColor="#2563eb" stopOpacity="0" /></linearGradient>
                </defs>
                {[0, 1, 2, 3].map(row => <line key={row} x1="0" x2="760" y1={20 + row * 60} y2={20 + row * 60} stroke="#eef1f5" />)}
                <path d={chart.area} fill="url(#hd-area)" />
                <path d={chart.path} fill="none" stroke="#1d4ed8" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
                {chart.points.map(([x, y], index) => index === 7 ? <circle key={index} cx={x} cy={y} r="6" fill="#fff" stroke="#1d4ed8" strokeWidth="3" /> : null)}
              </svg>
              <div className="hd-axis">{['8:00', '10:00', '12:00', '14:00', '16:00', '18:00'].map(t => <span key={t}>{t}</span>)}</div>
            </div>
            <div className="hd-card hd-queue">
              <div className="hd-card-head"><b>Waiting now</b><span>6</span></div>
              <ul>
                {QUEUE.map(([name, where, state]) => (
                  <li key={name}><span className="hd-initials">{name.split(' ').map(part => part[0]).join('')}</span><span className="hd-who"><b>{name}</b><small>{where}</small></span><span className="hd-state">{state}</span></li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
