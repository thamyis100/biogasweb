// /mnt/data/js/main.js
// Styled charts + Firestore realtime + Alerts for thresholds (temp and pH)

(function () {
  const log = (...a) => console.log('[biogas-main]', ...a);

  // ALERT CONFIG - change thresholds or cooldown here
  const ALERT_CONFIG = {
    temp: { min: 32.0, max: 40.0 },         // °C
    ph:   { min: 6.8,  max: 8.0 },          // pH
    ALERT_COOLDOWN_MS: 30 * 60 * 1000,      // 30 minutes between identical alerts
    CARD_FLASH_MS: 5000                     // flash card red for 5s
  };

  // store last alert times and last statuses
  window.alertState = window.alertState || {
    lastAlertAt: {}, // e.g. { temp_high: 0, temp_low: 0, ph_high:0, ph_low:0 }
  };

  // Ensure DOM ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }

  function start() {
    log('DOM ready — initializing styled charts + alerts');
    if (typeof Chart === 'undefined') {
      console.error('Chart.js not found.');
      return;
    }

    // chart defaults
    try {
      Chart.defaults.font.family = 'Nunito, -apple-system, system-ui, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
      Chart.defaults.color = '#858796';
    } catch (e) {}

    function toDate(ts) {
      if (!ts) return new Date();
      if (window.firebaseApp && typeof window.firebaseApp.tsToDate === 'function') return window.firebaseApp.tsToDate(ts);
      if (typeof ts.toDate === 'function') return ts.toDate();
      if (ts.seconds) return new Date(ts.seconds * 1000);
      return new Date(ts);
    }

    function weekdayShortLabel(d) {
      try { return d.toLocaleDateString('id-ID', { weekday: 'short' }); } catch { return d.toLocaleDateString(); }
    }

    // CREATE CHART (same styling as before)
    function createStyledLineChart(canvasId, opts = {}) {
      const el = document.getElementById(canvasId);
      if (!el) { log('missing canvas', canvasId); return null; }
      const ctx = el.getContext('2d');
      const backgroundColor = opts.backgroundColor || 'rgba(78,115,223,0.05)';
      const borderColor = opts.borderColor || 'rgba(78,115,223,1)';
      const pointColor = opts.pointColor || borderColor;
      const unit = opts.unit || '';

      const cfg = {
        type: 'line',
        data: { labels: [], datasets: [{ label: '', data: [], fill: true, backgroundColor, borderColor, pointRadius:3, pointBackgroundColor: pointColor, tension: 0.3 }] },
        options: {
          maintainAspectRatio: false,
          legend: { display: false },
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: 'rgb(255,255,255)',
              titleColor: '#6e707e',
              bodyColor: '#858796',
              borderColor: '#dddfeb',
              borderWidth: 1,
              padding: 10,
              displayColors: false,
              mode: 'index',
              intersect: false,
              callbacks: {
                title: function() { return ''; },
                label: function (context) {
                  const value = context.raw;
                  if (value === null || value === undefined) return '';
                  const str = (Math.abs(value) >= 10) ? Number(value).toFixed(1) : Number(value).toFixed(2);
                  return str + (unit ? ' ' + unit : '');
                }
              }
            }
          },
          scales: {
            x: { grid: { display: false, drawBorder: false }, ticks: { autoSkip:true, maxRotation:0 } },
            y: {
              beginAtZero: true,
              ticks: { maxTicksLimit: 5, padding: 10, callback: function(v){ return String(v) + (unit? unit : ''); } },
              grid: { color: 'rgb(234,236,244)', drawBorder:false, borderDash:[2], zeroLineColor:'rgb(234,236,244)', zeroLineBorderDash:[2] }
            }
          }
        }
      };
      return new Chart(ctx, cfg);
    }

    // create charts
    const pHChart  = createStyledLineChart('pHChart',  { backgroundColor: 'rgba(78,115,223,0.05)', borderColor: 'rgba(78,115,223,1)', pointColor: 'rgba(78,115,223,1)', unit: 'pH' });
    const tChart   = createStyledLineChart('TempChart',{ backgroundColor: 'rgba(28,200,138,0.05)', borderColor: '#1cc88a', pointColor: '#1cc88a', unit: '°C' });
    const lChart   = createStyledLineChart('LPBChart', { backgroundColor: 'rgba(54,185,204,0.05)', borderColor: '#36b9cc', pointColor: '#36b9cc', unit: ' L/m' });
    const pbhChart = createStyledLineChart('PBHChart', { backgroundColor: 'rgba(246,194,62,0.05)', borderColor: '#f6c23e', pointColor: '#f6c23e', unit: ' L/hari' });

    // stat elements
    const phEl = document.getElementById('stat-ph');
    const tmpEl = document.getElementById('stat-temp');
    const lajuEl = document.getElementById('stat-laju');
    log('stat elements', { phEl, tmpEl, lajuEl });

    // helper: create alerts container if not present
    function ensureAlertsContainer() {
      if (document.getElementById('alerts-container')) return document.getElementById('alerts-container');
      const c = document.createElement('div');
      c.id = 'alerts-container';
      c.style.position = 'fixed';
      c.style.right = '20px';
      c.style.bottom = '20px';
      c.style.zIndex = '1100';
      c.style.maxWidth = '320px';
      document.body.appendChild(c);
      return c;
    }

    // show an in-page toast alert (dismiss after timeout)
    function showInPageAlert(title, message, level = 'danger', timeout = 8000) {
      const container = ensureAlertsContainer();
      const el = document.createElement('div');
      el.className = 'alert alert-' + (level || 'danger') + ' alert-dismissible fade show';
      el.role = 'alert';
      el.style.boxShadow = '0 2px 6px rgba(0,0,0,0.12)';
      el.innerHTML = `<strong>${escapeHtml(title)}</strong><div>${escapeHtml(message)}</div>
        <button type="button" class="btn-close" data-bs-dismiss="alert" aria-label="Close"></button>`;
      container.appendChild(el);
      setTimeout(()=> { try { el.classList.remove('show'); el.remove(); } catch(e){} }, timeout);
    }

    // simple escape for innerHTML
    function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

    // Browser notification (permission requested automatically once)
    async function sendBrowserNotification(title, body) {
      if (!('Notification' in window)) return;
      if (Notification.permission === 'granted') {
        new Notification(title, { body });
      } else if (Notification.permission !== 'denied') {
        try {
          const perm = await Notification.requestPermission();
          if (perm === 'granted') {
            new Notification(title, { body });
          }
        } catch (e) {
          console.warn('Notification permission request failed', e);
        }
      }
    }

    // flash a card element (adds Bootstrap classes temporarily)
    function flashCard(el) {
      if (!el) return;
      const orig = el.className;
      // add border-left-danger and bg-danger text-white
      el.classList.add('border-left-danger','bg-danger','text-white');
      setTimeout(()=> {
        try { el.className = orig; } catch(e) { /* ignore */ }
      }, ALERT_CONFIG.CARD_FLASH_MS);
    }

    // Check latest values against thresholds and alert if needed
    function checkAlerts(latest) {
      if (!latest) return;
      const now = Date.now();

      // helper to maybe send alert for a given key
      function maybeAlert(key, condition, title, message, elToFlash) {
        if (!condition) return;
        const last = window.alertState.lastAlertAt[key] || 0;
        if (now - last < ALERT_CONFIG.ALERT_COOLDOWN_MS) {
          // still in cooldown
          log('suppress alert', key);
          return;
        }
        window.alertState.lastAlertAt[key] = now;
        // show in-page + browser notification + flash card
        showInPageAlert(title, message, 'danger', 10000);
        sendBrowserNotification(title, message);
        if (elToFlash) flashCard(elToFlash);
      }

      // Temperature
      if (latest.temp !== undefined && latest.temp !== null) {
        const t = Number(latest.temp);
        if (t < ALERT_CONFIG.temp.min) {
          maybeAlert('temp_low', true, 'Suhu rendah', `Temperatur ${t}°C di bawah minimum ${ALERT_CONFIG.temp.min}°C`, tmpEl);
        } else if (t > ALERT_CONFIG.temp.max) {
          maybeAlert('temp_high', true, 'Suhu tinggi', `Temperatur ${t}°C di atas maksimum ${ALERT_CONFIG.temp.max}°C`, tmpEl);
        }
      }
      // pH
      if (latest.ph !== undefined && latest.ph !== null) {
        const p = Number(latest.ph);
        if (p < ALERT_CONFIG.ph.min) {
          maybeAlert('ph_low', true, 'pH rendah', `pH ${p} di bawah minimum ${ALERT_CONFIG.ph.min}`, phEl);
        } else if (p > ALERT_CONFIG.ph.max) {
          maybeAlert('ph_high', true, 'pH tinggi', `pH ${p} di atas maksimum ${ALERT_CONFIG.ph.max}`, phEl);
        }
      }
    }

    // Aggregation helper to compute daily liters from L/min series
    function aggregateDailyFromRate(rows) {
      const byDay = new Map();
      if (!Array.isArray(rows) || rows.length === 0) return { labels: [], values: [], raw: [] };

      for (let i = 0; i < rows.length - 1; i++) {
        const a = rows[i], b = rows[i+1];
        if (a.laju == null || b.laju == null) continue;
        const ta = toDate(a.timestamp), tb = toDate(b.timestamp);
        if (isNaN(ta) || isNaN(tb) || tb <= ta) continue;
        const vA = Number(a.laju) || 0, vB = Number(b.laju) || 0;

        // We'll split the interval by local-midnight boundaries
        let segStart = new Date(ta);
        const segEnd = new Date(tb);

        while (segStart < segEnd) {
          const endOfDay = new Date(segStart.getFullYear(), segStart.getMonth(), segStart.getDate(), 24, 0, 0, 0);
          const thisSegEnd = (endOfDay < segEnd) ? endOfDay : segEnd;
          const segDurationMin = Math.max(0, (thisSegEnd - segStart) / 60000);
          const totalDurationMin = Math.max(0.000001, (tb - ta) / 60000);

          const fracStart = Math.max(0, (segStart - ta) / (tb - ta));
          const fracEnd = Math.max(0, (thisSegEnd - ta) / (tb - ta));
          const vStart = vA + (vB - vA) * fracStart;
          const vEnd = vA + (vB - vA) * fracEnd;
          const subLiters = ((vStart + vEnd) / 2) * segDurationMin;

          const key = segStart.getFullYear() + '-' + String(segStart.getMonth()+1).padStart(2,'0') + '-' + String(segStart.getDate()).padStart(2,'0');
          const cur = byDay.get(key) || { sum: 0, date: new Date(segStart.getFullYear(), segStart.getMonth(), segStart.getDate()) };
          cur.sum += subLiters;
          byDay.set(key, cur);

          segStart = new Date(thisSegEnd);
        }
      }

      const entries = Array.from(byDay.entries()).sort((a,b)=>a[1].date - b[1].date);
      const labels = entries.map(e => e[1].date.toLocaleDateString());
      const values = entries.map(e => Number(e[1].sum.toFixed(3)));
      return { labels, values, raw: entries };
    }

    // update charts: timeline + pbh daily from laju (L/min)
    function updateCharts(rows) {
      if (!Array.isArray(rows)) return;
      const timelineLabels = rows.map(r => toDate(r.timestamp).toISOString());
      const phData = rows.map(r => (r.ph !== undefined ? Number(r.ph) : null));
      const tData  = rows.map(r => (r.temp !== undefined ? Number(r.temp) : null));
      const lData  = rows.map(r => (r.laju !== undefined ? Number(r.laju) : null));

      if (pHChart) { pHChart.data.labels = timelineLabels; pHChart.data.datasets[0].data = phData; pHChart.update(); }
      if (tChart)  { tChart.data.labels = timelineLabels;  tChart.data.datasets[0].data = tData;  tChart.update(); }
      if (lChart)  { lChart.data.labels = timelineLabels;  lChart.data.datasets[0].data = lData;  lChart.update(); }

      // compute daily liters from rate
      const agg = aggregateDailyFromRate(rows);
      if (pbhChart) { pbhChart.data.labels = agg.labels; pbhChart.data.datasets[0].data = agg.values; pbhChart.update(); }

      // update top cards with latest
      if (rows.length) updateTopCards(rows[rows.length - 1]);
      // check alerts on latest
      if (rows.length) checkAlerts(rows[rows.length - 1]);
    }

    function updateTopCards(latest) {
      if (!latest) return;
      if (phEl && latest.ph !== undefined && latest.ph !== null) phEl.textContent = Number(latest.ph).toFixed(2);
      if (tmpEl && latest.temp !== undefined && latest.temp !== null) tmpEl.textContent = Number(latest.temp).toFixed(1) + (tmpEl.dataset?.unit || '°C');
      if (lajuEl && latest.laju !== undefined && latest.laju !== null) lajuEl.textContent = Number(latest.laju).toFixed(2) + (lajuEl.dataset?.unit || ' L/m');
    }

    // connect to firestore listener
    if (window.firebaseApp && typeof window.firebaseApp.listenLatest === 'function') {
      try {
        window._biogasUnsub = window.firebaseApp.listenLatest((rows) => {
          log('Realtime rows received count=', rows.length);
          if (!Array.isArray(rows) || rows.length === 0) return;
          updateCharts(rows);
        }, 200);
      } catch (err) {
        console.error('listenLatest error', err);
      }
    } else {
      log('firebaseApp.listenLatest not available — ensure js/firebase.js loaded and firebaseConfig is correct');
    }

    // debug helper to test alert UI quickly
    window.biogasUI = window.biogasUI || {};
    window.biogasUI.updateCharts = updateCharts;
    window.biogasUI.updateTopCards = updateTopCards;
    window.biogasUI.stopRealtime = () => { if (window._biogasUnsub) { window._biogasUnsub(); window._biogasUnsub = null; } };
    window.biogasUI._testAlert = function() {
      // simulate a bad reading to exercise alerts (high temp + high pH)
      const fake = { ph: 8.5, temp: 45, laju: 4.2, timestamp: new Date() };
      checkAlerts(fake);
      showInPageAlert('Test alert', 'Simulated temp and pH out of range', 'danger', 8000);
    };

    log('UI init complete (alerts enabled)');
  } // start()
})();
