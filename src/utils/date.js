'use strict';

/**
 * Formats a Date object or ISO timestamp in Indian Standard Time (IST).
 */
function fmtDate(d) {
  if (!d) return 'N/A';
  const dateObj = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dateObj.getTime())) return 'N/A';

  return dateObj.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });
}

module.exports = { fmtDate };
