'use strict';

// Minimal multipart/form-data parser for the publish and admin forms.
// The whole body is already capped by the caller; this splits it into fields
// (strings) and files (buffers with the client's name for information only).

class MultipartError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'MultipartError';
    this.code = code;
  }
}

function parseDisposition(value) {
  const result = {};
  const nameMatch = /(?:^|;)\s*name="([^"]*)"/i.exec(value);
  if (nameMatch) result.name = nameMatch[1];
  const filenameMatch = /(?:^|;)\s*filename="([^"]*)"/i.exec(value);
  if (filenameMatch) result.filename = filenameMatch[1];
  return result;
}

function parseMultipart(body, boundary, options = {}) {
  const maxParts = Number.isInteger(options.maxParts) ? options.maxParts : 64;
  const maxHeaderBytes = 16 * 1024;
  if (!Buffer.isBuffer(body)) throw new MultipartError('BAD_MULTIPART', 'Invalid form data.');
  if (typeof boundary !== 'string' || !boundary || boundary.length > 200 || /[\r\n]/.test(boundary)) {
    throw new MultipartError('BAD_MULTIPART', 'Invalid form data.');
  }
  const delimiter = Buffer.from(`--${boundary}`, 'latin1');
  let pos = body.indexOf(delimiter);
  if (pos < 0) throw new MultipartError('BAD_MULTIPART', 'Invalid form data.');
  pos += delimiter.length;

  const fields = {};
  const files = [];
  let partCount = 0;

  while (true) {
    if (pos + 2 > body.length) throw new MultipartError('BAD_MULTIPART', 'Invalid form data.');
    // Closing delimiter "--".
    if (body[pos] === 0x2d && body[pos + 1] === 0x2d) break;
    if (body[pos] === 0x0d && body[pos + 1] === 0x0a) pos += 2;
    else if (body[pos] === 0x0a) pos += 1;
    else throw new MultipartError('BAD_MULTIPART', 'Invalid form data.');

    const headerEnd = body.indexOf('\r\n\r\n', pos);
    if (headerEnd < 0 || headerEnd - pos > maxHeaderBytes) {
      throw new MultipartError('BAD_MULTIPART', 'Invalid form part.');
    }
    const headersText = body.subarray(pos, headerEnd).toString('utf8');
    pos = headerEnd + 4;

    const next = body.indexOf(delimiter, pos);
    if (next < 0) throw new MultipartError('BAD_MULTIPART', 'Invalid form data.');
    let dataEnd = next;
    if (dataEnd >= 2 && body[dataEnd - 2] === 0x0d && body[dataEnd - 1] === 0x0a) dataEnd -= 2;
    else if (dataEnd >= 1 && body[dataEnd - 1] === 0x0a) dataEnd -= 1;
    if (dataEnd < pos) throw new MultipartError('BAD_MULTIPART', 'Invalid form data.');
    const data = body.subarray(pos, dataEnd);

    partCount++;
    if (partCount > maxParts) throw new MultipartError('TOO_MANY_PARTS', 'Too many form parts.');

    const dispositionLine = headersText
      .split('\r\n')
      .find((line) => /^content-disposition\s*:/i.test(line));
    if (!dispositionLine) throw new MultipartError('BAD_MULTIPART', 'Missing form part name.');
    const disposition = parseDisposition(dispositionLine);
    if (!disposition.name) throw new MultipartError('BAD_MULTIPART', 'Missing form part name.');

    if (disposition.filename !== undefined) {
      const typeLine = headersText
        .split('\r\n')
        .find((line) => /^content-type\s*:/i.test(line));
      const contentType = typeLine ? typeLine.slice(typeLine.indexOf(':') + 1).trim() : 'application/octet-stream';
      files.push({
        field: disposition.name,
        filename: disposition.filename,
        contentType,
        data: Buffer.from(data)
      });
    } else {
      const text = data.toString('utf8');
      if (Object.prototype.hasOwnProperty.call(fields, disposition.name)) {
        const existing = fields[disposition.name];
        fields[disposition.name] = Array.isArray(existing) ? existing.concat(text) : [existing, text];
      } else {
        fields[disposition.name] = text;
      }
    }

    pos = next + delimiter.length;
  }

  return { fields, files };
}

function getBoundary(contentType) {
  const header = String(contentType || '');
  if (!/^multipart\/form-data\b/i.test(header)) return null;
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(header);
  if (!match) return null;
  return (match[1] !== undefined ? match[1] : match[2]).trim();
}

module.exports = { parseMultipart, getBoundary, MultipartError };
