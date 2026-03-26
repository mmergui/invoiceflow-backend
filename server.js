require('dotenv').config();
const express = require('express');
const cors = require('cors');
const cron = require('node-cron');
const { setupDatabase, pool } = require('./db/database');

const app = express();
const PORT = process.env.PORT || 3000;

// ── Middleware ──────────────────────────────────────────────
app.use(cors({
  origin: '*', // In production, change to your actual frontend URL
  methods: ['GET','POST','PUT','DELETE','OPTIONS'],
  allowedHeaders: ['Content-Type','Authorization']
}));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// ── Routes ──────────────────────────────────────────────────
app.use('/api/auth',     require('./routes/auth'));
app.use('/api/clients',  require('./routes/clients'));
app.use('/api/invoices', require('./routes/invoices'));
app.use('/api/payments', require('./routes/payments'));
app.use('/api/bank',     require('./routes/bank'));
app.use('/api/settings', require('./routes/settings'));

// ── Health check ────────────────────────────────────────────
app.get('/', (req, res) => {
  res.json({
    status: 'InvoiceFlow API is running ✅',
    version: '1.0.0',
    time: new Date().toISOString()
  });
});

app.get('/health', (req, res) => res.json({ status: 'ok' }));

// ── Scheduled Jobs ──────────────────────────────────────────
// Every day at 9am: check for overdue invoices and update status
cron.schedule('0 9 * * *', async () => {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const result = await pool.query(
      `UPDATE invoices SET status='overdue'
       WHERE status IN ('sent','partial') AND due_date < $1`,
      [today]
    );
    if (result.rowCount > 0) {
      console.log(`[CRON] Marked ${result.rowCount} invoice(s) as overdue`);
    }
  } catch (err) {
    console.error('[CRON] Error updating overdue invoices:', err.message);
  }
});

// ── Start ────────────────────────────────────────────────────
async function start() {
  try {
    await setupDatabase();
    app.listen(PORT, () => {
      console.log(`\n🚀 InvoiceFlow API running on port ${PORT}`);
      console.log(`   http://localhost:${PORT}`);
      console.log(`   Database: connected ✅\n`);
    });
  } catch (err) {
    console.error('Failed to start server:', err);
    process.exit(1);
  }
}

start();
