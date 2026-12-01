/* The json block at the end of a model's answer. The judge and the
   implementation agent both ask their models to end with one fenced
   ```json block, and read the LAST one.

   A string inside the json may itself contain ``` (a model quotes a
   Markdown fence it read in the code or the issue, such as ```xlsx), so the
   block does not simply end at the next ```: each following ``` is tried in
   turn, and the first text that parses as json is the block. Returns
   { value } or { error } (with why it failed); it never throws. */
export function jsonBlock(text) {
  const s = String(text || '');
  const open = /```json[ \t]*\r?\n/g;
  let start = -1;
  for (let m; (m = open.exec(s));) start = m.index + m[0].length;
  if (start < 0) return { error: 'no ```json block in the answer' };
  let firstError = null;
  for (let end = s.indexOf('```', start); end >= 0; end = s.indexOf('```', end + 3)) {
    try { return { value: JSON.parse(s.slice(start, end)) }; }
    catch (e) { if (!firstError) firstError = e.message; }
  }
  return { error: 'the json block does not parse: ' + (firstError || 'it is not closed with ```') };
}
