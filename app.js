// ============================================================
//  Sentinel HFT Surveillance – Dashboard Controller (v2)
// ============================================================

document.addEventListener('DOMContentLoaded', () => {
    const simulator = new MarketSimulator();
    const detectors = new SurveillanceDetectors();
    const auditor   = new Auditor();

    // ── DOM refs ──────────────────────────────────────────────
    const alertBar    = document.getElementById('alert-bar');
    const marketFeed  = document.getElementById('market-feed');
    const bookAsks    = document.getElementById('book-asks');
    const bookBids    = document.getElementById('book-bids');
    const spreadEl    = document.getElementById('book-spread');
    const symbolTabs  = document.querySelectorAll('.sym-tab');

    // Stats counters
    const statTicks   = document.getElementById('stat-ticks');
    const statSpoof   = document.getElementById('stat-spoof');
    const statLayer   = document.getElementById('stat-layer');
    const statWash    = document.getElementById('stat-wash');
    const statCross   = document.getElementById('stat-cross');

    // Sparkline canvas
    const sparkCanvas  = document.getElementById('price-sparkline');
    const sparkCtx     = sparkCanvas ? sparkCanvas.getContext('2d') : null;

    let activeSymbol   = 'AAPL';
    let isPaused       = false;
    let flashTimeout;
    let priceHistory   = {};          // symbol -> [price, ...]
    ASSETS.forEach(a => priceHistory[a.symbol] = [a.basePrice]);

    // ── Simulator → Detectors pipeline ───────────────────────
    simulator.subscribe(tick => {
        if (isPaused) return;
        detectors.processTick(tick);
        renderFeedItem(tick);
        if (tick.type === 'EXECUTE' && tick.symbol === activeSymbol) {
            priceHistory[tick.symbol].push(tick.price);
            if (priceHistory[tick.symbol].length > 80) priceHistory[tick.symbol].shift();
        }
    });

    detectors.subscribeAlerts(alert => {
        auditor.log(alert);
        flashAlertBar(alert);
        updateStats();
    });

    // ── Tick loop: 20 ticks/sec ───────────────────────────────
    const tickInterval = setInterval(() => {
        if (!isPaused) simulator.tick();
    }, 50);

    // ── UI render loop: 5 fps ─────────────────────────────────
    const renderInterval = setInterval(() => {
        if (!isPaused) {
            renderBook();
            drawSparkline();
            updateLivePrices();
        }
    }, 200);

    // ── Stats loop every second ───────────────────────────────
    const statsInterval = setInterval(updateStats, 1000);

    // ─── Order Book Renderer ──────────────────────────────────
    function renderBook() {
        const book = simulator.getConsolidatedBook(activeSymbol);
        const maxQty = Math.max(...book.asks.map(b => b.qty), ...book.bids.map(b => b.qty), 1);

        bookAsks.innerHTML = book.asks.slice().reverse().map(l => {
            const pct = (l.qty / maxQty * 100).toFixed(1);
            return `<div class="book-row ask-row" style="--bar-pct:${pct}%">
                        <span class="b-qty">${l.qty.toLocaleString()}</span>
                        <span class="b-price ask-price">${l.price.toFixed(2)}</span>
                    </div>`;
        }).join('');

        bookBids.innerHTML = book.bids.map(l => {
            const pct = (l.qty / maxQty * 100).toFixed(1);
            return `<div class="book-row bid-row" style="--bar-pct:${pct}%">
                        <span class="b-price bid-price">${l.price.toFixed(2)}</span>
                        <span class="b-qty">${l.qty.toLocaleString()}</span>
                    </div>`;
        }).join('');

        if (book.bids.length > 0 && book.asks.length > 0) {
            const spread = (book.asks[0].price - book.bids[0].price).toFixed(2);
            if (spreadEl) spreadEl.textContent = `NBBO SPREAD  $${spread}`;
        }
    }

    // ─── Market Feed Renderer ─────────────────────────────────
    function renderFeedItem(tick) {
        if (tick.symbol !== activeSymbol) return;
        const el  = document.createElement('div');
        const ts  = new Date(tick.timestamp).toISOString().split('T')[1].slice(0, -1);
        const exBadge = `<span class="ex-badge">${tick.exchange}</span>`;

        let cls = 'feed-item', content = '';
        switch (tick.type) {
            case 'ADD':
                cls    += tick.side === 'BID' ? ' feed-bid' : ' feed-ask';
                content = `${exBadge}<span class="ft">${ts}</span> <b>ADD</b> ${tick.side} <em>${tick.qty.toLocaleString()}</em> @ ${tick.price}`;
                break;
            case 'CANCEL':
                cls    += ' feed-cancel';
                content = `${exBadge}<span class="ft">${ts}</span> <b class="warn">CXL</b> ${tick.side} ${tick.qty.toLocaleString()} @ ${tick.price}`;
                break;
            case 'EXECUTE':
                cls    += ' feed-exec';
                content = `${exBadge}<span class="ft">${ts}</span> <b class="exec">EXEC</b> ${tick.qty.toLocaleString()} @ <b>${tick.price}</b>`;
                break;
        }
        el.className   = cls;
        el.innerHTML   = content;
        marketFeed.prepend(el);
        if (marketFeed.children.length > 80) marketFeed.removeChild(marketFeed.lastChild);
    }

    // ─── Price Sparkline ──────────────────────────────────────
    function drawSparkline() {
        if (!sparkCtx) return;
        const data = priceHistory[activeSymbol];
        if (data.length < 2) return;

        const W = sparkCanvas.width  = sparkCanvas.offsetWidth;
        const H = sparkCanvas.height = sparkCanvas.offsetHeight;
        sparkCtx.clearRect(0, 0, W, H);

        const min = Math.min(...data) * 0.9999;
        const max = Math.max(...data) * 1.0001;
        const range = max - min || 1;

        const xStep = W / (data.length - 1);
        const pts   = data.map((p, i) => ({ x: i * xStep, y: H - ((p - min) / range * H * 0.85) - H * 0.05 }));

        // Gradient fill
        const grad = sparkCtx.createLinearGradient(0, 0, 0, H);
        grad.addColorStop(0, 'rgba(102, 252, 241, 0.4)');
        grad.addColorStop(1, 'rgba(102, 252, 241, 0)');

        sparkCtx.beginPath();
        pts.forEach((p, i) => i === 0 ? sparkCtx.moveTo(p.x, p.y) : sparkCtx.lineTo(p.x, p.y));
        sparkCtx.lineTo(pts.at(-1).x, H);
        sparkCtx.lineTo(0, H);
        sparkCtx.closePath();
        sparkCtx.fillStyle = grad;
        sparkCtx.fill();

        // Line
        sparkCtx.beginPath();
        pts.forEach((p, i) => i === 0 ? sparkCtx.moveTo(p.x, p.y) : sparkCtx.lineTo(p.x, p.y));
        sparkCtx.strokeStyle = '#66fcf1';
        sparkCtx.lineWidth   = 1.5;
        sparkCtx.stroke();

        // Current price label
        const last = pts.at(-1);
        sparkCtx.fillStyle = '#66fcf1';
        sparkCtx.font      = '11px monospace';
        sparkCtx.fillText(`$${data.at(-1).toFixed(2)}`, last.x - 55, last.y - 6);
    }

    // ─── Alert Bar ────────────────────────────────────────────
    function flashAlertBar(alert) {
        const icon = {
            'SPOOFING_DETECTED'       : '🎭',
            'LAYERING_DETECTED'       : '📚',
            'WASH_TRADE_DETECTED'     : '🔄',
            'CROSS_EXCHANGE_SPOOFING' : '🌐',
        }[alert.type] || '⚠️';

        alertBar.textContent = `${icon} ALERT [${alert.severity}]: ${alert.type.replace(/_/g, ' ')} — ${alert.symbol} on ${alert.exchange} — Entity: ${alert.traderId}`;
        alertBar.classList.add('flash-danger');
        clearTimeout(flashTimeout);
        flashTimeout = setTimeout(() => {
            alertBar.classList.remove('flash-danger');
            alertBar.textContent = '◉ STATUS: SENTINEL ACTIVELY MONITORING CONSOLIDATED MARKET DATA...';
        }, 4000);
    }

    // ─── Stats panel ─────────────────────────────────────────
    function updateStats() {
        const s = detectors.getStats();
        if (statTicks)  statTicks.textContent  = s.totalTicks.toLocaleString();
        if (statSpoof)  statSpoof.textContent  = s.spoofingAlerts;
        if (statLayer)  statLayer.textContent  = s.layeringAlerts;
        if (statWash)   statWash.textContent   = s.washAlerts;
        if (statCross)  statCross.textContent  = s.crossExAlerts;
    }

    function updateLivePrices() {
        ASSETS.forEach(a => {
            const el = document.getElementById(`price-${a.symbol}`);
            if (el) el.textContent = `$${simulator.prices[a.symbol].toFixed(2)}`;
        });
    }

    // ─── Symbol Tab Switching ─────────────────────────────────
    symbolTabs.forEach(tab => {
        tab.addEventListener('click', () => {
            symbolTabs.forEach(t => t.classList.remove('active'));
            tab.classList.add('active');
            activeSymbol = tab.dataset.symbol;
            bookAsks.innerHTML = '';
            bookBids.innerHTML = '';
            marketFeed.innerHTML = '';
            renderBook();
        });
    });

    // ─── Control Buttons ──────────────────────────────────────
    document.getElementById('btn-spoof').addEventListener('click', () => simulator.injectSpoofing());
    document.getElementById('btn-layer').addEventListener('click', () => simulator.injectLayering());
    document.getElementById('btn-wash').addEventListener('click', () => simulator.injectWashTrade());
    document.getElementById('btn-cross').addEventListener('click', () => simulator.injectCrossExchangeSpoofing());
    document.getElementById('btn-export').addEventListener('click', () => auditor.exportJSON());
    document.getElementById('btn-verify').addEventListener('click', () => {
        const ok = auditor.verifyChain();
        alert(ok ? '✅ Audit chain is INTACT — no tampering detected.' : '❌ CHAIN BREACH — audit log has been tampered with!');
    });
    document.getElementById('btn-pause').addEventListener('click', (e) => {
        isPaused = !isPaused;
        e.target.textContent = isPaused ? '▶ Resume' : '⏸ Pause';
        e.target.classList.toggle('active-pause', isPaused);
    });

    // ─── Initial render ───────────────────────────────────────
    renderBook();
    updateStats();
});
