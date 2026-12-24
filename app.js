const mongoose = require('mongoose');
const express = require('express');
require('dotenv').config();
const cors = require('cors');
const bodyParser = require('body-parser');

const SalesTeamRoutes = require('./router/SalesTeam');
const Passwordrest = require('./router/Passwordrest');
const Addproduct = require('./router/Addproduct');
const salesorder = require('./router/Salesorder');
const perfomainvoice = require('./router/PUI');
const purchaseorder = require('./router/PUO');
const customerconversion = require('./router/Customerconvertion');
const emailLeads = require('./router/EmailLeads');
const websiteSubmissions = require('./router/WebsiteSubmissions');
const quotationEmail = require('./router/QuotationEmail');
// New modules are written in TypeScript and run natively on Node 22.18+/24.
// If the host runs an older Node, compile src/ with tsc and require from dist/.
const intake = require('./src/modules/intake/intake.routes.ts').default;
const availability = require('./src/modules/availability/availability.routes.ts').default;
const invoicePrefill = require('./src/modules/invoice/prefill.routes.ts').default;
const assignment = require('./src/modules/assignment/assignment.routes.ts').default;
const assignmentChain = require('./src/modules/assignment/chain.routes.ts').default;
const notifications = require('./src/modules/notifications/notifications.routes.ts').default;
const payments = require('./src/modules/payments/payments.routes.ts').default;
const quotationPrefill = require('./src/modules/quotation/quotation.routes.ts').default;
const pipeline = require('./src/modules/pipeline/pipeline.routes.ts').default;
const purchasePrefill = require('./src/modules/purchase/purchase.routes.ts').default;
const replies = require('./src/modules/reply/reply.routes.ts').default;
const assistant = require('./src/modules/assistant/assistant.routes.ts').default;

const app = express();
const port = process.env.PORT || 5005;

// Database Connection
mongoose
  .connect(process.env.MONGODB)
  .then(() => console.log('Database connected'))
  .catch((err) => console.log('An error has occurred:', err));

// CORS Configuration
const allowedOrigins = [
  'https://company.loyaltyautomation.com',
  'http://localhost:3001',
  'http://localhost:3000',
  ...(process.env.CORS_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
];

app.use(
  cors({
    origin: function (origin, callback) {
      // Allow requests with no origin (Postman, mobile apps, curl)
      if (!origin) return callback(null, true);

      if (allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        console.log('Blocked by CORS:', origin);
        callback(new Error('Not allowed by CORS'));
      }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization']
  })
);

// Middleware
app.use(express.json());
app.use(bodyParser.json());

// Routes
app.use('/api', SalesTeamRoutes);
app.use('/api-password', Passwordrest);
app.use('/api-inventory', Addproduct);
app.use('/api-salesorder', salesorder);
app.use('/api/cc', customerconversion);
app.use('/api-purchaseorder', purchaseorder);
app.use('/api-invoice', perfomainvoice);
app.use('/api/email-leads', emailLeads);
app.use('/api', websiteSubmissions);
app.use('/api-quotation', quotationEmail);
app.use('/api/intake', intake);
app.use('/api/availability', availability);
app.use('/api-invoice', invoicePrefill);
app.use('/api/assignment', assignment);
app.use('/api/assignment', assignmentChain);
app.use('/api/notifications', notifications);
app.use('/api/payments', payments);
app.use('/api-quotation', quotationPrefill);
app.use('/api/pipeline', pipeline);
app.use('/api-purchaseorder', purchasePrefill);
app.use('/api/replies', replies);
app.use('/api/assistant', assistant);

// Health Check
app.get('/', (req, res) => res.send('Hello world'));

// Unknown route -> JSON 404 rather than Express' HTML error page, so the
// frontend's axios error handling sees a consistent shape.
app.use((req, res) => {
  res.status(404).json({ message: `Cannot ${req.method} ${req.originalUrl}` });
});

// Last-resort error handler. Without it, a handler that throws after the
// response has started takes the process down with it.
app.use((err, req, res, next) => {
  console.error('Unhandled route error:', err);
  if (res.headersSent) return next(err);
  if (err && err.message === 'Not allowed by CORS') {
    return res.status(403).json({ message: 'Origin not allowed by CORS' });
  }
  res.status(500).json({ message: 'Internal server error' });
});

// Several handlers are async without a try/catch. A rejected promise there is
// an unhandled rejection, which Node turns into a process exit by default -
// one bad request would otherwise take the whole API offline.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
});

// Start Server
app.listen(port, () => console.log(`Server running on port ${port}`));
