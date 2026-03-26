const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const { pool } = require('../db/database');
const multer = require('multer');
const { parse } = require('csv-parse/sync');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

// GET all bank transactions
router.get('/transactions', auth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT bt.*,
              i.invoice_number AS matched_invoice_number,
              c.name AS matched_client_name
       FROM bank_transactions bt
       LEFT JOIN invoices i ON i.id = bt.matched_to_invoice
       LEFT JOIN clients c ON c.id = i.client_id
       WHERE bt.user_id = $1
       ORDER BY bt.transaction_date DESC, bt.created_at DESC
       LIMIT 200`,
      [req.userId]
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch transactions' });
  }
});

// POST /api/bank/import — import BoA CSV
// Bank of America CSV format: Date, Description, Amount, Running Bal.
router.post('/import', auth, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

  try {
    const content = req.file.buffer.toString('utf8');

    // Parse CSV - BoA exports with headers on row 1 or sometimes row 7
    let records = [];
    try {
      records = parse(content, {
        columns: true,
        skip_empty_lines: true,
        trim: true,
        relax_column_count: true
      });
    } catch (e) {
      // Try without headers
      records = parse(content, {
        columns: ['date', 'description', 'amount', 'running_balance'],
        skip_empty_lines: true,
        from_line: 2,
        trim: true
      });
    }

    let imported = 0;
    let skipped = 0;

    for (const row of records) {
      // Normalize field names (BoA uses different column names)
      const date = row['Date'] || row['date'] || row['Transaction Date'];
      const desc = row['Description'] || row['description'] || row['Memo'];
      const amountRaw = row['Amount'] || row['amount'] || row['Credit'] || '';
      const amount = parseFloat(String(amountRaw).replace(/[$,]/g, ''));

      if (!date || !desc || isNaN(amount)) { skipped++; continue; }
      // Only import credits (positive = money coming IN)
      if (amount <= 0) { skipped++; continue; }

      // Parse date
      let txDate;
      try { txDate = new Date(date).toISOString().slice(0, 10); }
      catch (e) { skipped++; continue; }

      // Check for duplicates
      const exists = await pool.query(
        `SELECT id FROM bank_transactions
         WHERE user_id=$1 AND transaction_date=$2 AND description=$3 AND amount=$4`,
        [req.userId, txDate, desc, amount]
      );
      if (exists.rows.length) { skipped++; continue; }

      // Auto-match: try to find an open invoice matching this amount from a client
      let matchedInvoice = null;
      const openInvoices = await pool.query(
        `SELECT i.id, i.balance_due, c.name
         FROM invoices i JOIN clients c ON c.id = i.client_id
         WHERE i.user_id=$1 AND i.status != 'paid'
         AND ABS(i.balance_due - $2) < 0.50`,
        [req.userId, amount]
      );
      if (openInvoices.rows.length === 1) {
        matchedInvoice = openInvoices.rows[0].id;
      }

      await pool.query(
        `INSERT INTO bank_transactions
         (user_id, transaction_date, description, amount, transaction_type, matched, matched_to_invoice, raw_data)
         VALUES ($1,$2,$3,$4,'credit',$5,$6,$7)`,
        [req.userId, txDate, desc, amount,
         matchedInvoice !== null, matchedInvoice,
         JSON.stringify(row)]
      );
      imported++;
    }

    res.json({
      message: `Import complete: ${imported} transactions imported, ${skipped} skipped`,
      imported, skipped
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to import CSV: ' + err.message });
  }
});

// POST manually add a transaction
router.post('/transactions', auth, async (req, res) => {
  const { transaction_date, description, amount } = req.body;
  if (!amount || !description)
    return res.status(400).json({ error: 'Amount and description are required' });
  try {
    const result = await pool.query(
      `INSERT INTO bank_transactions (user_id, transaction_date, description, amount, transaction_type)
       VALUES ($1,$2,$3,$4,'credit') RETURNING *`,
      [req.userId, transaction_date || new Date().toISOString().slice(0,10), description, parseFloat(amount)]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: 'Failed to add transaction' });
  }
});

// POST match a transaction to an invoice
router.post('/transactions/:txId/match', auth, async (req, res) => {
  const { invoice_id, method, note } = req.body;
  if (!invoice_id) return res.status(400).json({ error: 'Invoice ID required' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const tx = await client.query(
      'SELECT * FROM bank_transactions WHERE id=$1 AND user_id=$2 FOR UPDATE',
      [req.params.txId, req.userId]
    );
    if (!tx.rows.length) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Transaction not found' }); }
    if (tx.rows[0].matched) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'Transaction already matched' }); }

    const transaction = tx.rows[0];
    const inv = await client.query(
      'SELECT * FROM invoices WHERE id=$1 AND user_id=$2 FOR UPDATE',
      [invoice_id, req.userId]
    );
    if (!inv.rows.length) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Invoice not found' }); }
    const invoice = inv.rows[0];

    const payAmount = Math.min(parseFloat(transaction.amount), parseFloat(invoice.balance_due));
    const newPaid = parseFloat(invoice.amount_paid) + payAmount;
    const newBalance = Math.max(0, parseFloat(invoice.total) - newPaid);
    const newStatus = newBalance <= 0.01 ? 'paid' : 'partial';

    await client.query(
      'UPDATE invoices SET amount_paid=$1, balance_due=$2, status=$3, updated_at=NOW() WHERE id=$4',
      [newPaid, newBalance, newStatus, invoice_id]
    );

    const payResult = await client.query(
      `INSERT INTO payments (user_id, invoice_id, client_id, amount, payment_date, method, note, source, bank_transaction_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'bank',$8) RETURNING *`,
      [req.userId, invoice_id, invoice.client_id, payAmount,
       transaction.transaction_date, method || 'Bank (BoA)',
       note || 'Matched from bank import', transaction.id]
    );

    await client.query(
      'UPDATE bank_transactions SET matched=true, matched_to_invoice=$1, matched_to_payment=$2 WHERE id=$3',
      [invoice_id, payResult.rows[0].id, req.params.txId]
    );

    await client.query('COMMIT');
    res.json({
      success: true,
      invoice_status: newStatus,
      balance_remaining: newBalance,
      payment: payResult.rows[0]
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.status(500).json({ error: 'Failed to match transaction' });
  } finally {
    client.release();
  }
});

// DELETE unmatch a transaction
router.delete('/transactions/:txId/match', auth, async (req, res) => {
  try {
    const tx = await pool.query(
      'SELECT * FROM bank_transactions WHERE id=$1 AND user_id=$2',
      [req.params.txId, req.userId]
    );
    if (!tx.rows.length) return res.status(404).json({ error: 'Transaction not found' });

    if (tx.rows[0].matched_to_payment) {
      // Reverse the payment
      const pay = await pool.query('SELECT * FROM payments WHERE id=$1', [tx.rows[0].matched_to_payment]);
      if (pay.rows.length) {
        const payment = pay.rows[0];
        const inv = await pool.query('SELECT * FROM invoices WHERE id=$1', [payment.invoice_id]);
        if (inv.rows.length) {
          const invoice = inv.rows[0];
          const newPaid = Math.max(0, parseFloat(invoice.amount_paid) - parseFloat(payment.amount));
          const newBalance = parseFloat(invoice.total) - newPaid;
          await pool.query(
            'UPDATE invoices SET amount_paid=$1, balance_due=$2, status=$3, updated_at=NOW() WHERE id=$4',
            [newPaid, newBalance, newPaid <= 0 ? 'sent' : 'partial', invoice.id]
          );
        }
        await pool.query('DELETE FROM payments WHERE id=$1', [payment.id]);
      }
    }

    await pool.query(
      'UPDATE bank_transactions SET matched=false, matched_to_invoice=NULL, matched_to_payment=NULL WHERE id=$1',
      [req.params.txId]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to unmatch transaction' });
  }
});

module.exports = router;
