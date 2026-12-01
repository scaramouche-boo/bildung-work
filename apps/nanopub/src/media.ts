// Image uploads: metadata stripping and naming.
//
// Photos from a phone carry EXIF (GPS position, device, timestamps). The site repo is public,
// so JPEG/PNG metadata is removed before committing. JPEG orientation is kept, otherwise
// portrait iPhone photos render sideways.

export const MEDIA_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
};

// Detects the image type from the file's magic bytes; the declared Content-Type isn't trusted.
export function sniffType(b: Uint8Array): string | undefined {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && ascii(1, 4) === "PNG") return "image/png";
  if (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a") return "image/gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
}

export function stripMetadata(bytes: Uint8Array, type: string): Uint8Array {
  if (type === "image/jpeg") return stripJpeg(bytes);
  if (type === "image/png") return stripPng(bytes);
  return bytes;
}

// Content-addressed name: the same image uploaded twice is stored once.
export async function mediaName(bytes: Uint8Array, type: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hex = [...digest.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex}.${MEDIA_TYPES[type]}`;
}

// Keeps JFIF (APP0), ICC color profile (APP2) and Adobe (APP14); drops EXIF/XMP (APP1),
// IPTC (APP13) and comments, then re-adds a minimal EXIF holding only the orientation.
export function stripJpeg(src: Uint8Array): Uint8Array {
  if (src[0] !== 0xff || src[1] !== 0xd8) return src;
  const out: Uint8Array[] = [src.subarray(0, 2)];
  let orientation: number | undefined;
  let i = 2;
  while (i + 4 <= src.length) {
    if (src[i] !== 0xff) return src; // not a marker: unexpected layout, leave the file alone
    const marker = src[i + 1];
    if (marker === 0xda) { // start of scan: the rest is image data
      out.push(src.subarray(i));
      break;
    }
    const len = (src[i + 2] << 8) | src[i + 3];
    const seg = src.subarray(i, i + 2 + len);
    if (marker === 0xe1) orientation ??= exifOrientation(seg.subarray(4));
    const drop = marker === 0xe1 || marker === 0xed || marker === 0xfe ||
      (marker >= 0xe3 && marker <= 0xef && marker !== 0xee);
    if (!drop) out.push(seg);
    i += 2 + len;
  }
  if (orientation && orientation !== 1) out.splice(1, 0, orientationExif(orientation));
  return concat(out);
}

function exifOrientation(app1: Uint8Array): number | undefined {
  if (String.fromCharCode(...app1.subarray(0, 4)) !== "Exif") return;
  const tiff = app1.subarray(6);
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const le = tiff[0] === 0x49; // "II" little endian, "MM" big endian
  const ifd = view.getUint32(4, le);
  const count = view.getUint16(ifd, le);
  for (let n = 0; n < count; n++) {
    const e = ifd + 2 + n * 12;
    if (e + 12 > tiff.length) return;
    if (view.getUint16(e, le) === 0x0112) return view.getUint16(e + 8, le);
  }
}

// APP1 segment: "Exif\0\0" + big-endian TIFF header + IFD0 with a single Orientation entry.
function orientationExif(orientation: number): Uint8Array {
  const body = [
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // Exif\0\0
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // MM, 42, IFD0 at offset 8
    0x00, 0x01, // one entry
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00, // Orientation SHORT = n
    0x00, 0x00, 0x00, 0x00, // no next IFD
  ];
  const len = body.length + 2;
  return new Uint8Array([0xff, 0xe1, len >> 8, len & 0xff, ...body]);
}

// Drops PNG text and EXIF chunks (tEXt, zTXt, iTXt, eXIf, tIME).
export function stripPng(src: Uint8Array): Uint8Array {
  const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!SIG.every((b, k) => src[k] === b)) return src;
  const view = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const out: Uint8Array[] = [src.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= src.length) {
    const len = view.getUint32(i);
    const type = String.fromCharCode(...src.subarray(i + 4, i + 8));
    const end = i + 12 + len;
    if (!["tEXt", "zTXt", "iTXt", "eXIf", "tIME"].includes(type)) out.push(src.subarray(i, end));
    i = end;
  }
  return concat(out);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// Relative path from one repo directory to a file, e.g. ("src/content/blog", "src/assets/media/x.jpg") -> "../../assets/media/x.jpg"
export function relativePath(fromDir: string, toFile: string): string {
  const a = fromDir.split("/").filter(Boolean);
  const b = toFile.split("/").filter(Boolean);
  let k = 0;
  while (k < a.length && k < b.length - 1 && a[k] === b[k]) k++;
  return [...a.slice(k).map(() => ".."), ...b.slice(k)].join("/");
}
