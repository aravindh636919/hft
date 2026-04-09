// ============================================================
//  Sentinel HFT Surveillance – Market Data Generator (v2)
//  Simulates Level-3 tick data across 3 exchanges & 4 assets
// ============================================================

const EXCHANGES = ['NYSE', 'NASDAQ', 'CBOE'];
const ASSETS = [
    { symbol: 'AAPL', basePrice: 182.50, assetClass: 'Equity' },
    { symbol: 'TSLA', basePrice: 248.00, assetClass: 'Equity' },
    { symbol: 'SPY',  basePrice: 524.10, assetClass: 'ETF'    },
    { symbol: 'BTC',  basePrice: 68250,  assetClass: 'Crypto' },
];

class MarketSimulator {
    constructor() {
        // Per-symbol order books on each exchange
        this.books = {};     // books[symbol][exchange] = { bids: Map, asks: Map }
        this.prices = {};    // prices[symbol] = currentMidPrice
        this.orderCounter = 100000;
        this.listeners = [];

        ASSETS.forEach(a => {
            this.prices[a.symbol] = a.basePrice;
            this.books[a.symbol] = {};
            EXCHANGES.forEach(ex => {
                this.books[a.symbol][ex] = { bids: new Map(), asks: new Map() };
            });
        });

        // Seed initial books
        this._seedBooks();
    }

    _seedBooks() {
        ASSETS.forEach(a => {
            EXCHANGES.forEach(ex => {
                const px = this.prices[a.symbol];
                for (let i = 1; i <= 8; i++) {
                    this._addOrderRaw(a.symbol, ex, 'BID', px - i * 0.10, (100 + i * 30), 'MM_SEED');
                    this._addOrderRaw(a.symbol, ex, 'ASK', px + i * 0.10, (100 + i * 30), 'MM_SEED');
                }
            });
        });
    }

    subscribe(callback) { this.listeners.push(callback); }

    emit(tick) {
        tick.timestamp = Date.now();
        tick.seqNo = ++this.orderCounter;
        this.listeners.forEach(cb => cb(tick));
    }

    _addOrderRaw(symbol, exchange, side, price, qty, traderId) {
        price = parseFloat(price.toFixed(2));
        if (price <= 0) return null;
        const order = {
            id: `ORD_${this.orderCounter++}`,
            symbol, exchange, side,
            price, qty, traderId
        };
        const book = this.books[symbol][exchange];
        const map = side === 'BID' ? book.bids : book.asks;
        if (!map.has(price)) map.set(price, []);
        map.get(price).push(order);
        return order;
    }

    addOrder(symbol, exchange, side, price, qty, traderId) {
        const order = this._addOrderRaw(symbol, exchange, side, price, qty, traderId);
        if (order) this.emit({ type: 'ADD', ...order });
        return order;
    }

    cancelOrder(order) {
        if (!order) return;
        const book = this.books[order.symbol][order.exchange];
        const map  = order.side === 'BID' ? book.bids : book.asks;
        if (!map.has(order.price)) return;
        const level = map.get(order.price);
        const idx   = level.findIndex(o => o.id === order.id);
        if (idx !== -1) {
            level.splice(idx, 1);
            if (level.length === 0) map.delete(order.price);
            this.emit({ type: 'CANCEL', ...order });
        }
    }

    executeOrder(orderId, symbol, exchange, price, qty, side, buyerId, sellerId) {
        this.emit({
            type: 'EXECUTE',
            id: orderId, symbol, exchange,
            price, qty, side, buyerId, sellerId
        });
    }

    getConsolidatedBook(symbol) {
        const allBids = new Map();
        const allAsks = new Map();

        EXCHANGES.forEach(ex => {
            const book = this.books[symbol][ex];
            book.bids.forEach((orders, px) => {
                const qty = orders.reduce((s, o) => s + o.qty, 0);
                allBids.set(px, (allBids.get(px) || 0) + qty);
            });
            book.asks.forEach((orders, px) => {
                const qty = orders.reduce((s, o) => s + o.qty, 0);
                allAsks.set(px, (allAsks.get(px) || 0) + qty);
            });
        });

        const sortedBids = Array.from(allBids.entries()).sort((a, b) => b[0] - a[0]).slice(0, 10);
        const sortedAsks = Array.from(allAsks.entries()).sort((a, b) => a[0] - b[0]).slice(0, 10);

        return {
            bids: sortedBids.map(([price, qty]) => ({ price, qty })),
            asks: sortedAsks.map(([price, qty]) => ({ price, qty }))
        };
    }

