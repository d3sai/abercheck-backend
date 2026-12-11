const EXTENSION_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
};

function withExtension(filename: string, mimeType: string): string {
  const extension = EXTENSION_BY_MIME[mimeType];
  return extension && !/\.[A-Za-z0-9]{1,5}$/.test(filename) ? `${filename}.${extension}` : filename;
}

function contentDisposition(kind: 'inline' | 'attachment', filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export function attachmentHeaders(
  filename: string,
  mimeType: string,
  inline: boolean,
): Record<string, string> {
  const shown = inline && mimeType in EXTENSION_BY_MIME;
  return {
    'Content-Type': mimeType,
    'Content-Disposition': contentDisposition(
      shown ? 'inline' : 'attachment',
      withExtension(filename, mimeType),
    ),
    ...(shown && { 'Cache-Control': 'private, max-age=86400' }),
  };
}
