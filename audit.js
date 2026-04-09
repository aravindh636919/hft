// ============================================================
//  Sentinel HFT Surveillance – Immutable Audit Chain (v2)
//  SHA-256 blockchain-style tamper-evident log
// ============================================================

async function sha256(message) {
    if (window.crypto && window.crypto.subtle) {
        const msgBuffer  = new TextEncoder().encode(message);
        const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
        const hashArray  = Array.from(new Uint8Array(hashBuffer));
        return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    }
    // Fallback for non-secure contexts (file://)
    let hash = 5381;
    for (let i = 0; i < message.length; i++) {
        hash = ((hash << 5) + hash) + message.charCodeAt(i);
        hash = hash & hash;
    }
    return 'sha256_sim_' + Math.abs(hash).toString(16).padStart(52, '0');
}

class Auditor {
    constructor() {
        this.logContainer  = document.getElementById('audit-log');
        this.chain         = [];         // Immutable audit chain
        this.previousHash  = '0'.repeat(64);
        this.alertCount    = 0;
        this.exportHistory = [];
    }

    async log(alert) {
        const timestamp   = new Date().toISOString();
        const blockIndex  = this.chain.length;

        const blockData = JSON.stringify({
            index    : blockIndex,
            prev     : this.previousHash,
            timestamp,
            type     : alert.type,
            severity : alert.severity,
            traderId : alert.traderId,
            symbol   : alert.symbol   || 'N/A',
            exchange : alert.exchange || 'N/A',
            details  : alert.details,
            evidenceIds: alert.evidenceIds,
        });

        const currentHash = await sha256(blockData);
        const block = {
            index    : blockIndex,
            timestamp,
            hash     : currentHash,
            prevHash : this.previousHash,
            alert,
        };

        this.previousHash = currentHash;
        this.chain.push(block);
        this.alertCount++;

        // Update counter badge
        const badge = document.getElementById('alert-count-badge');
        if (badge) badge.textContent = this.alertCount;

        this._renderBlock(block);
        return block;
    }

    _renderBlock(block) {
        const alert = block.alert;
        const severityClass = alert.severity === 'CRITICAL' ? 'sev-critical' :
                              alert.severity === 'HIGH'     ? 'sev-high'     : 'sev-medium';
        const typeIcon = {
            'SPOOFING_DETECTED'         : '🎭',
            'LAYERING_DETECTED'         : '📚',
            'WASH_TRADE_DETECTED'       : '🔄',
            'CROSS_EXCHANGE_SPOOFING'   : '🌐',
        }[alert.type] || '⚠️';

        const el = document.createElement('div');
        el.className = `audit-item ${severityClass}`;
        el.setAttribute('data-block-index', block.index);
        el.innerHTML = `
            <div class="audit-header">
                <span class="audit-type">${typeIcon} ${alert.type.replace(/_/g, ' ')}</span>
                <span class="audit-sev ${severityClass}">${alert.severity}</span>
            </div>
            <div class="audit-meta">
                <span>🏛 ${alert.exchange || 'N/A'}</span>
                <span>📈 ${alert.symbol || 'N/A'}</span>
                <span>⚡ Risk: <b>${alert.riskScore || '??'}%</b></span>
            </div>
            <div class="audit-trader">Entity: <b>${alert.traderId}</b></div>
            <div class="audit-detail">${alert.details}</div>
            ${alert.marketImpact ? `<div class="audit-impact">💥 ${alert.marketImpact}</div>` : ''}
            <div class="audit-evidence">Evidence IDs: ${(alert.evidenceIds || []).join(' | ')}</div>
            <div class="audit-chain">
                <span class="chain-label">Block #${block.index}</span>
                <span class="chain-hash" title="${block.hash}">▸ ${block.hash.substring(0, 20)}…</span>
                <span class="chain-prev" title="${block.prevHash}">prev: ${block.prevHash.substring(0, 12)}…</span>
            </div>
            <div class="audit-timestamp">${block.timestamp}</div>
        `;
        this.logContainer.prepend(el);

        // Limit DOM nodes
        while (this.logContainer.children.length > 40) {
            this.logContainer.removeChild(this.logContainer.lastChild);
        }
    }

    exportJSON() {
        const data = JSON.stringify(this.chain, null, 2);
        const blob = new Blob([data], { type: 'application/json' });
        const url  = URL.createObjectURL(blob);
        const a    = document.createElement('a');
        a.href     = url;
        a.download = `sentinel_audit_${Date.now()}.json`;
        a.click();
        URL.revokeObjectURL(url);
    }

    verifyChain() {
        // Returns true if chain is intact
        for (let i = 1; i < this.chain.length; i++) {
            if (this.chain[i].prevHash !== this.chain[i - 1].hash) return false;
        }
        return true;
    }
}