    // ─── Normal Random Market Tick ───────────────────────────
    tick() {
        const asset    = ASSETS[Math.floor(Math.random() * ASSETS.length)];
        const exchange = EXCHANGES[Math.floor(Math.random() * EXCHANGES.length)];
        const px       = this.prices[asset.symbol];
        const side     = Math.random() > 0.5 ? 'BID' : 'ASK';
        const action   = Math.random();
        const priceOff = (Math.floor(Math.random() * 5) + 1) * 0.10;
        const traderId = `RETAIL_${Math.floor(Math.random() * 200)}`;

        if (action < 0.55) {
            // ADD order
            const price = side === 'BID' ? px - priceOff : px + priceOff;
            this.addOrder(asset.symbol, exchange, side, price, Math.floor(Math.random() * 80) + 10, traderId);
        } else if (action < 0.78) {
            // CANCEL random order
            const book  = this.books[asset.symbol][exchange];
            const map   = side === 'BID' ? book.bids : book.asks;
            const prices = Array.from(map.keys());
            if (prices.length > 0) {
                const rp     = prices[Math.floor(Math.random() * prices.length)];
                const orders = map.get(rp);
                if (orders && orders.length > 0) this.cancelOrder(orders[0]);
            }
        } else {
            // EXECUTE near spread
            const tradePrice = parseFloat((px + (side === 'BID' ? -0.05 : 0.05)).toFixed(2));
            const qty        = Math.floor(Math.random() * 60) + 5;
            this.executeOrder('EXEC_' + Date.now(), asset.symbol, exchange, tradePrice, qty, side, 'TRADER_A', 'TRADER_B');
            // Micro price drift
            if (Math.random() > 0.7) {
                this.prices[asset.symbol] = parseFloat((px + (side === 'BID' ? -0.05 : 0.05)).toFixed(2));
            }
        }
    }

    // ─── Manipulation Injectors ───────────────────────────────

    injectSpoofing() {
        const asset    = ASSETS[Math.floor(Math.random() * ASSETS.length)];
        const exchange = EXCHANGES[Math.floor(Math.random() * EXCHANGES.length)];
        const spooferId = 'MALICIOUS_TRADER_1';
        const px = this.prices[asset.symbol];

        // 1. Place a huge fake ASK to create downward pressure
        const fakeAsk = this.addOrder(asset.symbol, exchange, 'ASK', px + 0.5, 8000, spooferId);

        // 2. After 250ms execute small BID on opposite side, then cancel huge ASK
        setTimeout(() => {
            this.executeOrder('EXEC_SPF_' + Date.now(), asset.symbol, exchange, px - 0.05, 150, 'BID', spooferId, 'VICTIM');
            setTimeout(() => {
                this.cancelOrder(fakeAsk);
            }, 200);
        }, 400);
    }

    injectLayering() {
        const asset     = ASSETS[Math.floor(Math.random() * ASSETS.length)];
        const exchange  = EXCHANGES[Math.floor(Math.random() * EXCHANGES.length)];
        const layererId = 'MALICIOUS_TRADER_2';
        const px = this.prices[asset.symbol];

        // 1. Place 5 layered BID orders at descending prices
        const layers = [];
        for (let i = 1; i <= 5; i++) {
            layers.push(this.addOrder(asset.symbol, exchange, 'BID', px - i * 0.15, 1200, layererId));
        }

        // 2. Execute ASK opposite (benefiting from false impression), then cancel layers
        setTimeout(() => {
            this.executeOrder('EXEC_LYR_' + Date.now(), asset.symbol, exchange, px + 0.05, 300, 'ASK', 'VICTIM', layererId);
            setTimeout(() => {
                layers.forEach(o => this.cancelOrder(o));
            }, 250);
        }, 600);
    }

    injectWashTrade() {
        const asset    = ASSETS[Math.floor(Math.random() * ASSETS.length)];
        // Cross-exchange wash trade
        const ex1 = EXCHANGES[0], ex2 = EXCHANGES[1];
        const colluder1 = 'EVASIVE_FUND_A';
        const colluder2 = 'EVASIVE_FUND_B';
        const px = this.prices[asset.symbol];
        const price = parseFloat((px + 0.30).toFixed(2));

        this.addOrder(asset.symbol, ex1, 'BID', price, 800, colluder1);
        this.addOrder(asset.symbol, ex2, 'ASK', price, 800, colluder2);

        setTimeout(() => {
            this.executeOrder('EXEC_WASH_' + Date.now(), asset.symbol, ex1, price, 800, 'BID', colluder1, colluder2);
        }, 120);
    }

    injectCrossExchangeSpoofing() {
        // Advanced: Spoof on NYSE to move price, execute on NASDAQ
        const asset    = ASSETS[0];
        const spooferId = 'ADVANCED_ENTITY_X';
        const px = this.prices[asset.symbol];

        // Flood ASK on NYSE (fake pressure)
        const fakeOrders = [];
        for (let i = 0; i < 3; i++) {
            fakeOrders.push(this.addOrder(asset.symbol, 'NYSE', 'ASK', px + 0.2 + i * 0.1, 3000, spooferId));
        }

        // Execute BID on NASDAQ (benefiting from artificially lower px)
        setTimeout(() => {
            this.executeOrder('EXEC_CX_' + Date.now(), asset.symbol, 'NASDAQ', px - 0.1, 400, 'BID', spooferId, 'VICTIM');
            setTimeout(() => fakeOrders.forEach(o => this.cancelOrder(o)), 300);
        }, 500);
    }
}
