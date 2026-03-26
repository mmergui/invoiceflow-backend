const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const { pool } = require('../db/database');

// Helper: get next invoice number
async function getNextInvoiceNumber(userId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const settings = await client.query(
      'SELECT invoice_prefix, next_invoice_num FROM settings WHERE user_id=$1 FOR UPDATE',
      [userId]
    );
    const { invoice_prefix, next_invoice_num } = settings.rows[0] || { invoice_prefix: 'INV-', next_invoice_num: 1 };
    const num = String(next_invoice_num).padStart(4, '0');
    await client.query('UPDATE settings SET next_invoice_num=next_invoice_num+1 WHERE user_id=$1', [userId]);
    await client.query('COMMIT');
    return `${invoice_prefix}${num}`;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

// Helper: get client's current unpaid balance (for prev_balance on next invoice)
async function getClientOpenBalance(userId, clientId, excludeInvoiceId = null) {
  let query = `SELECT COALESCE(SUM(balance_due), 0) AS total
               FROM invoices
               WHERE user_id=$1 AND client_id=$2 AND status != 'paid'`;
  const params = [userId, clientId];
  if (excludeInvoiceId) {
    query += ` AND id != $3`;
    params.push(excludeInvoiceId);
  }
  const result = await pool.query(query, params);
  return parseFloat(result.rows[0].total) || 0;
}

// Helper: get dynamic service month label
// Returns e.g. "April 2026" — always the NEXT calendar month from today
function getNextMonthLabel(offsetMonths = 1) {
  const months = ['January','February','March','April','May','June',
                  'July','August','September','October','November','December'];
  const now = new Date();
  const target = new Date(now.getFullYear(), now.getMonth() + offsetMonths, 1);
  return `${months[target.getMonth()]} ${target.getFullYear()}`;
}

// GET /api/invoices/next-service-month  — dynamic label for UI
router.get('/next-service-month', auth, (req, res) => {
  const offset = parseInt(req.query.offset) || 1;
  res.json({ service_month: getNextMonthLabel(offset) });
});

// GET all invoices
router.get('/', auth, async (req, res) => {
  const { status, client_id, limit = 50, offset = 0 } = req.query;
  try {
    let query = `
      SELECT i.*, c.name AS client_name, c.company AS client_company, c.email AS client_email
      FROM invoices i
      JOIN clients c ON c.id = i.client_id
      WHERE i.user_id = $1`;
    const params = [req.userId];
    let p = 2;
    if (status) { query += ` AND i.status = $${p++}`; params.push(status); }
    if (client_id) { query += ` AND i.client_id = $${p++}`; params.push(client_id); }
    query += ` ORDER BY i.created_at DESC LIMIT $${p++} OFFSET $${p++}`;
    params.push(parseInt(limit), parseInt(offset));
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch invoices' });
  }
});

// GET single invoice with line items
router.get('/:id', auth, async (req, res) => {
  try {
    const inv = await pool.query(
      `SELECT i.*, c.name AS client_name, c.company, c.email AS client_email,
              c.phone AS client_phone, c.address AS client_address
       FROM invoices i JOIN clients c ON c.id = i.client_id
       WHERE i.id=$1 AND i.user_id=$2`,
      [req.params.id, req.userId]
    );
    if (!inv.rows.length) return res.status(404).json({ error: 'Invoice not found' });
    const lines = await pool.query('SELECT * FROM invoice_lines WHERE invoice_id=$1 ORDER BY id', [req.params.id]);
    const payments = await pool.query(
      'SELECT * FROM payments WHERE invoice_id=$1 ORDER BY payment_date DESC',
      [req.params.id]
    );
    res.json({ ...inv.rows[0], lines: lines.rows, payments: payments.rows });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch invoice' });
  }
});

// POST create invoice
router.post('/', auth, async (req, res) => {
  const { client_id, invoice_date, due_date, service_month, lines, notes, status = 'draft' } = req.body;
  if (!client_id || !lines || !lines.length)
    return res.status(400).json({ error: 'Client and at least one line item required' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const invoiceNumber = await getNextInvoiceNumber(req.userId);
    const prevBalance = await getClientOpenBalance(req.userId, client_id);

    // Calculate subtotal
    const subtotal = lines.reduce((sum, l) => sum + (parseFloat(l.quantity) || 1) * (parseFloat(l.unit_price) || 0), 0);
    const total = subtotal + prevBalance;
    const serviceMonthLabel = service_month || getNextMonthLabel(1);

    const now = new Date();
    const invDate = invoice_date || now.toISOString().slice(0, 10);
    const settings = await pool.query('SELECT due_days FROM settings WHERE user_id=$1', [req.userId]);
    const dueDays = settings.rows[0]?.due_days || 15;
    const dueDate = due_date || new Date(now.getTime() + dueDays * 86400000).toISOString().slice(0, 10);

    const invResult = await client.query(
      `INSERT INTO invoices
       (user_id, client_id, invoice_number, invoice_date, due_date, service_month,
        status, subtotal, prev_balance, total, amount_paid, balance_due, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,0,$10,$11) RETURNING *`,
      [req.userId, client_id, invoiceNumber, invDate, dueDate,
       serviceMonthLabel, status, subtotal, prevBalance, total, notes || '']
    );
    const invoice = invResult.rows[0];

    // Insert line items
    for (const line of lines) {
      const lineTotal = (parseFloat(line.quantity) || 1) * (parseFloat(line.unit_price) || 0);
      await client.query(
        `INSERT INTO invoice_lines (invoice_id, description, quantity, unit_price, line_total)
         VALUES ($1,$2,$3,$4,$5)`,
        [invoice.id, line.description, parseFloat(line.quantity) || 1,
         parseFloat(line.unit_price) || 0, lineTotal]
      );
    }

    await client.query('COMMIT');
    res.status(201).json(invoice);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.status(500).json({ error: 'Failed to create invoice' });
  } finally {
    client.release();
  }
});

// POST /api/invoices/generate-monthly — bulk generate for all active clients
router.post('/generate-monthly', auth, async (req, res) => {
  const { service_month, invoice_date, due_date } = req.body;
  const serviceMonthLabel = service_month || getNextMonthLabel(1);

  try {
    const clients = await pool.query(
      'SELECT * FROM clients WHERE user_id=$1 AND active=true',
      [req.userId]
    );
    if (!clients.rows.length)
      return res.status(400).json({ error: 'No active clients found' });

    const settings = await pool.query('SELECT * FROM settings WHERE user_id=$1', [req.userId]);
    const dueDays = settings.rows[0]?.due_days || 15;
    const now = new Date();
    const invDate = invoice_date || now.toISOString().slice(0, 10);
    const dueDate = due_date || new Date(now.getTime() + dueDays * 86400000).toISOString().slice(0, 10);

    const created = [];
    for (const c of clients.rows) {
      const invoiceNumber = await getNextInvoiceNumber(req.userId);
      const prevBalance = await getClientOpenBalance(req.userId, c.id);
      const subtotal = parseFloat(c.monthly_rate) || 0;
      const total = subtotal + prevBalance;

      const invResult = await pool.query(
        `INSERT INTO invoices
         (user_id, client_id, invoice_number, invoice_date, due_date, service_month,
          status, subtotal, prev_balance, total, amount_paid, balance_due, notes)
         VALUES ($1,$2,$3,$4,$5,$6,'sent',$7,$8,$9,0,$9,$10) RETURNING *`,
        [req.userId, c.id, invoiceNumber, invDate, dueDate,
         serviceMonthLabel, subtotal, prevBalance, total, settings.rows[0]?.default_note || '']
      );
      const invoice = invResult.rows[0];
      await pool.query(
        `INSERT INTO invoice_lines (invoice_id, description, quantity, unit_price, line_total)
         VALUES ($1,$2,1,$3,$3)`,
        [invoice.id, c.service_description || 'Monthly Services', subtotal]
      );
      created.push({ ...invoice, client_name: c.name });
    }

    res.status(201).json({
      message: `${created.length} invoice(s) generated for ${serviceMonthLabel}`,
      invoices: created
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to generate invoices' });
  }
});

// PUT update invoice status/notes
router.put('/:id', auth, async (req, res) => {
  const { status, notes, due_date } = req.body;
  try {
    const result = await pool.query(
      `UPDATE invoices SET status=COALESCE($1,status), notes=COALESCE($2,notes),
       due_date=COALESCE($3,due_date), updated_at=NOW()
       WHERE id=$4 AND user_id=$5 RETURNING *`,
      [status, notes, due_date, req.params.id, req.userId]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Invoice not found' });
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: 'Failed to update invoice' });
  }
});

// DELETE invoice
router.delete('/:id', auth, async (req, res) => {
  try {
    await pool.query('DELETE FROM invoices WHERE id=$1 AND user_id=$2', [req.params.id, req.userId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete invoice' });
  }
});

module.exports = router;
