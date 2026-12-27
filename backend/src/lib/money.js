// Validate decimal inputs before converting to integer kobo. The schema uses NUMERIC(12,2).
function kobo(value) {
  const match = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!match) throw new RangeError('Invalid naira value');
  return Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
}
module.exports = { kobo };
