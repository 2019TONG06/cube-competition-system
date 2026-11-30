/*
 * WCA 规则计算模块（浏览器与服务端共用）
 * 规则：
 *  - Ao5：5 次成绩去掉最好、最差各一次，剩下 3 次取平均
 *  - Ao3：3 次成绩全部计入取平均；出现 DNF/DNS 则平均为 DNF（WCA Mean of 3）
 *  - +2：该次成绩加 2 秒
 *  - DNF / DNS：未完成 / 未开始；平均成绩中出现 2 个及以上 DNF/DNS 则平均为 DNF
 *  - 超过及格线（cutoff）的成绩按 DNF 处理（可在设置里关闭）
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.WCA = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const DNF = 'DNF';
  const DNS = 'DNS';

  function finalTime(a) {
    if (!a) return null;
    if (a.pen === DNF || a.pen === DNS) return a.pen;
    if (typeof a.v !== 'number' || isNaN(a.v)) return null;
    return a.v + (a.pen === '+2' ? 2 : 0);
  }

  function calcAverage(attempts, n, cutoff, cutoffAsDnf) {
    n = n === 3 ? 3 : 5;
    const list = (attempts || []).slice(0, n);
    const finals = list.map(finalTime);
    const eff = finals.map(t => (cutoffAsDnf && cutoff && typeof t === 'number' && t > cutoff) ? DNF : t);
    const dnfCount = eff.filter(t => t === DNF || t === DNS).length;
    const nums = eff.filter(t => typeof t === 'number');
    const best = nums.length ? Math.min.apply(null, nums) : null;
    const worst = nums.length ? Math.max.apply(null, nums) : null;
    const complete = list.length >= n && finals.every(t => t !== null);
    const out = { avg: null, best, worst, finals, eff, dnfCount, counted: [], n };
    if (!complete) return out;
    if (n === 3) {                       /* Ao3：三次全部计入；出现 DNF/DNS 则平均为 DNF（WCA Mean of 3） */
      if (dnfCount > 0) { out.avg = DNF; return out; }
      out.counted = nums.slice();
    } else {                             /* Ao5：去掉最好、最差各一次，剩下三次取平均 */
      if (dnfCount > 1) { out.avg = DNF; return out; }
      const sorted = nums.slice().sort((x, y) => x - y);
      sorted.shift();
      if (dnfCount === 0) sorted.pop();
      out.counted = sorted;
    }
    out.avg = Math.round((out.counted.reduce((s, x) => s + x, 0) / out.counted.length) * 1000) / 1000;
    return out;
  }

  function fmt(t) {
    if (t === DNF || t === DNS) return t;
    if (t === null || t === undefined || isNaN(t)) return '--';
    const cs = Math.round(t * 1000);
    const m = Math.floor(cs / 60000);
    const s = Math.floor((cs % 60000) / 1000);
    const c = cs % 1000;
    return (m > 0 ? m + ':' + String(s).padStart(2, '0') : String(s)) + '.' + String(c).padStart(3, '0');
  }

  function fmtPlain(t) {
    if (typeof t !== 'number') return t === DNF || t === DNS ? t : '--';
    return fmt(t);
  }

  /* 解析输入：支持 12.345 / 1:02.345 / 1234(=12.34) / 12345(=12.345) / 102345(=1:02.345) / DNF / DNS */
  function parseTime(str) {
    if (str === null || str === undefined) return null;
    let s = String(str).trim().toUpperCase().replace(/，/g, '.').replace(/：/g, ':').replace(/\s+/g, '');
    if (!s) return null;
    if (s === 'DNF' || s === 'DNS' || s === 'D') return DNF;
    if (!/^[\d.:\-]+$/.test(s)) return null;
    const parts = s.split(':');
    if (parts.length === 2) {
      const m = parseFloat(parts[0]);
      const sec = parseFloat(parts[1]);
      if (isNaN(m) || isNaN(sec)) return null;
      return m * 60 + sec;
    }
    if (parts.length > 2) return null;
    if (s.includes('.') || s.includes('-')) {
      const v = parseFloat(s.replace('-', '.'));
      return isNaN(v) ? null : v;
    }
    const d = s.replace(/\D/g, '');
    if (!d) return null;
    if (d.length <= 2) return parseInt(d, 10);
    if (d.length <= 4) return parseInt(d.slice(0, -2), 10) + parseInt(d.slice(-2), 10) / 100;
    if (d.length === 5) return parseInt(d.slice(0, -3), 10) + parseInt(d.slice(-3), 10) / 1000;
    if (d.length <= 7) return parseInt(d.slice(0, -5), 10) * 60 + parseInt(d.slice(-5, -3), 10) + parseInt(d.slice(-3), 10) / 1000;
    return null;
  }

  /* 排名：平均升序，DNF 与未登记者排最后，同平均比单次最佳 */
  function rank(entries) {
    const rows = entries.map(e => Object.assign({}, e, { calc: calcAverage(e.attempts, e.n, e.cutoff, e.cutoffAsDnf) }));
    rows.forEach(r => { r.avg = r.calc.avg; r.best = r.calc.best; r.finals = r.calc.finals; r.eff = r.calc.eff; r.dnfCount = r.calc.dnfCount; });
    rows.sort((a, b) => {
      const av = a.avg, bv = b.avg;
      const aBad = av === DNF, bBad = bv === DNF;
      const aNone = av === null || av === undefined, bNone = bv === null || bv === undefined;
      if (aNone && bNone) return 0;
      if (aNone) return 1;
      if (bNone) return -1;
      if (aBad && bBad) return (a.best === null ? Infinity : a.best) - (b.best === null ? Infinity : b.best);
      if (aBad) return 1;
      if (bBad) return -1;
      if (av !== bv) return av - bv;
      return (a.best === null ? Infinity : a.best) - (b.best === null ? Infinity : b.best);
    });
    return rows;
  }

  return { DNF, DNS, finalTime, calcAverage, fmt, fmtPlain, parseTime, rank };
});
