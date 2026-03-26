# InvoiceFlow — Backend Setup Guide

## ✅ What's Included
- Full REST API for invoices, clients, payments, bank transactions
- PostgreSQL database (auto-creates all tables on first run)
- JWT login/authentication
- Bank of America CSV import
- Dynamic "next month" service label
- Auto-marks overdue invoices every morning at 9am

---

## 🚀 Deploy to Railway (Step by Step)

### Step 1 — Upload these files to GitHub
1. Go to github.com and create a free account if you don't have one
2. Click "New repository" → name it "invoiceflow-backend"
3. Upload ALL these files (drag and drop)
4. Click "Commit changes"

### Step 2 — Connect GitHub to Railway
1. In Railway, click "+ New" in your project
2. Choose "GitHub Repo"
3. Select "invoiceflow-backend"
4. Railway will start deploying automatically

### Step 3 — Set Environment Variables
In Railway, click your new service → "Variables" tab → Add these:

| Variable | Value |
|----------|-------|
| DATABASE_URL | ${{Postgres.DATABASE_URL}} |
| JWT_SECRET | pick-any-long-random-phrase-here |
| NODE_ENV | production |
| PORT | 3000 |

### Step 4 — Done! ✅
Railway will build and deploy. Your API will be live at:
`https://your-app-name.railway.app`

---

## 📡 API Endpoints

### Auth
- POST /api/auth/register  — create account
- POST /api/auth/login     — login, get token

### Clients
- GET    /api/clients         — list all clients
- POST   /api/clients         — add client
- PUT    /api/clients/:id     — update client
- DELETE /api/clients/:id     — remove client

### Invoices
- GET  /api/invoices                  — list invoices
- GET  /api/invoices/:id              — single invoice with lines + payments
- POST /api/invoices                  — create invoice
- POST /api/invoices/generate-monthly — bulk generate for all clients
- GET  /api/invoices/next-service-month — get dynamic "next month" label
- PUT  /api/invoices/:id              — update invoice
- DELETE /api/invoices/:id            — delete invoice

### Payments
- GET    /api/payments      — payment history
- POST   /api/payments      — record payment (handles partial/full auto)
- DELETE /api/payments/:id  — reverse payment

### Bank (BoA)
- GET  /api/bank/transactions          — list transactions
- POST /api/bank/import                — upload BoA CSV file
- POST /api/bank/transactions          — manually add transaction
- POST /api/bank/transactions/:id/match   — match to invoice
- DELETE /api/bank/transactions/:id/match — unmatch

### Settings & Dashboard
- GET /api/settings           — your business settings
- PUT /api/settings           — update settings
- GET /api/settings/dashboard — live stats (outstanding, collected, etc.)

---

## 🏦 Bank of America CSV Import
1. Log into bankofamerica.com
2. Go to your checking account
3. Click "Download" → select "CSV" format
4. Upload the file via POST /api/bank/import
5. The app auto-matches transactions to open invoices by amount
6. Manually match any unmatched ones

---

## 🔐 Security Notes
- Never share your JWT_SECRET
- Never commit a .env file with real passwords to GitHub
- Railway handles DATABASE_URL securely via ${{Postgres.DATABASE_URL}}
