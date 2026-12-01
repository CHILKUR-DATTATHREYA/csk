'use strict';

const { PORT } = require('./src/config/env');
const app = require('./src/app');

if (require.main === module && (process.env.NODE_ENV !== 'production' || !process.env.VERCEL)) {
  app.listen(PORT, () => {
    console.log(`CSK Electronics server running on http://localhost:${PORT}`);
  });
}

module.exports = app;
