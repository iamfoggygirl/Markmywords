/* Mark on Solana devnet: traction and revenue, read straight from the chain.
 * Vanilla JS, no build step. Depends on devnet.js (window.MarkDevnet) for the Call / Market decoders.
 *   MarkStats.collect(opts) -> Promise<stats>   (also runs in Node: scripts/traction.ts loads this file)
 *   MarkStats.render(el, opts) -> Promise        (the #stats page)
 * opts.meta(call) -> curated manifest entry or null; opts.team -> array of team/test wallet addresses;
 * opts.isTest(call) -> true for build/test calls; opts.onProgress(done, total).
 *
 * How the numbers are made (no indexer, no backend):
 *   1. getProgramAccounts(Mark) -> every Call; getMultipleAccounts -> each Call's pm-AMM Market.
 *   2. getSignaturesForAddress(market) -> every transaction that touched a market (paged).
 *   3. getTransaction(sig) -> pm-AMM `swap` instructions (top level and CPI) decoded from their data:
 *        USDC in  (UsdcToYes / UsdcToNo): volume = amount_in (gross, fee included)
 *        USDC out (YesToUsdc / NoToUsdc): volume = what left the market vault (gross, fee included)
 *        YES <-> NO: a trade with no USDC leg and no fee.
 *      fee = floor(volume * 200 / 10000), exactly the pm-AMM's SWAP_FEE_BPS rule. Half (rounded down)
 *      goes to the Predict DAO, the rest to the call's authority PDA; claim_call_fees then sends 80% of
 *      that to the caller and 20% (rounded down) to the Mark treasury.
 *   4. getTokenAccountsByOwner(treasury PDA) -> the treasury's actual balance.
 * Parsed transactions are immutable, so they are cached in localStorage; the whole result is cached in
 * sessionStorage for 60 s. Every RPC call retries with exponential backoff and jitter. */
