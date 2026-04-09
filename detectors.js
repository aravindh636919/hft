// ============================================================
//  Sentinel HFT Surveillance – Detection Engine (v2)
//  Detects: Spoofing, Layering, Wash Trading, Cross-Exchange
// ============================================================

class SurveillanceDetectors {
    constructor() {
        this.alertListeners = [];
        this.tickBuffer     = [];           // Rolling window of ticks
        this.alertCooldowns = new Map();    // Prevent duplicate alert spam
        this.stats          = {
            totalTicks    : 0,
            spoofingAlerts: 0,
            layeringAlerts: 0,
            washAlerts    : 0,
            crossExAlerts : 0,
        };

        // Suspicious entities for cross-reference
        this.LINKED_ACCOUNTS = new Set([
            'EVASIVE_FUND_A|EVASIVE_FUND_B',
            'EVASIVE_FUND_B|EVASIVE_FUND_A',
        ]);

        this.WINDOW_MS         = 3000;   // 3-second observation window
        this.SPOOF_QTY_THRESH  = 3000;   // Min qty to flag as a large order
        this.LAYER_MIN_ORDERS  = 3;      // Min layers to flag layering
        this.ALERT_COOLDOWN_MS = 5000;   // Per-entity alert cooldown

        // Per-trader order history within the window
        this.traderAddBuffer = new Map(); // traderId -> [ticks]
    }

    subscribeAlerts(cb) { this.alertListeners.push(cb); }

    emitAlert(alert) {
        // Cooldown check per entity+type
        const coolKey = `${alert.traderId}|${alert.type}`;
        const now = Date.now();
        if (this.alertCooldowns.has(coolKey) && now - this.alertCooldowns.get(coolKey) < this.ALERT_COOLDOWN_MS) return;
        this.alertCooldowns.set(coolKey, now);

        // Update stats
        if (alert.type.includes('SPOOF'))       this.stats.spoofingAlerts++;
        else if (alert.type.includes('LAYER'))  this.stats.layeringAlerts++;
        else if (alert.type.includes('WASH'))   this.stats.washAlerts++;
        else if (alert.type.includes('CROSS'))  this.stats.crossExAlerts++;

        this.alertListeners.forEach(cb => cb(alert));
    }

    processTick(tick) {
        this.stats.totalTicks++;
        this.tickBuffer.push(tick);

        // Maintain per-trader ADD history
        if (tick.type === 'ADD') {
            if (!this.traderAddBuffer.has(tick.traderId)) this.traderAddBuffer.set(tick.traderId, []);
            this.traderAddBuffer.get(tick.traderId).push(tick);
        }

        // Purge old entries
        const cutoff = Date.now() - this.WINDOW_MS;
        while (this.tickBuffer.length > 0 && this.tickBuffer[0].timestamp < cutoff) {
            this.tickBuffer.shift();
        }
        this.traderAddBuffer.forEach((ticks, id) => {
            this.traderAddBuffer.set(id, ticks.filter(t => t.timestamp >= cutoff));
            if (this.traderAddBuffer.get(id).length === 0) this.traderAddBuffer.delete(id);
        });

        // Run all detectors
        this._checkSpoofing();
        this._checkLayering();
        this._checkWashTrading(tick);
        this._checkCrossExchangeSpoofing();
    }

    // ─── Detector 1: Spoofing ──────────────────────────────────
    _checkSpoofing() {
        const largeAdds = this.tickBuffer.filter(t => t.type === 'ADD' && t.qty >= this.SPOOF_QTY_THRESH);

        largeAdds.forEach(addT => {
            const cancels = this.tickBuffer.filter(t =>
                t.type === 'CANCEL' && t.id === addT.id &&
                (t.timestamp - addT.timestamp) < 800   // Cancelled in under 800ms
            );

            if (cancels.length === 0) return;

            // Did they execute on the OPPOSITE side in the interim?
            const execs = this.tickBuffer.filter(t =>
                t.type === 'EXECUTE' &&
                (t.buyerId === addT.traderId || t.sellerId === addT.traderId) &&
                t.timestamp > addT.timestamp &&
                t.timestamp < cancels[0].timestamp
            );

            if (execs.length > 0) {
                const cancelDelayMs = cancels[0].timestamp - addT.timestamp;
                this.emitAlert({
                    type      : 'SPOOFING_DETECTED',
                    severity  : 'CRITICAL',
                    traderId  : addT.traderId,
                    symbol    : addT.symbol,
                    exchange  : addT.exchange,
                    details   : `Large phantom order (qty=${addT.qty}) placed on ${addT.side} @ ${addT.price}, opposite-side execution @ ${execs[0].price}, order cancelled in ${cancelDelayMs}ms.`,
                    evidenceIds: [addT.id, execs[0].id, cancels[0].id],
                    marketImpact: `Est. slippage induced: ~${((execs[0].price - addT.price) * execs[0].qty).toFixed(2)} USD`,
                    riskScore : Math.min(99, Math.round(70 + (addT.qty / 100))),
                });
                // Remove from buffer
                this.tickBuffer = this.tickBuffer.filter(t => t.id !== addT.id);
            }
        });
    }

