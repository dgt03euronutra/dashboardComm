import './styles.css';

type Subnet = 'maquinaria' | 'dispositivos';
type Criticality = 'Alta' | 'Media' | 'Baja';
type Reading = {
  at: number;
  latency: number | null;
  issue: boolean;
};
type MetricBucket = {
  minute: number;
  total: number;
  successful: number;
  latencyTotal: number;
  latencyCount: number;
};
type Incident = {
  startedAt: number;
  cyclesRemaining: number;
  durationMs: number;
  type: 'timeout' | 'spike';
};
type Device = {
  id: string;
  name: string;
  ip: string;
  subnet: Subnet;
  criticality: Criticality;
  reading: Reading;
  history: Reading[];
  samples: MetricBucket[];
  incident: Incident | null;
  recentIncidentUntil: number;
};
type EventRecord = {
  id: string;
  deviceId: string;
  name: string;
  ip: string;
  subnet: Subnet;
  at: number;
  durationMs: number;
  type: 'timeout' | 'spike';
};

const STORAGE_KEY = 'advenion.comunicaciones.devices.v1';
const PREVIOUS_STORAGE_KEY = 'pulse-ot.devices.v1';
const SAMPLE_RETENTION_MS = 60 * 60 * 1000;
const HISTORY_LIMIT = 30;
const MINUTE_MS = 60_000;
const SIMULATED_INCIDENT_PROBABILITY = 0.00001;
const SUBNET_LABELS: Record<Subnet, string> = {
  maquinaria: 'Red de Maquinaria',
  dispositivos: 'Red de Dispositivos',
};

const SEED_DEVICES: Array<Pick<Device, 'name' | 'ip' | 'subnet' | 'criticality'>> = [
  { name: 'PLC Línea 1', ip: '192.168.0.10', subnet: 'maquinaria', criticality: 'Alta' },
  { name: 'Robot Soldadura', ip: '192.168.0.21', subnet: 'maquinaria', criticality: 'Alta' },
  { name: 'Variador Cinta', ip: '192.168.0.32', subnet: 'maquinaria', criticality: 'Media' },
  { name: 'PLC Línea 2', ip: '192.168.0.11', subnet: 'maquinaria', criticality: 'Alta' },
  { name: 'Robot Paletizado', ip: '192.168.0.24', subnet: 'maquinaria', criticality: 'Alta' },
  { name: 'CNC Mecanizado', ip: '192.168.0.41', subnet: 'maquinaria', criticality: 'Media' },
  { name: 'Báscula Industrial', ip: '192.168.0.53', subnet: 'maquinaria', criticality: 'Baja' },
  { name: 'Controlador HVAC', ip: '192.168.0.61', subnet: 'maquinaria', criticality: 'Media' },
  { name: 'HMI Principal', ip: '192.168.3.10', subnet: 'dispositivos', criticality: 'Alta' },
  { name: 'Lector Códigos Zona A', ip: '192.168.3.21', subnet: 'dispositivos', criticality: 'Media' },
  { name: 'Impresora Etiquetas', ip: '192.168.3.32', subnet: 'dispositivos', criticality: 'Baja' },
  { name: 'Switch Planta', ip: '192.168.3.1', subnet: 'dispositivos', criticality: 'Alta' },
  { name: 'Panel Operador Línea 2', ip: '192.168.3.15', subnet: 'dispositivos', criticality: 'Media' },
  { name: 'Terminal Trazabilidad', ip: '192.168.3.28', subnet: 'dispositivos', criticality: 'Media' },
  { name: 'Cámara Inspección', ip: '192.168.3.40', subnet: 'dispositivos', criticality: 'Media' },
  { name: 'Gateway OPC UA', ip: '192.168.3.50', subnet: 'dispositivos', criticality: 'Alta' },
];

const app = document.querySelector<HTMLDivElement>('#app');
if (!app) throw new Error('No se encontró el elemento raíz de la aplicación.');

let simulationSpeed = 1;
let simulationPaused = false;
let subnetFilter: 'all' | Subnet = 'all';
let selectedDeviceId = '';
let devices = loadDevices();
let events: EventRecord[] = [];
let timer: number | undefined;
let toastTimer: number | undefined;
let analysisText = '';
let dialog: HTMLDialogElement | null = null;
let toast: HTMLDivElement | null = null;

