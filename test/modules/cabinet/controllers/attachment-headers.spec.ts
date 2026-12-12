import { attachmentHeaders } from '../../../../src/modules/cabinet/controllers/attachment-headers';

describe('attachmentHeaders', () => {
  it('should download by default, with the extension the type implies', () => {
    expect(attachmentHeaders('чек', 'image/png', false)).toEqual({
      'Content-Type': 'image/png',
      'Content-Disposition': `attachment; filename="___.png"; filename*=UTF-8''%D1%87%D0%B5%D0%BA.png`,
    });
  });

  it('should show an image or a PDF in the page and let the browser keep it for a day', () => {
    for (const type of ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf']) {
      expect(attachmentHeaders('a', type, true)).toMatchObject({
        'Content-Type': type,
        'Content-Disposition': expect.stringMatching(/^inline; /) as unknown,
        'Cache-Control': 'private, max-age=86400',
      });
    }
  });

  it('should never show another type in the page', () => {
    for (const type of ['image/svg+xml', 'text/html', 'application/octet-stream']) {
      expect(attachmentHeaders('a', type, true)['Content-Disposition']).toMatch(/^attachment; /);
    }
  });
});
