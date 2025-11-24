// /mnt/data/js/main.js
// Styled charts: hide legend, show short weekday x-axis (id-ID), append "pH" on y ticks & tooltips

(function () {
  const log = (...a) => console.log('[biogas-main]', ...a);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }

  function start() {
    log('DOM ready — initializing styled charts');
    if (typeof Chart === 'undefined') {
      console.error('Chart.js not found.');
      return;
    }

    // global font + color (match demo)
    try {
      Chart.defaults.font.family = 'Nunito, -apple-system, system-ui, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
      Chart.defaults.color = '#858796';
    } catch (e) {}

    // helper: convert Firestore timestamp to Date
    function toDate(ts) {
      if (!ts) return new Date();
      if (window.firebaseApp && typeof window.firebaseApp.tsToDate === 'function') return window.firebaseApp.tsToDate(ts);
      if (typeof ts.toDate === 'function') return ts.toDate();
      if (ts.seconds) return new Date(ts.seconds * 1000);
      return new Date(ts);
    }

    // label formatter for x-axis: short weekday in Indonesian (Sen, Sel, Rab...)
    function weekdayShortLabel(d) {
      try {
        return d.toLocaleDateString('id-ID', { weekday: 'short' });
      } catch {
        // fallback
        return d.toLocaleDateString();
      }
    }

    // create chart factory (styled)
    function createStyledLineChart(canvasId, opts = {}) {
      const el = document.getElementById(canvasId);
      if (!el) { log('missing canvas', canvasId); return null; }
      const ctx = el.getContext('2d');

      const backgroundColor = opts.backgroundColor || 'rgba(78, 115, 223, 0.05)';
      const borderColor = opts.borderColor || 'rgba(78, 115, 223, 1)';
      const pointColor = opts.pointColor || borderColor;
      const unit = opts.unit || '';

      const cfg = {
        type: 'line',
        data: {
          labels: [],
          datasets: [{
            label: '', // <-- empty so legend has nothing
            data: [],
            fill: true,
            backgroundColor,
            borderColor,
            pointRadius: 3,
            pointBackgroundColor: pointColor,
            pointBorderColor: pointColor,
            pointHoverRadius: 4,
            pointHoverBackgroundColor: pointColor,
            tension: 0.3
          }]
        },
        options: {
          maintainAspectRatio: false,
          legend: {
            display: false
          },
          plugins: {
            legend: { display: false }, // hide legend completely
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
                // hide tooltip title (dataset label) by returning empty string
                title: function() { return ''; },
                label: function (context) {
                  // use raw value or formatted value
                  const value = context.raw;
                  if (value === null || value === undefined) return '';
                  // show one/two decimals depending on value
                  const str = (Math.abs(value) >= 10) ? Number(value).toFixed(1) : Number(value).toFixed(2);
                  return str + (unit ? ' ' + unit : '');
                }
              }
            }
          },
          scales: {
            x: {
              grid: { display: false, drawBorder: false },
              ticks: { autoSkip: true, maxRotation: 0, callback: function(val, idx, ticks) {
                // labels will be full date strings; we convert them to short weekday
                const raw = this.getLabelForValue ? this.getLabelForValue(val) : ticks[idx]?.label || ticks[idx] || '';
                let d;
                try { d = new Date(raw); } catch { d = null; }
                if (d && !isNaN(d)) return weekdayShortLabel(d);
                // If label already a short string, just return it
                return raw;
              } }
            },
            y: {
              beginAtZero: true,
              ticks: {
                maxTicksLimit: 5,
                padding: 10,
                callback: function(value) {
                  // append unit without space, e.g. "0pH" or "5pH"
                  return String(value) + (unit ? unit : '');
                }
              },
              grid: {
                color: 'rgb(234, 236, 244)',
                drawBorder: false,
                borderDash: [2],
                zeroLineColor: 'rgb(234, 236, 244)',
                zeroLineBorderDash: [2]
              }
            }
          }
        }
      };

      return new Chart(ctx, cfg);
    }

    // Integrate laju (L/min) to liters per day using trapezoid rule.
    // rows: array oldest -> newest of { timestamp, laju, ... }
    // Returns { labels: [dateString], values: [liters], raw: [ [key, {sum,count,date}] ] }
    function aggregateDailyFromRate(rows) {
      // Map dayKey -> { sumLiters, date }
      const byDay = new Map();

      if (!Array.isArray(rows) || rows.length === 0) {
        return { labels: [], values: [], raw: [] };
      }

      // ensure rows sorted oldest->newest (should already be)
      // iterate over consecutive pairs
      for (let i = 0; i < rows.length - 1; i++) {
        const a = rows[i];
        const b = rows[i+1];

        if (a.laju == null || b.laju == null) continue; // skip if missing rate

        const ta = toDate(a.timestamp);
        const tb = toDate(b.timestamp);
        if (isNaN(ta) || isNaN(tb)) continue;

        // compute delta in minutes
        const deltaMinutes = Math.max(0, (tb - ta) / 60000);

        // trapezoid area (L) = (v_a + v_b)/2 * delta_minutes
        const vA = Number(a.laju) || 0;
        const vB = Number(b.laju) || 0;
        const liters = ((vA + vB) / 2) * deltaMinutes;

        // group the liters to the day of the interval.
        // We split the interval if it crosses a day boundary.
        // To handle that correctly, we walk minute-by-minute boundary segments is expensive;
        // instead, split at midnight boundaries by computing intersection with days.
        // We'll implement a loop that advances from ta to tb, chopping intervals at local-midnight.

        let segStart = new Date(ta);
        const segEnd = new Date(tb);

        while (segStart < segEnd) {
          // end of segStart's day (local)
          const endOfDay = new Date(segStart.getFullYear(), segStart.getMonth(), segStart.getDate(), 24, 0, 0, 0);
          // the actual segment end is min(endOfDay, segEnd)
          const thisSegEnd = (endOfDay < segEnd) ? endOfDay : segEnd;

          // compute fraction of whole interval represented by this subsegment
          const segDurationMin = Math.max(0, (thisSegEnd - segStart) / 60000);
          const totalDurationMin = Math.max(0.000001, (tb - ta) / 60000); // avoid divide-by-zero

          // approximate value within the subsegment by linear interpolation of values:
          // value at time t = vA + (vB - vA) * ((t - ta) / (tb - ta))
          // average over subsegment approximated by taking average of endpoints within subsegment:
          const fracStart = Math.max(0, (segStart - ta) / (tb - ta));
          const fracEnd   = Math.max(0, (thisSegEnd - ta) / (tb - ta));
          const vStart = vA + (vB - vA) * fracStart;
          const vEnd   = vA + (vB - vA) * fracEnd;
          const subLiters = ((vStart + vEnd) / 2) * segDurationMin;

          // day key for segStart (local)
          const key = segStart.getFullYear()
            + '-' + String(segStart.getMonth()+1).padStart(2,'0')
            + '-' + String(segStart.getDate()).padStart(2,'0');

          const cur = byDay.get(key) || { sum: 0, date: new Date(segStart.getFullYear(), segStart.getMonth(), segStart.getDate()) };
          cur.sum += subLiters;
          byDay.set(key, cur);

          // advance segStart
          segStart = new Date(thisSegEnd);
        }
      }

      // Now convert map to sorted arrays
      const entries = Array.from(byDay.entries()).sort((a,b) => a[1].date - b[1].date);
      const labels = entries.map(([k,obj]) => obj.date.toLocaleDateString()); // local date string
      const values = entries.map(([k,obj]) => Number((obj.sum).toFixed(3))); // liters rounded
      return { labels, values, raw: entries };
    }


    // create the 4 charts (use appropriate colors & unit)
    const pHChart  = createStyledLineChart('pHChart',  { backgroundColor: 'rgba(78,115,223,0.05)', borderColor: 'rgba(78,115,223,1)', pointColor: 'rgba(78,115,223,1)', unit: 'pH' });
    const tChart   = createStyledLineChart('TempChart',{ backgroundColor: 'rgba(28,200,138,0.05)', borderColor: '#1cc88a', pointColor: '#1cc88a', unit: '°C' });
    const lChart   = createStyledLineChart('LPBChart', { backgroundColor: 'rgba(54,185,204,0.05)', borderColor: '#36b9cc', pointColor: '#36b9cc', unit: ' L/m' });
    const pbhChart = createStyledLineChart('PBHChart', { backgroundColor: 'rgba(246,194,62,0.05)', borderColor: '#f6c23e', pointColor: '#f6c23e', unit: ' L/hari' });

    const phEl = document.getElementById('stat-ph');
    const tmpEl = document.getElementById('stat-temp');
    const lajuEl = document.getElementById('stat-laju');
    log('stat elements', { phEl, tmpEl, lajuEl });

    function updateTopCards(latest) {
      if (!latest) return;
      if (phEl && latest.ph !== undefined && latest.ph !== null) phEl.textContent = Number(latest.ph).toFixed(2);
      if (tmpEl && latest.temp !== undefined && latest.temp !== null) tmpEl.textContent = Number(latest.temp).toFixed(1) + (tmpEl.dataset?.unit || '°C');
      if (lajuEl && latest.laju !== undefined && latest.laju !== null) lajuEl.textContent = Number(latest.laju).toFixed(2) + (lajuEl.dataset?.unit || ' L/m');
    }

    // rows: oldest->newest
    function updateCharts(rows) {
      if (!Array.isArray(rows)) return;
      // labels: store ISO strings so Chart can parse them, but ticks callback will format
      const labels = rows.map(r => {
        const d = toDate(r.timestamp);
        return d.toISOString(); // use ISO string as underlying label
      });

      const phData = rows.map(r => (r.ph !== undefined ? Number(r.ph) : null));
      const tData  = rows.map(r => (r.temp !== undefined ? Number(r.temp) : null));
      const lData  = rows.map(r => (r.laju !== undefined ? Number(r.laju) : null));

      if (pHChart)  { pHChart.data.labels = labels; pHChart.data.datasets[0].data = phData; pHChart.update(); }
      if (tChart)   { tChart.data.labels = labels;  tChart.data.datasets[0].data = tData;  tChart.update(); }
      if (lChart)   { lChart.data.labels = labels;  lChart.data.datasets[0].data = lData;  lChart.update(); }
      // compute daily production (liters/day) from rate (L/min)
      const agg = aggregateDailyFromRate(rows); // returns { labels, values }
      const pbhLabels = agg.labels;
      const pbhValues = agg.values;

      if (pbhChart) {
        pbhChart.data.labels = pbhLabels;
        pbhChart.data.datasets[0].data = pbhValues;
        pbhChart.update();
      }
    }

    // Connect to firestore listener (from js/firebase.js)
    if (window.firebaseApp && typeof window.firebaseApp.listenLatest === 'function') {
      try {
        window._biogasUnsub = window.firebaseApp.listenLatest((rows) => {
          log('Realtime rows received count=', rows.length);
          if (!Array.isArray(rows) || rows.length === 0) return;
          updateCharts(rows);
          updateTopCards(rows[rows.length - 1]);
        }, 200);
      } catch (err) {
        console.error('listenLatest error', err);
      }
    } else {
      log('firebaseApp.listenLatest not available — ensure js/firebase.js loaded and firebaseConfig is correct');
    }

    // expose for debugging
    window.biogasUI = { updateCharts, updateTopCards, stopRealtime: () => { if (window._biogasUnsub) { window._biogasUnsub(); window._biogasUnsub = null; } } };
    log('UI init complete (weekdays labels, pH unit ticks, no legend)');
  } // start()
})();
