const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const db = require('./database');

const app = express();
app.use(cors());
app.use(express.json());

// Payout Multiplier Matrix (Hits vs Numbers Selected)
const PAYOUT_MATRIX = {
    10: { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 2, 6: 10, 7: 50, 8: 200, 9: 1000, 10: 10000 }
};

// ==========================================
// 1. KENO GAME ENGINE CONTROLLER
// ==========================================
app.post('/api/play', (req, { status }) => {
    const { phone, chosenNumbers, betAmount } = req.body;

    if (!chosenNumbers || chosenNumbers.length !== 10 || betAmount <= 0) {
        return status(400).json({ error: "Invalid selections or betting amount" });
    }

    db.get("SELECT balance FROM users WHERE phone = ?", [phone], (err, user) => {
        if (!user || user.balance < betAmount) {
            return status(400).json({ error: "Insufficient wallet balance" });
        }

        // Generate 20 unique winning numbers out of 1-80 sequentially via CSPRNG
        const pool = Array.from({ length: 80 }, (_, i) => i + 1);
        const drawnNumbers = [];
        while (drawnNumbers.length < 20) {
            const index = crypto.randomInt(0, pool.length);
            drawnNumbers.push(pool.splice(index, 1)[0]);
        }

        // Evaluate matching intersections
        const hits = chosenNumbers.filter(n => drawnNumbers.includes(n));
        const hitCount = hits.length;
        const multiplier = PAYOUT_MATRIX[10][hitCount] || 0;
        const payout = betAmount * multiplier;
        const netBalanceChange = payout - betAmount;

        // Atomically update user balance and record transactional game data
        db.serialize(() => {
            db.run("UPDATE users SET balance = balance + ? WHERE phone = ?", [netBalanceChange, phone]);
            db.run("INSERT INTO bets (phone, chosen_numbers, drawn_numbers, bet_amount, payout) VALUES (?, ?, ?, ?, ?)",
                [phone, JSON.stringify(chosenNumbers), JSON.stringify(drawnNumbers), betAmount, payout]);
            
            db.get("SELECT balance FROM users WHERE phone = ?", [phone], (err, updatedUser) => {
                return status(200).json({
                    drawnNumbers,
                    hitCount,
                    payout,
                    newBalance: updatedUser.balance
                });
            });
        });
    });
});

// ==========================================
// 2. TELEBIRR & CBE PAYMENT SYSTEM CONTROLLERS
// ==========================================

// Simulated Merchant Environment Credentials
const TELEBIRR_APP_KEY = "mock_telebirr_key_abc123";

// Core function used to build the signature verification string for Telebirr
function generateTelebirrSignature(params) {
    const sortedKeys = Object.keys(params).sort();
    let signString = sortedKeys.map(key => `${key}=${params[key]}`).join('&');
    return crypto.createHmac('sha256', TELEBIRR_APP_KEY).update(signString).digest('hex');
}

// Request payment link generation (Frontend triggers this when user inputs an amount to Deposit)
app.post('/api/payment/deposit', (req, res) => {
    const { phone, amount, provider } = req.body;
    const trackingRef = "TXN-" + crypto.randomBytes(4).toString('hex').toUpperCase();

    db.run("INSERT INTO transactions (phone, amount, type, provider, reference, status) VALUES (?, ?, 'DEPOSIT', ?, ?, 'PENDING')",
        [phone, amount, provider, trackingRef], (err) => {
            if (err) return res.status(500).json({ error: "Database registration failure" });

            // Package metadata parameter array needed by the provider gateway
            const paymentPayload = {
                appId: "MOCK_APP_ID",
                receiverName: "Keno Enterprise PLC",
                nonce: crypto.randomBytes(8).toString('hex'),
                package: {
                    outTradeNo: trackingRef,
                    subject: "Keno Wallet TopUp",
                    totalAmount: amount.toString(),
                    shortCode: "654321"
                }
            };

            // Sign payload context
            const signature = generateTelebirrSignature(paymentPayload.package);

            // In absolute production context, request external HTTP connection post to EthioTelecom/CBE production routes here.
            // For this live loop implementation, we provide the mock authorization pipeline configuration to the web user interface.
            return res.json({
                message: "Gateway initialised",
                reference: trackingRef,
                gatewayUrl: `https://mock-gateway.et{provider.toLowerCase()}/pay?ref=${trackingRef}`,
                signature: signature
            });
        });
});

// Production Webhook Endpoint: Bank API safely hits this route asynchronously to confirm consumer payments
app.post('/api/payment/webhook', (req, res) => {
    const { outTradeNo, tradeNo, totalAmount, status } = req.body; 

    // Locate matching pending tracking log
    db.get("SELECT * FROM transactions WHERE reference = ? AND status = 'PENDING'", [outTradeNo], (err, tx) => {
        if (!tx) return res.status(404).send("Transaction Record Corrupted or Settled");

        if (status === "COMPLETED" || status === "SUCCESS") {
            db.serialize(() => {
                // Credit profile directly 
                db.run("UPDATE users SET balance = balance + ? WHERE phone = ?", [parseFloat(totalAmount), tx.phone]);
                db.run("UPDATE transactions SET status = 'SUCCESS' WHERE reference = ?", [outTradeNo]);
            });
            return res.status(200).send("SUCCESS");
        } else {
            db.run("UPDATE transactions SET status = 'FAILED' WHERE reference = ?", [outTradeNo]);
            return res.status(200).send("FAILED_ACKNOWLEDGED");
        }
    });
});

// User Account Status Fetcher
app.get('/api/user/:phone', (req, res) => {
    db.get("SELECT phone, balance FROM users WHERE phone = ?", [req.params.phone], (err, row) => {
        if (row) res.json(row);
        else res.status(404).json({ error: "Profile missing" });
    });
});

// Launch server instance listener loop
app.listen(5000, () => console.log('Fast Keno Gaming Platform executing live on port 5000.'));