for (const device of devices) {
  selectedDeviceId ||= device.id;
  const firstReading = { at: Date.now(), latency: randomLatency(), issue: false };
  device.reading = firstReading;
  device.history = [firstReading];
  device.samples = [];
  addSample(device, firstReading);
  device.incident = null;
  device.recentIncidentUntil = 0;
}

function createDevice(
  details: Pick<Device, 'name' | 'ip' | 'subnet' | 'criticality'>,
): Device {
  const reading: Reading = { at: Date.now(), latency: randomLatency(), issue: false };
  const device: Device = {
    ...details,
    id: crypto.randomUUID(),
    reading,
    history: [reading],
    samples: [],
    incident: null,
    recentIncidentUntil: 0,
  };
  addSample(device, reading);
  return device;
}

function addSample(device: Device, reading: Reading): void {
  const minute = Math.floor(reading.at / MINUTE_MS);
  let bucket = device.samples[device.samples.length - 1];
  if (!bucket || bucket.minute !== minute) {
    bucket = { minute, total: 0, successful: 0, latencyTotal: 0, latencyCount: 0 };
    device.samples.push(bucket);
  }
  bucket.total += 1;
  if (reading.latency !== null) {
    bucket.successful += 1;
    bucket.latencyTotal += reading.latency;
    bucket.latencyCount += 1;
  }
  while (device.samples.length && minute - device.samples[0].minute >= 60) {
    device.samples.shift();
  }
}

function loadDevices(): Device[] {
  try {
    const currentStorage = localStorage.getItem(STORAGE_KEY);
    const stored = currentStorage ?? localStorage.getItem(PREVIOUS_STORAGE_KEY);
    if (!stored) return SEED_DEVICES.map(createDevice);
    const parsed: unknown = JSON.parse(stored);
    if (
      !Array.isArray(parsed) ||
      parsed.some(
        (item) =>
          !item ||
          typeof item.id !== 'string' ||
          typeof item.name !== 'string' ||
          typeof item.ip !== 'string' ||
          !['maquinaria', 'dispositivos'].includes(item.subnet) ||
          !['Alta', 'Media', 'Baja'].includes(item.criticality),
      )
    ) {
      throw new Error('El formato guardado no es válido.');
    }

    const loadedDevices = parsed.map((item) =>
      createDevice({
        name: item.name,
        ip: item.ip,
        subnet: item.subnet,
        criticality: item.criticality,
      }),
    ).map((device, index) => ({ ...device, id: parsed[index].id }));
    if (!currentStorage) {
      localStorage.setItem(STORAGE_KEY, stored);
      localStorage.removeItem(PREVIOUS_STORAGE_KEY);
    }
    return loadedDevices;
  } catch (error) {
    console.error('No se pudieron cargar los equipos guardados.', error);
    showToast('No se pudieron leer los equipos guardados. Se cargarán los valores iniciales.');
    return SEED_DEVICES.map(createDevice);
  }
}

function persistDevices(): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(
        devices.map(({ id, name, ip, subnet, criticality }) => ({
          id,
          name,
          ip,
          subnet,
          criticality,
        })),
      ),
    );
  } catch (error) {
    console.error('No se pudieron guardar los equipos.', error);
    showToast('No se pudieron guardar los cambios en el navegador.');
  }
}

function randomLatency(): number {
  return Math.round((2 + Math.random() * 13) * 10) / 10;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return entities[character];
  });
}

function getStatus(device: Device): 'online' | 'warning' | 'offline' {
  if (device.reading.latency === null) return 'offline';
  if (device.reading.issue || Date.now() < device.recentIncidentUntil) return 'warning';
  return 'online';
}

function statusLabel(device: Device): string {
  const status = getStatus(device);
  if (status === 'offline') return 'Timeout';
  if (status === 'warning') return 'Microcorte';
  return 'Online';
}

