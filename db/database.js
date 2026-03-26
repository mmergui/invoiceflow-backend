const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false
});

async function setupDatabase() {
  const client = await pool.connect();
  try {
    console.log('Setting up database tables...');

    // USERS table (login)
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        email VARCHAR(255) UNIQUE NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);

    // SETTINGS table
    await client.query(`
      CREATE TABLE IF NOT EXISTS settings (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id),
        biz_name VARCHAR(255) DEFAULT 'My Business',
        your_name VARCHAR(255),
        address TEXT,
        phone VARCHAR(50),
        email VARCHAR(255),
        due_days INTEGER DEFAULT 15,
        invoice_prefix VARCHAR(20) DEFAULT 'INV-',
        default_note TEXT,
        next_invoice_num INTEGER DEFAULT 1,
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);

    // CLIENTS table
    await client.query(`
      CREATE TABLE IF NOT EXISTS clients (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id),
        name VARCHAR(255) NOT NULL,
        company VARCHAR(255),
        email VARCHAR(255),
        phone VARCHAR(50),
        address TEXT,
        monthly_rate DECIMAL(10,2) DEFAULT 0,
        service_description TEXT DEFAULT 'Monthly Services',
        active BOOLEAN DEFAULT true,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);

    // INVOICES table
    await client.query(`
      CREATE TABLE IF NOT EXISTS invoices (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id),
        client_id INTEGER REFERENCES clients(id),
        invoice_number VARCHAR(50) NOT NULL,
        invoice_date DATE NOT NULL,
        due_date DATE NOT NULL,
        service_month VARCHAR(50) NOT NULL,
        status VARCHAR(20) DEFAULT 'draft',
        subtotal DECIMAL(10,2) DEFAULT 0,
        prev_balance DECIMAL(10,2) DEFAULT 0,
        total DECIMAL(10,2) DEFAULT 0,
        amount_paid DECIMAL(10,2) DEFAULT 0,
        balance_due DECIMAL(10,2) DEFAULT 0,
        notes TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);

    // INVOICE LINE ITEMS table
    await client.query(`
      CREATE TABLE IF NOT EXISTS invoice_lines (
        id SERIAL PRIMARY KEY,
        invoice_id INTEGER REFERENCES invoices(id) ON DELETE CASCADE,
        description TEXT NOT NULL,
        quantity DECIMAL(10,2) DEFAULT 1,
        unit_price DECIMAL(10,2) DEFAULT 0,
        line_total DECIMAL(10,2) DEFAULT 0
      )
    `);

    // PAYMENTS table
    await client.query(`
      CREATE TABLE IF NOT EXISTS payments (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id),
        invoice_id INTEGER REFERENCES invoices(id),
        client_id INTEGER REFERENCES clients(id),
        amount DECIMAL(10,2) NOT NULL,
        payment_date DATE NOT NULL,
        method VARCHAR(50) DEFAULT 'Other',
        note TEXT,
        source VARCHAR(50) DEFAULT 'manual',
        bank_transaction_id VARCHAR(100),
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);

    // BANK TRANSACTIONS table (BoA imports)
    await client.query(`
      CREATE TABLE IF NOT EXISTS bank_transactions (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id),
        transaction_date DATE NOT NULL,
        description TEXT,
        amount DECIMAL(10,2) NOT NULL,
        transaction_type VARCHAR(20) DEFAULT 'credit',
        matched BOOLEAN DEFAULT false,
        matched_to_invoice INTEGER REFERENCES invoices(id),
        matched_to_payment INTEGER REFERENCES payments(id),
        raw_data JSONB,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);

    console.log('✅ All database tables ready!');
  } catch (err) {
    console.error('Database setup error:', err);
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { pool, setupDatabase };
