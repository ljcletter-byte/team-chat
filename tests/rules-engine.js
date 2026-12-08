// 시험 전용: Realtime Database 보안 규칙(database.rules.json)을 흉내 내는 작은 검사기.
// Google의 공식 에뮬레이터가 아니므로, 실제 콘솔 동작과 세부가 다를 수 있습니다.
// - 읽기/쓰기: 맨 위에서 그 위치까지 내려가는 길에 있는 ".read"/".write" 중 하나라도 참이면 허용
// - 여러 곳을 한 번에 쓰는 update는 모든 변경을 합친 결과(newData)로 각 위치를 따로 검사
// - 규칙 안의 $변수, auth, root, data, newData, now, .contains/.beginsWith/.endsWith/.matches 지원
(function (global) {
  'use strict';
  const clone = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
  const split = (p) => String(p == null ? '' : p).split('/').filter(Boolean);

  function getAt(rootVal, parts) {
    let cur = rootVal;
    for (const k of parts) {
      if (cur === null || typeof cur !== 'object' || !(k in cur)) return null;
      cur = cur[k];
    }
    return cur === undefined ? null : cur;
  }

  function RuleSnap(rootVal, parts) { this._r = rootVal; this._p = parts; }
  RuleSnap.prototype.val = function () {
    const v = getAt(this._r, this._p);
    return (v !== null && typeof v === 'object') ? clone(v) : v;
  };
  RuleSnap.prototype.child = function (p) {
    if (typeof p !== 'string') throw new Error('child() needs a string');
    return new RuleSnap(this._r, this._p.concat(split(p)));
  };
  RuleSnap.prototype.parent = function () {
    if (this._p.length === 0) throw new Error('no parent of root');
    return new RuleSnap(this._r, this._p.slice(0, -1));
  };
  RuleSnap.prototype.exists = function () { return getAt(this._r, this._p) !== null; };
  RuleSnap.prototype.hasChild = function (p) { return this.child(p).exists(); };
  RuleSnap.prototype.hasChildren = function (list) {
    const v = getAt(this._r, this._p);
    if (v === null || typeof v !== 'object') return false;
    if (!list) return Object.keys(v).length > 0;
    return list.every((k) => this.child(k).exists());
  };
  RuleSnap.prototype.isString = function () { return typeof getAt(this._r, this._p) === 'string'; };
  RuleSnap.prototype.isNumber = function () { return typeof getAt(this._r, this._p) === 'number'; };
  RuleSnap.prototype.isBoolean = function () { return typeof getAt(this._r, this._p) === 'boolean'; };

  // 규칙의 문자열.matches(/정규식/) 흉내
  if (!String.prototype.__rulesMatches) {
    Object.defineProperty(String.prototype, '__rulesMatches', { value: function (re) { return re instanceof RegExp && re.test(String(this)); } });
  }
  const cache = new Map();
  function compile(expr, varNames) {
    const key = expr + '|' + varNames.join(',');
    if (cache.has(key)) return cache.get(key);
    let fn;
    if (expr === true || expr === false) fn = () => expr;
    else {
      const src = String(expr)
        .replace(/\.contains\(/g, '.includes(')
        .replace(/\.beginsWith\(/g, '.startsWith(')
        .replace(/\.matches\(/g, '.__rulesMatches(');
      fn = new Function('auth', 'root', 'data', 'newData', 'now', ...varNames, '"use strict"; return (' + src + ');');
    }
    cache.set(key, fn);
    return fn;
  }

  // 규칙 나무를 따라 내려가며 [깊이, 규칙 노드, $변수들]을 모읍니다.
  function ruleChain(rules, parts) {
    const chain = [];
    let node = rules && rules.rules;
    const vars = {};
    chain.push({ depth: 0, node: node || {}, vars: { ...vars } });
    for (let i = 0; i < parts.length && node; i++) {
      const k = parts[i];
      let next = null;
      if (Object.prototype.hasOwnProperty.call(node, k)) next = node[k];
      else {
        const wild = Object.keys(node).find((x) => x.startsWith('$'));
        if (wild) { next = node[wild]; vars[wild] = k; }
      }
      node = next;
      if (node) chain.push({ depth: i + 1, node, vars: { ...vars } });
    }
    return chain;
  }

  function evalRule(expr, ctx) {
    const names = Object.keys(ctx.vars);
    try {
      const fn = compile(expr, names);
      return fn(ctx.auth, ctx.root, ctx.data, ctx.newData, ctx.now, ...names.map((n) => ctx.vars[n])) === true;
    } catch (e) {
      return false; // 규칙 계산 중 오류(null.child 등)는 거절
    }
  }

  function canRead(rules, rootVal, path, auth) {
    const parts = split(path);
    for (const step of ruleChain(rules, parts)) {
      if (!('.read' in step.node)) continue;
      const ctx = {
        auth, vars: step.vars, now: Date.now(),
        root: new RuleSnap(rootVal, []),
        data: new RuleSnap(rootVal, parts.slice(0, step.depth)),
        newData: null,
      };
      if (evalRule(step.node['.read'], ctx)) return true;
    }
    return false;
  }

  function canWrite(rules, oldRoot, newRoot, path, auth) {
    const parts = split(path);
    for (const step of ruleChain(rules, parts)) {
      if (!('.write' in step.node)) continue;
      const at = parts.slice(0, step.depth);
      const ctx = {
        auth, vars: step.vars, now: Date.now(),
        root: new RuleSnap(oldRoot, []),
        data: new RuleSnap(oldRoot, at),
        newData: new RuleSnap(newRoot, at),
      };
      if (evalRule(step.node['.write'], ctx)) return true;
    }
    return false;
  }

  global.__RulesEngine = { canRead, canWrite };
  if (typeof module !== 'undefined') module.exports = { canRead, canWrite };
})(typeof window !== 'undefined' ? window : globalThis);
