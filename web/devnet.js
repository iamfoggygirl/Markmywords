/* Mark on Solana devnet: read-only live view.
 * Vanilla JS, no dependencies, no build step. Reads the chain with raw JSON-RPC and decodes the
 * Mark `Call` accounts and the sponsor pm-AMM `Market` accounts by hand.
 * Usage: MarkDevnet.render(element, opts?)  -> Promise, renders into `element`.
 *   opts.isHidden(call) -> true skips a call (moderation: removed from the site, untouched on-chain).
 *   opts.isTest(call)   -> true lists the call under a collapsed "Test transactions" section.
 *   opts.meta(call)     -> { title, category, source, sourceUrl } from the curated manifest, or null.
 */
(function () {
  'use strict';
  // Our /api/rpc proxy (Helius, key kept on the server) first; the public devnet RPC is the automatic fallback.
  var RPC_MAIN = (typeof location !== 'undefined' && /^https?:$/.test(location.protocol) ? location.origin + '/api/rpc' : 'https://api.devnet.solana.com'), RPC_PUBLIC = 'https://api.devnet.solana.com', RPC = RPC_MAIN, rpcDown = false;
  function rpcFetch(opts) {
    if (rpcDown) return fetch(RPC_PUBLIC, opts);
    return fetch(RPC_MAIN, opts).then(function (r) {
      if (r.status === 401 || r.status === 403 || r.status >= 500) { rpcDown = true; RPC = RPC_PUBLIC; return fetch(RPC_PUBLIC, opts); }
      return r;
    }, function () { rpcDown = true; RPC = RPC_PUBLIC; return fetch(RPC_PUBLIC, opts); });
  }
  var PROGRAM = '5JWBKkb4MbkF1TQSMrDWHM5qmUwCT1oZkoFCq2wBfrVt';
  var PM_AMM = 'GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y';
  var CALL_DISC = [62, 231, 169, 58, 154, 150, 83, 196];   // sha256("account:Call")[..8]
  var MARKET_DISC = [219, 190, 213, 55, 0, 227, 198, 154]; // sha256("account:Market")[..8]
  var FEEDS = {
    ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d: 'SOL/USD',
    e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43: 'BTC/USD',
    ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace: 'ETH/USD'
  };
  var EXPLORER = 'https://explorer.solana.com/';
  var ex = function (kind, id) { return EXPLORER + kind + '/' + id + '?cluster=devnet'; };

  // ---------- encoding ----------
  var B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  function b58(bytes) {
    var n = 0n, s = '', i;
    for (i = 0; i < bytes.length; i++) n = n * 256n + BigInt(bytes[i]);
    while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
    for (i = 0; i < bytes.length && bytes[i] === 0; i++) s = '1' + s;
    return s;
  }
  function unb64(s) { var b = atob(s), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  function hex(u) { var s = ''; for (var i = 0; i < u.length; i++) s += (u[i] < 16 ? '0' : '') + u[i].toString(16); return s; }
  function sameBytes(u, arr) { for (var i = 0; i < arr.length; i++) if (u[i] !== arr[i]) return false; return true; }

  function Reader(u) { this.u = u; this.v = new DataView(u.buffer, u.byteOffset, u.byteLength); this.o = 8; }
  Reader.prototype = {
    need: function (n) { if (this.o + n > this.u.length) throw new Error('account data too short'); var o = this.o; this.o += n; return o; },
    u8: function () { return this.u[this.need(1)]; },
    bool: function () { var b = this.u8(); if (b > 1) throw new Error('bad bool'); return b === 1; },
    u16: function () { return this.v.getUint16(this.need(2), true); },
    i32: function () { return this.v.getInt32(this.need(4), true); },
    u64: function () { return this.v.getBigUint64(this.need(8), true); },
    i64: function () { return this.v.getBigInt64(this.need(8), true); },
    u128: function () { var lo = this.u64(), hi = this.u64(); return (hi << 64n) | lo; },
    bytes: function (n) { var o = this.need(n); return this.u.subarray(o, o + n); },
    pk: function () { return b58(this.bytes(32)); }
  };

  // Mark `Call` (programs/mark/src/instructions/calls.rs). Borsh: the rule enum is variable length.
  function decodeCall(u) {
    if (!sameBytes(u, CALL_DISC)) throw new Error('not a Call account');
    var r = new Reader(u), c = {};
    c.caller = r.pk(); c.pmMarket = r.pk(); c.collateral = r.pk();
    c.marketId = r.u64(); c.endTs = Number(r.i64());
    var tag = r.u8();
    if (tag === 0) c.rule = { kind: 'price', feed: hex(r.bytes(32)), strike: r.i64(), strikeExpo: r.i32(), above: r.bool() };
    else if (tag === 1) c.rule = { kind: 'launchpad', pumpMint: r.pk() };
    else if (tag === 2) c.rule = { kind: 'judge', judges: [r.pk(), r.pk(), r.pk()], count: r.u8(), threshold: r.u8() };
    else throw new Error('unknown rule ' + tag);
    c.defaultYes = r.bool(); c.graduatedAt = Number(r.i64());
    c.votes = [r.u8(), r.u8(), r.u8()];
    c.settled = r.bool(); c.yesWon = r.bool(); c.expired = r.bool();
    return c;
  }

  // pm-AMM `Market` (vendor/pm_amm/src/state.rs). Fixed-point fields are I80F48 bits in a u128.
  var FX = Math.pow(2, 48);
  function decodeMarket(u) {
    if (!sameBytes(u, MARKET_DISC)) throw new Error('not a pm-AMM Market');
    var r = new Reader(u), m = {};
    m.authority = r.pk(); m.marketId = r.u64(); m.collateral = r.pk(); m.yesMint = r.pk(); m.noMint = r.pk(); m.vault = r.pk();
    m.startTs = Number(r.i64()); m.endTs = Number(r.i64());
    m.lZero = Number(r.u128()) / FX; m.reserveYes = Number(r.u128()) / FX; m.reserveNo = Number(r.u128()) / FX;
    m.lastAccrualTs = Number(r.i64());
    r.u128(); r.u128(); r.u64(); r.u64(); r.u128(); // accrual accumulators, LP shares
    m.resolved = r.bool(); m.winningSide = r.u8(); r.u8();
    var name = r.bytes(64), end = name.indexOf(0);
    m.name = new TextDecoder().decode(end < 0 ? name : name.subarray(0, end));
    m.initialPriceBps = r.u16();
    return m;
  }

  // Standard normal CDF (Abramowitz-Stegun 7.1.26, |error| < 1.5e-7).
  function Phi(z) {
    var x = Math.abs(z) / Math.SQRT2, t = 1 / (1 + 0.3275911 * x);
    var e = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return 0.5 * (1 + (z >= 0 ? e : -e));
  }
  /** YES price. pm-AMM identity P = Phi((y - x) / L_eff), L_eff = L0 * sqrt(T - t), evaluated at the
   *  last accrual (the reserves were last made consistent then), so it equals the last marginal price. */
  function yesPrice(m) {
    if (m.resolved) return m.winningSide === 1 ? 1 : 0;
    if (!(m.lZero > 0)) return (m.initialPriceBps || 5000) / 10000; // no liquidity yet: seed price
    var rem = m.endTs - m.lastAccrualTs;
    if (rem <= 0) return null;
    return Phi((m.reserveNo - m.reserveYes) / (m.lZero * Math.sqrt(rem)));
  }

  // ---------- RPC ----------
  var rid = 0;
  function rpc(method, params) {
    var attempt = 0;
    function go() {
      return rpcFetch({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method: method, params: params }) })
        .then(function (res) {
          if (res.status === 429 && attempt < 4) { attempt++; return new Promise(function (ok) { setTimeout(ok, 600 * Math.pow(2, attempt)); }).then(go); }
          if (!res.ok) throw new Error(method + ': HTTP ' + res.status);
          return res.json().then(function (j) { if (j.error) throw new Error(method + ': ' + (j.error.message || 'RPC error')); return j.result; });
        });
    }
    return go();
  }

  function loadCalls() {
    return rpc('getProgramAccounts', [PROGRAM, { encoding: 'base64', commitment: 'confirmed', filters: [{ memcmp: { offset: 0, bytes: b58(CALL_DISC) } }] }])
      .then(function (list) {
        var calls = [];
        (list || []).forEach(function (a) {
          try { var c = decodeCall(unb64(a.account.data[0])); c.pubkey = a.pubkey; calls.push(c); } catch (e) { /* skip foreign layout */ }
        });
        calls.sort(function (a, b) { return b.endTs - a.endTs; });
        if (!calls.length) return calls;
        var keys = calls.map(function (c) { return c.pmMarket; }), chunks = [];
        for (var i = 0; i < keys.length; i += 100) chunks.push(keys.slice(i, i + 100));
        return Promise.all(chunks.map(function (k) { return rpc('getMultipleAccounts', [k, { encoding: 'base64', commitment: 'confirmed' }]); }))
          .then(function (res) {
            var vals = [].concat.apply([], res.map(function (r) { return r.value; }));
            calls.forEach(function (c, i) {
              var v = vals[i];
              if (v && v.owner === PM_AMM) { try { c.market = decodeMarket(unb64(v.data[0])); } catch (e) { c.market = null; } }
            });
            return calls;
          });
      });
  }

  /** Launch tx = oldest signature on the Call account; settle tx = newest successful tx whose logs
   *  show SettleCall / JudgeCall / ExpireCall (only looked up when the call is settled). */
  function loadTxs(c) {
    return rpc('getSignaturesForAddress', [c.pubkey, { limit: 25, commitment: 'confirmed' }]).then(function (sigs) {
      var ok = (sigs || []).filter(function (s) { return !s.err; });
      var out = { launch: sigs && sigs.length && sigs.length < 25 ? sigs[sigs.length - 1].signature : null, settle: null, settleKind: null };
      if (!c.settled) return out;
      var i = 0;
      function next() {
        if (i >= ok.length || i >= 8) return out;
        var s = ok[i++].signature;
        return rpc('getTransaction', [s, { encoding: 'json', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]).then(function (tx) {
          var logs = (tx && tx.meta && tx.meta.logMessages) || [], hit = null;
          logs.forEach(function (l) { var m = /Instruction: (SettleCall|JudgeCall|ExpireCall)$/.exec(l); if (m) hit = m[1]; });
          if (hit) { out.settle = s; out.settleKind = hit; return out; }
          return next();
        });
      }
      return next();
    });
  }

  // ---------- view ----------
  function esc(s) { return String(s).replace(/[&<>"']/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]; }); }
  function short(k) { return k.slice(0, 4) + '…' + k.slice(-4); }
  function a(href, text, title) { return '<a class="lk m" href="' + esc(href) + '" target="_blank" rel="noopener"' + (title ? ' title="' + esc(title) + '"' : '') + '>' + text + '</a>'; }
  function scaled(v, expo) {
    var neg = v < 0n, s = (neg ? -v : v).toString();
    if (expo >= 0) return (neg ? '-' : '') + s + '0'.repeat(expo);
    var d = -expo; s = s.padStart(d + 1, '0');
    var r = s.slice(0, s.length - d) + '.' + s.slice(s.length - d);
    return (neg ? '-' : '') + r.replace(/\.?0+$/, '');
  }
  function when(ts) {
    var d = ts - Math.floor(Date.now() / 1000), ad = Math.abs(d), u;
    if (ad < 90) u = ad + 's'; else if (ad < 5400) u = Math.round(ad / 60) + 'm'; else if (ad < 172800) u = Math.round(ad / 3600) + 'h'; else u = Math.round(ad / 86400) + 'd';
    return d >= 0 ? 'in ' + u : u + ' ago';
  }
  var VOTE = ['', 'NO', 'YES', 'VOID'];
  function ruleText(c) {
    var r = c.rule;
    if (r.kind === 'price') return 'Pyth ' + esc(FEEDS[r.feed] || ('feed ' + r.feed.slice(0, 8) + '…')) + ' ' + (r.above ? '≥' : '<') + ' $' + scaled(r.strike, r.strikeExpo);
    if (r.kind === 'launchpad') return 'Launchpad graduation of ' + a(ex('address', r.pumpMint), short(r.pumpMint)) + (c.graduatedAt ? ' <span class="yes">(observed)</span>' : '');
    var cast = c.votes.slice(0, r.count).map(function (v, i) { return a(ex('address', r.judges[i]), short(r.judges[i])) + (v ? ' <span class="' + (v === 2 ? 'yes' : v === 1 ? 'no' : 'dim') + '">' + VOTE[v] + '</span>' : ' <span class="dim">pending</span>'); });
    return r.threshold + ' of ' + r.count + ' judge' + (r.count > 1 ? 's' : '') + ': ' + cast.join(', ');
  }
  function status(c) {
    var now = Math.floor(Date.now() / 1000);
    if (c.settled) return '<span class="badge" style="border-color:' + (c.yesWon ? 'var(--yes)' : 'var(--no)') + ';color:' + (c.yesWon ? 'var(--yes)' : 'var(--no)') + '">' + (c.yesWon ? 'YES won' : 'NO won') + (c.expired ? ' (default)' : '') + '</span>';
    if (now < c.endTs) return '<span class="badge live">Open</span>';
    return '<span class="badge">Awaiting settlement</span>';
  }
  function priceCell(c) {
    if (!c.market) return '<span class="dim">market not found</span>';
    var p = yesPrice(c.market);
    if (p === null) return '<span class="dim">closed</span>';
    var pc = Math.round(p * 1000) / 10;
    return '<div class="m" style="font-size:18px">' + pc + '%</div><div class="bar" style="margin-top:6px;width:96px"><i style="width:' + Math.max(0, Math.min(100, p * 100)) + '%"></i></div>';
  }
  function row(c, meta) {
    var name = meta && meta.title ? esc(meta.title) : c.market && c.market.name ? esc(c.market.name) : 'Call #' + esc(c.marketId.toString());
    var tag = meta ? '<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:5px"><span class="badge">' + esc(meta.category || 'Call') + '</span><span class="dim" style="font-size:12.5px">Source: ' +
      (meta.sourceUrl ? a(meta.sourceUrl, esc(meta.source || 'link') + ' ↗') : esc(meta.source || '')) + '</span></div>' : '';
    return '<tr data-call="' + esc(c.pubkey) + '">' +
      '<td style="min-width:240px"><div style="font-weight:700;letter-spacing:-.01em">' + name + '</div>' + tag +
      '<div class="dim" style="font-size:12.5px;margin-top:3px">' + ruleText(c) + '</div>' +
      '<div class="dim" style="font-size:12px;margin-top:3px">Call ' + a(ex('address', c.pubkey), short(c.pubkey)) + ' · pm-AMM ' + a(ex('address', c.pmMarket), short(c.pmMarket)) + ' · caller ' + a(ex('address', c.caller), short(c.caller)) + '</div></td>' +
      '<td>' + status(c) + '</td>' +
      '<td class="m" style="white-space:nowrap"><div>' + when(c.endTs) + '</div><div class="dim" style="font-size:12px">' + new Date(c.endTs * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC</div></td>' +
      '<td>' + priceCell(c) + '</td>' +
      '<td class="r" style="white-space:nowrap" data-tx><span class="skel" style="display:inline-block;width:70px;height:14px"></span></td></tr>';
  }
  function txCell(c, t) {
    var parts = [];
    if (t.launch) parts.push(a(ex('tx', t.launch), 'launch ↗'));
    if (t.settle) parts.push(a(ex('tx', t.settle), (t.settleKind === 'JudgeCall' ? 'judged' : t.settleKind === 'ExpireCall' ? 'expired' : 'settled') + ' ↗'));
    return parts.length ? parts.join('<br>') : '<span class="dim">–</span>';
  }

  function shell(body, updated) {
    return '<div class="card" style="padding:20px 20px 8px">' +
      '<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between">' +
      '<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;min-width:0"><span class="badge live">Live on devnet</span><b style="font-size:17px">Mark program</b> <span class="mdaddr">' + a(ex('address', PROGRAM), PROGRAM, 'Open in Solana Explorer') + '</span></div>' +
      '<button class="chip" data-md-refresh type="button">Refresh</button></div>' +
      '<div class="dim" style="font-size:13px;margin-top:6px">Every call below is a real account on Solana devnet, read straight from the chain. Markets run on the pm-AMM (' + a(ex('address', PM_AMM), short(PM_AMM)) + ') with devnet mUSDC.</div>' +
      '<div style="margin-top:14px">' + body + '</div>' +
      '<p class="dim" style="font-size:12px;margin:10px 0 8px">' + (updated ? 'Updated ' + new Date().toLocaleTimeString() + ' from Solana devnet. ' : '') + 'Read-only: nothing here signs or sends a transaction.</p></div>';
  }
  var HEAD = '<thead><tr><th>Call</th><th>Status</th><th>Deadline</th><th>YES price</th><th class="r">Txs</th></tr></thead>';
  function skeleton() {
    var r = '';
    for (var i = 0; i < 3; i++) r += '<tr><td><div class="skel" style="height:16px;width:70%"></div><div class="skel" style="height:12px;width:45%;margin-top:8px"></div></td><td><div class="skel" style="height:22px;width:80px;border-radius:999px"></div></td><td><div class="skel" style="height:14px;width:90px"></div></td><td><div class="skel" style="height:18px;width:60px"></div></td><td class="r"><div class="skel" style="height:14px;width:60px;margin-left:auto"></div></td></tr>';
    return '<div class="scroll"><table style="min-width:760px;font-size:14px" aria-busy="true">' + HEAD + '<tbody>' + r + '</tbody></table></div>';
  }

  var gen = new WeakMap();
  function render(el, opts) {
    opts = opts || {};
    if (!el) throw new Error('MarkDevnet.render needs an element');
    var token = {}; gen.set(el, token);
    var live = function () { return gen.get(el) === token && el.isConnected !== false; };
    var wire = function () { var b = el.querySelector('[data-md-refresh]'); if (b) b.onclick = function () { render(el, opts); }; };
    el.innerHTML = shell(skeleton(), false); wire();
    return loadCalls().then(function (calls) {
      if (!live()) return;
      if (opts.isHidden) calls = calls.filter(function (c) { try { return !opts.isHidden(c); } catch (e) { return true; } });
      if (!calls.length) {
        el.innerHTML = shell('<div class="note" style="margin-bottom:6px"><b>No calls on devnet yet.</b> <span class="muted">The program is ' + a(ex('address', PROGRAM), 'here') + '; launched calls appear as soon as they confirm.</span></div>', true);
        wire(); return;
      }
      var meta = function (c) { try { return opts.meta ? opts.meta(c) : null; } catch (e) { return null; } };
      var isTest = function (c) { try { return !!(opts.isTest && opts.isTest(c)); } catch (e) { return false; } };
      var real = calls.filter(function (c) { return !isTest(c); }), tests = calls.filter(isTest);
      // Curated markets first (soonest deadline first), then everyone else's calls, newest deadline first.
      real.sort(function (x, y) { var mx = !!meta(x), my = !!meta(y); return mx !== my ? (my ? 1 : -1) : mx ? x.endTs - y.endTs : y.endTs - x.endTs; });
      var table = function (list) { return '<div class="scroll"><table style="min-width:760px;font-size:14px">' + HEAD + '<tbody>' + list.map(function (c) { return row(c, meta(c)); }).join('') + '</tbody></table></div>'; };
      el.innerHTML = shell((real.length ? table(real) : '<div class="note" style="margin-bottom:6px">No calls yet besides test transactions.</div>') +
        (tests.length ? '<details class="mdtests"><summary>Test transactions (' + tests.length + ')</summary><p class="dim" style="font-size:12.5px;margin:6px 0 10px">Calls we launched while building and testing Mark. They are real devnet accounts, kept here for the record and hidden from the markets board.</p>' + table(tests) + '</details>' : ''), true);
      calls = real.concat(tests);
      wire();
      // Fill tx links one call at a time (the public RPC rate-limits bursts).
      return calls.reduce(function (p, c) {
        return p.then(function () {
          if (!live()) return;
          return loadTxs(c).then(function (t) { return txCell(c, t); }, function () { return '<span class="dim">unavailable</span>'; }).then(function (html) {
            if (!live()) return;
            var tr = el.querySelector('tr[data-call="' + c.pubkey + '"] [data-tx]'); if (tr) tr.innerHTML = html;
          });
        });
      }, Promise.resolve());
    }).catch(function (e) {
      if (!live()) return;
      el.innerHTML = shell('<div class="note warn" style="margin-bottom:6px" role="alert"><b>Couldn’t read Solana devnet.</b> ' + esc(e && e.message ? e.message : String(e)) + '. The public RPC may be rate-limiting; try again in a few seconds.</div>', false);
      wire();
    });
  }

  window.MarkDevnet = { render: render, _decodeCall: decodeCall, _decodeMarket: decodeMarket, _yesPrice: yesPrice };
})();
