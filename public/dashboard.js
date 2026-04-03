// rokuperf dashboard — vanilla JS, no framework
// Chart.js loaded via CDN in index.html

(function () {
  'use strict';

  // ── State ─────────────────────────────────────────────────────
  let deviceInfo = null;
  let sessionStartTs = Date.now();
  const uiEvents = [];
  const metricsHistory = { ts: [], cpu: [], heap: [] };
  const memoryHistory = { ts: [], used: [], vsize: [], rss: [] };
  const TIMELINE_WINDOW = 60; // seconds

  let latestMetrics = { cpu: null, heapMb: null, rendezvousPerSec: null };
  let latestMemory = { usedKb: null, physicalKb: null, procStat: null };
  let highWaterMarkKb = 0;
  let memGrowthConsecutive = 0;
  let memStartKb = null;
  let hasProcStat = false;

  // Console auto-scroll
  let consoleAutoScroll = true;
  const consoleOutput = document.getElementById('console-output');

  // ── WebSocket ─────────────────────────────────────────────────
  let ws = null;
  let reconnectTimer = null;

  function connectWs() {
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${protocol}//${location.host}`);

    ws.onopen = function () {
      updateConnectionBadge('connected');
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    ws.onmessage = function (event) {
      const msg = JSON.parse(event.data);
      switch (msg.type) {
        case 'device_info':
          handleDeviceInfo(msg.payload);
          break;
        case 'metrics':
          handleMetrics(msg.payload, msg.ts);
          break;
        case 'ui_event':
          handleUiEvent(msg.payload);
          break;
        case 'console_event':
          handleConsoleEvent(msg.payload);
          break;
        case 'connection_state':
          handleConnectionState(msg.payload);
          break;
      }
    };

    ws.onclose = function () {
      updateConnectionBadge('reconnecting');
      reconnectTimer = setTimeout(connectWs, 2000);
    };

    ws.onerror = function () {
      // Will trigger onclose
    };
  }

  // ── Handlers ──────────────────────────────────────────────────

  function handleDeviceInfo(info) {
    deviceInfo = info;
    sessionStartTs = Date.now();
    document.getElementById('device-badge').textContent =
      info.modelName + ' (' + (info.softwareVersion || '--') + ')';

    // Update trace session context
    document.getElementById('trace-session-device').textContent =
      info.modelName + ' ' + info.model;

    // Show OS note in memory tab if < 15.2
    if (info.osVersion && (info.osVersion.major < 15 || (info.osVersion.major === 15 && info.osVersion.minor < 2))) {
      document.getElementById('mem-os-note').classList.remove('hidden');
    }
  }

  function handleMetrics(payload, ts) {
    const now = ts || Date.now();

    if (payload.cpu !== undefined && payload.cpu !== null) {
      latestMetrics.cpu = payload.cpu;
    }
    if (payload.heapMb !== undefined && payload.heapMb !== null) {
      latestMetrics.heapMb = payload.heapMb;
    }
    if (payload.rendezvousPerSec !== undefined && payload.rendezvousPerSec !== null) {
      latestMetrics.rendezvousPerSec = payload.rendezvousPerSec;
    }

    // Update metric cards
    updateMetricCard('cpu', latestMetrics.cpu, '%', [60, 85]);
    updateMetricCard('heap', latestMetrics.heapMb, ' MB', [100, 200]);
    updateMetricCard('rendezvous', latestMetrics.rendezvousPerSec, '/s', [10, 50]);

    // Timeline data
    if (latestMetrics.cpu !== null) {
      metricsHistory.ts.push(now);
      metricsHistory.cpu.push(latestMetrics.cpu);
      metricsHistory.heap.push(latestMetrics.heapMb);

      // Trim to window
      const cutoff = now - TIMELINE_WINDOW * 1000;
      while (metricsHistory.ts.length > 0 && metricsHistory.ts[0] < cutoff) {
        metricsHistory.ts.shift();
        metricsHistory.cpu.shift();
        metricsHistory.heap.shift();
      }

      updateTimelineChart();
    }

    // Memory data
    if (payload.usedMemoryKb !== undefined && payload.usedMemoryKb !== null) {
      latestMemory.usedKb = payload.usedMemoryKb;
      latestMemory.physicalKb = payload.physicalMemoryKb;

      if (memStartKb === null) memStartKb = payload.usedMemoryKb;
      if (payload.usedMemoryKb > highWaterMarkKb) highWaterMarkKb = payload.usedMemoryKb;

      memoryHistory.ts.push(now);
      memoryHistory.used.push(payload.usedMemoryKb);

      if (payload.procStat) {
        hasProcStat = true;
        latestMemory.procStat = payload.procStat;
        memoryHistory.vsize.push(payload.procStat.vsize);
        memoryHistory.rss.push(payload.procStat.rss);
      } else {
        memoryHistory.vsize.push(null);
        memoryHistory.rss.push(null);
      }

      updateMemoryDisplay();
      checkMemoryGrowth(payload.usedMemoryKb);
    }

    // Update session context on trace tab
    updateTraceSessionContext();
  }

  function handleUiEvent(event) {
    uiEvents.push(event);
    addEventMarker(event);
    addEventToList(event);
    updateSessionScrubber();
  }

  function handleConsoleEvent(event) {
    appendConsoleLine(event.raw, event.level);
  }

  function handleConnectionState(payload) {
    if (typeof payload === 'string') {
      updateConnectionBadge(payload);
    } else if (payload.state) {
      updateConnectionBadge(payload.state);
      if (payload.message) {
        if (payload.state === 'error') {
          showToast(payload.message, 'error');
        } else if (payload.state === 'warning') {
          showToast(payload.message, 'warn');
        }
      }
      if (payload.component === 'console' && payload.state === 'reconnecting') {
        appendConsoleLine('── CONSOLE DISCONNECTED — reconnecting... ──', 'warn');
      }
    }
  }

  // ── Metric Cards ──────────────────────────────────────────────

  function updateMetricCard(id, value, suffix, thresholds) {
    const el = document.getElementById(id + '-value');
    if (value === null || value === undefined) {
      el.textContent = '--';
      el.className = 'metric-value';
      return;
    }

    const display = typeof value === 'number' ? value.toFixed(1) : String(value);
    el.textContent = display + (suffix || '');

    el.className = 'metric-value';
    if (thresholds && typeof value === 'number') {
      if (value >= thresholds[1]) el.classList.add('error');
      else if (value >= thresholds[0]) el.classList.add('warn');
    }
  }

  // ── Timeline Chart ────────────────────────────────────────────

  let timelineChart = null;

  function initTimelineChart() {
    const ctx = document.getElementById('timeline-chart').getContext('2d');
    timelineChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels: [],
        datasets: [
          {
            label: 'CPU %',
            data: [],
            borderColor: '#4cff91',
            backgroundColor: 'rgba(76, 255, 145, 0.1)',
            borderWidth: 1.5,
            pointRadius: 0,
            fill: true,
            yAxisID: 'y',
            tension: 0.3,
          },
          {
            label: 'Heap MB',
            data: [],
            borderColor: '#7c4dff',
            backgroundColor: 'rgba(124, 77, 255, 0.1)',
            borderWidth: 1.5,
            pointRadius: 0,
            fill: true,
            yAxisID: 'y1',
            tension: 0.3,
          },
        ],
      },
      options: {
        animation: false,
        responsive: true,
        maintainAspectRatio: false,
        interaction: { intersect: false, mode: 'index' },
        plugins: {
          legend: {
            labels: { color: '#8a8d96', font: { family: "'Share Tech Mono', monospace", size: 11 } },
          },
        },
        scales: {
          x: {
            type: 'linear',
            display: true,
            ticks: {
              color: '#8a8d96',
              font: { family: "'Share Tech Mono', monospace", size: 10 },
              callback: function (value) {
                return Math.round((value - sessionStartTs) / 1000) + 's';
              },
              maxTicksLimit: 10,
            },
            grid: { color: 'rgba(42, 45, 54, 0.5)' },
          },
          y: {
            type: 'linear',
            display: true,
            position: 'left',
            min: 0,
            max: 100,
            ticks: {
              color: '#4cff91',
              font: { family: "'Share Tech Mono', monospace", size: 10 },
              callback: function (value) { return value + '%'; },
            },
            grid: { color: 'rgba(42, 45, 54, 0.5)' },
          },
          y1: {
            type: 'linear',
            display: true,
            position: 'right',
            min: 0,
            ticks: {
              color: '#7c4dff',
              font: { family: "'Share Tech Mono', monospace", size: 10 },
              callback: function (value) { return value + ' MB'; },
            },
            grid: { drawOnChartArea: false },
          },
        },
      },
    });
  }

  function updateTimelineChart() {
    if (!timelineChart) return;

    timelineChart.data.datasets[0].data = metricsHistory.ts.map(function (t, i) {
      return { x: t, y: metricsHistory.cpu[i] };
    });
    timelineChart.data.datasets[1].data = metricsHistory.ts.map(function (t, i) {
      return { x: t, y: metricsHistory.heap[i] };
    });
    timelineChart.update();
  }

  // ── Memory Chart ──────────────────────────────────────────────

  let memoryChart = null;

  function initMemoryChart() {
    const ctx = document.getElementById('memory-chart').getContext('2d');
    memoryChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels: [],
        datasets: [
          {
            label: 'Used Memory (KB)',
            data: [],
            borderColor: '#4cff91',
            backgroundColor: 'rgba(76, 255, 145, 0.1)',
            borderWidth: 1.5,
            pointRadius: 0,
            fill: true,
            tension: 0.3,
          },
          {
            label: 'RSS (KB)',
            data: [],
            borderColor: '#7c4dff',
            backgroundColor: 'rgba(124, 77, 255, 0.05)',
            borderWidth: 1.5,
            pointRadius: 0,
            fill: false,
            tension: 0.3,
          },
          {
            label: 'VSize (KB)',
            data: [],
            borderColor: '#ffcc00',
            backgroundColor: 'transparent',
            borderWidth: 1,
            pointRadius: 0,
            borderDash: [4, 4],
            fill: false,
            tension: 0.3,
          },
        ],
      },
      options: {
        animation: false,
        responsive: true,
        maintainAspectRatio: false,
        interaction: { intersect: false, mode: 'index' },
        plugins: {
          legend: {
            labels: { color: '#8a8d96', font: { family: "'Share Tech Mono', monospace", size: 11 } },
          },
        },
        scales: {
          x: {
            type: 'linear',
            display: true,
            ticks: {
              color: '#8a8d96',
              font: { family: "'Share Tech Mono', monospace", size: 10 },
              callback: function (value) { return Math.round(value / 1000) + 's'; },
              maxTicksLimit: 10,
            },
            grid: { color: 'rgba(42, 45, 54, 0.5)' },
          },
          y: {
            type: 'linear',
            display: true,
            min: 0,
            ticks: {
              color: '#4cff91',
              font: { family: "'Share Tech Mono', monospace", size: 10 },
              callback: function (value) { return (value / 1024).toFixed(0) + ' MB'; },
            },
            grid: { color: 'rgba(42, 45, 54, 0.5)' },
          },
        },
      },
    });
  }

  function updateMemoryDisplay() {
    // Current values
    if (latestMemory.usedKb !== null) {
      var usedMb = (latestMemory.usedKb / 1024).toFixed(1);
      var physMb = latestMemory.physicalKb ? (latestMemory.physicalKb / 1024).toFixed(0) : '--';
      var pct = latestMemory.physicalKb ? ((latestMemory.usedKb / latestMemory.physicalKb) * 100).toFixed(1) : '--';
      document.getElementById('mem-used').textContent = usedMb + ' MB (' + pct + '%)';
      document.getElementById('mem-physical').textContent = physMb + ' MB';
      document.getElementById('mem-hwm').textContent = (highWaterMarkKb / 1024).toFixed(1) + ' MB';
    }

    // Proc stat
    if (latestMemory.procStat) {
      document.getElementById('proc-pid').textContent = latestMemory.procStat.pid;
      document.getElementById('proc-vsize').textContent = (latestMemory.procStat.vsize / 1024).toFixed(1) + ' MB';
      document.getElementById('proc-rss').textContent = (latestMemory.procStat.rss / 1024).toFixed(1) + ' MB';
    }

    // Update memory chart
    if (memoryChart) {
      memoryChart.data.datasets[0].data = memoryHistory.ts.map(function (t, i) {
        return { x: t, y: memoryHistory.used[i] };
      });
      memoryChart.data.datasets[1].data = memoryHistory.ts.map(function (t, i) {
        return memoryHistory.rss[i] !== null ? { x: t, y: memoryHistory.rss[i] } : null;
      }).filter(Boolean);
      memoryChart.data.datasets[2].data = memoryHistory.ts.map(function (t, i) {
        return memoryHistory.vsize[i] !== null ? { x: t, y: memoryHistory.vsize[i] } : null;
      }).filter(Boolean);

      // Hide RSS/VSize datasets if no proc-stat data
      memoryChart.data.datasets[1].hidden = !hasProcStat;
      memoryChart.data.datasets[2].hidden = !hasProcStat;

      memoryChart.update();
    }
  }

  function checkMemoryGrowth(currentKb) {
    if (memoryHistory.used.length < 4) return;
    var len = memoryHistory.used.length;
    var recent = memoryHistory.used.slice(-3);
    var increasing = recent[0] < recent[1] && recent[1] < recent[2];

    if (increasing) {
      memGrowthConsecutive++;
    } else {
      memGrowthConsecutive = 0;
    }

    var growthPct = memStartKb ? ((currentKb - memStartKb) / memStartKb) * 100 : 0;
    var alertEl = document.getElementById('mem-growth-alert');

    if (growthPct > 20 && memGrowthConsecutive >= 3) {
      alertEl.classList.remove('hidden');
    } else {
      alertEl.classList.add('hidden');
    }
  }

  // ── Event Markers ─────────────────────────────────────────────

  function addEventMarker(event) {
    var bar = document.getElementById('events-bar');
    var now = Date.now();
    var windowStart = now - TIMELINE_WINDOW * 1000;
    var pct = ((event.ts - windowStart) / (TIMELINE_WINDOW * 1000)) * 100;

    if (pct < 0 || pct > 100) return;

    var marker = document.createElement('div');
    marker.className = 'event-marker ' + event.type;
    marker.style.left = pct + '%';
    marker.title = event.type + (event.to ? ': ' + event.to : '');
    bar.appendChild(marker);

    // Clean old markers
    while (bar.children.length > 100) {
      bar.removeChild(bar.firstChild);
    }
  }

  // ── Event List (Session tab) ──────────────────────────────────

  function addEventToList(event) {
    var list = document.getElementById('event-list');
    var item = document.createElement('div');
    item.className = 'event-item';

    var time = new Date(event.ts).toLocaleTimeString();
    var detail = '';
    if (event.from && event.to) detail = event.from + ' → ' + event.to;
    else if (event.to) detail = event.to;
    else if (event.from) detail = event.from;
    if (event.nodeKey) detail = event.nodeKey + (detail ? ' (' + detail + ')' : '');

    item.innerHTML =
      '<span class="event-time">' + time + '</span>' +
      '<span class="event-type ' + event.type + '">' + event.type.replace('_', ' ') + '</span>' +
      '<span class="event-detail">' + escapeHtml(detail) + '</span>';

    list.appendChild(item);

    // Auto-scroll
    list.scrollTop = list.scrollHeight;
  }

  // ── Console ───────────────────────────────────────────────────

  function appendConsoleLine(text, level) {
    var line = document.createElement('div');
    line.className = 'console-line ' + (level || 'info');
    line.textContent = text;
    consoleOutput.appendChild(line);

    // Trim old lines
    while (consoleOutput.children.length > 1000) {
      consoleOutput.removeChild(consoleOutput.firstChild);
    }

    // Auto-scroll if at bottom
    if (consoleAutoScroll) {
      consoleOutput.scrollTop = consoleOutput.scrollHeight;
    }
  }

  // Track scroll position for auto-scroll
  consoleOutput.addEventListener('scroll', function () {
    var threshold = 20;
    consoleAutoScroll =
      consoleOutput.scrollTop + consoleOutput.clientHeight >= consoleOutput.scrollHeight - threshold;
  });

  document.getElementById('console-clear').addEventListener('click', function () {
    consoleOutput.innerHTML = '';
  });

  // ── Connection Badge ──────────────────────────────────────────

  function updateConnectionBadge(state) {
    var badge = document.getElementById('connection-badge');
    badge.className = 'badge';

    switch (state) {
      case 'connected':
        badge.textContent = 'CONNECTED';
        badge.classList.add('badge-ok');
        break;
      case 'reconnecting':
        badge.textContent = 'RECONNECTING';
        badge.classList.add('badge-warn');
        break;
      case 'error':
        badge.textContent = 'OFFLINE';
        badge.classList.add('badge-error');
        break;
      default:
        badge.textContent = state.toUpperCase();
    }
  }

  // ── Tabs ──────────────────────────────────────────────────────

  document.querySelectorAll('.tab').forEach(function (tab) {
    tab.addEventListener('click', function () {
      document.querySelectorAll('.tab').forEach(function (t) { t.classList.remove('active'); });
      document.querySelectorAll('.tab-panel').forEach(function (p) { p.classList.remove('active'); });

      tab.classList.add('active');
      var panel = document.getElementById('tab-' + tab.dataset.tab);
      if (panel) panel.classList.add('active');
    });
  });

  // ── Trace Tab ─────────────────────────────────────────────────

  var dropzone = document.getElementById('trace-dropzone');
  var fileInput = document.getElementById('trace-file-input');

  dropzone.addEventListener('click', function () { fileInput.click(); });

  dropzone.addEventListener('dragover', function (e) {
    e.preventDefault();
    dropzone.classList.add('drag-over');
  });

  dropzone.addEventListener('dragleave', function () {
    dropzone.classList.remove('drag-over');
  });

  dropzone.addEventListener('drop', function (e) {
    e.preventDefault();
    dropzone.classList.remove('drag-over');
    if (e.dataTransfer.files.length > 0) handleTraceFile(e.dataTransfer.files[0]);
  });

  fileInput.addEventListener('change', function () {
    if (fileInput.files.length > 0) handleTraceFile(fileInput.files[0]);
  });

  function handleTraceFile(file) {
    document.getElementById('trace-filename').textContent = file.name;
    document.getElementById('trace-filesize').textContent = formatBytes(file.size);
    document.getElementById('trace-file-info').classList.remove('hidden');
    dropzone.classList.add('hidden');
  }

  function updateTraceSessionContext() {
    if (!deviceInfo) return;
    var start = new Date(sessionStartTs);
    var elapsed = Math.round((Date.now() - sessionStartTs) / 1000);
    document.getElementById('trace-session-start').textContent = start.toLocaleTimeString();
    document.getElementById('trace-session-duration').textContent = formatDuration(elapsed);
    document.getElementById('trace-session-device').textContent =
      deviceInfo.modelName + ' ' + deviceInfo.model;
  }

  // ── Session Tab ───────────────────────────────────────────────

  function updateSessionScrubber() {
    var scrubber = document.getElementById('session-scrubber');
    scrubber.max = uiEvents.length > 0 ? String(uiEvents.length - 1) : '0';
  }

  document.getElementById('session-scrubber').addEventListener('input', function (e) {
    var idx = parseInt(e.target.value, 10);
    if (idx >= 0 && idx < uiEvents.length) {
      var ev = uiEvents[idx];
      document.getElementById('scrubber-time').textContent = new Date(ev.ts).toLocaleTimeString();
    }
  });

  document.getElementById('export-btn').addEventListener('click', function () {
    window.location.href = '/api/session/export';
  });

  // ── Toast ─────────────────────────────────────────────────────

  var shownToasts = new Set();

  function showToast(message, type) {
    // Deduplicate
    if (shownToasts.has(message)) return;
    shownToasts.add(message);

    var container = document.getElementById('toast-container');
    var toast = document.createElement('div');
    toast.className = 'toast ' + (type || '');
    toast.textContent = message;
    container.appendChild(toast);

    setTimeout(function () {
      toast.style.opacity = '0';
      toast.style.transition = 'opacity 0.3s';
      setTimeout(function () { toast.remove(); }, 300);
    }, 5000);
  }

  // ── Utility ───────────────────────────────────────────────────

  function escapeHtml(str) {
    var div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function formatDuration(seconds) {
    var m = Math.floor(seconds / 60);
    var s = seconds % 60;
    return m + 'm ' + s + 's';
  }

  // ── Init ──────────────────────────────────────────────────────

  initTimelineChart();
  initMemoryChart();
  connectWs();
})();