function formatTime(timestamp: number): string {
  return new Intl.DateTimeFormat('es-ES', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(timestamp);
}

function formatLatency(latency: number | null): string {
  return latency === null ? '—' : `${latency.toFixed(1)} ms`;
}

function renderHistory(device: Device): string {
  return device.history
    .slice(-HISTORY_LIMIT)
    .map((reading) => {
      const state = reading.latency === null ? 'offline' : reading.issue ? 'warning' : 'online';
      const title = reading.latency === null ? 'Timeout' : `${reading.latency.toFixed(1)} ms`;
      return `<span class="history-cell ${state}" title="${title} · ${formatTime(reading.at)}"></span>`;
    })
    .join('');
}

function renderChart(device: Device): string {
  const readings = device.history.slice(-60);
  const width = 900;
  const height = 220;
  const padding = { top: 16, right: 12, bottom: 30, left: 44 };
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;
  const maxLatency = Math.max(50, ...readings.map((item) => item.latency ?? 0));
  const points = readings.map((reading, index) => ({
    x: padding.left + (readings.length <= 1 ? plotWidth : (index / (readings.length - 1)) * plotWidth),
    y: padding.top + plotHeight - ((reading.latency ?? 0) / maxLatency) * plotHeight,
    reading,
  }));
  const segments: string[] = [];
  let segment: string[] = [];
  for (const point of points) {
    if (point.reading.latency === null) {
      if (segment.length) segments.push(segment.join(' '));
      segment = [];
      continue;
    }
    segment.push(`${point.x.toFixed(1)},${point.y.toFixed(1)}`);
  }
  if (segment.length) segments.push(segment.join(' '));

  const grid = [0, 0.5, 1]
    .map((fraction) => {
      const y = padding.top + plotHeight * fraction;
      const label = `${Math.round(maxLatency * (1 - fraction))} ms`;
      return `<line x1="${padding.left}" y1="${y}" x2="${width - padding.right}" y2="${y}" class="chart-grid"/><text x="0" y="${y + 4}" class="chart-label">${label}</text>`;
    })
    .join('');
  const flags = points
    .filter((point) => point.reading.issue)
    .map(
      (point) =>
        `<line x1="${point.x}" y1="${padding.top}" x2="${point.x}" y2="${padding.top + plotHeight}" class="chart-incident"/>`,
    )
    .join('');
  const dots = points
    .filter((point) => point.reading.issue && point.reading.latency !== null)
    .map(
      (point) =>
        `<circle cx="${point.x}" cy="${point.y}" r="4" class="chart-incident-dot"><title>${formatLatency(point.reading.latency)}</title></circle>`,
    )
    .join('');
  const paths = segments
    .map((segmentPath) => `<polyline points="${segmentPath}" class="chart-line"/>`)
    .join('');

  return `<svg class="latency-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Historial de latencia de ${escapeHtml(device.name)}">${grid}${flags}${paths}${dots}<text x="${padding.left}" y="${height - 5}" class="chart-label">${readings.length ? formatTime(readings[0].at) : ''}</text><text x="${width - padding.right}" y="${height - 5}" text-anchor="end" class="chart-label">ahora</text></svg>`;
}

function renderDeviceCard(device: Device): string {
  const status = getStatus(device);
  const selected = device.id === selectedDeviceId ? ' selected' : '';
  return `<article class="device-card ${status}${selected}" data-device-card="${device.id}">
    <div class="card-topline">
      <span class="status-dot ${status}" aria-label="${statusLabel(device)}"></span>
      <span class="criticality criticality-${device.criticality.toLowerCase()}">${device.criticality}</span>
      <button class="icon-button card-menu" data-action="edit" data-id="${device.id}" aria-label="Editar ${escapeHtml(device.name)}" title="Editar equipo">···</button>
    </div>
    <button class="device-select" data-action="select" data-id="${device.id}">
      <span class="device-name">${escapeHtml(device.name)}</span>
      <span class="device-ip mono">${escapeHtml(device.ip)}</span>
      <span class="device-reading ${status}"><strong>${formatLatency(device.reading.latency)}</strong><span>${statusLabel(device)}</span></span>
    </button>
    <div class="history-wrap"><div class="history-bar" aria-label="Últimos 30 pings">${renderHistory(device)}</div><span class="history-caption">30 pings</span></div>
    <div class="card-actions">
      <button class="text-button" data-action="edit" data-id="${device.id}">Editar</button>
      <button class="text-button danger-text" data-action="delete" data-id="${device.id}">Eliminar</button>
      <button class="text-button force-button" data-action="force" data-id="${device.id}">Forzar fallo</button>
    </div>
  </article>`;
}

function renderEvent(event: EventRecord): string {
  const icon = event.type === 'timeout' ? '×' : '↗';
  const label = event.type === 'timeout' ? 'Timeout' : 'Pico de latencia';
  return `<div class="event-row">
    <span class="event-icon ${event.type}">${icon}</span>
    <div class="event-description"><strong>${escapeHtml(event.name)}</strong><span class="mono">${escapeHtml(event.ip)}</span></div>
    <span class="event-label">${label}</span>
    <span class="event-duration">${event.durationMs >= 1000 ? `${(event.durationMs / 1000).toFixed(1)} s` : `${event.durationMs} ms`}</span>
    <time>${formatTime(event.at)}</time>
  </div>`;
}

function render(): void {
  if (!app) return;
  const visibleDevices = devices.filter((device) => subnetFilter === 'all' || device.subnet === subnetFilter);
  const onlineDevices = devices.filter((device) => device.reading.latency !== null);
  const totalSamples = devices.reduce(
    (sum, device) => sum + device.samples.reduce((count, bucket) => count + bucket.total, 0),
    0,
  );
  const successfulSamples = devices.reduce(
    (sum, device) => sum + device.samples.reduce((count, bucket) => count + bucket.successful, 0),
    0,
  );
  const latencyTotal = devices.reduce(
    (sum, device) => sum + device.samples.reduce((total, bucket) => total + bucket.latencyTotal, 0),
    0,
  );
  const latencyCount = devices.reduce(
    (sum, device) => sum + device.samples.reduce((count, bucket) => count + bucket.latencyCount, 0),
    0,
  );
  const availability = totalSamples
    ? (successfulSamples / totalSamples) * 100
    : 100;
  const averageLatency = latencyCount
    ? latencyTotal / latencyCount
    : 0;
  const recentEvents = events.filter((event) => Date.now() - event.at <= SAMPLE_RETENTION_MS);
  const selectedDevice = devices.find((device) => device.id === selectedDeviceId);
  const pausedLabel = simulationPaused ? 'Reanudar' : 'Pausar';

  app.innerHTML = `<div class="app-shell">
    <aside class="sidebar">
      <a class="brand" href="#" aria-label="Advenion"><span class="brand-mark" aria-hidden="true">A</span><span>Advenion<small>OPERACIONES INDUSTRIALES</small></span></a>
      <div class="sidebar-section-label">MONITORIZACIÓN</div>
      <button class="nav-item active"><span class="nav-icon">◫</span>Estado de red</button>
      <button class="nav-item" data-action="scroll-events"><span class="nav-icon">≋</span>Registro de eventos<span class="nav-count">${recentEvents.length}</span></button>
      <div class="sidebar-section-label subnet-side-label">SUBREDES</div>
      <button class="nav-item subnet-nav ${subnetFilter === 'maquinaria' ? 'active' : ''}" data-action="filter" data-filter="maquinaria"><span class="subnet-bullet blue"></span>Maquinaria<span class="nav-count">${devices.filter((device) => device.subnet === 'maquinaria').length}</span></button>
      <button class="nav-item subnet-nav ${subnetFilter === 'dispositivos' ? 'active' : ''}" data-action="filter" data-filter="dispositivos"><span class="subnet-bullet violet"></span>Dispositivos<span class="nav-count">${devices.filter((device) => device.subnet === 'dispositivos').length}</span></button>
      <div class="sidebar-spacer"></div>
      <div class="simulator-card"><span class="simulator-pulse"></span><div><strong>Simulador activo</strong><small>Datos generados localmente</small></div></div>
      <div class="sidebar-footer">ADVENION <span>SIMULACIÓN LOCAL</span></div>
    </aside>
    <main class="main-content">
      <header class="topbar"><div class="breadcrumb">Advenion <span>/</span> Comunicaciones industriales</div><div class="topbar-right"><span class="live-indicator"><i></i> EN VIVO</span><span class="topbar-divider"></span><span class="clock">${formatTime(Date.now())}</span><div class="avatar">AD</div></div></header>
      <div class="page-content">
        <section class="page-heading"><div><div class="eyebrow"><span class="eyebrow-line"></span> OPERACIONES · RED INDUSTRIAL</div><h1>Comunicaciones <span>industriales</span></h1><p>Estado y rendimiento en tiempo real de los equipos conectados.</p></div><div class="heading-actions"><div class="speed-control"><span>SIMULACIÓN</span><button data-action="pause" class="pause-button">${simulationPaused ? '▶' : 'Ⅱ'} ${pausedLabel}</button><select id="speed-select" aria-label="Velocidad de simulación"><option value="1" ${simulationSpeed === 1 ? 'selected' : ''}>×1</option><option value="5" ${simulationSpeed === 5 ? 'selected' : ''}>×5</option><option value="10" ${simulationSpeed === 10 ? 'selected' : ''}>×10</option></select></div><button class="primary-button" data-action="add"><span>＋</span> Añadir equipo</button></div></section>
        <section class="kpi-grid" aria-label="Indicadores clave">
          <article class="kpi-card"><div class="kpi-label">EQUIPOS MONITORIZADOS<span class="kpi-icon cyan">▦</span></div><div class="kpi-value">${devices.length}<span class="kpi-unit">equipos</span></div><div class="kpi-foot"><span class="mini-dot green"></span>${onlineDevices.length} respondiendo ahora</div></article>
          <article class="kpi-card"><div class="kpi-label">DISPONIBILIDAD GLOBAL<span class="kpi-icon green">↗</span></div><div class="kpi-value">${availability.toFixed(1)}<span class="kpi-unit">%</span></div><div class="kpi-foot"><span class="mini-dot ${availability >= 99 ? 'green' : 'amber'}"></span>Estado actual de la red</div></article>
          <article class="kpi-card"><div class="kpi-label">LATENCIA MEDIA<span class="kpi-icon violet">⌁</span></div><div class="kpi-value">${averageLatency.toFixed(1)}<span class="kpi-unit">ms</span></div><div class="kpi-foot"><span class="mini-dot green"></span>Medida en equipos online</div></article>
          <article class="kpi-card"><div class="kpi-label">MICROCORTES · 60 MIN<span class="kpi-icon amber">⌁</span></div><div class="kpi-value">${recentEvents.length}<span class="kpi-unit">eventos</span></div><div class="kpi-foot"><span class="mini-dot ${recentEvents.length ? 'amber' : 'green'}"></span>${recentEvents.length ? 'Incidencias registradas' : 'Sin incidencias registradas'}</div></article>
        </section>
        <section class="network-section">
          <div class="section-heading"><div><div class="section-title-row"><h2>Mapa de estado</h2><span class="section-count">${visibleDevices.length} EQUIPOS</span></div><p>Últimos 30 pings · actualización cada ${simulationSpeed === 1 ? '1' : (1 / simulationSpeed).toFixed(1)} s</p></div><div class="legend"><span><i class="legend-dot green"></i>Online</span><span><i class="legend-dot amber"></i>Microcorte</span><span><i class="legend-dot red"></i>Timeout</span></div></div>
          <div class="filter-tabs"><button data-action="filter" data-filter="all" class="${subnetFilter === 'all' ? 'active' : ''}">Todos <span>${devices.length}</span></button><button data-action="filter" data-filter="maquinaria" class="${subnetFilter === 'maquinaria' ? 'active' : ''}">Red de Maquinaria <span>${devices.filter((device) => device.subnet === 'maquinaria').length}</span></button><button data-action="filter" data-filter="dispositivos" class="${subnetFilter === 'dispositivos' ? 'active' : ''}">Red de Dispositivos <span>${devices.filter((device) => device.subnet === 'dispositivos').length}</span></button></div>
          <div class="device-grid">${visibleDevices.length ? visibleDevices.map(renderDeviceCard).join('') : '<div class="empty-state">No hay equipos en esta subred. Añade un equipo para empezar.</div>'}</div>
        </section>
        <section class="detail-grid">
          <article class="panel chart-panel"><div class="panel-heading"><div><div class="section-title-row"><h2>Latencia en tiempo real</h2><span class="live-tag"><i></i> LIVE</span></div><p>${selectedDevice ? `<span class="mono">${escapeHtml(selectedDevice.ip)}</span> · ${escapeHtml(selectedDevice.name)}` : 'Selecciona un equipo para ver su historial'}</p></div>${selectedDevice ? `<div class="chart-current"><strong class="${getStatus(selectedDevice)}">${formatLatency(selectedDevice.reading.latency)}</strong><span>ACTUAL</span></div>` : ''}</div>${selectedDevice ? `<div class="chart-container">${renderChart(selectedDevice)}</div><div class="chart-legend"><span><i class="chart-legend-line"></i>Latencia (ms)</span><span><i class="chart-legend-mark"></i>Microcorte / pico</span></div>` : '<div class="empty-state chart-empty">Selecciona una tarjeta del mapa de estado.</div>'}</article>
          <article class="panel analysis-panel"><div class="panel-heading"><div><div class="section-title-row"><h2>Análisis de incidencias</h2><span class="ai-badge">IA SIMULADA</span></div><p>Diagnóstico basado en los últimos eventos</p></div><span class="sparkle">✳</span></div><div class="analysis-content ${analysisText ? 'has-analysis' : ''}">${analysisText ? `<div class="analysis-result">${escapeHtml(analysisText)}</div>` : '<span class="analysis-placeholder">Analiza los eventos recientes para detectar patrones entre equipos y subredes.</span>'}</div><button class="analysis-button" data-action="analyze"><span>✦</span> Analizar fallos con IA</button></article>
        </section>
        <section class="panel events-panel" id="events"><div class="panel-heading events-heading"><div><div class="section-title-row"><h2>Registro de eventos</h2><span class="section-count">${recentEvents.length} ÚLTIMA HORA</span></div><p>Microcortes y picos de latencia detectados automáticamente</p></div><span class="event-status"><i></i> Seguimiento activo</span></div><div class="events-list">${recentEvents.length ? recentEvents.slice(0, 12).map(renderEvent).join('') : '<div class="empty-events"><span>✓</span>Sin incidencias recientes. La red funciona con normalidad.</div>'}</div></section>
        <footer class="page-footer"><span>Advenion · Comunicaciones industriales</span><span>Simulación local en navegador <i>·</i> Los datos no se envían a ningún servidor</span></footer>
      </div>
    </main>
  </div><div class="toast" id="toast" role="status" aria-live="polite"></div>`;
  toast = document.querySelector<HTMLDivElement>('#toast');
}

function tick(): void {
  if (simulationPaused) return;
  const now = Date.now();
  for (const device of devices) {
    let reading: Reading;
    if (device.incident) {
      if (device.incident.type === 'timeout') {
        reading = { at: now, latency: null, issue: true };
      } else {
        reading = { at: now, latency: 160 + Math.random() * 340, issue: true };
      }
      device.incident.cyclesRemaining -= 1;
      if (device.incident.cyclesRemaining <= 0) {
        const incident = device.incident;
        recordEvent(device, incident, incident.durationMs);
        device.incident = null;
        device.recentIncidentUntil = now + 8000;
      }
    } else if (Math.random() < SIMULATED_INCIDENT_PROBABILITY) {
      const type = Math.random() < 0.55 ? 'timeout' : 'spike';
      const cycles = type === 'timeout' ? 1 + Math.floor(Math.random() * 3) : 1;
      device.incident = {
        startedAt: now,
        cyclesRemaining: cycles,
        durationMs: Math.round(cycles * (1000 / simulationSpeed)),
        type,
      };
      reading = type === 'timeout'
        ? { at: now, latency: null, issue: true }
        : { at: now, latency: 160 + Math.random() * 340, issue: true };
      device.incident.cyclesRemaining -= 1;
      if (device.incident.cyclesRemaining <= 0) {
        recordEvent(device, device.incident, device.incident.durationMs);
        device.incident = null;
        device.recentIncidentUntil = now + 8000;
      }
    } else {
      reading = { at: now, latency: randomLatency(), issue: false };
    }

    device.reading = reading;
    device.history.push(reading);
    if (device.history.length > HISTORY_LIMIT) device.history.shift();
    addSample(device, reading);
  }
  events = events.filter((event) => now - event.at <= SAMPLE_RETENTION_MS);
  render();
}

function recordEvent(device: Device, incident: Incident, durationMs: number): void {
  events.unshift({
    id: crypto.randomUUID(),
    deviceId: device.id,
    name: device.name,
    ip: device.ip,
    subnet: device.subnet,
    at: incident.startedAt,
    durationMs,
    type: incident.type,
  });
}

function restartTimer(): void {
  if (timer !== undefined) window.clearInterval(timer);
  timer = window.setInterval(tick, 1000 / simulationSpeed);
}

function openDeviceDialog(device?: Device): void {
  dialog?.remove();
  const editing = Boolean(device);
  dialog = document.createElement('dialog');
  dialog.className = 'device-dialog';
  dialog.innerHTML = `<form method="dialog" id="device-form">
    <div class="dialog-heading"><div><span class="eyebrow"><span class="eyebrow-line"></span> CONFIGURACIÓN DE RED</span><h2>${editing ? 'Editar equipo' : 'Añadir equipo'}</h2></div><button type="button" class="icon-button dialog-close" aria-label="Cerrar">×</button></div>
    <label>Nombre del equipo<input name="name" required maxlength="48" placeholder="Ej. PLC Línea 3" value="${escapeHtml(device?.name ?? '')}"></label>
    <label>Dirección IP<input name="ip" required inputmode="decimal" placeholder="192.168.0.100" value="${escapeHtml(device?.ip ?? '')}"><small>Introduce una dirección IPv4 válida y única.</small></label>
    <div class="form-row"><label>Subred<select name="subnet"><option value="maquinaria" ${device?.subnet !== 'dispositivos' ? 'selected' : ''}>Red de Maquinaria</option><option value="dispositivos" ${device?.subnet === 'dispositivos' ? 'selected' : ''}>Red de Dispositivos</option></select></label><label>Criticidad<select name="criticality"><option ${device?.criticality === 'Alta' ? 'selected' : ''}>Alta</option><option ${device?.criticality === 'Media' || !device ? 'selected' : ''}>Media</option><option ${device?.criticality === 'Baja' ? 'selected' : ''}>Baja</option></select></label></div>
    <p class="form-error" id="form-error" role="alert"></p>
    <div class="dialog-actions"><button type="button" class="secondary-button dialog-cancel">Cancelar</button><button type="submit" class="primary-button">${editing ? 'Guardar cambios' : 'Añadir equipo'}</button></div>
  </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector<HTMLFormElement>('#device-form');
  const close = (): void => {
    dialog?.close();
    dialog?.remove();
    dialog = null;
  };
  dialog.querySelector('.dialog-close')?.addEventListener('click', close);
  dialog.querySelector('.dialog-cancel')?.addEventListener('click', close);
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) close();
  });
  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const data = new FormData(form);
    const name = String(data.get('name')).trim();
    const ip = String(data.get('ip')).trim();
    const subnet = String(data.get('subnet')) as Subnet;
    const criticality = String(data.get('criticality')) as Criticality;
    const error = validateDevice(name, ip, device?.id);
    const errorNode = form.querySelector<HTMLParagraphElement>('#form-error');
    if (error) {
      if (errorNode) errorNode.textContent = error;
      return;
    }

    if (device) {
      device.name = name;
      device.ip = ip;
      device.subnet = subnet;
      device.criticality = criticality;
    } else {
      const added = createDevice({ name, ip, subnet, criticality });
      devices.push(added);
      selectedDeviceId = added.id;
    }
    persistDevices();
    close();
    render();
  });
  dialog.showModal();
  form?.querySelector<HTMLInputElement>('input[name="name"]')?.focus();
}

function validateDevice(name: string, ip: string, excludeId?: string): string {
  if (!name) return 'El nombre del equipo es obligatorio.';
  const octets = ip.split('.');
  if (
    octets.length !== 4 ||
    octets.some((octet) => !/^\d{1,3}$/.test(octet) || Number(octet) > 255)
  ) {
    return 'Introduce una dirección IPv4 válida (ej. 192.168.0.100).';
  }
  if (devices.some((item) => item.id !== excludeId && item.ip === ip)) {
    return 'Ya existe un equipo con esa dirección IP.';
  }
  return '';
}

function forceFailure(device: Device): void {
  const now = Date.now();
  if (device.incident) {
    showToast(`${device.name} ya tiene una incidencia activa.`);
    return;
  }
  device.incident = {
    startedAt: now,
    cyclesRemaining: 2,
    durationMs: Math.round(2 * (1000 / simulationSpeed)),
    type: 'timeout',
  };
  device.reading = { at: now, latency: null, issue: true };
  device.history.push(device.reading);
  if (device.history.length > HISTORY_LIMIT) device.history.shift();
  addSample(device, device.reading);
  device.recentIncidentUntil = now + 8000;
  render();
  showToast(`Microcorte simulado en ${device.name}.`);
}

function analyzeEvents(): void {
  const recent = events.filter((event) => Date.now() - event.at <= SAMPLE_RETENTION_MS);
  if (!recent.length) {
    analysisText = 'No hay microcortes registrados en la última hora. La red mantiene un comportamiento estable. Puedes usar «Forzar fallo» en cualquier equipo para probar el análisis.';
    render();
    return;
  }
  const bySubnet = new Map<Subnet, EventRecord[]>();
  for (const event of recent) {
    const group = bySubnet.get(event.subnet) ?? [];
    group.push(event);
    bySubnet.set(event.subnet, group);
  }
  const correlated = [...bySubnet.entries()]
    .flatMap(([subnet, items]) => {
      const sorted = [...items].sort((a, b) => a.at - b.at);
      return sorted.flatMap((first, index) => {
        const cluster = sorted.slice(index).filter((event) => event.at - first.at <= 60_000);
        return new Set(cluster.map((event) => event.deviceId)).size >= 2
          ? [{ subnet, cluster }]
          : [];
      });
    })
    .sort((a, b) => b.cluster.length - a.cluster.length)[0];

  if (correlated) {
    const { subnet, cluster } = correlated;
    const sampleNames = [...new Set(cluster.slice(0, 3).map((event) => event.name))].join(', ');
    analysisText = `${cluster.length} incidencias en ${SUBNET_LABELS[subnet]} dentro de una ventana de 60 s. La coincidencia temporal entre equipos (${sampleNames}) podría apuntar a un elemento común de red. Revisa el switch de acceso, los enlaces y el cableado de esa subred. Diagnóstico orientativo; no sustituye una revisión técnica.`;
    render();
    return;
  }

  const last = recent[0];
  analysisText = `${recent.length} incidencia${recent.length === 1 ? '' : 's'} detectada${recent.length === 1 ? '' : 's'} en la última hora. El evento más reciente afecta a ${last.name} (${last.ip}) en ${SUBNET_LABELS[last.subnet]}, con ${last.type === 'timeout' ? 'pérdida temporal de comunicación' : 'un pico de latencia'} de ${last.durationMs >= 1000 ? `${(last.durationMs / 1000).toFixed(1)} s` : `${last.durationMs} ms`}. Comprueba conectores y carga del equipo; observa si el patrón se repite.`;
  render();
}

app.addEventListener('click', (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const actionElement = target.closest<HTMLElement>('[data-action]');
  const cardElement = target.closest<HTMLElement>('[data-device-card]');
  if (!actionElement) {
    if (cardElement) {
      selectedDeviceId = cardElement.dataset.deviceCard ?? selectedDeviceId;
      render();
    }
    return;
  }
  const action = actionElement.dataset.action;
  const id = actionElement.dataset.id;
  const device = devices.find((item) => item.id === id);
  switch (action) {
    case 'add':
      openDeviceDialog();
      break;
    case 'edit':
      if (device) openDeviceDialog(device);
      break;
    case 'delete':
      if (
        device &&
        window.confirm(`¿Eliminar ${device.name} (${device.ip}) de la monitorización?`)
      ) {
        devices = devices.filter((item) => item.id !== device.id);
        events = events.filter((item) => item.deviceId !== device.id);
        if (selectedDeviceId === device.id) selectedDeviceId = devices[0]?.id ?? '';
        persistDevices();
        render();
      }
      break;
    case 'select':
      if (id) {
        selectedDeviceId = id;
        render();
      }
      break;
    case 'force':
      if (device) forceFailure(device);
      break;
    case 'filter':
      subnetFilter = (actionElement.dataset.filter as 'all' | Subnet) ?? 'all';
      render();
      break;
    case 'pause':
      simulationPaused = !simulationPaused;
      render();
      break;
    case 'analyze':
      analyzeEvents();
      break;
    case 'scroll-events':
      document.querySelector('#events')?.scrollIntoView({ behavior: 'smooth' });
      break;
    default:
      break;
  }
});

app.addEventListener('change', (event) => {
  const target = event.target;
  if (target instanceof HTMLSelectElement && target.id === 'speed-select') {
    simulationSpeed = Number(target.value);
    restartTimer();
    render();
  }
});

function showToast(message: string): void {
  window.setTimeout(() => {
    toast = document.querySelector<HTMLDivElement>('#toast');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('visible');
    if (toastTimer !== undefined) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast?.classList.remove('visible'), 3200);
  }, 0);
}

render();
restartTimer();
