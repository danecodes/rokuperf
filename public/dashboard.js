// rokuperf dashboard — vanilla JS, no framework
// Chart.js + chartjs-plugin-annotation loaded via CDN in index.html

(function () {
  'use strict';

  // ── Color map for event types ───────────────────────────────────
  var EVENT_COLORS = {
    focus_change: '#4cff91',
    screen_change: '#7c4dff',
    node_added: '#4dabf7',
    node_removed: '#ff4444',
    attr_changed: '#8a8d96',
    playback_change: '#ffcc00',
    app_change: '#ff6b6b',
  };

  // ── State ─────────────────────────────────────────────────────
  var deviceInfo = null;
  var sessionStartTs = Date.now();
  var uiEvents = [];
  var metricsHistory = { ts: [], cpu: [], heap: [] };
  var memoryHistory = { ts: [], used: [], vsize: [], rss: [] };
  var TIMELINE_WINDOW = 60; // seconds

  var latestMetrics = { cpu: null, heapMb: null, rendezvousPerSec: null };
  var latestMemory = { usedKb: null, physicalKb: null, procStat: null };
  var highWaterMarkKb = 0;
  var memGrowthConsecutive = 0;
  var memStartKb = null;
  var hasProcStat = false;

  // Perf tab state
  var fpsHistory = { ts: [], fps: [] };
  var textureHistory = { ts: [], used: [], max: [] };
  var nodesHistory = { ts: [], count: [] };
  var latestFps = null;
  var latestTexture = { used: null, max: null };
  var latestNodeCount = null;
  var consoleErrorCount = 0;
  var consoleErrorHistory = { ts: [], rate: [] };
  var lastErrorCountTs = 0;
  var lastErrorCount = 0;

  // Annotation counter for unique IDs
  var annotationCounter = 0;

  // Console auto-scroll
  var consoleAutoScroll = true;
  var consoleOutput = document.getElementById('console-output');

  // ── WebSocket ─────────────────────────────────────────────────
  var ws = null;
  var reconnectTimer = null;

  function connectWs() {
    var protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(protocol + '//' + location.host);

    ws.onopen = function () {
      updateConnectionBadge('connected');
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    ws.onmessage = function (event) {
      var msg = JSON.parse(event.data);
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
        case 'rendezvous_hotspots':
          handleRendezvousHotspots(msg.payload);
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
    var now = ts || Date.now();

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
      var cutoff = now - TIMELINE_WINDOW * 1000;
      while (metricsHistory.ts.length > 0 && metricsHistory.ts[0] < cutoff) {
        metricsHistory.ts.shift();
        metricsHistory.cpu.shift();
        metricsHistory.heap.shift();
      }

      // Trim old annotations outside the window
      pruneAnnotations(cutoff);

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
      updateLiveMemorySummary();
      checkMemoryGrowth(payload.usedMemoryKb);
    }

    // Perf tab data
    if (payload.fps !== undefined && payload.fps !== null) {
      latestFps = payload.fps;
      fpsHistory.ts.push(now);
      fpsHistory.fps.push(payload.fps);
      updateFpsDisplay();
    }

    if (payload.textureUsedBytes !== undefined && payload.textureUsedBytes !== null) {
      latestTexture.used = payload.textureUsedBytes;
      latestTexture.max = payload.textureMaxBytes || latestTexture.max;
      textureHistory.ts.push(now);
      textureHistory.used.push(payload.textureUsedBytes);
      textureHistory.max.push(latestTexture.max);
      updateTextureDisplay();
    }

    if (payload.nodeCount !== undefined && payload.nodeCount !== null) {
      latestNodeCount = payload.nodeCount;
      nodesHistory.ts.push(now);
      nodesHistory.count.push(payload.nodeCount);
      updateNodesDisplay();
    }

    // Update session context on trace tab
    updateTraceSessionContext();
  }

  function handleUiEvent(event) {
    uiEvents.push(event);
    addChartAnnotation(event);
    addEventToList(event);
    updateSessionScrubber();
  }

  function handleConsoleEvent(event) {
    appendConsoleLine(event.raw, event.level);
    if (event.level === 'error' || event.level === 'crash') {
      consoleErrorCount++;
    }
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
    var el = document.getElementById(id + '-value');
    if (value === null || value === undefined) {
      el.textContent = '--';
      el.className = 'metric-value';
      return;
    }

    var display = typeof value === 'number' ? value.toFixed(1) : String(value);
    el.textContent = display + (suffix || '');

    el.className = 'metric-value';
    if (thresholds && typeof value === 'number') {
      if (value >= thresholds[1]) el.classList.add('error');
      else if (value >= thresholds[0]) el.classList.add('warn');
    }
  }

  // ── Live Memory Summary ───────────────────────────────────────

  function updateLiveMemorySummary() {
    if (latestMemory.usedKb === null) return;

    var usedMb = (latestMemory.usedKb / 1024).toFixed(1);
    var physMb = latestMemory.physicalKb ? (latestMemory.physicalKb / 1024).toFixed(0) : '--';
    var pct = latestMemory.physicalKb ? ((latestMemory.usedKb / latestMemory.physicalKb) * 100).toFixed(1) : '--';

    document.getElementById('live-mem-ratio').textContent =
      'Memory: ' + usedMb + ' / ' + physMb + ' MB (' + pct + '%)';

    if (latestMemory.procStat) {
      var procEl = document.getElementById('live-mem-procstat');
      procEl.classList.remove('hidden');
      document.getElementById('live-proc-vsize').textContent =
        (latestMemory.procStat.vsize / 1024).toFixed(1) + ' MB';
      document.getElementById('live-proc-rss').textContent =
        (latestMemory.procStat.rss / 1024).toFixed(1) + ' MB';
    }
  }

  // ── Timeline Chart ────────────────────────────────────────────

  var timelineChart = null;

  function initTimelineChart() {
    var ctx = document.getElementById('timeline-chart').getContext('2d');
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
        onClick: function (evt, elements, chart) {
          handleChartClick(evt, chart);
        },
        plugins: {
          legend: {
            labels: { color: '#8a8d96', font: { family: "'Share Tech Mono', monospace", size: 11 } },
          },
          annotation: {
            annotations: {},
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

  function addChartAnnotation(event) {
    if (!timelineChart) return;

    var color = EVENT_COLORS[event.type] || '#8a8d96';
    var id = 'evt_' + (annotationCounter++);

    // Store event data on the annotation for click handling
    timelineChart.options.plugins.annotation.annotations[id] = {
      type: 'line',
      xMin: event.ts,
      xMax: event.ts,
      xScaleID: 'x',
      borderColor: color,
      borderWidth: 1.5,
      borderDash: event.type === 'attr_changed' ? [3, 3] : [],
      drawTime: 'beforeDatasetsDraw',
      label: {
        display: event.type === 'screen_change' || event.type === 'focus_change' || event.type === 'playback_change',
        content: event.type.replace('_', ' '),
        position: 'start',
        backgroundColor: 'rgba(10, 11, 13, 0.85)',
        color: color,
        font: { size: 9, family: "'Share Tech Mono', monospace" },
        padding: 3,
      },
      _eventData: event,
    };

    timelineChart.update('none');
  }

  function pruneAnnotations(cutoffTs) {
    if (!timelineChart) return;
    var annotations = timelineChart.options.plugins.annotation.annotations;
    for (var id in annotations) {
      if (annotations[id].xMin < cutoffTs) {
        delete annotations[id];
      }
    }
  }

  function handleChartClick(evt, chart) {
    // Find nearest annotation to click position
    var xScale = chart.scales.x;
    var clickX = xScale.getValueForPixel(evt.x);
    var annotations = chart.options.plugins.annotation.annotations;
    var closest = null;
    var closestDist = Infinity;

    for (var id in annotations) {
      var ann = annotations[id];
      if (ann._eventData) {
        var dist = Math.abs(ann.xMin - clickX);
        if (dist < closestDist) {
          closestDist = dist;
          closest = ann;
        }
      }
    }

    // Only show popup if click is close enough (within 2% of chart width)
    var range = xScale.max - xScale.min;
    if (closest && closestDist < range * 0.02) {
      showEventPopup(evt, closest._eventData);
    } else {
      removeEventPopup();
    }
  }

  function showEventPopup(evt, event) {
    removeEventPopup();
    var popup = document.createElement('div');
    popup.className = 'event-detail-popup';
    popup.id = 'event-popup';

    var color = EVENT_COLORS[event.type] || '#8a8d96';
    var detail = '';
    if (event.from && event.to) detail = event.from + ' → ' + event.to;
    else if (event.to) detail = event.to;
    else if (event.from) detail = event.from;
    if (event.nodeKey) detail = event.nodeKey + (detail ? ' (' + detail + ')' : '');

    popup.innerHTML =
      '<div class="popup-type" style="color:' + color + '">' + event.type.replace(/_/g, ' ') + '</div>' +
      '<div class="popup-detail">' + escapeHtml(detail || '--') + '</div>' +
      '<div class="popup-time">' + new Date(event.ts).toLocaleTimeString() + '</div>';

    popup.style.left = Math.min(evt.x + 12, window.innerWidth - 340) + 'px';
    popup.style.top = (evt.y - 20) + 'px';
    document.body.appendChild(popup);

    setTimeout(function () { removeEventPopup(); }, 3000);
  }

  function removeEventPopup() {
    var existing = document.getElementById('event-popup');
    if (existing) existing.remove();
  }

  function updateTimelineChart() {
    if (!timelineChart) return;

    timelineChart.data.datasets[0].data = metricsHistory.ts.map(function (t, i) {
      return { x: t, y: metricsHistory.cpu[i] };
    });
    timelineChart.data.datasets[1].data = metricsHistory.ts.map(function (t, i) {
      return { x: t, y: metricsHistory.heap[i] };
    });
    timelineChart.update('none');
  }

  // ── Memory Chart ──────────────────────────────────────────────

  var memoryChart = null;

  function initMemoryChart() {
    var ctx = document.getElementById('memory-chart').getContext('2d');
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
              callback: function (value) { return Math.round((value - sessionStartTs) / 1000) + 's'; },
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

      memoryChart.update('none');
    }
  }

  function checkMemoryGrowth(currentKb) {
    if (memoryHistory.used.length < 4) return;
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

  // ── Event List (Session tab) ──────────────────────────────────

  function addEventToList(event) {
    var list = document.getElementById('event-list');
    var item = document.createElement('div');
    item.className = 'event-item';

    var eventIdx = uiEvents.length - 1;
    var time = new Date(event.ts).toLocaleTimeString();
    var detail = formatEventDetail(event);

    item.innerHTML =
      '<span class="event-time">' + time + '</span>' +
      '<span class="event-type ' + event.type + '">' + event.type.replace(/_/g, ' ') + '</span>' +
      '<span class="event-detail">' + escapeHtml(detail) + '</span>';

    // Click to jump scrubber to this event
    item.addEventListener('click', function () {
      var scrubber = document.getElementById('session-scrubber');
      scrubber.value = eventIdx;
      scrubber.dispatchEvent(new Event('input'));
    });

    list.appendChild(item);
    list.scrollTop = list.scrollHeight;
  }

  function formatEventDetail(event) {
    var detail = '';
    if (event.from && event.to) detail = event.from + ' → ' + event.to;
    else if (event.to) detail = event.to;
    else if (event.from) detail = event.from;
    if (event.nodeKey) detail = event.nodeKey + (detail ? ' (' + detail + ')' : '');
    return detail;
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

      // Find the closest metric snapshot to this event's timestamp
      var metricsEl = document.getElementById('scrubber-metrics');
      var closestIdx = findClosestMetricIndex(ev.ts);
      if (closestIdx >= 0) {
        var cpu = metricsHistory.cpu[closestIdx];
        var heap = metricsHistory.heap[closestIdx];
        metricsEl.textContent = 'CPU: ' + (cpu !== null ? cpu.toFixed(1) + '%' : '--') +
          ' | Heap: ' + (heap !== null ? heap.toFixed(1) + ' MB' : '--');
      } else {
        metricsEl.textContent = '';
      }
    }
  });

  function findClosestMetricIndex(ts) {
    if (metricsHistory.ts.length === 0) return -1;
    var best = 0;
    var bestDist = Math.abs(metricsHistory.ts[0] - ts);
    for (var i = 1; i < metricsHistory.ts.length; i++) {
      var dist = Math.abs(metricsHistory.ts[i] - ts);
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    }
    return best;
  }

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

  // ── Perf Tab ────────────────────────────────────────────────────

  var perfChart = null;
  var textureChart = null;
  var nodesChart = null;

  function initPerfCharts() {
    // FPS chart
    var ctx1 = document.getElementById('perf-chart').getContext('2d');
    perfChart = new Chart(ctx1, {
      type: 'line',
      data: {
        datasets: [{
          label: 'FPS',
          data: [],
          borderColor: '#4cff91',
          backgroundColor: 'rgba(76, 255, 145, 0.1)',
          borderWidth: 1.5,
          pointRadius: 0,
          fill: true,
          tension: 0.3,
        }],
      },
      options: {
        animation: false,
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { labels: { color: '#8a8d96', font: { family: "'Share Tech Mono', monospace", size: 11 } } },
        },
        scales: {
          x: {
            type: 'linear',
            ticks: {
              color: '#8a8d96',
              font: { family: "'Share Tech Mono', monospace", size: 10 },
              callback: function (value) { return Math.round((value - sessionStartTs) / 1000) + 's'; },
              maxTicksLimit: 8,
            },
            grid: { color: 'rgba(42, 45, 54, 0.5)' },
          },
          y: {
            min: 0,
            max: 65,
            ticks: {
              color: '#4cff91',
              font: { family: "'Share Tech Mono', monospace", size: 10 },
            },
            grid: { color: 'rgba(42, 45, 54, 0.5)' },
          },
        },
      },
    });

    // Texture memory chart
    var ctx2 = document.getElementById('texture-chart').getContext('2d');
    textureChart = new Chart(ctx2, {
      type: 'line',
      data: {
        datasets: [
          {
            label: 'Texture Used',
            data: [],
            borderColor: '#7c4dff',
            backgroundColor: 'rgba(124, 77, 255, 0.1)',
            borderWidth: 1.5,
            pointRadius: 0,
            fill: true,
            tension: 0.3,
          },
          {
            label: 'Texture Max',
            data: [],
            borderColor: '#ff4444',
            borderWidth: 1,
            borderDash: [4, 4],
            pointRadius: 0,
            fill: false,
            tension: 0,
          },
        ],
      },
      options: {
        animation: false,
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { labels: { color: '#8a8d96', font: { family: "'Share Tech Mono', monospace", size: 11 } } },
        },
        scales: {
          x: {
            type: 'linear',
            ticks: {
              color: '#8a8d96',
              font: { family: "'Share Tech Mono', monospace", size: 10 },
              callback: function (value) { return Math.round((value - sessionStartTs) / 1000) + 's'; },
              maxTicksLimit: 8,
            },
            grid: { color: 'rgba(42, 45, 54, 0.5)' },
          },
          y: {
            min: 0,
            ticks: {
              color: '#7c4dff',
              font: { family: "'Share Tech Mono', monospace", size: 10 },
              callback: function (value) { return (value / (1024 * 1024)).toFixed(0) + ' MB'; },
            },
            grid: { color: 'rgba(42, 45, 54, 0.5)' },
          },
        },
      },
    });

    // Node count chart
    var ctx3 = document.getElementById('nodes-chart').getContext('2d');
    nodesChart = new Chart(ctx3, {
      type: 'line',
      data: {
        datasets: [{
          label: 'SG Nodes',
          data: [],
          borderColor: '#ffcc00',
          backgroundColor: 'rgba(255, 204, 0, 0.1)',
          borderWidth: 1.5,
          pointRadius: 0,
          fill: true,
          tension: 0.3,
        }],
      },
      options: {
        animation: false,
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { labels: { color: '#8a8d96', font: { family: "'Share Tech Mono', monospace", size: 11 } } },
        },
        scales: {
          x: {
            type: 'linear',
            ticks: {
              color: '#8a8d96',
              font: { family: "'Share Tech Mono', monospace", size: 10 },
              callback: function (value) { return Math.round((value - sessionStartTs) / 1000) + 's'; },
              maxTicksLimit: 8,
            },
            grid: { color: 'rgba(42, 45, 54, 0.5)' },
          },
          y: {
            min: 0,
            ticks: {
              color: '#ffcc00',
              font: { family: "'Share Tech Mono', monospace", size: 10 },
            },
            grid: { color: 'rgba(42, 45, 54, 0.5)' },
          },
        },
      },
    });
  }

  function updateFpsDisplay() {
    // Metric card
    var el = document.getElementById('fps-value');
    if (latestFps === null) { el.textContent = '--'; el.className = 'metric-value'; return; }
    el.textContent = latestFps.toFixed(1);
    el.className = 'metric-value';
    if (latestFps < 24) el.classList.add('error');
    else if (latestFps < 50) el.classList.add('warn');

    // Chart
    if (perfChart) {
      perfChart.data.datasets[0].data = fpsHistory.ts.map(function (t, i) {
        return { x: t, y: fpsHistory.fps[i] };
      });
      perfChart.update('none');
    }
  }

  function updateTextureDisplay() {
    var el = document.getElementById('texture-value');
    if (latestTexture.used === null) { el.textContent = '--'; el.className = 'metric-value'; return; }
    var usedMb = (latestTexture.used / (1024 * 1024)).toFixed(1);
    var maxMb = latestTexture.max ? (latestTexture.max / (1024 * 1024)).toFixed(0) : '--';
    var pct = latestTexture.max ? ((latestTexture.used / latestTexture.max) * 100).toFixed(0) : '--';
    el.textContent = usedMb + ' / ' + maxMb + ' MB';
    el.className = 'metric-value';
    if (latestTexture.max && latestTexture.used / latestTexture.max > 0.85) el.classList.add('error');
    else if (latestTexture.max && latestTexture.used / latestTexture.max > 0.6) el.classList.add('warn');

    // Chart
    if (textureChart) {
      textureChart.data.datasets[0].data = textureHistory.ts.map(function (t, i) {
        return { x: t, y: textureHistory.used[i] };
      });
      textureChart.data.datasets[1].data = textureHistory.ts.map(function (t, i) {
        return { x: t, y: textureHistory.max[i] };
      });
      textureChart.update('none');
    }
  }

  function updateNodesDisplay() {
    var el = document.getElementById('nodes-value');
    if (latestNodeCount === null) { el.textContent = '--'; el.className = 'metric-value'; return; }
    el.textContent = String(latestNodeCount);
    el.className = 'metric-value';
    if (latestNodeCount > 500) el.classList.add('error');
    else if (latestNodeCount > 200) el.classList.add('warn');

    // Chart
    if (nodesChart) {
      nodesChart.data.datasets[0].data = nodesHistory.ts.map(function (t, i) {
        return { x: t, y: nodesHistory.count[i] };
      });
      nodesChart.update('none');
    }
  }

  function handleRendezvousHotspots(hotspots) {
    var list = document.getElementById('hotspot-list');
    if (!hotspots || hotspots.length === 0) return;

    var html = '';
    for (var i = 0; i < hotspots.length; i++) {
      var h = hotspots[i];
      var file = h.file || '(unknown)';
      // Shorten file path — show last 2 segments
      var parts = file.split('/');
      var short = parts.length > 2 ? '.../' + parts.slice(-2).join('/') : file;
      html +=
        '<div class="hotspot-row">' +
        '<span class="hotspot-rank">' + (i + 1) + '</span>' +
        '<span class="hotspot-file">' + escapeHtml(short) + ':' + h.lineNumber + '</span>' +
        '<span class="hotspot-count">' + h.count + 'x</span>' +
        '<span class="hotspot-dur">' + h.totalDurationMs + 'ms</span>' +
        '</div>';
    }
    list.innerHTML = html;
  }

  // ── Init ──────────────────────────────────────────────────────

  initTimelineChart();
  initMemoryChart();
  initPerfCharts();
  connectWs();
})();