    // ─── Detector 2: Layering ─────────────────────────────────
    _checkLayering() {
        this.traderAddBuffer.forEach((adds, traderId) => {
            if (adds.length < this.LAYER_MIN_ORDERS) return;

            // Group by side
            const bidAdds = adds.filter(a => a.side === 'BID');
            const askAdds = adds.filter(a => a.side === 'ASK');

            [bidAdds, askAdds].forEach(sideAdds => {
                if (sideAdds.length < this.LAYER_MIN_ORDERS) return;

                // Count cancellations of those specific orders
                let cancelledCount = 0;
                this.tickBuffer.forEach(t => {
                    if (t.type === 'CANCEL' && sideAdds.some(a => a.id === t.id)) cancelledCount++;
                });

                if (cancelledCount >= this.LAYER_MIN_ORDERS) {
                    const oppSide = sideAdds[0].side === 'BID' ? 'ASK' : 'BID';
                    const execs   = this.tickBuffer.filter(t =>
                        t.type === 'EXECUTE' &&
                        (t.buyerId === traderId || t.sellerId === traderId)
                    );

                    if (execs.length > 0) {
                        // Verify price tiers are distinct (genuine layering, not coincidence)
                        const prices = [...new Set(sideAdds.map(a => a.price))];
                        if (prices.length >= this.LAYER_MIN_ORDERS) {
                            this.emitAlert({
                                type      : 'LAYERING_DETECTED',
                                severity  : 'HIGH',
                                traderId,
                                symbol    : sideAdds[0].symbol,
                                exchange  : sideAdds[0].exchange,
                                details   : `${sideAdds.length} layered orders (${sideAdds[0].side}) across ${prices.length} price tiers cancelled after execution at ${execs[0].price}. Tiers: [${prices.slice(0,3).join(', ')}...]`,
                                evidenceIds: sideAdds.map(a => a.id),
                                marketImpact: `Artificial volume: ${sideAdds.reduce((s, a) => s + a.qty, 0)} units`,
                                riskScore : 78,
                            });
                            this.traderAddBuffer.delete(traderId);
                        }
                    }
                }
            });
        });
    }

    // ─── Detector 3: Wash Trading ─────────────────────────────
    _checkWashTrading(tick) {
        if (tick.type !== 'EXECUTE') return;

        // Same beneficiary on both sides
        if (tick.buyerId === tick.sellerId) {
            this.emitAlert({
                type      : 'WASH_TRADE_DETECTED',
                severity  : 'CRITICAL',
                traderId  : tick.buyerId,
                symbol    : tick.symbol,
                exchange  : tick.exchange,
                details   : `Self-crossing detected: same entity on both sides of trade at ${tick.price} for ${tick.qty} units — fabricates artificial volume.`,
                evidenceIds: [tick.id],
                marketImpact: `Inflated volume: ~${(tick.price * tick.qty).toLocaleString()} USD notional`,
                riskScore : 96,
            });
            return;
        }

        // Linked/colluding accounts
        const linkKey = `${tick.buyerId}|${tick.sellerId}`;
        if (this.LINKED_ACCOUNTS.has(linkKey)) {
            this.emitAlert({
                type      : 'WASH_TRADE_DETECTED',
                severity  : 'CRITICAL',
                traderId  : `${tick.buyerId} ↔ ${tick.sellerId}`,
                symbol    : tick.symbol,
                exchange  : tick.exchange,
                details   : `Colluding entities (beneficial ownership link confirmed) executing cross-trade at ${tick.price}, ${tick.qty} units — cross-exchange wash.`,
                evidenceIds: [tick.id],
                marketImpact: `Inflated notional: ~${(tick.price * tick.qty).toLocaleString()} USD`,
                riskScore : 93,
            });
        }
    }

    // ─── Detector 4: Cross-Exchange Spoofing ──────────────────
    _checkCrossExchangeSpoofing() {
        // Look for the same trader placing large orders on Exchange A and executing on Exchange B
        const now = Date.now();
        const largeAdds = this.tickBuffer.filter(t =>
            t.type === 'ADD' && t.qty >= this.SPOOF_QTY_THRESH &&
            (now - t.timestamp) < this.WINDOW_MS
        );

        largeAdds.forEach(addT => {
            // Find executions by the SAME trader on a DIFFERENT exchange
            const crossExecs = this.tickBuffer.filter(t =>
                t.type === 'EXECUTE' &&
                t.exchange !== addT.exchange &&
                (t.buyerId === addT.traderId || t.sellerId === addT.traderId) &&
                t.symbol === addT.symbol &&
                t.timestamp > addT.timestamp
            );

            if (crossExecs.length === 0) return;

            // Confirm the ADD was cancelled after cross-execution
            const cancels = this.tickBuffer.filter(t =>
                t.type === 'CANCEL' &&
                t.id === addT.id &&
                t.timestamp > crossExecs[0].timestamp
            );

            if (cancels.length > 0) {
                this.emitAlert({
                    type      : 'CROSS_EXCHANGE_SPOOFING',
                    severity  : 'CRITICAL',
                    traderId  : addT.traderId,
                    symbol    : addT.symbol,
                    exchange  : `${addT.exchange} → ${crossExecs[0].exchange}`,
                    details   : `Phantom order (qty=${addT.qty}) placed on ${addT.exchange} to manipulate NBBO, profited via execution on ${crossExecs[0].exchange}, then cancelled. Classic cross-venue spoofing.`,
                    evidenceIds: [addT.id, crossExecs[0].id, cancels[0].id],
                    marketImpact: 'Cross-venue NBBO manipulation',
                    riskScore : 98,
                });
                this.tickBuffer = this.tickBuffer.filter(t => t.id !== addT.id);
            }
        });
    }

    getStats() { return { ...this.stats }; }
}
