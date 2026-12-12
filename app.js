/* app.js — the page around the engine.
 *
 * One person, one last day: the calculator collects the record, EXIT.employee()
 * does the arithmetic, and this file draws the date, the rule sentence behind
 * it, the PTO, the penalty and the federal clocks that start on the same day.
 */
(function () {
  'use strict';

  var $ = function (sel) { return document.querySelector(sel); };
  var KEY = 'finalpay.record.v1';

  var SEP = [
    ['involuntary', 'Laid off or discharged'],
    ['quit_notice', 'Resigned with notice'],
    ['quit_no_notice', 'Resigned without notice']
  ];

  var STATUS = {
    open: ['Open', 'ok'],
    due_soon: ['Due within 3 days', 'soon'],
    overdue: ['Overdue', 'bad'],
    paid: ['Paid on time', 'ok'],
    paid_late: ['Paid late', 'bad']
  };

  var state = {
    state: 'CA',
    sep: 'involuntary',
    lastDay: '',
    payday: '',
    freq: 'biweekly',
    wages: 2400,
    hourly: 30,
    hoursPerDay: 8,
    ptoHours: 32,
    ptoRate: 30,
    ptoPolicy: 'pays',
    paid: ''
  };

  function todayIso() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function money(n) {
    return '$' + (Math.round(n * 100) / 100).toLocaleString('en-US',
      { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function num(v) { var n = parseFloat(v); return isFinite(n) ? n : 0; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function longDate(iso) {
    if (!iso) return '—';
    var p = iso.split('-');
    var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
    return d.toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
  }

  function save() { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {} }
  function load() {
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return;
      var s = JSON.parse(raw);
      for (var k in state) if (s[k] !== undefined) state[k] = s[k];
    } catch (e) {}
  }

  function policyFlag() {
    return state.ptoPolicy === 'pays' ? true : (state.ptoPolicy === 'forfeits' ? false : null);
  }

  function record() {
    return {
      name: 'The person who left',
      state: state.state, sep: state.sep, lastDay: state.lastDay, payday: state.payday,
      freq: state.freq, finalWages: num(state.wages), hourly: num(state.hourly),
      hoursPerDay: num(state.hoursPerDay), ptoHours: num(state.ptoHours), ptoRate: num(state.ptoRate),
      ptoPolicyPays: policyFlag(), paidDay: state.paid
    };
  }

  /* ------------------------------------------------------------------ form */
  function renderStates() {
    var sel = $('#state');
    sel.innerHTML = EXIT.states().map(function (s) {
      return '<option value="' + s.code + '"' + (s.code === state.state ? ' selected' : '') + '>' +
        esc(s.name) + '</option>';
    }).join('');
  }

  function renderForm() {
    $('#sep').innerHTML = SEP.map(function (p) {
      return '<option value="' + p[0] + '"' + (state.sep === p[0] ? ' selected' : '') + '>' + p[1] + '</option>';
    }).join('');
    $('#freq').innerHTML = [['weekly', 'Weekly'], ['biweekly', 'Every two weeks'],
      ['semimonthly', 'Twice a month'], ['monthly', 'Monthly']].map(function (f) {
      return '<option value="' + f[0] + '"' + (state.freq === f[0] ? ' selected' : '') + '>' + f[1] + '</option>';
    }).join('');
    $('#ptoPolicy').innerHTML = [['pays', 'The policy pays it out'],
      ['forfeits', 'The policy says it is forfeited'], ['none', 'No written policy']].map(function (o) {
      return '<option value="' + o[0] + '"' + (state.ptoPolicy === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
    }).join('');
    ['lastDay', 'payday', 'paid'].forEach(function (k) { $('#' + k).value = state[k] || ''; });
    ['wages', 'hourly', 'hoursPerDay', 'ptoHours', 'ptoRate'].forEach(function (k) {
      $('#' + k).value = state[k];
    });
  }

  /* ---------------------------------------------------------------- result */
  function compute() {
    if (!state.lastDay) return null;
    try {
      return EXIT.employee(record(), todayIso());
    } catch (e) {
      return null;
    }
  }

  function render() {
    var row = compute();
    var host = $('#result');
    if (!row) {
      host.innerHTML = '<p class="fine">Pick the last day of work to see the deadline.</p>';
      $('#clocks').innerHTML = '';
      return;
    }
    var st = STATUS[row.status] || ['—', ''];
    host.innerHTML =
      '<div class="verdict">' +
        '<div class="due">' +
          '<span class="label">The final check was due</span>' +
          '<span class="date">' + longDate(row.due) + '</span>' +
          '<span class="pill ' + st[1] + '">' + st[0] + '</span>' +
        '</div>' +
        '<div class="rule">' +
          '<p class="sentence">' + esc(row.ruleText) + '</p>' +
          (row.rule ? '<p class="cite">' + esc(row.rule.cite) + ' · read ' + esc(row.rule.checked) + '</p>' : '') +
          '<p class="cite"><a href="' + esc(row.rule ? row.rule.source : '#') + '" rel="nofollow noopener" target="_blank">the agency page this rule was read from</a></p>' +
        '</div>' +
      '</div>' +
      '<div class="stats">' +
        stat(daysLabel(row), row.daysLate > 0 ? 'as of today' : 'until the deadline') +
        stat(money(row.totalDue), 'wages ' + money(row.finalWages) + ' + PTO ' + money(row.pto.amount)) +
        stat(row.accruing ? money(row.accruing) : '—', 'penalty accrued so far') +
        stat(row.claimMax ? money(row.claimMax) : '—', 'statutory ceiling if a claim succeeds') +
      '</div>' +
      '<p class="pto">PTO: ' + fmtNum(row.pto.hours) + ' hours × ' + money(row.pto.rate) + ' — ' +
        esc(row.pto.tierLabel) + (row.pto.required ? '' : ' <strong>(not required in ' + esc(row.stateName) + ')</strong>') + '. ' +
        esc(row.pto.note) + '</p>' +
      (row.penalty.formula
        ? '<p class="pen">' + esc(row.penalty.formula) + (row.penalty.cap ? ' — ' + esc(row.penalty.cap) : '') +
          (row.penalty.note ? '<br><span class="fine">' + esc(row.penalty.note) + '</span>' : '') + '</p>'
        : '') +
      (row.paydayNeeded
        ? '<p class="warn">This rule counts from a regular payday and none was given: for now the date falls back to the next business day. Add the next payday above.</p>' : '');

    var clocks = EXIT.checklist(state.lastDay);
    $('#clocks').innerHTML = '<h2>On the same day, these federal clocks start</h2>' +
      '<div class="tablewrap"><table class="clocks"><thead><tr><th scope="col">What</th><th scope="col">Date</th>' +
      '<th scope="col">Why</th></tr></thead><tbody>' +
      clocks.map(function (c) {
        return '<tr><th scope="row">' + esc(c.what) + '</th><td>' + (c.date ? esc(c.date) : 'the state date above') +
          '</td><td class="note">' + esc(c.note) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }

  function daysLabel(row) {
    if (row.daysLate > 0) return row.daysLate + (row.daysLate === 1 ? ' day late' : ' days late');
    if (row.daysUntil === 0) return 'Due today';
    if (row.daysUntil > 0) return row.daysUntil + (row.daysUntil === 1 ? ' day left' : ' days left');
    return '—';
  }

  function fmtNum(v) {
    var n = Math.round(v * 100) / 100;
    return (n === Math.round(n)) ? String(Math.round(n)) : String(n);
  }

  function stat(big, small) {
    return '<div class="stat"><span class="big">' + esc(big) + '</span><span class="small">' + esc(small) + '</span></div>';
  }

  /* ------------------------------------------------------------ all states */
  function renderTable() {
    var rows = EXIT.states().map(function (s) {
      var r = EXIT.ruleFor(s.code);
      return '<tr' + (s.code === state.state ? ' class="on"' : '') + '><th scope="row">' + esc(s.name) + '</th>' +
        '<td>' + esc(EXIT.ruleText(r.fired)) + '</td>' +
        '<td>' + esc(EXIT.ruleText(r.quitNotice)) + '</td>' +
        '<td>' + esc(EXIT.PTO_TIER_LABEL[r.pto]) + '</td></tr>';
    }).join('');
    $('#allstates').innerHTML = '<details class="allstates"><summary><h2 style="display:inline">All 51 jurisdictions</h2>' +
      '<span class="fine" style="display:block;margin:4px 0 12px">the three deadlines and the vacation rule for every state, from the same table</span></summary>' +
      '<div class="tablewrap"><table class="states"><thead><tr><th scope="col">State</th>' +
      '<th scope="col">Laid off / discharged</th><th scope="col">Resigned with notice</th>' +
      '<th scope="col">Accrued vacation</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<p class="fine">Each row is read from the agency page linked in the calculator above; the read date is on the card. ' +
      'Rules change — this is a starting point, not legal advice.</p></details>';
  }

  /* --------------------------------------------------------------- events */
  function bind() {
    $('#state').addEventListener('change', function (e) { state.state = e.target.value; update(); });
    $('#sep').addEventListener('change', function (e) { state.sep = e.target.value; update(); });
    $('#freq').addEventListener('change', function (e) { state.freq = e.target.value; update(); });
    $('#ptoPolicy').addEventListener('change', function (e) { state.ptoPolicy = e.target.value; update(); });
    ['lastDay', 'payday', 'paid'].forEach(function (k) {
      $('#' + k).addEventListener('input', function (e) { state[k] = e.target.value; update(); });
    });
    ['wages', 'hourly', 'hoursPerDay', 'ptoHours', 'ptoRate'].forEach(function (k) {
      $('#' + k).addEventListener('input', function (e) { state[k] = num(e.target.value); update(); });
    });
    $('#today-btn').addEventListener('click', function () {
      state.lastDay = todayIso();
      $('#lastDay').value = state.lastDay;
      update();
    });
  }

  function update() { save(); render(); renderTable(); }

  load();
  if (!state.lastDay) state.lastDay = todayIso();
  renderStates();
  renderForm();
  bind();
  render();
  renderTable();
})();