(function (root) {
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
  var MUSDC = '3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ';
  var TREASURY = '2kqamZym7h93uhAUCWZTCxncmmviFB3h2Wu8FdE1f9o7'; // PDA ["treasury"] of the Mark program
  var CALL_DISC_B58 = 'BXFt8pSXFXZ';
  var SWAP = [248, 198, 158, 145, 225, 117, 135, 200];
  var DEPOSIT = [245, 99, 59, 25, 151, 71, 233, 249];
  var FEE_BPS = 200, PROTOCOL_SHARE_BPS = 2000, DEC = 1e6;
  var CACHE_KEY = 'mmw:stats:v2', TX_KEY = 'mmw:stx:v1:', TTL = 60000;
  var EX = function (kind, id) { return 'https://explorer.solana.com/' + kind + '/' + id + '?cluster=devnet'; };

  // ---------- storage (absent in Node or private mode) ----------
  function store(kind) { try { var s = root[kind]; var k = '__mmw'; s.setItem(k, '1'); s.removeItem(k); return s; } catch (e) { return null; } }
  var SS = store('sessionStorage'), LS = store('localStorage');
  function getJ(s, k) { try { var v = s && s.getItem(k); return v ? JSON.parse(v) : null; } catch (e) { return null; } }
  function setJ(s, k, v) { try { s && s.setItem(k, JSON.stringify(v)); } catch (e) { /* quota: fine */ } }

  // ---------- RPC with backoff and a small concurrency limit ----------
  var rid = 0, inflight = 0, queue = [], lastStart = 0;
  var LIM = function () { return rpcDown ? 2 : 6; }, GAPF = function () { return rpcDown ? 140 : 25; };
  var sleep = function (ms) { return new Promise(function (ok) { setTimeout(ok, ms); }); };
  // At most LIMIT requests in flight and one new request every GAP ms: the public devnet RPC answers
  // short bursts with 429s, and pacing is faster overall than retrying.
  function slot() {
    return new Promise(function (ok) { if (inflight < LIM()) { inflight++; ok(); } else queue.push(ok); }).then(function () {
      var now = Date.now(), at = Math.max(now, lastStart + GAPF()); lastStart = at;
      return at > now ? sleep(at - now) : null;
    });
  }
  function release() { var n = queue.shift(); if (n) n(); else inflight--; }
  function rpc(method, params) { return send(method, { jsonrpc: '2.0', id: ++rid, method: method, params: params }).then(function (j) { if (j.error) throw new Error(method + ': ' + (j.error.message || 'RPC error')); return j.result; }); }
  /** JSON-RPC batch: one HTTP request for many calls (the public RPC limits requests harder than calls).
   *  Items that come back with an error are retried one by one. */
  function rpcBatch(method, list, size) {
    size = size || 10;
    var chunks = [];
    for (var i = 0; i < list.length; i += size) chunks.push(list.slice(i, i + size));
    return Promise.all(chunks.map(function (ch) {
      var body = ch.map(function (p) { return { jsonrpc: '2.0', id: ++rid, method: method, params: p }; });
      return send(method, body).then(function (res) {
        if (!Array.isArray(res)) throw new Error(method + ': batch refused');
        var byId = {}; res.forEach(function (r) { byId[r.id] = r; });
        return Promise.all(body.map(function (b, k) { var r = byId[b.id]; return r && !r.error ? r.result : rpc(method, ch[k]); }));
      }, function () { return Promise.all(ch.map(function (p) { return rpc(method, p); })); });
    })).then(function (parts) { return [].concat.apply([], parts); });
  }
  function send(method, payload) {
    return slot().then(function () {
      var attempt = 0;
      function go() {
        return rpcFetch({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })
          .then(function (res) {
            if ((res.status === 429 || res.status >= 500) && attempt < 8) throw { retry: true, after: Number(res.headers.get('retry-after')) || 0 };
            if (!res.ok) throw new Error(method + ': HTTP ' + res.status);
            return res.json();
          })
          .catch(function (e) {
            var transient = e && (e.retry || e instanceof TypeError); // TypeError = network failure in fetch
            if (!transient || attempt >= 8) throw e && e.retry ? new Error(method + ': rate limited') : e;
            attempt++;
            var wait = Math.max((e.after || 0) * 1000, 400 * Math.pow(2, attempt)) + Math.random() * 300;
            return sleep(Math.min(wait, 12000)).then(go);
          });
      }
      return go().then(function (r) { release(); return r; }, function (e) { release(); throw e; });
    });
  }

  // ---------- decoding helpers ----------
  var B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz', B58I = {};
  for (var bi = 0; bi < B58.length; bi++) B58I[B58[bi]] = bi;
  function unb58(s) {
    var n = 0n, i;
    for (i = 0; i < s.length; i++) { var v = B58I[s[i]]; if (v === undefined) throw new Error('bad base58'); n = n * 58n + BigInt(v); }
    var out = [];
    while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
    for (i = 0; i < s.length && s[i] === '1'; i++) out.unshift(0);
    return new Uint8Array(out);
  }
  function starts(u, d) { if (u.length < d.length) return false; for (var i = 0; i < d.length; i++) if (u[i] !== d[i]) return false; return true; }
  function u64(u, o) { var v = 0n; for (var i = 7; i >= 0; i--) v = v * 256n + BigInt(u[o + i]); return v; }
  function feeOf(units) { return Math.floor(units * FEE_BPS / 10000); }
  function splitCreator(units) { var p = Math.floor(units * PROTOCOL_SHARE_BPS / 10000); return [units - p, p]; }

  /** One confirmed transaction -> the facts we count. Amounts in mUSDC base units (6 decimals). */
  function parseTx(sig, tx) {
    var msg = tx.transaction.message, meta = tx.meta || {};
    var keys = (msg.accountKeys || []).map(function (k) { return typeof k === 'string' ? k : k.pubkey; });
    if (meta.loadedAddresses) keys = keys.concat(meta.loadedAddresses.writable || [], meta.loadedAddresses.readonly || []);
    var bal = function (list, idx) { var b = (list || []).find(function (x) { return x.accountIndex === idx; }); return b ? Number(b.uiTokenAmount.amount) : 0; };
    var ixs = (msg.instructions || []).slice();
    (meta.innerInstructions || []).forEach(function (g) { ixs = ixs.concat(g.instructions || []); });
    var rec = { sig: sig, t: tx.blockTime || 0, payer: keys[0], swaps: [], deposits: 0, kinds: [] };
    ixs.forEach(function (ix) {
      if (keys[ix.programIdIndex] !== PM_AMM || !ix.data) return;
      var d; try { d = unb58(ix.data); } catch (e) { return; }
      var acc = ix.accounts || [];
      if (starts(d, SWAP) && d.length >= 17) {
        var dir = d[8], amt = Number(u64(d, 9)), vol = 0;
        if (dir <= 1) vol = amt;
        else if (dir <= 3) vol = Math.max(0, bal(meta.preTokenBalances, acc[5]) - bal(meta.postTokenBalances, acc[5]));
        rec.swaps.push({ market: keys[acc[1]], dir: dir, vol: vol, fee: dir <= 3 ? feeOf(vol) : 0 });
      } else if (starts(d, DEPOSIT) && d.length >= 16) rec.deposits += Number(u64(d, 8));
    });
    (meta.logMessages || []).forEach(function (l) { var m = /^Program log: Instruction: (\w+)$/.exec(l); if (m && rec.kinds.indexOf(m[1]) < 0) rec.kinds.push(m[1]); });
    return rec;
  }

  function loadCalls() {
    var MD = root.MarkDevnet;
    return rpc('getProgramAccounts', [PROGRAM, { encoding: 'base64', commitment: 'confirmed', filters: [{ memcmp: { offset: 0, bytes: CALL_DISC_B58 } }] }]).then(function (list) {
      var calls = [];
      (list || []).forEach(function (a) { try { var c = MD._decodeCall(b64(a.account.data[0])); c.pubkey = a.pubkey; calls.push(c); } catch (e) { /* foreign layout */ } });
      var chunks = [];
      for (var i = 0; i < calls.length; i += 100) chunks.push(calls.slice(i, i + 100));
      return Promise.all(chunks.map(function (ch) {
        return rpc('getMultipleAccounts', [ch.map(function (c) { return c.pmMarket; }), { encoding: 'base64', commitment: 'confirmed' }]).then(function (r) {
          ch.forEach(function (c, j) { var v = r.value[j]; c.market = null; if (v && v.owner === PM_AMM) { try { c.market = MD._decodeMarket(b64(v.data[0])); } catch (e) { /* skip */ } } });
        });
      })).then(function () { return calls; });
    });
  }
  function b64(s) { var b = atob(s), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }

  function allSigs(addr) {
    var out = [];
    function page(before) {
      var p = { limit: 1000, commitment: 'confirmed' }; if (before) p.before = before;
      return rpc('getSignaturesForAddress', [addr, p]).then(function (s) {
        out = out.concat(s || []);
        return s && s.length === 1000 ? page(s[s.length - 1].signature) : out;
      });
    }
    return page(null);
  }

  function treasuryBalance() {
    return rpc('getTokenAccountsByOwner', [TREASURY, { mint: MUSDC }, { encoding: 'jsonParsed', commitment: 'confirmed' }]).then(function (r) {
      var accts = (r && r.value) || [];
      return { units: accts.reduce(function (s, a) { return s + Number(a.account.data.parsed.info.tokenAmount.amount); }, 0), accounts: accts.map(function (a) { return a.pubkey; }) };
    });
  }

  var dayOf = function (t) { return new Date(t * 1000).toISOString().slice(0, 10); };

  function collect(opts) {
    opts = opts || {};
    var progress = opts.onProgress || function () {};
    var team = new Set(TEAM.concat(opts.team || []));
    var now = Math.floor(Date.now() / 1000);
    return Promise.all([loadCalls(), treasuryBalance()]).then(function (res) {
      var calls = res[0], treasury = res[1];
      var byMarket = {};
      calls.forEach(function (c) { byMarket[c.pmMarket] = c; });
      return rpcBatch('getSignaturesForAddress', calls.map(function (c) { return [c.pmMarket, { limit: 1000, commitment: 'confirmed' }]; })).then(function (first) {
        // A market with a full first page has more: page through it (rare at hackathon scale).
        return Promise.all(first.map(function (s, i) { return s && s.length === 1000 ? allSigs(calls[i].pmMarket) : s || []; }));
      }).then(function (lists) {
        var seen = {}, sigs = [];
        lists.forEach(function (l) { l.forEach(function (s) { if (!s.err && !seen[s.signature]) { seen[s.signature] = 1; sigs.push(s); } }); });
        var done = 0, recs = [];
        progress(0, sigs.length);
        var todo = [];
        // Already-parsed transactions (immutable once confirmed): from the snapshot, then localStorage.
        var known = {}; (opts.knownTxs || []).forEach(function (r) { known[r.sig] = r; });
        sigs.forEach(function (s) { var hit = known[s.signature] || getJ(LS, TX_KEY + s.signature); if (hit) { recs.push(hit); done++; } else todo.push(s); });
        progress(done, sigs.length);
        var chunks = [];
        for (var i = 0; i < todo.length; i += 10) chunks.push(todo.slice(i, i + 10));
        return Promise.all(chunks.map(function (ch) {
          return rpcBatch('getTransaction', ch.map(function (s) { return [s.signature, { encoding: 'json', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]; }), 10).then(function (txs) {
            txs.forEach(function (tx, k) {
              var s = ch[k];
              if (tx && tx.meta && !tx.meta.err) { var r = parseTx(s.signature, tx); if (!r.t) r.t = s.blockTime || 0; recs.push(r); setJ(LS, TX_KEY + s.signature, r); }
            });
            done += ch.length; progress(done, sigs.length);
          });
        })).then(function () { return aggregate(calls, recs, treasury, team, byMarket, now, opts); });
      });
    });
  }

  /** Wallets the Mark team controls (deploy, seed, judge, QA and test traffic). Public keys only.
   *  Their activity is counted separately and excluded from every headline number. */
  var TEAM = [
    '3CJK57q5aaMMMM22WQ4M1ViCxxKJNG1UmHT58QqeyH1x', 'BSymTZ3mLifxvjXxCgZiZqQggcivsotvYo3ZMkKA57tr', 'ontTHudTVqkCy5t1NbkgBTr5agMAne8P9CEVhz5FtHL',
    '8JA1zRdGVW3aNZnEXHShk74HW3Y94kMWkHJ7AHieNrvX', 'C8buviK54iknUvPRYLgZxKuWwJarjgtcqykFB3Nw7SpW', '7EA7R23HiDX91NYtLRVLi6bjQDMSPY3TZQkSHFW1LyPc',
    'GHycPuZYn6JvJhFbUjvMquMFRPQoBS5q6jHjYX4WxF67', 'BKq6SgsfnqVhRBgryEcFWVMiofmmoXFHspG3Cm1FirVt', '5xqiU3pX5gdQVCzjgejfsPVCTZCARZVZwenkZTKV7RMN',
    '8qxYqbDMGgNPj5z1M4bLrMnr68oKiKPVvU46C3wBQSCs', 'CHhy19TJN9vBN5LKASpKziNJxdhPHM11ZGAWX1V5QMmh', '3M3uCVHe2WSqjD3974BAY3Lz51QfRSkSdmLPR7VuduEL',
    'J492mCnzZ1jPeNzf5M1sM7fnEzkwo12fUvMhZZq2TpQG', 'BBYg2JiMjCh1RvDPCpajK8tfM5KNZtVBfxhjeAjkEh3y', 'H1DzWkABuHWZxhUoc7j6adK5msUGyKpsoTQU5GMUER51',
    'GChvhAuXqPeoywBKxjzTFsUWfpLBL2b996fWT8AUgcdo', '6TkzvuCWiZjAcX1tg68zEEj5PzRM5FWXyQVcP36KNE3Y'
  ];

  function bucket() { return { wallets: new Set(), traders: new Set(), trades: 0, volume: 0, fees: 0, liquidity: 0, launched: 0, dao: 0, caller: 0, protocol: 0 }; }
  function out(b) {
    return { wallets: b.wallets.size, traders: b.traders.size, trades: b.trades, volume: b.volume / DEC, fees: b.fees / DEC, daoFees: b.dao / DEC,
      callerFees: b.caller / DEC, protocolAccrued: b.protocol / DEC, liquidity: b.liquidity / DEC, launched: b.launched };
  }

  function aggregate(calls, recs, treasury, team, byMarket, now, opts) {
    var meta = function (c) { try { return opts.meta ? opts.meta(c) : null; } catch (e) { return null; } };
    var isTest = function (c) { try { return !!(opts.isTest && opts.isTest(c)); } catch (e) { return false; } };
    var U = bucket(), T = bucket(), days = {}, per = {};
    var of = function (w) { return team.has(w) ? T : U; };
    calls.forEach(function (c) {
      var b = of(c.caller); b.wallets.add(c.caller); b.launched++;
      per[c.pmMarket] = { call: c.pubkey, id: c.marketId.toString(), market: c.pmMarket, u: { trades: 0, volume: 0, fees: 0, traders: new Set() }, t: { trades: 0, volume: 0, fees: 0, traders: new Set() } };
    });
    var firstTs = 0, lastTs = 0;
    recs.sort(function (a, b) { return a.t - b.t; });
    recs.forEach(function (r) {
      var b = of(r.payer), isT = b === T;
      if (r.payer) b.wallets.add(r.payer);
      b.liquidity += r.deposits || 0;
      if (r.t) { firstTs = firstTs || r.t; lastTs = Math.max(lastTs, r.t); }
      r.swaps.forEach(function (s) {
        var m = per[s.market]; if (!m) return; // a swap on a market that is not a Mark call
        var mb = isT ? m.t : m.u;
        b.trades++; b.volume += s.vol; b.fees += s.fee; b.traders.add(r.payer);
        mb.trades++; mb.volume += s.vol; mb.fees += s.fee; mb.traders.add(r.payer);
        var d = dayOf(r.t || 0), dd = days[d] || (days[d] = { day: d, trades: 0, volume: 0, wallets: new Set(), teamTrades: 0, teamVolume: 0 });
        if (isT) { dd.teamTrades++; dd.teamVolume += s.vol; } else { dd.trades++; dd.volume += s.vol; dd.wallets.add(r.payer); }
      });
    });
    // Fee routing per market and per bucket (every split rounds down per claim, as on-chain).
    Object.keys(per).forEach(function (k) {
      [[per[k].u, U], [per[k].t, T]].forEach(function (x) {
        var f = x[0].fees, dao = Math.floor(f / 2), sp = splitCreator(f - dao);
        x[1].dao += dao; x[1].caller += sp[0]; x[1].protocol += sp[1]; x[0].callerFees = sp[0];
      });
    });
    var settled = 0, open = 0, awaiting = 0;
    calls.forEach(function (c) { if (c.settled) settled++; else if (now < c.endTs) open++; else awaiting++; });
    var top = Object.keys(per).map(function (k) {
      var m = per[k], c = byMarket[k], mt = meta(c);
      var p = c.market && root.MarkDevnet ? root.MarkDevnet._yesPrice(c.market) : null;
      return { call: m.call, id: m.id, market: m.market, title: mt && mt.title ? mt.title : (c.market && c.market.name) || 'Call #' + m.id, category: mt && mt.category || null,
        test: isTest(c), teamCaller: team.has(c.caller),
        trades: m.u.trades, volume: m.u.volume / DEC, fees: m.u.fees / DEC, callerFees: m.u.callerFees / DEC, traders: m.u.traders.size,
        teamTrades: m.t.trades, teamVolume: m.t.volume / DEC,
        status: c.settled ? (c.yesWon ? 'YES won' : 'NO won') : now < c.endTs ? 'Open' : 'Awaiting result', yes: p, endTs: c.endTs, caller: c.caller };
    }).sort(function (a, b) { return b.volume - a.volume || b.trades - a.trades || b.teamVolume - a.teamVolume; });
    var daily = Object.keys(days).sort().map(function (d) { var x = days[d]; return { day: d, trades: x.trades, volume: x.volume / DEC, wallets: x.wallets.size, teamTrades: x.teamTrades, teamVolume: x.teamVolume / DEC }; });
    return {
      at: Date.now(), program: PROGRAM, pmAmm: PM_AMM, treasury: TREASURY, treasuryAccounts: treasury.accounts,
      users: out(U), team: out(T), teamWallets: Array.from(team),
      treasuryBalance: treasury.units / DEC, transactions: recs.length, launched: calls.length, settled: settled, open: open, awaiting: awaiting,
      firstTs: firstTs, lastTs: lastTs, daily: daily, top: top, txs: recs
    };
  }

  function cached() { var c = getJ(SS, CACHE_KEY); return c && Date.now() - c.at < TTL ? c : null; }
  function load(opts, force) {
    var c = !force && cached();
    if (c) return Promise.resolve(c);
    return collect(opts).then(function (s) { setJ(SS, CACHE_KEY, s); return s; });
  }

  // ---------- view ----------
  function esc(s) { return String(s).replace(/[&<>"']/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]; }); }
  function usd(n, d) { d = d == null ? (Math.abs(n) < 10 ? 2 : 0) : d; return '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }); }
  function num(n) { return Number(n).toLocaleString('en-US'); }
  function short(k) { return k.slice(0, 4) + '…' + k.slice(-4); }
  function ext(href, text) { return '<a class="lk m" href="' + esc(href) + '" target="_blank" rel="noopener">' + text + '</a>'; }

  function tile(label, value, sub, big, accent) {
    return '<div class="st-tile' + (big ? ' big' : '') + '"><span class="st-l">' + label + '</span><b class="m st-v' + (accent ? ' ' + accent : '') + '">' + value + '</b>' + (sub ? '<span class="st-s">' + sub + '</span>' : '') + '</div>';
  }
  function skTile(big) { return '<div class="st-tile' + (big ? ' big' : '') + '" aria-hidden="true"><span class="skel" style="height:12px;width:55%"></span><span class="skel" style="height:' + (big ? 40 : 26) + 'px;width:70%;margin-top:12px"></span><span class="skel" style="height:11px;width:40%;margin-top:10px"></span></div>'; }

  function skeleton(msg) {
    var big = '', small = '';
    for (var i = 0; i < 4; i++) { big += skTile(true); small += skTile(false); }
    return '<div aria-busy="true"><div class="st-hero">' + big + '</div><div class="st-row">' + small + '</div>' +
      '<div class="g2 st-split"><div class="card st-card"><span class="skel" style="height:14px;width:30%"></span><span class="skel" style="display:block;height:220px;margin-top:18px"></span></div>' +
      '<div class="card st-card"><span class="skel" style="height:14px;width:40%"></span><span class="skel" style="display:block;height:220px;margin-top:18px"></span></div></div>' +
      '<p class="dim st-prog m" data-st-prog>' + esc(msg || 'Reading Solana devnet…') + '</p></div>';
  }

  function header(s, kind) {
    var snap = kind === 'snap';
    return '<div class="st-head"' + (s && !snap ? ' data-st-live' : '') + '><div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">' + (snap ? '<span class="badge">Snapshot</span>' : '<span class="badge live">Read from chain</span>') +
      '<span class="dim m" style="font-size:12.5px" data-st-state>' + (s ? (snap ? 'Snapshot from ' + new Date(s.at).toUTCString().slice(5, 22) + ' UTC · reading devnet live…' : 'Updated ' + new Date(s.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ' · ' + num(s.transactions) + ' transactions parsed') : '') + '</span>' +
      '</div><button class="chip" type="button" data-st-refresh>Refresh</button></div>';
  }

  function chartCard(s) {
    return '<div class="card st-card"><div class="st-ch"><div><b>Daily activity</b><div class="dim" style="font-size:13px">UTC days, swaps on the pm-AMM</div><div class="st-leg"><span><i class="u"></i>Users</span><span><i class="t"></i>Team and test, excluded from the totals</span></div></div>' +
      '<div class="seg" role="group" aria-label="Measure"><button type="button" class="on" aria-pressed="true" data-st-m="volume">Volume</button><button type="button" aria-pressed="false" data-st-m="trades">Trades</button></div></div>' +
      '<div class="st-plot" data-st-plot><svg data-st-svg role="img" aria-label="Daily volume bar chart"></svg><div class="st-tip m" data-st-tip hidden></div></div>' +
      '<div class="st-mini">' + (function () {
        var u = s.users, b = s.daily.filter(function (d) { return d.trades; }).sort(function (x, y) { return y.volume - x.volume; })[0];
        var cells = [['Busiest day', b ? usd(b.volume, 2) : '–', b ? new Date(b.day + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : 'no user trades yet'],
          ['Average trade', u.trades ? usd(u.volume / u.trades, 2) : '–', 'gross USDC leg'],
          ['Fee per trade', u.trades ? usd(u.fees / u.trades, 2) : '–', 'DAO + caller + treasury'],
          ['Markets traded', String(s.top.filter(function (m) { return m.trades; }).length), 'of ' + s.launched + ' launched']];
        return cells.map(function (c) { return '<div><span class="st-l">' + c[0] + '</span><b class="m">' + c[1] + '</b><span class="dim">' + c[2] + '</span></div>'; }).join('');
      })() + '</div>' +
      '<details class="st-tbl"><summary class="dim">Show as table</summary><div class="scroll"><table style="font-size:13px;min-width:320px"><thead><tr><th>Day</th><th class="r">User trades</th><th class="r">User volume</th><th class="r">Users</th><th class="r">Team trades</th><th class="r">Team volume</th></tr></thead><tbody>' +
      (s.daily.length ? s.daily.slice().reverse().map(function (d) { return '<tr><td class="m">' + d.day + '</td><td class="r m">' + d.trades + '</td><td class="r m">' + usd(d.volume, 2) + '</td><td class="r m">' + d.wallets + '</td><td class="r m dim">' + d.teamTrades + '</td><td class="r m dim">' + usd(d.teamVolume, 2) + '</td></tr>'; }).join('') : '<tr><td colspan="6" class="dim">No trades yet.</td></tr>') +
      '</tbody></table></div></details></div>';
  }

  function drawChart(el, s, measure) {
    var plot = el.querySelector('[data-st-plot]'), svg = el.querySelector('[data-st-svg]'), tip = el.querySelector('[data-st-tip]');
    if (!plot || !svg) return;
    var W = Math.max(280, plot.clientWidth), H = 240, P = { l: 46, r: 8, t: 12, b: 26 };
    // Continuous days: from the first trade (or 13 days ago, whichever is earlier) to today.
    var map = {}; s.daily.forEach(function (d) { map[d.day] = d; });
    var today = new Date(); today.setUTCHours(0, 0, 0, 0);
    var first = s.daily.length ? new Date(s.daily[0].day + 'T00:00:00Z') : today;
    var start = new Date(Math.min(first.getTime(), today.getTime() - 13 * 864e5));
    var days = [];
    for (var t = start.getTime(); t <= today.getTime(); t += 864e5) { var k = new Date(t).toISOString().slice(0, 10); days.push(map[k] || { day: k, trades: 0, volume: 0, wallets: 0, teamTrades: 0, teamVolume: 0 }); }
    var val = function (d) { return measure === 'trades' ? d.trades : d.volume; };
    var tval = function (d) { return measure === 'trades' ? d.teamTrades : d.teamVolume; };
    var max = Math.max.apply(null, days.map(function (d) { return val(d) + tval(d); }).concat([measure === 'trades' ? 4 : 10]));
    var step = Math.pow(10, Math.floor(Math.log10(max))), nice = Math.ceil(max / step) * step; if (nice / step > 6) step *= 2;
    var iw = W - P.l - P.r, ih = H - P.t - P.b, bw = iw / days.length, bar = Math.max(3, Math.min(28, bw - 4));
    var y = function (v) { return P.t + ih - (v / nice) * ih; };
    var g = '';
    for (var v = 0; v <= nice + 1e-9; v += step) g += '<line x1="' + P.l + '" x2="' + (W - P.r) + '" y1="' + y(v) + '" y2="' + y(v) + '" class="st-grid"/><text x="' + (P.l - 8) + '" y="' + (y(v) + 4) + '" text-anchor="end" class="st-ax">' + (measure === 'trades' ? v : (v >= 1000 ? '$' + (v / 1000) + 'k' : '$' + v)) + '</text>';
    var bars = '', hits = '';
    days.forEach(function (d, i) {
      // Stacked: users on the baseline, team and test on top, a 2px surface gap between them.
      var x = P.l + i * bw + (bw - bar) / 2, hu = Math.max(0, ih - (y(val(d)) - P.t)), ht = Math.max(0, ih - (y(tval(d)) - P.t)), base = P.t + ih;
      var seg = function (cls, y0, h, round) { if (h <= 0) return ''; var r = round ? Math.min(4, bar / 2, h) : 0; return '<path class="' + cls + '" d="M' + x + ' ' + y0 + 'V' + (y0 - h + r) + (r ? 'q0 -' + r + ' ' + r + ' -' + r + 'H' + (x + bar - r) + 'q' + r + ' 0 ' + r + ' ' + r : 'H' + (x + bar)) + 'V' + y0 + 'Z"/>'; };
      bars += seg('st-bar', base, hu, !ht) + seg('st-bar t', base - hu - (hu ? 2 : 0), ht - (hu ? 2 : 0), true);
      hits += '<rect data-i="' + i + '" x="' + (P.l + i * bw) + '" y="' + P.t + '" width="' + bw + '" height="' + ih + '" fill="transparent"/>';
    });
    var lab = function (i, anchor) { var d = new Date(days[i].day + 'T00:00:00Z'); return '<text x="' + (P.l + i * bw + bw / 2) + '" y="' + (H - 6) + '" text-anchor="' + anchor + '" class="st-ax">' + d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) + '</text>'; };
    var xl = lab(0, 'start') + lab(Math.floor(days.length / 2), 'middle') + lab(days.length - 1, 'end');
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H); svg.setAttribute('width', W); svg.setAttribute('height', H);
    svg.setAttribute('aria-label', 'Daily ' + (measure === 'trades' ? 'trades' : 'volume in USDC') + ', ' + days[0].day + ' to ' + days[days.length - 1].day);
    svg.innerHTML = g + '<line x1="' + P.l + '" x2="' + (W - P.r) + '" y1="' + (P.t + ih) + '" y2="' + (P.t + ih) + '" class="st-base"/>' + bars + xl + '<g data-st-hits>' + hits + '</g>';
    var show = function (e) {
      var r = e.target.closest && e.target.closest('rect[data-i]'); if (!r) return;
      var d = days[+r.dataset.i];
      Array.prototype.forEach.call(svg.querySelectorAll('rect[data-i]'), function (x) { x.setAttribute('fill', 'transparent'); });
      r.setAttribute('fill', 'var(--hov)');
      tip.innerHTML = '<b>' + new Date(d.day + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }) + '</b><span>Users: ' + usd(d.volume, 2) + ' · ' + d.trades + ' trade' + (d.trades === 1 ? '' : 's') + ' · ' + d.wallets + ' wallet' + (d.wallets === 1 ? '' : 's') + '</span><span class="dim">Team and test: ' + usd(d.teamVolume, 2) + ' · ' + d.teamTrades + ' trade' + (d.teamTrades === 1 ? '' : 's') + '</span>';
      tip.hidden = false;
      var cx = (+r.getAttribute('x') + bw / 2) * plot.clientWidth / W;
      tip.style.left = Math.max(4, Math.min(plot.clientWidth - tip.offsetWidth - 4, cx - tip.offsetWidth / 2)) + 'px';
    };
    var hide = function () { tip.hidden = true; Array.prototype.forEach.call(svg.querySelectorAll('rect[data-i]'), function (x) { x.setAttribute('fill', 'transparent'); }); };
    svg.onpointermove = show; svg.onpointerdown = show; svg.onpointerleave = hide;
  }

  function topCard(s) {
    var rows = s.top.filter(function (m) { return !m.test; }).slice(0, 8);
    if (!rows.length) rows = s.top.slice(0, 8);
    var anyUser = rows.some(function (m) { return m.trades; });
    return '<div class="card st-card"><div class="st-ch"><div><b>Top markets</b><div class="dim" style="font-size:13px">By user volume on the pm-AMM' + (anyUser ? '' : ', then team and test volume') + '</div></div><a class="chip" href="#live" style="text-decoration:none">All calls →</a></div>' +
      '<ol class="st-top">' + rows.map(function (m, i) {
        var pc = m.yes == null ? null : Math.round(m.yes * 100);
        var st = m.status === 'Open' ? '<span class="badge live">Open</span>' : '<span class="badge">' + esc(m.status) + '</span>';
        return '<li><span class="st-rk m">' + (i + 1) + '</span><div class="st-mt"><a class="st-mn" href="#market-c' + esc(m.id) + '">' + esc(m.title) + '</a>' +
          '<div class="st-mm">' + st + (pc != null && m.status === 'Open' ? '<span class="m dim">YES ' + pc + '¢</span>' : '') + '<span class="dim">' + m.trades + ' user trade' + (m.trades === 1 ? '' : 's') + (m.teamTrades ? ' · ' + m.teamTrades + ' team/test' : '') + '</span></div></div>' +
          '<div class="st-mv"><b class="m">' + usd(m.volume, 2) + '</b><span class="dim m">' + (m.teamVolume ? 'team ' + usd(m.teamVolume, 2) : usd(m.fees, 2) + ' fees') + '</span></div></li>';
      }).join('') + '</ol></div>';
  }

  function revenueCard(s) {
    var tAcc = s.treasuryAccounts[0];
    return '<div class="card st-card st-rev"><div class="st-ch"><div><span class="badge">Revenue model</span><h2 class="h3" style="margin-top:12px">How Mark makes money.</h2></div>' +
      '<div class="st-tre"><span class="st-l">Protocol treasury, live</span><b class="m">' + usd(s.treasuryBalance, 2) + '</b><span class="dim" style="font-size:12px">' + (tAcc ? ext(EX('address', tAcc), short(tAcc) + ' ↗') : ext(EX('address', s.treasury), 'PDA ' + short(s.treasury) + ' ↗')) + '</span></div></div>' +
      '<div class="st-flow" role="img" aria-label="Fee flow for a 100 dollar trade: 2 dollars fee, 1 dollar to the Predict DAO, 1 dollar to the call; 80 cents to the caller, 20 cents to the Mark treasury">' +
      '<div class="st-node"><span class="dim">Every $100 traded</span><b class="m">$2.00 fee</b><span class="dim">pm-AMM, 2% of the USDC leg</span></div><i aria-hidden="true"></i>' +
      '<div class="st-node"><span class="dim">Predict DAO</span><b class="m">$1.00</b><span class="dim">half, paid by the pm-AMM</span></div>' +
      '<div class="st-node"><span class="dim">The call (authority PDA)</span><b class="m">$1.00</b><span class="dim">half, split by claim_call_fees</span></div><i aria-hidden="true"></i>' +
      '<div class="st-node yes"><span class="dim">Caller</span><b class="m">$0.80</b><span class="dim">0.8% of volume</span></div>' +
      '<div class="st-node ice"><span class="dim">Mark treasury</span><b class="m">$0.20</b><span class="dim">0.2% of volume</span></div></div>' +
      '<div class="st-rows">' +
      '<div class="st-rr"><div><b>Protocol fee: 0.2% of volume</b><span class="dim">Live. Coded in <span class="m">split_call_fees</span>, paid on every claim into the treasury PDA. Accrued from users so far: <span class="m">' + usd(s.users.protocolAccrued, 2) + '</span>. Treasury balance on-chain, from all activity including team and test: <span class="m">' + usd(s.treasuryBalance, 2) + '</span>.</span></div><span class="badge live">Live</span></div>' +
      '<div class="st-rr"><div><b>Boosts</b><span class="dim">Callers pay to pin a call on the board and in share cards. Pure take rate, no balance-sheet risk.</span></div><span class="badge">Next</span></div>' +
      '<div class="st-rr"><div><b>Settlement as a service</b><span class="dim">Other pm-AMM front ends launch through Mark to get trustless Pyth, launchpad and judge settlement, and pay a per-market fee.</span></div><span class="badge">Next</span></div>' +
      '</div></div>';
  }

  function body(s) {
    var u = s.users, t = s.team;
    var pl = function (n, w) { return num(n) + ' ' + w + (n === 1 ? '' : 's'); };
    return '<div class="st-hero">' +
      tile('Unique users', num(u.wallets), pl(u.traders, 'trader') + ' · ' + pl(u.launched, 'call') + ' launched', true) +
      tile('Trades', num(u.trades), u.trades ? 'avg ' + usd(u.volume / u.trades, 2) + ' per trade' : 'swaps on the pm-AMM', true) +
      tile('Volume', usd(u.volume, 2), 'USDC through the pm-AMM', true, 'ice') +
      tile('pm-AMM fees generated', usd(u.fees, 2), '2% of every USDC leg', true, 'yes') +
      '</div>' +
      '<div class="st-team" role="note"><span class="st-tl">Team and test activity, excluded above</span><span class="m">' + pl(t.wallets, 'wallet') + '</span><span class="m">' + pl(t.trades, 'trade') + '</span><span class="m">' + usd(t.volume, 2) + ' volume</span><span class="m">' + usd(t.fees, 2) + ' fees</span><span class="m">' + pl(t.launched, 'market') + ' launched</span></div>' +
      (u.trades ? '' : '<div class="note st-empty"><b>No trades from outside the team yet.</b> <span class="muted">Every number above starts at the first wallet that isn\'t ours.</span> <a class="lk" href="#markets" style="color:var(--ice)">Make the first trade →</a></div>') +
      '<div class="st-row">' +
      tile('Caller fees earned', usd(u.callerFees, 2), '80% of the call\'s half, from users') +
      tile('Mark revenue earned', usd(u.protocolAccrued + t.protocolAccrued, 2), '0.2% of all volume. ' + usd(s.treasuryBalance, 2) + ' already in the treasury, the rest is paid in when callers claim their fees') +
      tile('Markets launched', num(s.launched), num(u.launched) + ' by users · ' + num(t.launched) + ' by the team') +
      tile('Settled · open', num(s.settled) + ' · ' + num(s.open), s.awaiting ? s.awaiting + ' awaiting a result' : 'none awaiting a result') +
      '</div>' +
      '<div class="st-split">' + chartCard(s) + topCard(s) + '</div>' +
      revenueCard(s) +
      '<details class="card st-card st-how"><summary><b>How these numbers are computed</b></summary><div class="prose dim" style="font-size:13.5px;margin-top:10px">' +
      '<p>Everything is read live from Solana devnet in your browser. No indexer, no backend, no sample data. Every <span class="m">Call</span> account of the Mark program ' + ext(EX('address', s.program), short(s.program) + ' ↗') + ' is loaded, then every transaction that touched its pm-AMM market ' + ext(EX('address', s.pmAmm), short(s.pmAmm) + ' ↗') + '.</p>' +
      '<p>Each pm-AMM <span class="m">swap</span> instruction is decoded from its data. Volume is the gross USDC leg: the amount in for buys, what left the market vault for sells. YES↔NO conversions count as trades with no volume. Fees apply the pm-AMM rule, 2% of the USDC leg, then the on-chain splits: half to the Predict DAO, half to the call, of which 80% to the caller and 20% to the treasury.</p>' +
      '<p>Users are the fee payers of transactions on these markets, plus callers, that are not on the team list. ' + s.teamWallets.length + ' wallets the Mark team controls (deploy, seed, judge, QA and test traffic) are listed in <span class="m">stats.js</span>; their activity is shown on its own line and excluded from every headline number. The same numbers are printed by <span class="m">scripts/traction.ts</span> in the repo. Cached for 60 seconds.</p></div></details>';
  }

  var gen = typeof WeakMap === 'function' ? new WeakMap() : null;
  function render(el, opts, force) {
    opts = opts || {};
    var token = {}; gen.set(el, token);
    var live = function () { return gen.get(el) === token && el.isConnected !== false; };
    var wire = function (s) {
      var b = el.querySelector('[data-st-refresh]'); if (b) b.onclick = function () { render(el, opts, true); };
      if (!s) return;
      var m = 'volume';
      Array.prototype.forEach.call(el.querySelectorAll('[data-st-m]'), function (x) {
        x.onclick = function () {
          m = x.dataset.stM;
          Array.prototype.forEach.call(el.querySelectorAll('[data-st-m]'), function (y) { var on = y === x; y.classList.toggle('on', on); y.setAttribute('aria-pressed', on); });
          drawChart(el, s, m);
        };
      });
      drawChart(el, s, m);
      if (root.ResizeObserver) { var plot = el.querySelector('[data-st-plot]'), w0 = plot.clientWidth; var ro = new ResizeObserver(function () { if (!live() || !plot.isConnected) { ro.disconnect(); return; } if (Math.abs(plot.clientWidth - w0) > 4) { w0 = plot.clientWidth; drawChart(el, s, m); } }); ro.observe(plot); }
    };
    el.innerHTML = header(null) + skeleton(); wire(null);
    var shown = null; // snapshot currently on screen, if any
    var snap = (force || cached() || !opts.snapshotUrl) ? Promise.resolve(null) : fetch(opts.snapshotUrl, { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
    snap = snap.then(function (sn) {
      if (!sn || !live() || el.querySelector('[data-st-live]')) return sn;
      shown = sn;
      el.innerHTML = header(sn, 'snap') + body(sn); wire(sn);
      return sn;
    });
    var o = Object.assign({}, opts, { onProgress: function (d, n) { if (!live()) return; var t = n ? 'Parsing transactions from devnet: ' + d + ' of ' + n : 'Reading Solana devnet…'; var p = el.querySelector('[data-st-prog]'); if (p) p.textContent = t; else if (shown) { var hd = el.querySelector('[data-st-state]'); if (hd) hd.textContent = 'Snapshot from ' + new Date(shown.at).toUTCString().slice(5, 22) + ' UTC · ' + t.charAt(0).toLowerCase() + t.slice(1); } } });
    return snap.then(function (sn) { if (sn && sn.txs) o.knownTxs = sn.txs; return load(o, force); }).then(function (s) {
      if (!live()) return;
      el.innerHTML = header(s) + body(s); wire(s);
      return s;
    }).catch(function (e) {
      if (!live()) return;
      if (shown) { var hd = el.querySelector('[data-st-state]'); if (hd) hd.innerHTML = 'Snapshot from ' + new Date(shown.at).toUTCString().slice(5, 22) + ' UTC · live read failed, press Refresh'; return; }
      el.innerHTML = header(null) + '<div class="note warn" role="alert"><b>Couldn’t read Solana devnet.</b> ' + esc(e && e.message ? e.message : String(e)) + '. The public RPC may be rate-limiting; press Refresh in a few seconds.</div>';
      wire(null);
    });
  }

  root.MarkStats = { TEAM: TEAM, collect: collect, load: load, render: render, _parseTx: parseTx, TREASURY: TREASURY };
})(typeof window !== 'undefined' ? window : globalThis);
