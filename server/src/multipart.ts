// Minimal multipart/form-data parser for the two screenshot upload endpoints.
// Fastify buffers the raw request body (see createHttpApp) and this helper
// splits it into plain fields and file parts.

export interface MultipartFile {
  filename: string;
  contentType: string;
  data: Buffer;
}

export interface ParsedMultipart {
  fields: Record<string, string>;
  files: Record<string, MultipartFile>;
}

function boundaryOf(contentType: string): string {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  if (!match) return "";
  return (match[1] ?? match[2] ?? "").trim();
}

export function parseMultipartBody(body: Buffer, contentType: string): ParsedMultipart {
  const result: ParsedMultipart = { fields: {}, files: {} };
  const boundary = boundaryOf(contentType);
  if (!boundary) return result;

  const delimiter = Buffer.from(`--${boundary}`);
  let pos = body.indexOf(delimiter);
  if (pos < 0) return result;

  while (pos >= 0) {
    pos += delimiter.length;
    // "--" suffix marks the closing delimiter.
    if (body.length >= pos + 2 && body[pos] === 0x2d && body[pos + 1] === 0x2d) break;
    if (body.length >= pos + 2 && body[pos] === 0x0d && body[pos + 1] === 0x0a) pos += 2;
    else if (body.length >= pos + 1 && body[pos] === 0x0a) pos += 1;

    const headerEnd = body.indexOf(Buffer.from("\r\n\r\n"), pos);
    if (headerEnd < 0) break;
    const headerText = body.subarray(pos, headerEnd).toString("utf8");
    const dataStart = headerEnd + 4;

    const nextDelim = body.indexOf(delimiter, dataStart);
    if (nextDelim < 0) break;
    let dataEnd = nextDelim;
    if (dataEnd >= 2 && body[dataEnd - 2] === 0x0d && body[dataEnd - 1] === 0x0a) dataEnd -= 2;
    else if (dataEnd >= 1 && body[dataEnd - 1] === 0x0a) dataEnd -= 1;
    const data = body.subarray(dataStart, dataEnd);

    let name = "";
    let filename = "";
    let partType = "application/octet-stream";
    for (const line of headerText.split("\r\n")) {
      const idx = line.indexOf(":");
      if (idx < 0) continue;
      const key = line.slice(0, idx).trim().toLowerCase();
      const value = line.slice(idx + 1).trim();
      if (key === "content-disposition") {
        const nameMatch = /name="([^"]*)"/i.exec(value);
        if (nameMatch) name = nameMatch[1];
        const fileMatch = /filename="([^"]*)"/i.exec(value);
        if (fileMatch) filename = fileMatch[1];
      } else if (key === "content-type") {
        partType = value;
      }
    }

    if (name && filename !== "") {
      result.files[name] = { filename, contentType: partType, data: Buffer.from(data) };
    } else if (name) {
      result.fields[name] = data.toString("utf8");
    }
    pos = nextDelim;
  }
  return result;
}
