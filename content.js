// タイムレコード画面の「集計データ」に「所定時間と労働時間の差」を表示する content script
(() => {
  'use strict';

  const ROW_CLASS = 'nip-row';
  const TABLE_SELECTOR = '#result-area table.table-wide';
  const SUMMARY_ROW_SELECTOR = '#result-area div.statics tr';

  // "160:00" → 9600（分）。"-" や空欄は null を返す。
  function toMinutes(text) {
    const m = /^(\d+):(\d{2})$/.exec((text || '').trim());
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  }

  // 9600 → "160:00"。withSign が true のときは、0 以上に "+" を付ける。
  function formatMinutes(min, withSign = false) {
    const abs = Math.abs(min);
    const text = `${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, '0')}`;
    if (min < 0) return `−${text}`;
    return withSign ? `+${text}` : text;
  }

  // 今日の日付を、表の data-attend-date と同じ "20261118" の形で返す
  function todayKey() {
    const d = new Date();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}${mm}${dd}`;
  }

  // 「集計データ」の行のうち、サイトがもともと出している行だけを返す
  function siteSummaryRows() {
    return [...document.querySelectorAll(SUMMARY_ROW_SELECTOR)].filter(
      (tr) => !tr.classList.contains(ROW_CLASS)
    );
  }

  // 「集計データ」を { 見出し: 値 } の形で読む。例: { 所定時間: "160:00", 労働時間: "80:30" }
  function readSummary() {
    const map = {};
    siteSummaryRows().forEach((tr) => {
      const th = tr.querySelector('th');
      const td = tr.querySelector('td');
      if (th && td) map[th.textContent.trim()] = td.textContent.trim();
    });
    return map;
  }

  // 日別の表から、今日以降で、休暇事由がなく、労働時間がまだ入っていない日を数える
  function countRemainingDays(table) {
    const headers = [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    const workCol = headers.indexOf('労働時間');
    if (workCol < 0) return null;

    const today = todayKey();
    let remaining = 0;
    table.querySelectorAll('tbody tr[data-attend-date]').forEach((tr) => {
      const date = tr.dataset.attendDate;
      const reason = tr.querySelector('td.cell-vacation-reason')?.textContent.trim();
      const work = toMinutes(tr.children[workCol]?.textContent);
      if (date >= today && !reason && work === null) remaining += 1;
    });
    return remaining;
  }

  function compute() {
    const table = document.querySelector(TABLE_SELECTOR);
    const summary = readSummary();
    if (!table || !('所定時間' in summary) || !('労働時間' in summary)) return null;

    const scheduled = toMinutes(summary['所定時間']);
    if (scheduled === null) return null;
    const worked = toMinutes(summary['労働時間']) ?? 0;
    const scheduledDays = parseInt(summary['所定日数'], 10) || 0;
    const remainingDays = countRemainingDays(table);

    const diff = worked - scheduled;
    const perDayNeeded =
      diff < 0 && remainingDays > 0 ? Math.ceil(-diff / remainingDays) : null;

    // ペース：経過した所定日の分の所定時間と比べた過不足。月の途中のときだけ出す。
    let pace = null;
    let elapsedDays = null;
    let paceTarget = null;
    if (scheduledDays > 0 && remainingDays > 0 && remainingDays < scheduledDays) {
      elapsedDays = scheduledDays - remainingDays;
      paceTarget = Math.round((scheduled / scheduledDays) * elapsedDays);
      pace = worked - paceTarget;
    }

    return { diff, remainingDays, perDayNeeded, elapsedDays, paceTarget, pace };
  }

  // 色分け用のクラス名。不足は nip-short（赤）、足りているときは nip-over（緑）。
  const toneOf = (min) => (min < 0 ? 'nip-short' : 'nip-over');

  // 足す行の一覧を作る。1行は [見出し, 値, 色分けのクラス, マウスを乗せたときの説明]。
  function buildRows(r) {
    const rows = [
      [
        '所定との差',
        formatMinutes(r.diff, true),
        toneOf(r.diff),
        '労働時間 − 所定時間。勤務中の時間は、退勤を打刻すると反映されます。',
      ],
    ];
    if (r.remainingDays > 0) {
      rows.push([
        '残り所定日',
        `${r.remainingDays}日`,
        '',
        '今日以降で、休暇事由がなく、労働時間がまだ入っていない日の数',
      ]);
      rows.push(
        r.perDayNeeded !== null
          ? ['1日あたり必要', formatMinutes(r.perDayNeeded), '', '不足時間 ÷ 残り所定日（1分未満は切り上げ）']
          : ['1日あたり必要', '到達済み', 'nip-over', '所定時間に届いています']
      );
    }
    if (r.pace !== null) {
      rows.push([
        'ペース',
        formatMinutes(r.pace, true),
        toneOf(r.pace),
        `経過した所定日 ${r.elapsedDays}日分の所定 ${formatMinutes(r.paceTarget)} との差`,
      ]);
    }
    return rows;
  }

  // サイトの行と同じ <tr><th>見出し</th><td>値</td></tr> の形で作る
  function makeRow([label, value, tone, note]) {
    const tr = document.createElement('tr');
    tr.className = ROW_CLASS;
    tr.title = note;
    const th = document.createElement('th');
    th.textContent = label;
    const td = document.createElement('td');
    td.textContent = value;
    if (tone) td.className = tone;
    tr.append(th, td);
    return tr;
  }

  function update() {
    // 「労働時間」の行のすぐ下に足す
    const anchor = siteSummaryRows().find(
      (tr) => tr.querySelector('th')?.textContent.trim() === '労働時間'
    );
    if (!anchor) return;

    const tbody = anchor.parentElement;
    const oldRows = [...tbody.querySelectorAll(`tr.${ROW_CLASS}`)];
    const result = compute();
    const key = result ? JSON.stringify(result) : '';

    // 同じ内容がすでに出ていれば何もしない
    if (oldRows.length && oldRows[0].dataset.key === key) return;
    oldRows.forEach((tr) => tr.remove());
    if (!result) return;

    const rows = buildRows(result).map(makeRow);
    rows[0].dataset.key = key;
    anchor.after(...rows);
  }

  let timer = 0;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(update, 150);
  };

  // 月を切り替えると #result-area の中身が Ajax で入れ替わり、足した行も消える。
  // 変化が落ち着いてから計算し直し、行を足し直す。
  // 自分で行を足したときにも呼ばれるが、内容が同じなら update() は何もしない。
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });

  // 画面を開いたまま日付が変わったときのために、10分ごとにも計算し直す
  setInterval(schedule, 10 * 60 * 1000);

  schedule();
})();
