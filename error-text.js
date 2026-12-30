// console.error(..., err.message) prints a blank line when a thrown value has
// no message (a bare string, a Google API body, or an empty Error). Always
// return something a log reader can act on.
function errorText(err) {
  if (err == null || err === '') return 'unknown error';
  if (typeof err === 'string') return err;
  if (typeof err.message === 'string' && err.message.trim()) return err.message;
  if (err.code) return String(err.code);
  if (err.statusCode) return 'HTTP ' + err.statusCode;
  try {
    const json = JSON.stringify(err);
    if (json && json !== '{}' && json !== 'null') return json;
  } catch (e) { /* fall through */ }
  const text = String(err);
  if (!text || text === '[object Object]' || text === 'Error') return 'unknown error';
  return text;
}

module.exports = { errorText };
